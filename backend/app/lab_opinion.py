"""자동 소견 가이드: 지난 소견 사례와 검사 통계로 소견 문장을 제안한다.

1) 소견 사례 모으기 (LabOpinionCase)
   - 이 시스템의 성적서: 발행할 때 자동으로 넣는다 (rebuild 때 소견 있는 성적서를 모두 다시 확인).
   - 예전 엑셀: `python -m app.lab_opinion --consultancy 반석 <폴더…>` 로 소견만 모은다 (성적서는 만들지 않는다).
   - 소견은 "* ND, LPAI : 항체역가 …" 처럼 항원별로 적혀 있어 항원별 문장(segment)으로 나눈다.
     이어지는 줄(들여쓰기·괄호)은 앞 문장에 붙인다. 항원 없이 쓴 줄은 전체 의견(ags=[])으로 둔다.
   - 그때의 항원별 특징(평균·흩어짐·낮은 개체 비율·0군 비율·두 무리·앞뒤 차이·양성 비율·일령대)을 같이 둔다.

2) 가이드 (guide)
   - 혈청: 항원마다 (가) 통계 문장 — 같은 일령대 평균 범위, 분포 등급, 낮은 개체, 앞뒤 차이, 지난 검사와 비교
            (나) 비슷한 과거 사례 문장 — 특징이 가까운 순 (비슷함 %), 거의 같은 문장은 하나로
     초안: 항원마다 비슷함이 높으면(≥ PAST_OK) 과거 문장, 아니면 통계 문장. 같은 문장인 항원은 "ND, LPAI :" 로 묶는다.
   - PCR: 같은 질병·같은 판정(양성/음성)의 지난 소견을 자주 쓴 순으로, 통계 문장은 양성 시료 수.
"""
from __future__ import annotations

import argparse
import datetime as dt
import difflib
import hashlib
import math
import os
import re
import statistics
import sys

from sqlalchemy import or_
from sqlalchemy.orm import Session

from . import sero_grade
from .lab_catalog import ANTIGENS, DISEASE_LABELS
from .models import Consultancy, LabOpinionCase, LabSample, LabSubmission, SeroResult

PAST_OK = 60  # 초안에 과거 문장을 쓰는 비슷함 하한 (%)

SHORT = {
    "nd_hi": "ND", "lpai_hi": "LPAI", "eds_hi": "EDS", "sg_agg": "SG/SP", "ib_elisa": "IB", "mg_elisa": "MG",
    "ms_elisa": "MS", "apv_elisa": "APV", "ciav_elisa": "CIAV", "ibd_elisa": "IBD-XR", "ae_elisa": "AE",
    "reo_elisa": "REO", "fadv_elisa": "FAdV", "nd_elisa": "ND", "ai_elisa": "AI", "ilt_elisa": "ILT",
    "alv_elisa": "ALV", "rev_elisa": "REV", "se_elisa": "SE",
}
# 소견에 적힌 항원 이름 → 코드
TOKENS = {
    "ND": ["nd_hi"], "NDV": ["nd_hi"], "LPAI": ["lpai_hi"], "AI": ["lpai_hi"], "AIV": ["lpai_hi"], "H9": ["lpai_hi"],
    "H9N2": ["lpai_hi"], "SG": ["sg_agg"], "SP": ["sg_agg"], "SGSP": ["sg_agg"], "가금티푸스": ["sg_agg"],
    "IB": ["ib_elisa"], "IBV": ["ib_elisa"], "IBD": ["ibd_elisa"], "IBDXR": ["ibd_elisa"], "MG": ["mg_elisa"],
    "MS": ["ms_elisa"], "APV": ["apv_elisa"], "AMPV": ["apv_elisa"], "CIAV": ["ciav_elisa"], "CAV": ["ciav_elisa"],
    "AE": ["ae_elisa"], "REO": ["reo_elisa"], "FADV": ["fadv_elisa"], "EDS": ["eds_hi"], "ALV": ["alv_elisa"],
    "REV": ["rev_elisa"], "SE": ["se_elisa"], "ILT": ["ilt_elisa"],
}
_LINE = re.compile(r"^\s*[*•·\-]?\s*([A-Za-z0-9가-힣/,·\s\-]{1,30}?)\s*[:：]\s*(.*)$")


def norm(text: str) -> str:
    return " ".join((text or "").replace("　", " ").split())


def _ags(label: str) -> list[str]:
    out: list[str] = []
    for tok in re.split(r"[,/·&\s]+|및", label):
        t = re.sub(r"[^A-Za-z0-9가-힣]", "", tok).upper()
        if not t:
            continue
        if t not in TOKENS:
            return []  # 항원 이름이 아닌 말이 섞이면 항원 줄이 아니다 ("결과 : …" 같은 줄)
        for a in TOKENS[t]:
            if a not in out:
                out.append(a)
    return out


def segments(opinion: str) -> list[dict]:
    """소견 → [{ags, label, text}]."""
    segs: list[dict] = []
    for raw in (opinion or "").replace("\r", "").split("\n"):
        if not raw.strip():
            continue
        m = _LINE.match(raw)
        ags = _ags(m.group(1)) if m else []
        if m and ags:
            segs.append({"ags": ags, "label": norm(m.group(1)), "text": norm(m.group(2))})
            continue
        line = norm(raw.lstrip("*•·- "))
        cont = segs and (raw[:1].isspace() or line.startswith(("(", "→", "-", "※")) or segs[-1]["text"].endswith((",", "며", "고", "나", "는")))
        if cont:
            segs[-1]["text"] = norm(segs[-1]["text"] + " " + line)
        else:
            segs.append({"ags": [], "label": "", "text": line})
    return [s for s in segs if s["text"]]


# ---------- 특징 ----------

def _pool(rows) -> list[int]:
    out: list[int] = []
    for r in rows:
        for i, c in enumerate((r.get("counts") if isinstance(r, dict) else r.counts) or []):
            while len(out) <= i:
                out.append(0)
            out[i] += int(c or 0)
    return out


def _mean(c: list[int]) -> float | None:
    n = sum(c)
    return sum(i * v for i, v in enumerate(c)) / n if n else None


def features(rows, age_days: int | None) -> dict[str, dict]:
    """혈청 줄들(항원·counts·position) → 항원별 특징."""
    by: dict[str, list] = {}
    for r in rows:
        ag = r.get("antigen") if isinstance(r, dict) else r.antigen
        if ag:
            by.setdefault(ag, []).append(r)
    out: dict[str, dict] = {}
    for ag, rs in by.items():
        c = _pool(rs)
        n = sum(c)
        if not n:
            continue
        m = _mean(c)
        sd = sero_grade.spread(c) or 0.0
        pos = lambda r: (r.get("position") if isinstance(r, dict) else r.position)  # noqa: E731
        fr = _mean(_pool([r for r in rs if pos(r) == "front"]))
        bk = _mean(_pool([r for r in rs if pos(r) == "back"]))
        low_cut = max(0, math.floor(m) - 3)
        low = sum(v for i, v in enumerate(c) if i <= low_cut) if m >= 4 else 0
        sp = sero_grade.split(c)
        out[ag] = {"n": n, "mean": round(m, 2), "sd": round(sd, 2), "low": round(low / n, 3), "low_k": low,
                   "zero": round((c[0] if c else 0) / n, 3), "pos": n - (c[0] if c else 0),
                   "split": sp, "gap": round(bk - fr, 2) if fr is not None and bk is not None else None,
                   "band": sero_grade.band_of(age_days), "counts": c}
    return out


def _key(opinion: str, farm: str | None, day) -> str:
    return hashlib.sha1(f"{norm(opinion)}|{norm(farm or '')}|{day}".encode()).hexdigest()[:40]


def _positive(samples) -> tuple[bool | None, int, int]:
    xs = [s for s in samples if not (s.get("control") if isinstance(s, dict) else s.control)]
    res = [(s.get("result") if isinstance(s, dict) else s.result) for s in xs]
    res = [r for r in res if r in ("positive", "negative")]
    if not res:
        return None, 0, 0
    k = sum(1 for r in res if r == "positive")
    return k > 0, k, len(res)


# ---------- 사례 넣기 ----------

def add_case(db: Session, cid: int | None, *, kind: str, opinion: str, source: str, submission_id: int | None = None,
             file_name=None, sheet=None, farm_label=None, house_label=None, sampled_on=None, age_days=None,
             target=None, disease=None, positive=None, sero_rows=None) -> LabOpinionCase | None:
    op = (opinion or "").strip()
    if len(norm(op)) < 4:
        return None
    key = _key(op, farm_label, sampled_on)
    if db.query(LabOpinionCase.id).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.key == key).first():
        return None
    c = LabOpinionCase(consultancy_id=cid, kind=kind, source=source, submission_id=submission_id, key=key,
                       file_name=(os.path.basename(file_name) if file_name else None), sheet=sheet,
                       farm_label=farm_label, house_label=house_label, sampled_on=sampled_on, age_days=age_days,
                       target=(target or None) and str(target)[:120], disease=disease, positive=positive,
                       opinion=op, segments=segments(op) if kind == "serology" else [{"ags": [], "label": "", "text": norm(op)}],
                       features=features(sero_rows or [], age_days) if kind == "serology" else {})
    db.add(c)
    return c


def add_report(db: Session, s: LabSubmission) -> LabOpinionCase | None:
    """성적서 하나의 소견을 사례로 (발행할 때). 같은 성적서의 예전 사례는 바꾼다."""
    db.query(LabOpinionCase).filter(LabOpinionCase.submission_id == s.id).delete()
    if not (s.opinion or "").strip():
        return None
    rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).all() if s.kind == "serology" else []
    pos = _positive(db.query(LabSample).filter(LabSample.submission_id == s.id).all())[0] if s.kind != "serology" else None
    return add_case(db, s.consultancy_id, kind=s.kind, opinion=s.opinion, source="report", submission_id=s.id,
                    file_name=s.file_name, sheet=s.sheet, farm_label=s.farm_label, house_label=s.house_label,
                    sampled_on=s.sampled_on or s.requested_on, age_days=s.age_days, target=s.title or s.target,
                    disease=s.disease, positive=pos, sero_rows=rows)


def _day(v):
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def add_items(db: Session, cid: int | None, items: list[dict], kind: str) -> int:
    n = 0
    for it in items:
        if not (it.get("opinion") or "").strip():
            continue
        if kind == "serology":
            c = add_case(db, cid, kind="serology", opinion=it["opinion"], source="file", file_name=it.get("_file"),
                         sheet=it.get("sheet"), farm_label=it.get("farm"), house_label=it.get("house"),
                         sampled_on=_day(it.get("sampled_on")), age_days=it.get("age_days"), sero_rows=it.get("sero") or [])
        else:
            pos = _positive(it.get("samples") or [])[0]
            c = add_case(db, cid, kind=it.get("kind") or "pcr", opinion=it["opinion"], source="file", file_name=it.get("_file"),
                         sheet=it.get("sheet"), farm_label=it.get("farm"), house_label=it.get("house"),
                         sampled_on=_day(it.get("sampled_on") or it.get("requested_on") or it.get("issued_on")),
                         age_days=it.get("age_days"), target=it.get("title") or it.get("target"), disease=it.get("disease"), positive=pos)
        if c is not None:
            db.flush()
            n += 1
    return n


# ---------- 가이드 ----------

def _sim(f: dict, g: dict, expect_neg: bool) -> float:
    if expect_neg:
        d = 3 * abs((f["pos"] / f["n"]) - (g["pos"] / g["n"])) + (3 if (f["pos"] > 0) != (g["pos"] > 0) else 0)
    else:
        d = (abs(f["mean"] - g["mean"]) / 1.5 + abs(f["sd"] - g["sd"]) / 0.8 + 3 * abs(f["low"] - g["low"])
             + 3 * abs(f["zero"] - g["zero"]) + (2 if bool(f["split"]) != bool(g["split"]) else 0)
             + (0.5 if f.get("band") != g.get("band") else 0))
    return round(100 * math.exp(-d / 2))


def _dedupe(cands: list[dict], limit: int = 3) -> list[dict]:
    out: list[dict] = []
    for c in sorted(cands, key=lambda x: (-x["sim"], x.get("date") or "")):
        same = next((o for o in out if difflib.SequenceMatcher(None, o["text"], c["text"]).ratio() >= 0.8), None)
        if same:
            same["support"] = same.get("support", 1) + 1
            continue
        out.append({**c, "support": 1})
        if len(out) >= limit:
            break
    return out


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


def _compose(lines: list[tuple[str, str]]) -> str:
    """[(항원 이름, 문장)] → '* ND, LPAI : 문장' 줄들 (같은 문장은 묶는다)."""
    groups: list[list] = []
    for label, text in lines:
        g = next((g for g in groups if g[1] == text), None)
        if g:
            g[0].append(label)
        else:
            groups.append([[label], text])
    return "\n".join(f"* {', '.join(ls)} : {t}" for ls, t in groups)


def _short_target(t: str) -> str:
    """'RA(338 bp)', 'AIV qPCR', 'SG/SP PCR' → 'RA', 'AIV', 'SG/SP'."""
    t = re.sub(r"\(.*?\)", " ", t or "")
    t = re.sub(r"\b(q?PCR|RT-?PCR|real[- ]?time|검사|결과서?)\b", " ", t, flags=re.I)
    return norm(t) or "검사 대상"


def josa(word: str, with_final: str = "이", without: str = "가") -> str:
    """받침 있으면 '이', 없으면 '가' (영문 약어는 읽는 소리로: L·M·N·R과 0·1·3·6·7·8은 받침)."""
    w = re.sub(r"[^0-9A-Za-z가-힣]", "", word or "")
    if not w:
        return without
    ch = w[-1]
    if "가" <= ch <= "힣":
        return with_final if (ord(ch) - 0xAC00) % 28 else without
    if ch.upper() in "LMNR" or ch in "013678":
        return with_final
    return without


def guide(db: Session, s: LabSubmission) -> dict:
    cid = s.consultancy_id
    bank = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid)
    if s.kind == "serology":
        rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).order_by(SeroResult.sort_order, SeroResult.id).all()
        feats = features(rows, s.age_days)
        ev = sero_grade.for_detail(db, s, rows) if rows else {"grades": []}
        grades = {g["antigen"]: g for g in ev.get("grades", [])}
        me = norm(s.farm_label or "")
        cases = [c for c in bank.filter(LabOpinionCase.kind == "serology")
                 if c.submission_id != s.id and not (c.sampled_on and c.sampled_on == s.sampled_on and norm(c.farm_label or "") == me)]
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
                    if ag in seg.get("ags", []) and len(seg.get("text", "")) >= 4:
                        cands.append({"text": seg["text"], "sim": _sim(f, g, neg), "case_id": c.id, "farm": c.farm_label,
                                      "house": c.house_label, "date": c.sampled_on.isoformat() if c.sampled_on else None,
                                      "file": c.file_name, "mean": g.get("mean"), "sd": g.get("sd"), "label": seg.get("label")})
            past = _dedupe(cands)
            best = past[0]["text"] if past and past[0]["sim"] >= PAST_OK else stat
            draft.append((SHORT.get(ag, ag), best))
            fx = {k: v for k, v in f.items() if k != "counts"}
            out.append({"antigen": ag, "label": SHORT.get(ag, ag), "features": fx, "grade": grades.get(ag, {}).get("grade"),
                        "typical": typ, "prev": prev, "stat": stat, "past": past, "expect_neg": neg})
        return {"kind": "serology", "antigens": out, "draft": _compose(draft), "bank": len(cases), "past_ok": PAST_OK}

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


# ---------- 명령 ----------

def main(argv: list[str] | None = None) -> int:
    from .db import SessionLocal
    from .lab_bulk import _files
    from .lab_importers import serology as sero_parser
    from .lab_importers.report import parse as report_parse
    from .security import consultancy_scope

    ap = argparse.ArgumentParser(description="자동 소견 가이드용 소견 사례 모으기 (성적서는 만들지 않음)")
    ap.add_argument("paths", nargs="*", help="예전 성적서 엑셀 폴더·파일 (혈청 결과지는 모든 해의 시트)")
    ap.add_argument("--consultancy", required=True)
    a = ap.parse_args(argv)
    db = SessionLocal()
    try:
        cons = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
        if len(cons) != 1:
            print(f"컨설팅사를 하나로 찾지 못했습니다: {a.consultancy}")
            return 2
        cid = cons[0].id
        with consultancy_scope(cid):
            n_rep = 0
            for s in db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.opinion.isnot(None)):
                if (s.opinion or "").strip() and not db.query(LabOpinionCase.id).filter(LabOpinionCase.submission_id == s.id).first():
                    if add_report(db, s) is not None:
                        db.flush()
                        n_rep += 1
            print(f"▶ 이 시스템의 성적서 소견 {n_rep}건 추가")
            files = _files(a.paths) if a.paths else []
            n_file = 0
            for f in files:
                base = os.path.basename(f)
                is_sero = "혈청" in f or "ELISA" in f.upper()
                items: list[dict] = []
                try:
                    if is_sero:
                        items = sero_parser.parse(f)
                        kind = "serology"
                    if not items:
                        items, kind = report_parse(f), "pcr"
                except Exception as e:  # noqa: BLE001
                    print(f"  ✕ 읽지 못함: {base} ({e})")
                    continue
                for it in items:
                    it["_file"] = f
                k = add_items(db, cid, items, kind)
                if k:
                    print(f"  · {base}: 소견 {k}건")
                n_file += k
                db.commit()
            total = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid).count()
            by = {}
            for kind, in db.query(LabOpinionCase.kind).filter(LabOpinionCase.consultancy_id == cid):
                by[kind] = by.get(kind, 0) + 1
            db.commit()
            print(f"▶ 엑셀에서 소견 {n_file}건 추가 · 모두 {total}건 ({', '.join(f'{k} {v}' for k, v in sorted(by.items()))})")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
