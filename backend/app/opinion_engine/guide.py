"""소견 가이드: 지금 성적서의 특징으로 통계 문장과 비슷한 지난 소견을 고르고 초안을 만든다."""
from __future__ import annotations

import datetime as dt
import difflib
import math
import re
import statistics

from sqlalchemy import or_
from sqlalchemy.orm import Session

from .. import sero_grade
from ..lab_catalog import DISEASE_LABELS
from ..models import LabOpinionCase, LabSample, LabSubmission, SeroResult
from .features import _mean, _pool, _positive, features
from .text import SHORT, _compose, _short_target, josa, norm


PAST_OK = 60  # 초안에 과거 문장을 쓰는 비슷함 하한 (%)

def scales(cases) -> dict[str, tuple[float, float]]:
    """항원마다 지난 사례 평균·흩어짐의 표준편차 — 거리를 항원마다 같은 눈금으로 재려고 (ELISA는 원래 더 퍼짐)."""
    acc: dict[str, tuple[list, list]] = {}
    for c in cases:
        for ag, f in (c.features or {}).items():
            if f.get("n"):
                m, sd = acc.setdefault(ag, ([], []))
                m.append(f["mean"])
                sd.append(f["sd"])
    return {ag: ((statistics.pstdev(m) if len(m) > 2 else 1.5) or 1.5, (statistics.pstdev(sd) if len(sd) > 2 else 0.8) or 0.8)
            for ag, (m, sd) in acc.items()}


def _sim(f: dict, g: dict, expect_neg: bool, scale: tuple[float, float] | None = None) -> float:
    """특징이 얼마나 가까운지 (0~100). 평균·흩어짐은 그 항원의 퍼짐으로 나눠 잰다."""
    if expect_neg:
        d = 3 * abs((f["pos"] / f["n"]) - (g["pos"] / g["n"])) + (3 if (f["pos"] > 0) != (g["pos"] > 0) else 0)
    else:
        ms, ss = scale or (1.5, 0.8)
        d = (abs(f["mean"] - g["mean"]) / ms + abs(f["sd"] - g["sd"]) / ss + 3 * abs(f["low"] - g["low"])
             + 3 * abs(f["zero"] - g["zero"]) + (2 if bool(f["split"]) != bool(g["split"]) else 0)
             + (0.5 if f.get("band") != g.get("band") else 0))
    return round(100 * math.exp(-d / 2))


def _dedupe(cands: list[dict], limit: int = 3) -> list[dict]:
    """비슷한 문장끼리 묶고, 묶음 점수 = 사례마다 (비슷함)² 의 합 — 가까운 사례가 여럿 쓴 문장이 위로.
    보이는 비슷함은 묶음 안에서 가장 가까운 사례의 값."""
    from .library import shape

    groups: list[dict] = []
    for c in sorted(cands, key=lambda x: (-x["sim"], x.get("date") or "")):
        sh = shape(c["text"])
        g = next((g for g in groups if difflib.SequenceMatcher(None, g["_shape"], sh).ratio() >= 0.8), None)
        if g:
            g["support"] += 1
            g["_score"] += (c["sim"] / 100) ** 2
            continue
        groups.append({**c, "support": 1, "_score": (c["sim"] / 100) ** 2, "_shape": sh})
    groups.sort(key=lambda g: -g["_score"])
    return [{k: v for k, v in g.items() if not k.startswith("_")} for g in groups[:limit]]


def _typical(db: Session, cid, ag: str, band: str | None) -> dict | None:
    """같은 항원(·일령대) 검사 평균의 사분위 (최근 2년)."""
    since = dt.date.today() - dt.timedelta(days=sero_grade.WINDOW_DAYS)
    q = db.query(SeroResult.submission_id, SeroResult.counts, LabSubmission.age_days).join(
        LabSubmission, LabSubmission.id == SeroResult.submission_id).filter(
        LabSubmission.consultancy_id == cid, SeroResult.antigen == ag,
        (LabSubmission.sampled_on >= since) | LabSubmission.sampled_on.is_(None))
    acc: dict[int, list] = {}
    for sid, counts, age in q:
        if band and sero_grade.band_of(age) != band:
            continue
        t = acc.setdefault(sid, [])
        for i, v in enumerate(counts or []):
            while len(t) <= i:
                t.append(0)
            t[i] += int(v or 0)
    means = sorted(m for m in (_mean(c) for c in acc.values()) if m is not None)
    if len(means) < 8:
        return None
    qs = statistics.quantiles(means, n=4)
    return {"q1": round(qs[0], 1), "med": round(qs[1], 1), "q3": round(qs[2], 1), "n": len(means), "band": band}

def _prev(db: Session, s: LabSubmission, ag: str) -> dict | None:
    if not (s.farm_id or s.farm_label):
        return None
    q = db.query(LabSubmission).filter(LabSubmission.id != s.id, LabSubmission.kind == "serology",
                                       LabSubmission.consultancy_id == s.consultancy_id)
    q = q.filter(LabSubmission.farm_id == s.farm_id) if s.farm_id else q.filter(LabSubmission.farm_label == s.farm_label)
    if s.house_id:
        q = q.filter(LabSubmission.house_id == s.house_id)
    elif s.house_label:
        q = q.filter(LabSubmission.house_label == s.house_label)
    if s.sampled_on:
        q = q.filter(LabSubmission.sampled_on < s.sampled_on)
    for p in q.order_by(LabSubmission.sampled_on.desc().nullslast()).limit(6):
        rows = db.query(SeroResult).filter(SeroResult.submission_id == p.id, SeroResult.antigen == ag).all()
        m = _mean(_pool(rows))
        if m is not None:
            return {"date": p.sampled_on.isoformat() if p.sampled_on else None, "mean": round(m, 1), "id": p.id, "age_days": p.age_days}
    return None

def stat_sentence(ag: str, f: dict, grade: dict | None, typ: dict | None, prev: dict | None) -> str:
    """통계로 만든 문장 (반석 소견 말투)."""
    if ag in sero_grade.EXPECT_NEG:
        return "전수 음성 → 정상" if f["pos"] == 0 else f"{f['n']}수 중 {f['pos']}수에서 항체 양성 개체 확인. 관찰 및 추가 검사 요함."
    m = f["mean"]
    parts: list[str] = []
    if m < 1:
        parts.append(f"항체 형성이 거의 되지 않은 상태 (평균 {m:.1f}군)")
    elif typ:
        if m < typ["q1"] - 0.3:
            parts.append(f"항체역가가 같은 일령대보다 낮게 형성 (평균 {m:.1f}군, 보통 {typ['q1']}~{typ['q3']}군)")
        elif m > typ["q3"] + 0.3:
            parts.append(f"항체역가가 같은 일령대보다 높게 형성 (평균 {m:.1f}군, 보통 {typ['q1']}~{typ['q3']}군)")
        else:
            parts.append(f"항체역가 수준은 같은 일령대와 비슷 (평균 {m:.1f}군)")
    else:
        parts.append(f"평균 항체역가 {m:.1f}군")
    g = (grade or {}).get("grade")
    if f.get("split"):
        a, b = f["split"]["lo"]
        c, d = f["split"]["hi"]
        parts.append(f"항체가 낮은 무리({a}~{b}군)와 높은 무리({c}~{d}군)로 나뉘어 있어 접종 누락 여부 확인 필요")
    elif g == "good":
        parts.append(f"균일도 양호 (흩어짐 {f['sd']:.1f}군)")
    elif g == "normal":
        parts.append(f"균일도 보통 (흩어짐 {f['sd']:.1f}군)")
    elif g == "bad":
        parts.append(f"균일도가 낮음 (흩어짐 {f['sd']:.1f}군), 추후 확인 검사 필요")
    if f.get("low_k") and not f.get("split"):
        parts.append(f"항체역가가 매우 낮은 개체 {f['low_k']}수 확인 (접종 균일도 체크 필요)")
    if f.get("gap") is not None and abs(f["gap"]) >= 1:
        parts.append(f"계사 뒤쪽이 앞쪽보다 {abs(f['gap']):.1f}군 {'높음' if f['gap'] > 0 else '낮음'}")
    if prev and prev.get("mean") is not None:
        diff = round(m - prev["mean"], 1)
        when = (prev.get("date") or "")[2:].replace("-", ".")
        if abs(diff) >= 1:
            parts.append(f"지난 검사({when}, {prev['mean']:.1f}군)보다 {abs(diff):.1f}군 {'상승' if diff > 0 else '하락'}")
        else:
            parts.append(f"지난 검사({when}, {prev['mean']:.1f}군)와 비슷")
    return ", ".join(parts) + "."

def guide(db: Session, s: LabSubmission) -> dict:
    from .library import excluded, is_excluded

    cid = s.consultancy_id
    rules = excluded(db, cid)
    bank = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid)
    if s.kind == "serology":
        rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).order_by(SeroResult.sort_order, SeroResult.id).all()
        feats = features(rows, s.age_days)
        from .phrases import model as phrase_model

        pm = phrase_model(db, cid)  # 지난 소견 구절을 조건과 함께 배운 것
        ev = sero_grade.for_detail(db, s, rows) if rows else {"grades": []}
        grades = {g["antigen"]: g for g in ev.get("grades", [])}
        me = norm(s.farm_label or "")
        cases = [c for c in bank.filter(LabOpinionCase.kind == "serology")
                 if c.submission_id != s.id and not (c.sampled_on and c.sampled_on == s.sampled_on and norm(c.farm_label or "") == me)]
        sc = scales(cases)
        out, draft = [], []
        for ag, f in feats.items():
            neg = ag in sero_grade.EXPECT_NEG
            typ = None if neg else _typical(db, cid, ag, f["band"]) or _typical(db, cid, ag, None)
            prev = None if neg else _prev(db, s, ag)
            stat = stat_sentence(ag, f, grades.get(ag), typ, prev)
            cands = []
            for c in cases:
                g = (c.features or {}).get(ag)
                if not g or not g.get("n"):
                    continue
                for seg in c.segments or []:
                    if ag in seg.get("ags", []) and len(seg.get("text", "")) >= 4 and not is_excluded(rules, "serology", ag, seg["text"]):
                        cands.append({"text": seg["text"], "sim": _sim(f, g, neg, sc.get(ag)), "case_id": c.id, "farm": c.farm_label,
                                      "house": c.house_label, "date": c.sampled_on.isoformat() if c.sampled_on else None,
                                      "file": c.file_name, "mean": g.get("mean"), "sd": g.get("sd"), "label": seg.get("label")})
            past = _dedupe(cands)
            comp = pm.compose(ag, f)
            # 초안: 아주 비슷한 지난 문장 → 조건으로 고른 구절 조합 → 통계 문장
            if past and past[0]["sim"] >= PAST_OK:
                best, src = past[0]["text"], "past"
            elif comp["text"]:
                best, src = comp["text"], "compose"
            else:
                best, src = stat, "stat"
            draft.append((SHORT.get(ag, ag), best))
            fx = {k: v for k, v in f.items() if k != "counts"}
            out.append({"antigen": ag, "label": SHORT.get(ag, ag), "features": fx, "grade": grades.get(ag, {}).get("grade"),
                        "typical": typ, "prev": prev, "stat": stat, "past": past, "expect_neg": neg,
                        "compose": comp if comp["text"] else None, "draft_from": src})
        return {"kind": "serology", "antigens": out, "draft": _compose(draft), "bank": len(cases), "past_ok": PAST_OK,
                "phrases": len(pm.fams)}

    # PCR·기타
    samples = db.query(LabSample).filter(LabSample.submission_id == s.id).order_by(LabSample.sort_order, LabSample.id).all()
    pos, k, n = _positive(samples)
    target = s.title or s.target or (DISEASE_LABELS.get(s.disease or "", "") if s.disease else "") or "검사"
    name = _short_target(target)
    if pos is None:
        stat = ""
    elif pos and k < n:
        stat = f"의뢰하신 가검물 {n}건 중 {k}건에서 {name}{josa(name)} 양성으로 확인되었습니다."
    else:
        stat = f"의뢰하신 가검물에서 {name}{josa(name)} {'양성' if pos else '음성'}으로 확인되었습니다."
    q = bank.filter(LabOpinionCase.kind == s.kind, or_(LabOpinionCase.submission_id.is_(None), LabOpinionCase.submission_id != s.id))
    words = {w for w in re.findall(r"[A-Za-z0-9가-힣]+", (s.title or s.target or "").upper()) if len(w) >= 2 and w not in {"PCR", "QPCR", "RT"}}
    groups: dict[str, dict] = {}
    for c in q:
        same_target = (s.disease and c.disease == s.disease) or (words and words & set(re.findall(r"[A-Za-z0-9가-힣]+", (c.target or "").upper())))
        if not same_target:
            continue
        if pos is not None and c.positive is not None and c.positive != pos:
            continue
        t = norm(c.opinion)
        if is_excluded(rules, s.kind, None, t):
            continue
        g = groups.setdefault(t, {"text": t, "count": 0, "date": None, "farm": c.farm_label, "file": c.file_name, "case_id": c.id})
        g["count"] += 1
        d = c.sampled_on.isoformat() if c.sampled_on else None
        if d and (g["date"] is None or d > g["date"]):
            g.update(date=d, farm=c.farm_label, case_id=c.id)
    past = sorted(groups.values(), key=lambda g: (-g["count"], g["date"] or ""), reverse=False)[:4]
    total = sum(g["count"] for g in groups.values())
    for g in past:
        g["sim"] = round(100 * g["count"] / total) if total else 0
    draft = past[0]["text"] if past else stat
    return {"kind": s.kind, "target": target, "positive": pos, "k": k, "n": n, "stat": stat, "past": past,
            "draft": draft, "bank": total}
