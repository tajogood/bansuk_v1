"""자체 데이터 기준: 컨설팅사가 관리하는 계군들의 기록에서 주령별 기준 곡선을 계산한다.

  값   = 같은 주령 계군들의 중앙값
  범위 = 하위 25% ~ 상위 25% (사분위)
  표본 = 그 주령 기록이 있는 계군 수 (MIN_FLOCKS 미만인 주령은 기준을 만들지 않는다)

품종 칸이 같은 계군이 MIN_FLOCKS 개 이상이면 품종별 기준도 따로 만든다.
값이 될 수 없는 기록(산란율 100% 초과 등)은 계산에서 뺀다. 매일 다시 계산한다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from statistics import median, quantiles

from sqlalchemy.orm import Session

from ..models import Consultancy, DailyRecord, Farm, Flock, ReferencePoint, ReferenceSet
from ..security import cid_eq, consultancy_scope
from .references import norm

MIN_FLOCKS = 3  # 주령 하나에 이만큼의 계군이 있어야 기준으로 쓴다 (통계 최소 표본)
METRICS = ("lay", "egg_weight", "feed_g", "mort_cum", "hh_eggs_cum", "mort_week")


def _flock_weeks(db: Session, flock: Flock) -> dict[int, dict[str, float]]:
    """계군의 주령별 성적 (계군 성적표와 같은 계산)."""
    from .flockcard import flock_card

    out: dict[int, dict[str, float]] = {}
    for w in flock_card(db, flock, compare=False)["weeks"]:
        row: dict[str, float] = {}
        if w.get("lay") is not None and 0 < w["lay"] <= 100:  # 100% 초과는 수수·산란수 집계 오류라 뺀다
            row["lay"] = w["lay"]
        if w.get("egg_weight"):
            row["egg_weight"] = w["egg_weight"]
        if w.get("feed_g"):
            row["feed_g"] = w["feed_g"]
        if w.get("mort_cum_pct") is not None:
            row["mort_cum"] = w["mort_cum_pct"]
        if w.get("hh_eggs") is not None:
            row["hh_eggs_cum"] = w["hh_eggs"]
        if w.get("birds") and w.get("days"):
            row["mort_week"] = (w.get("mort_week") or 0) / w["birds"] * 100 * 7 / w["days"]
        if row:
            out[w["week"]] = row
    return out


def _quartiles(xs: list[float]) -> tuple[float, float, float]:
    q = quantiles(xs, n=4, method="inclusive")
    return q[0], median(xs), q[2]


def _save(db: Session, cid: int | None, breed: str | None, per_flock: list[dict[int, dict[str, float]]], span: str) -> ReferenceSet | None:
    by: dict[tuple[str, int], list[float]] = defaultdict(list)
    for weeks in per_flock:
        for w, row in weeks.items():
            for m, v in row.items():
                by[(m, w)].append(v)
    points = [(m, w, xs) for (m, w), xs in by.items() if len(xs) >= MIN_FLOCKS]
    s = (db.query(ReferenceSet).filter(ReferenceSet.kind == "data", cid_eq(ReferenceSet.consultancy_id, cid),
                                       (ReferenceSet.breed == breed) if breed else ReferenceSet.breed.is_(None)).one_or_none())
    if not points:
        if s:
            s.active = False
        return None
    if not s:
        s = ReferenceSet(kind="data", consultancy_id=cid, breed=breed, breed_aliases=[breed] if breed else None)
        db.add(s)
    s.name = f"자체 데이터 · {breed}" if breed else "자체 데이터 · 전체 계군"
    s.method = f"우리 계군 기록, 주령별 중앙값 (범위: 하위~상위 25%, 주령마다 계군 {MIN_FLOCKS}개 이상) · {span}"
    s.sample_flocks = len(per_flock)
    s.active = True
    s.computed_at = dt.datetime.utcnow()
    db.flush()
    db.query(ReferencePoint).filter(ReferencePoint.set_id == s.id).delete()
    for m, w, xs in points:
        lo, mid, hi = _quartiles(xs)
        # 주령 w 는 w주 0일~6일: 가운데(w+0.5)에 둔다 (조회도 같은 방식)
        db.add(ReferencePoint(set_id=s.id, metric=m, week=w + 0.5, value=round(mid, 3), low=round(lo, 3), high=round(hi, 3), n=len(xs)))
    return s


def compute(db: Session, cid: int | None) -> list[str]:
    """컨설팅사 하나의 자체 데이터 기준을 다시 만든다."""
    with consultancy_scope(cid):
        farm_ids = [i for (i,) in db.query(Farm.id).filter(cid_eq(Farm.consultancy_id, cid))]
        flocks = db.query(Flock).filter(Flock.farm_id.in_(farm_ids or [0])).all()
        weeks: dict[int, dict] = {}
        for f in flocks:
            w = _flock_weeks(db, f)
            if w:
                weeks[f.id] = w
        span_q = db.query(DailyRecord.date).filter(DailyRecord.farm_id.in_(farm_ids or [0]))
        first = span_q.order_by(DailyRecord.date).first()
        last = span_q.order_by(DailyRecord.date.desc()).first()
        span = f"{first[0]:%Y-%m}~{last[0]:%Y-%m}" if first and last else ""
        made = []
        s = _save(db, cid, None, list(weeks.values()), span)
        if s:
            made.append(s.name)
        groups: dict[str, list[Flock]] = defaultdict(list)
        for f in flocks:
            if f.id in weeks and norm(f.breed):
                groups[norm(f.breed)].append(f)
        for fs in groups.values():
            if len(fs) >= MIN_FLOCKS:
                s = _save(db, cid, fs[0].breed.strip(), [weeks[f.id] for f in fs], span)
                if s:
                    made.append(s.name)
        db.flush()
        from .farm_model import train_all  # 농장별 예측 모델 (같은 계군 성적을 다시 계산하지 않게 여기서)

        made += train_all(db, cid, farm_ids, weeks)
        db.commit()
        return made


def compute_all(db: Session) -> dict[str, list[str]]:
    ids = [c.id for c in db.query(Consultancy).filter(Consultancy.active.is_(True))] or [None]
    return {str(cid): compute(db, cid) for cid in ids}
