"""계군 비교: 고른 계군들의 성적을 주령별로 모아 같은 주령끼리 견준다.

- 주령은 부화일부터 센다. 산란동으로 나뉘어 새 계군이 된 경우에는 이어진 육성 계군의 기록을 앞에 붙인다 (services/program_use.sources).
- 주간 값은 날마다 비율의 평균이 아니라 그 주 합계끼리 나눈 값이다. 산식은 계군 성적표(flockcard)·비교 기준(reference_data)과 같다.
- 누적 산란·누적 폐사는 18주령(그 뒤부터 적었으면 첫 기록)의 수수를 기준으로 쌓는다. 기록이 20주령을 넘어 시작한 계군은
  앞부분이 빠져 누적끼리 견줄 수 없으므로 누적을 내지 않는다.
- 컨설팅사는 컨설팅 대상에서 빠진 농장의 보관 기록(program_use)도 함께 견줄 수 있다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..lab_catalog import DISEASE_LABELS
from ..models import DailyRecord, Farm, Flock, FlockLocation, House, MedicationLog, NecropsyCase, ProgramUse, ProgramUseDay, Vaccination, Vaccine
from ..security import cid_eq
from . import eggquality
from .flockcard import LATE, START
from .flocks import age_days
from .metrics import total_eggs
from .program_use import hatched, source_of, sources, start_of
from .references import Curve, Resolver, resolver, standard
from .references import used as refs_used

MAX = 8
# 지표: 이름, 단위, 소수 자리, 기준 곡선의 지표, 높을수록 좋은지 (None = 좋고 나쁨이 없음)
METRICS: dict[str, tuple[str, str, int, str | None, bool | None]] = {
    "lay": ("산란율", "%", 1, "lay", True),
    "hh_eggs": ("누적 산란수", "개", 1, "hh_eggs_cum", True),
    "mort_week": ("주간 폐사율", "%", 2, "mort_week", False),
    "mort_cum": ("누적 폐사율", "%", 2, "mort_cum", False),
    "egg_weight": ("난중", "g", 1, "egg_weight", None),
    "pass_rate": ("합격란율", "%", 1, None, True),
    "feed_g": ("수당 사료", "g", 0, "feed_g", None),
    "water_ml": ("수당 음수", "mL", 0, "water_ml", None),
    "fcr": ("사료요구율", "", 2, None, False),
    "body_weight": ("체중", "g", 0, "body_weight", None),
    "uniformity": ("균일도", "%", 1, None, True),
    "temp": ("계사 온도", "℃", 1, None, None),
    "humidity": ("습도", "%", 0, None, None),
}


def _per_bird(rs, k: str) -> float | None:
    ok = [r for r in rs if getattr(r, k) and r.bird_count]
    return sum(getattr(r, k) for r in ok) * 1000 / sum(r.bird_count for r in ok) if ok else None


def _mean(xs) -> float | None:
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def _birds(rs) -> float | None:
    """하루 수수(여러 동이면 합)의 평균."""
    day: dict[dt.date, int] = defaultdict(int)
    for r in rs:
        day[r.date] += r.bird_count or 0
    return _mean([n or None for n in day.values()])


def weekly(rows: list, born: dt.date, begin: dt.date) -> tuple[dict[int, dict], int | None, int]:
    """주령 → 지표 값, 누적을 시작한 주령 (누적을 낼 수 없으면 None), 누적 기간에 일보가 빠진 날 수.

    begin = 이 계군으로 기록을 시작한 날. 이어 붙인 육성 계군은 수수가 달라서(여러 동으로 나뉨) 누적에는 넣지 않는다."""
    by: dict[int, list] = defaultdict(list)
    for r in rows:
        w = ((r.date - born).days + 1) // 7
        if w >= 0:
            by[w].append(r)
    basis = eggquality.basis(rows) if rows else None
    first = next((w for w in sorted(by) if w >= START and any(r.bird_count and r.date >= begin for r in by[w])), None)
    base, since, seen = None, None, set()
    if first is not None and first <= LATE:
        since = min(r.date for r in by[first] if r.bird_count and r.date >= begin)
        base = sum(r.bird_count + (r.mortality or 0) + (r.cull or 0) for r in by[first] if r.date == since and r.bird_count)
    out: dict[int, dict] = {}
    eggs_cum = loss_cum = 0
    for w in sorted(by):
        rs = by[w]
        m: dict[str, float | None] = {}
        laid = [(total_eggs(r), r.bird_count) for r in rs]
        laid = [(e, b) for e, b in laid if e is not None and b]
        eggs = sum(e for e, _ in laid)
        m["lay"] = eggs / sum(b for _, b in laid) * 100 if eggs else None
        birds, days = _birds(rs), len({r.date for r in rs})
        loss = sum((r.mortality or 0) + (r.cull or 0) for r in rs)
        m["mort_week"] = loss / birds * 100 * 7 / days if birds and any(r.mortality is not None for r in rs) else None
        if base and w >= first:
            part = [r for r in rs if r.date >= since]
            seen |= {r.date for r in part}
            eggs_cum += sum(total_eggs(r) or 0 for r in part)
            loss_cum += sum((r.mortality or 0) + (r.cull or 0) for r in part)
            if days == 7 or w != max(by):  # 아직 다 차지 않은 마지막 주는 다른 계군의 한 주와 견줄 수 없다
                m["hh_eggs"], m["mort_cum"] = eggs_cum / base or None, loss_cum / base * 100
        m["feed_g"], m["water_ml"] = _per_bird(rs, "feed_kg"), _per_bird(rs, "water_l")
        for k in ("egg_weight", "body_weight", "uniformity", "humidity"):
            m[k] = _mean([getattr(r, k) or None for r in rs])
        m["temp"] = _mean([_mean([r.temp_min, r.temp_max]) for r in rs])
        mass = [(r.feed_kg, total_eggs(r) * r.egg_weight / 1000) for r in rs if r.feed_kg and r.egg_weight and total_eggs(r)]
        m["fcr"] = sum(a for a, _ in mass) / sum(b for _, b in mass) if mass and (m["lay"] or 0) >= 50 else None  # 산란 초기는 값이 튄다
        if eggs and basis and basis["pass_grades"]:
            m["pass_rate"] = sum(r.egg(g) or 0 for r in rs for g in basis["pass_grades"]) / eggs * 100
        m = {k: round(v, METRICS[k][2] + 1) for k, v in m.items() if v is not None}
        if m:
            out[w] = {**m, "birds": round(birds) if birds else None, "days": days}
    missing = (max(seen) - since).days + 1 - len(seen) if seen else 0
    return out, first if base else None, missing


def lay_weeks(db: Session, f: Flock) -> dict[int, float]:
    """계군의 주령별 산란율 (프로그램 버전끼리 같은 주령에서 견줄 때)."""
    rows = db.query(DailyRecord).filter(DailyRecord.flock_id == f.id).all()
    return {w: x["lay"] for w, x in weekly(rows, hatched(f), f.placed_on)[0].items() if "lay" in x}


def kept_weeks(db: Session, r: ProgramUse) -> dict[int, float]:
    """컨설팅 대상에서 빠진 농장의 계군: 보관한 일보로."""
    rows = db.query(ProgramUseDay).filter(ProgramUseDay.use_id == r.id).all()
    return {w: x["lay"] for w, x in weekly(rows, r.hatched_on or r.placed_on, start_of(r))[0].items() if "lay" in x}


def _std(curve: Curve | None, weeks: dict[int, dict]) -> dict[int, dict]:
    if curve is None:
        return {}
    out = {}
    for w in weeks:
        v = {k: standard(curve, ref, w + 0.5) for k, (_, _, _, ref, _) in METRICS.items() if ref}
        out[w] = {k: x for k, x in v.items() if x is not None}
    return out


def _flock(db: Session, f: Flock, allowed: set[int], staff: bool, resolvers: dict[int, Resolver]) -> dict:
    src = sources(db, {f.farm_id}).get(f.id)
    up = db.get(Flock, src[1]) if src and src[1] else None
    if up and up.farm_id not in allowed:
        up = None
    own = db.query(DailyRecord).filter(DailyRecord.flock_id == f.id).all()
    locs = sorted(f.locations, key=lambda x: (x.from_date, x.id))
    begin = locs[0].from_date if locs else f.placed_on
    old = db.query(DailyRecord).filter(DailyRecord.flock_id == up.id, DailyRecord.date < begin).all() if up else []
    born = hatched(up or f)
    weeks, cum, miss = weekly(old + own, born, begin)
    res = resolvers.setdefault(f.farm_id, resolver(db, f.farm_id))
    curve = res.of(f)
    house = db.get(House, locs[-1].house_id) if locs else None
    ids = [f.id] + ([up.id] if up else [])
    vac = {v.id: v.name for v in db.query(Vaccine.id, Vaccine.name)}
    ev = [(v.date, "vacc", vac.get(v.vaccine_id) or "") for v in db.query(Vaccination).filter(Vaccination.flock_id.in_(ids)) if v.flock_id == f.id or v.date < begin]
    for c in db.query(NecropsyCase).filter(NecropsyCase.flock_id.in_(ids), NecropsyCase.status.in_(("done", "shared") if staff else ("shared",))):
        day = (c.performed_at or c.reported_at).date()
        ev.append((day, "case", ", ".join(DISEASE_LABELS.get(x, x) for x in (c.final_diseases or c.suspected or []))))
    stays = locs + [x for x in (up.locations if up else []) if x.from_date < begin]
    for m in db.query(MedicationLog).filter(MedicationLog.farm_id.in_({f.farm_id, up.farm_id if up else f.farm_id})):
        hit = [max(m.start_date, x.from_date) for x in stays if x.house_id in (m.house_ids or []) and x.from_date <= m.end_date
               and (x.to_date is None or x.to_date >= m.start_date)]
        if hit:
            ev.append((min(hit), "med", m.medicine_name))
    return {"farm": db.get(Farm, f.farm_id).name, "code": f.code, "house": house.name if house else None, "breed": f.breed, "born": born.isoformat(),
            "placed_on": f.placed_on.isoformat(), "closed_on": f.closed_on.isoformat() if f.closed_on else None, "left_on": None,
            "weeks": weeks, "std": _std(curve, weeks), "reference_id": curve.id if curve else None, "cum_from": cum, "missing": miss, "events": _events(ev, born)}


def _kept(db: Session, r: ProgramUse) -> dict:
    src, cut = source_of(db, r), start_of(r)
    born = (src.hatched_on if src else None) or r.hatched_on or r.placed_on
    rows = db.query(ProgramUseDay).filter(ProgramUseDay.use_id == r.id).all()
    if src:
        rows += db.query(ProgramUseDay).filter(ProgramUseDay.use_id == src.id, ProgramUseDay.date < cut).all()
    weeks, cum, miss = weekly(rows, born, cut)
    shots = list(r.shots) + [s for s in (src.shots if src else []) if s["date"] < cut.isoformat()]
    return {"farm": r.farm_name, "code": r.flock_code, "house": r.houses[-1]["name"] if r.houses else None, "breed": r.breed, "born": born.isoformat(),
            "placed_on": r.placed_on.isoformat(), "closed_on": r.closed_on.isoformat() if r.closed_on else None, "left_on": r.left_on.isoformat(),
            "weeks": weeks, "std": {}, "reference_id": None, "cum_from": cum, "missing": miss,
            "events": _events([(dt.date.fromisoformat(s["date"]), "vacc", s["vaccine"] or "") for s in shots], born)}


def _events(ev: list[tuple[dt.date, str, str]], born: dt.date) -> list[dict]:
    return [{"date": d.isoformat(), "age_days": (d - born).days + 1, "kind": k, "text": x} for d, k, x in sorted(ev) if d >= born]


def _labels(db: Session) -> dict[int, str]:
    """계군 → 프로그램 이름 (물려받은 것 포함). 컨설팅사만."""
    return {i: x for i, x in db.query(ProgramUse.flock_id, ProgramUse.program_label).filter(cid_eq(ProgramUse.consultancy_id)) if x}


def options(db: Session, farm_ids: set[int], staff: bool) -> list[dict]:
    """고를 수 있는 계군: 산란율이나 사료 같은 일일 기록이 한 주 넘게 있는 것. 최근 것부터."""
    span = {f: (a, b, n) for f, a, b, n in db.query(DailyRecord.flock_id, func.min(DailyRecord.date), func.max(DailyRecord.date), func.count(DailyRecord.id))
            .filter(DailyRecord.farm_id.in_(farm_ids or {0}), DailyRecord.flock_id.isnot(None)).group_by(DailyRecord.flock_id)}
    farms = dict(db.query(Farm.id, Farm.name).filter(Farm.id.in_(farm_ids or {0})).all())
    loc: dict[int, tuple[FlockLocation, House]] = {}
    for x, h in db.query(FlockLocation, House).join(House, House.id == FlockLocation.house_id).filter(House.farm_id.in_(farm_ids or {0})).order_by(FlockLocation.from_date, FlockLocation.id):
        loc[x.flock_id] = (x, h)
    label = _labels(db) if staff else {}
    out = []
    for f in db.query(Flock).filter(Flock.id.in_(span or {0})):
        a, b, n = span[f.id]
        x, h = loc.get(f.id, (None, None))
        if n < 7:
            continue
        out.append({"key": f"f{f.id}", "farm_id": f.farm_id, "farm": farms.get(f.farm_id), "house": h.name if h else None, "rearing": bool(h and h.kind == "rearing"),
                    "code": x.code if x else None, "breed": f.breed, "placed_on": f.placed_on.isoformat(), "closed": f.status == "closed",
                    "from_week": max(0, age_days(f, a) // 7), "to_week": max(0, age_days(f, b) // 7), "program": label.get(f.id), "left_on": None})
    if staff:
        for r in db.query(ProgramUse).filter(ProgramUse.left_on.isnot(None), cid_eq(ProgramUse.consultancy_id)):
            a, b, n = db.query(func.min(ProgramUseDay.date), func.max(ProgramUseDay.date), func.count(ProgramUseDay.id)).filter(ProgramUseDay.use_id == r.id).one()
            if n >= 7 and f"f{r.flock_id}" not in {x["key"] for x in out}:
                born = r.hatched_on or r.placed_on
                out.append({"key": f"r{r.id}", "farm_id": r.farm_id, "farm": r.farm_name, "house": r.houses[-1]["name"] if r.houses else None,
                            "rearing": bool(r.houses and r.houses[-1]["kind"] == "rearing"), "code": r.flock_code, "breed": r.breed, "placed_on": r.placed_on.isoformat(),
                            "closed": True, "from_week": ((a - born).days + 1) // 7, "to_week": ((b - born).days + 1) // 7, "program": r.program_label,
                            "left_on": r.left_on.isoformat()})
    out.sort(key=lambda x: (x["closed"], x["rearing"], x["placed_on"] and -int(x["placed_on"].replace("-", ""))))
    return out


def compare(db: Session, flocks: list[Flock], kept: list[ProgramUse], allowed: set[int], staff: bool) -> dict:
    res: dict[int, Resolver] = {}
    label = _labels(db) if staff else {}
    out = [{"key": f"f{f.id}", "program": label.get(f.id), **_flock(db, f, allowed, staff, res)} for f in flocks]
    out += [{"key": f"r{r.id}", "program": r.program_label, **_kept(db, r)} for r in kept]
    used = {k for s in out for w in s["weeks"].values() for k in w}
    return {"metrics": [{"key": k, "label": n, "unit": u, "digits": d, "ref": bool(r), "better": b} for k, (n, u, d, r, b) in METRICS.items() if k in used],
            "flocks": out, "references": refs_used(*res.values())}
