"""한 계군의 누적 검사: 같은 계군의 같은 검사를 채취일 순으로 이어 본다.

- 혈청: 항원별 역가군 분포 추이 + 계사 단면(앞·뒤 × 층). 1층 앞(입구 쪽 가장 낮은 곳)과 맨 위층 뒤(대각선으로 가장 먼 곳)를
  비교하면 질병이 앞에서 뒤로, 또 대각선 끝까지 얼마나 퍼졌는지 보인다 (sero_spread).
- PCR·세균: 같은 검사(집계 질병 또는 검사 이름)끼리 양성 수 / 시료 수.
"""
from __future__ import annotations

import datetime as dt
import re

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..lab_catalog import ANTIGENS
from ..models import Farm, Flock, FlockLocation, LabSample, LabSubmission, SeroResult
from . import flockcode
from .sero_spread import spread


def _subs(db: Session, farm_id: int, staff: bool, extra: list | None = None):
    q = db.query(LabSubmission).filter(LabSubmission.farm_id == farm_id, LabSubmission.status != "requested")
    return q if staff else q.filter(or_(LabSubmission.status == "issued", LabSubmission.id.in_(extra or [])))


def _carried(rep_status: str, rep_with: list | None, sid: int, status: str) -> bool:
    """이전 검사(sid)를 성적서의 누적에 싣는지. 발행한 검사는 늘 싣는다.

    발행 전이라도 입력을 마친 검사는 실어 발행하는 사람이 보고 내보낸다. 그때 실은 것을 history_with에 고정하므로
    이미 나간 발행본에 나중에 입력한 검사가 끼어들지 않는다. 입력 중인 검사는 싣지 않는다."""
    return status == "issued" or (status == "ready" and (rep_status != "issued" or sid in (rep_with or [])))


def freeze(db: Session, s: LabSubmission) -> None:
    """발행 직전에 부른다: 지금 누적에 실려 있는 발행 전 검사를 고정한다."""
    ids: set[int] = set()
    if s.farm_id:
        for code in flockcode.split(s.flock_code):
            h = history(db, s.farm_id, code, True, kind=s.kind, target=s.target, report=s)
            ids |= {p["submission_id"] for x in h["series"] + h["tests"] for p in x["points"]}
    s.history_with = sorted(i for (i,) in db.query(LabSubmission.id).filter(LabSubmission.id.in_(ids - {s.id}), LabSubmission.status == "ready")) or None


def flocks(db: Session, farm_id: int, staff: bool) -> list[dict]:
    """검사한 적 있는 계군. 등록된 계군은 육성·산란 번호를 한 줄로 (지금 번호)."""
    now = {}
    for fid, code in (db.query(FlockLocation.flock_id, FlockLocation.code).join(LabSubmission, LabSubmission.flock_id == FlockLocation.flock_id)
                      .filter(LabSubmission.farm_id == farm_id).order_by(FlockLocation.from_date, FlockLocation.id)):
        now[fid] = code
    out: dict[str, dict] = {}
    for s in _subs(db, farm_id, staff):
        for c in ([now[s.flock_id]] if s.flock_id in now else flockcode.split(s.flock_code)):
            if not c:
                continue
            day = s.sampled_on or s.requested_on
            x = out.setdefault(c, {"code": c, "n": 0, "sero": 0, "last": None})
            x["n"] += 1
            x["sero"] += s.kind == "serology"
            if day and (x["last"] is None or day.isoformat() > x["last"]):
                x["last"] = day.isoformat()
    return sorted(out.values(), key=lambda x: (x["last"] or "", x["code"]), reverse=True)


def _norm(v: str | None) -> str:
    return re.sub(r"\s+", "", v or "").casefold()


def test_key(s: LabSubmission) -> str:
    """같은 검사인지: 분야 + 검사 이름 (괄호 안 bp 등은 뺀다)."""
    t = re.sub(r"\(.*?\)", "", s.target or s.title or "").strip()
    return f"{s.kind}|{_norm(t) or s.disease or ''}"


def _placed_of(code: str) -> dt.date | None:
    m = re.search(r"-(\d{2})(\d{2})(\d{2})(?:-|$)", code)
    try:
        return dt.date(2000 + int(m[1]), int(m[2]), int(m[3])) if m else None
    except ValueError:
        return None


def history(db: Session, farm_id: int, code: str, staff: bool, kind: str | None = None, target: str | None = None, en: bool = False,
            report: LabSubmission | None = None) -> dict:
    """report: 성적서에 넣어 내보낼 누적. 그 성적서의 채취일까지, _carried에 맞는 검사만 넣는다."""
    # 농장은 farm_id로 정해지므로 앞 약칭은 실제 것으로 바꿔 찾는다 (이름을 가린 시연 계정은 가린 약칭을 보낸다)
    farm = db.get(Farm, farm_id)
    want = {f"{farm.code}-{c.split('-', 1)[1]}" if "-" in c else c for c in flockcode.split(code)}
    # 등록된 계군이면 그 계군이 써 온 모든 번호 (육성 → 산란)
    fids = {i for (i,) in db.query(FlockLocation.flock_id).filter(FlockLocation.code.in_(want))}
    chain: list[str] = []
    for fid in fids:
        chain += [c for c in flockcode.codes_of(db, fid) if c not in chain]
    codes = want | set(chain)
    placed = min((p for p in map(_placed_of, codes) if p), default=None)
    rows, wrong_date, held, waiting = [], 0, 0, 0
    until = (report.sampled_on or report.requested_on) if report else None
    for s in _subs(db, farm_id, staff, report.history_with if report else None):
        mine = set(flockcode.split(s.flock_code)) & codes
        if not mine and s.flock_id not in fids:
            continue
        if report and s.id != report.id:
            day = s.sampled_on or s.requested_on
            if until and (day is None or day > until):
                continue
            if not _carried(report.status, report.history_with, s.id, s.status):
                held += 1
                continue
        if placed and s.sampled_on and s.sampled_on < placed - dt.timedelta(days=1):
            wrong_date += 1  # 입추 전 날짜: 채취일을 잘못 적은 성적서 (추이에 넣으면 흐름이 틀어진다)
            continue
        waiting += bool(report) and s.id != report.id and s.status != "issued"
        rows.append((s, mine))
    rows.sort(key=lambda x: ((x[0].sampled_on or x[0].requested_on or dt.date.min), x[0].id))

    ids = [s.id for s, _ in rows]
    sero: dict[int, list[SeroResult]] = {}
    samples: dict[int, list[LabSample]] = {}
    if ids:
        for r in db.query(SeroResult).filter(SeroResult.submission_id.in_(ids)).order_by(SeroResult.sort_order, SeroResult.id):
            sero.setdefault(r.submission_id, []).append(r)
        for x in db.query(LabSample).filter(LabSample.submission_id.in_(ids), LabSample.control.is_(False)):
            samples.setdefault(x.submission_id, []).append(x)

    def only_mine(s: LabSubmission, mine: set[str], items: list, label) -> list:
        """계사가 여럿인 성적서면 이 계군 계사의 줄만 (줄에 계사 이름이 있을 때)."""
        all_codes = flockcode.split(s.flock_code)
        if len(all_codes) < 2 or not mine or mine >= set(all_codes):
            return items
        tags = {c.rsplit("-", 1)[-1] for c in mine}
        named = [x for x in items if re.search(r"동|사", label(x) or "")]
        hit = [x for x in named if flockcode.house_part(label(x)) in tags]
        return hit or items

    series: dict[str, list[dict]] = {}
    seen: set[tuple] = set()
    tests: dict[str, dict] = {}
    for s, mine in rows:
        day = s.sampled_on or s.requested_on
        got = only_mine(s, mine, sero.get(s.id, []), lambda r: r.group_label)
        for r in got:
            k = (r.antigen, day, r.layer, r.position, r.group_label if not (r.layer or r.position) else None, tuple(r.counts or []))
            if k in seen:  # 같은 결과가 ELISA 성적서와 종합 분포표에 두 번 있는 경우
                continue
            seen.add(k)
            series.setdefault(r.antigen, []).append(
                {"submission_id": s.id, "sampled_on": day.isoformat() if day else None, "age_days": s.age_days, "group_label": r.group_label,
                 "layer": r.layer, "position": r.position, "mean": r.mean, "n": r.n, "counts": r.counts or []})
        if got:
            continue
        xs = only_mine(s, mine, samples.get(s.id, []), lambda x: x.house or x.sample)
        t = tests.setdefault(test_key(s), {"key": test_key(s), "kind": s.kind, "target": re.sub(r"\s*\(.*?\)\s*$", "", s.target or s.title or "").strip(),
                                           "points": []})
        cts = [float(m[0]) for x in xs if x.result == "positive" and (m := re.match(r"\d+(?:\.\d+)?", x.value or ""))]
        t["points"].append({"submission_id": s.id, "report_no": s.report_no, "sampled_on": day.isoformat() if day else None, "age_days": s.age_days,
                            "n": len(xs), "positive": sum(x.result == "positive" for x in xs), "suspect": sum(x.result == "suspect" for x in xs),
                            "ct": min(cts) if cts and s.form == "qpcr" else None})
    order = list(ANTIGENS)
    sout = [{"antigen": a, "points": series[a]} for a in sorted(series, key=lambda a: order.index(a) if a in order else 99)]
    tout = sorted(tests.values(), key=lambda t: (-len(t["points"]), t["kind"], t["target"]))
    if kind and kind != "serology":  # 성적서에서 볼 때는 같은 검사만
        probe = LabSubmission(kind=kind, target=target)
        tout = [t for t in tout if t["key"] == test_key(probe)]
    return {"codes": chain or sorted(want), "placed_on": placed.isoformat() if placed else None, "n": len(rows), "wrong_date": wrong_date, "held": held, "waiting": waiting,
            "series": sout, "spread": spread(sout, en, every=True), "tests": tout}


def counts(db: Session, farm_ids) -> dict[int, dict]:
    """성적서마다 그 채취일까지 같은 계군의 같은 검사를 몇 번 했는지 {id: {"n", "latest"}}. 성적서에 실리는 누적과 같은 기준.

    혈청은 항원이 겹치는 것끼리(가장 많이 쌓인 항원의 채혈 횟수), 그 밖은 같은 검사 이름끼리. latest: 그 계군·검사에서 가장 최근."""
    ids = [i for i in set(farm_ids) if i]
    if not ids:
        return {}
    S = LabSubmission
    fid_of = {c: f for f, c in db.query(FlockLocation.flock_id, FlockLocation.code).join(Flock, Flock.id == FlockLocation.flock_id)
              .filter(Flock.farm_id.in_(ids), FlockLocation.code.isnot(None))}
    antigens: dict[int, set[str]] = {}
    for sid, a in db.query(SeroResult.submission_id, SeroResult.antigen).join(S, S.id == SeroResult.submission_id).filter(S.farm_id.in_(ids)).distinct():
        antigens.setdefault(sid, set()).add(a)
    # (농장, 계군, 검사) → [(날짜, 성적서, 상태, 발행할 때 함께 실은 것)]
    lines: dict[tuple, list[tuple]] = {}
    for s in db.query(S).filter(S.farm_id.in_(ids), S.status != "requested"):
        day = s.sampled_on or s.requested_on
        if day is None:
            continue
        tests = antigens.get(s.id) or {test_key(s)}
        for c in ([None] if s.flock_id and not s.flock_code else flockcode.split(s.flock_code)):
            fid = s.flock_id or fid_of.get(c)
            placed = _placed_of(c or "")
            if placed and day < placed - dt.timedelta(days=1):
                continue
            who = ("f", fid) if fid else ("c", c)
            for t in tests:
                lines.setdefault((s.farm_id, who, t), []).append((day, s.id, s.status, s.history_with))
    out: dict[int, dict] = {}
    last: dict[tuple, tuple] = {}
    for (farm, who, t), xs in lines.items():
        for day, sid, st, held_with in xs:
            n = len({d for d, i, other, _ in xs if d <= day and (i == sid or _carried(st, held_with, i, other))})
            x = out.setdefault(sid, {"n": 0, "latest": False})
            x["n"] = max(x["n"], n)
        if len({d for d, *_ in xs}) > 1:
            # 최신은 계군 하나에 한 장: 혈청은 항원이 달라도 한 묶음으로
            k = (farm, who, "sero" if "|" not in t else t)
            top = max((d, i) for d, i, *_ in xs)
            last[k] = max(last.get(k, top), top)
    for _, sid in last.values():
        out[sid]["latest"] = True
    return out
