"""혈청 패턴: 농장과 상관없이 항원별 항체가가 일령에 따라 어떻게 움직이는지 본다 (컨설팅사 직원용).

검사 하나(성적서 × 항원)마다 층·앞뒤 줄을 합친 역가군 분포와 평균·표준편차·변이계수(CV)·음성 비율,
앞·뒤 평균, 층별 평균을 돌려준다. 일령 구간 묶기·기준선(중앙값·사분위)·눈여겨볼 검사 고르기는 화면에서 한다.
"""
from __future__ import annotations

import datetime as dt
import math

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..db import get_db
from .. import sero_grade
from ..lab_catalog import ANTIGENS, mean_of
from ..models import Farm, House, LabClient, LabSubmission, SeroBaseline, SeroResult, User
from ..security import STAFF_ROLES, current_cid, current_user

router = APIRouter(prefix="/api/lab/sero", tags=["lab-sero"])


def _pool(rows) -> list[int]:
    total: list[int] = []
    for r in rows:
        for i, c in enumerate(r.counts or []):
            while len(total) <= i:
                total.append(0)
            total[i] += c or 0
    return total


def _stats(counts: list[int]) -> dict:
    n = sum(counts)
    if not n:
        return {"n": 0, "mean": None, "sd": None, "cv": None, "neg": None}
    m = sum(i * c for i, c in enumerate(counts)) / n
    var = sum(c * (i - m) ** 2 for i, c in enumerate(counts)) / n
    sd = math.sqrt(var)
    return {"n": n, "mean": mean_of(counts), "sd": round(sd, 2), "cv": round(sd / m * 100) if m > 0 else None,
            "neg": round(counts[0] / n, 3) if counts else None}


def _grade_of(s: LabSubmission, ag: str, counts: list[int], base: dict) -> dict:
    """발행본은 발행 때 고정한 등급, 아니면 지금 기준 (성적서 화면과 같게)."""
    if s.status == "issued" and s.sero_snapshot:
        for g in s.sero_snapshot.get("grades") or []:
            if g.get("antigen") == ag:
                return {**g, "frozen": True}
    return sero_grade.grade(ag, counts, sero_grade.pick(base, "test", ag, s.age_days))


@router.get("/baselines")
def baselines(antigen: str = Query(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """항원 하나의 비교 기준: 지금 기준(일령대·단위별)과 지난 기준 이력."""
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "컨설팅사 계정만 볼 수 있습니다")
    cid = current_cid()
    sero_grade.ensure(db, cid)
    db.commit()
    rows = db.query(SeroBaseline).filter(SeroBaseline.consultancy_id == cid, SeroBaseline.antigen == antigen).order_by(
        SeroBaseline.computed_at, SeroBaseline.id).all()

    def d(b: SeroBaseline) -> dict:
        return {"level": b.level, "band": b.band, "n": b.n, "lo": b.lo, "hi": b.hi, "current": b.current,
                "from": b.period_from.isoformat() if b.period_from else None, "to": b.period_to.isoformat() if b.period_to else None,
                "computed_at": b.computed_at.isoformat(timespec="minutes") if b.computed_at else None}

    order = {b: i for i, b in enumerate(sero_grade.BAND_ORDER)}
    cur = sorted((d(b) for b in rows if b.current), key=lambda x: (x["level"] != "test", order.get(x["band"], 9)))
    return {"antigen": antigen, "current": cur, "history": [d(b) for b in rows], "rules": sero_grade.RULES,
            "expect_neg": antigen in sero_grade.EXPECT_NEG}


@router.get("/patterns")
def patterns(
    antigen: str | None = Query(None),
    since: str | None = Query(None, description="YYYY-MM-DD"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if user.role not in STAFF_ROLES:
        raise HTTPException(403, "컨설팅사 계정만 볼 수 있습니다")
    cid = current_cid()
    q = db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.kind == "serology")
    if since:
        try:
            q = q.filter(LabSubmission.sampled_on >= dt.date.fromisoformat(since))
        except ValueError as e:
            raise HTTPException(400, "since는 YYYY-MM-DD") from e
    subs = {s.id: s for s in q}
    if not subs:
        return {"antigens": [], "tests": [], "rules": sero_grade.RULES}
    farms = {f.id: f for f in db.query(Farm).filter(Farm.id.in_({s.farm_id for s in subs.values() if s.farm_id}))}
    clients = {c.id: c.name for c in db.query(LabClient).filter(LabClient.id.in_({s.client_id for s in subs.values() if s.client_id}))}
    houses = {h.id: h.name for h in db.query(House).filter(House.id.in_({s.house_id for s in subs.values() if s.house_id}))}
    rq = db.query(SeroResult).filter(SeroResult.submission_id.in_(subs))
    if antigen:
        rq = rq.filter(SeroResult.antigen == antigen)
    grouped: dict[tuple[int, str], list[SeroResult]] = {}
    for r in rq.order_by(SeroResult.sort_order, SeroResult.id):
        grouped.setdefault((r.submission_id, r.antigen), []).append(r)
    base = sero_grade.ensure(db, cid)
    tests = []
    count: dict[str, int] = {}
    for (sid, ag), rows in grouped.items():
        s = subs[sid]
        counts = _pool(rows)
        st = _stats(counts)
        if not st["n"]:
            continue
        count[ag] = count.get(ag, 0) + 1
        fb = {}
        for pos in ("front", "back"):
            pr = [r for r in rows if r.position == pos]
            if pr:
                ps = _stats(_pool(pr))
                fb[pos] = {"mean": ps["mean"], "n": ps["n"]}
        layers = []
        for lb in dict.fromkeys(r.layer for r in rows if r.layer):
            ls = _stats(_pool([r for r in rows if r.layer == lb]))
            layers.append({"layer": lb, "mean": ls["mean"], "n": ls["n"]})
        f = farms.get(s.farm_id) if s.farm_id else None
        origin = "client" if s.client_id else ("test_only" if f is not None and f.contract_type == "test_only" else "managed")
        label = s.farm_label or (f.name if f else clients.get(s.client_id, ""))
        # 농장으로 거를 때 쓰는 열쇠: 성적서마다 표기가 달라도 같은 농장이면 하나로 묶는다
        who = f"f{f.id}" if f else f"c{s.client_id}" if s.client_id else "n" + "".join(label.split())
        tests.append({
            "who": who, "who_name": (f.name if f else clients.get(s.client_id)) or label, "flock": s.flock_code,
            "sid": sid, "antigen": ag, "farm": label,
            "house": s.house_label or houses.get(s.house_id), "origin": origin,
            "sampled_on": s.sampled_on.isoformat() if s.sampled_on else None, "age_days": s.age_days, "status": s.status,
            "counts": counts, **st, "grade": _grade_of(s, ag, counts, base), "front": fb.get("front"), "back": fb.get("back"), "layers": layers,
        })
    order = list(ANTIGENS)
    ants = [{"code": a, "tests": count[a]} for a in sorted(count, key=lambda a: (-count[a], order.index(a) if a in order else 99))]
    tests.sort(key=lambda t: (t["sampled_on"] or "", t["sid"]))
    db.commit()
    return {"antigens": ants, "tests": tests, "rules": sero_grade.RULES}
