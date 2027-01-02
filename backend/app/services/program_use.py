"""프로그램 적용 기록 보관 (표 program_use).

계군에 어떤 프로그램을 언제부터 언제까지 적용했고 실제로 무엇을 접종했는지를, 농장 기록과 따로 떼어 복사해 둔다.
농장이 컨설팅 대상에서 빠진 뒤에도 컨설팅사가 자기 프로그램의 운영 실적을 잃지 않게 하려는 것이다.

- 맞추는 때: 계군·계사 이력·프로그램 적용·접종·농장 정보를 저장할 때마다 (아래 이벤트), 그리고 하루 한 번 전체(sync_all).
- 빠진 것으로 보는 때: 농장이 사용 안 함이 되거나, 계약이 '검사만 의뢰'로 바뀌거나, 다른 컨설팅사로 옮겼을 때.
  그 시점까지의 내용으로 마지막으로 맞추고 left_on 을 적는다. 그 뒤 농장에서 바뀐 것은 반영하지 않는다 (계약이 끝난 농장의 새 기록이다).
  다시 컨설팅 대상이 되면 left_on 을 지우고 이어서 맞춘다.
- 담지 않는 것: 단가·금액, 일일 기록 원본, 농장주 이름·연락처.
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy import event
from sqlalchemy.orm import Session

from ..models import (Farm, Flock, FlockLocation, FlockProgram, House, ProgramItem, ProgramUse, User, Vaccination,
                      Vaccine, VaccineProgram)

from .flocks import age_days

KEY = "program_use"


def managed(farm: Farm | None) -> bool:
    """지금 컨설팅 대상인지."""
    return bool(farm and farm.active and farm.contract_type != "test_only")


def _iso(d: dt.date | None) -> str | None:
    return d.isoformat() if d else None


def _lay(db: Session, flock: Flock) -> dict | None:
    from ..routers.vaccine_advice import lay_stats

    return lay_stats(db, flock)


def _vaccine(v: Vaccine | None) -> dict:
    return {"vaccine": v.name if v else None, "kind": v.kind if v else None, "components": (v.components or []) if v else []}


def _fill(db: Session, rec: ProgramUse, flock: Flock, farm: Farm, names: dict[int, str], with_lay: bool) -> None:
    locs = db.query(FlockLocation).filter(FlockLocation.flock_id == flock.id).order_by(FlockLocation.from_date, FlockLocation.id).all()
    houses = {h.id: h for h in db.query(House).filter(House.id.in_([x.house_id for x in locs] or [0]))}
    fps = db.query(FlockProgram).filter(FlockProgram.flock_id == flock.id).order_by(FlockProgram.from_date, FlockProgram.id).all()
    progs = {p.id: p for p in db.query(VaccineProgram).filter(VaccineProgram.id.in_([x.program_id for x in fps if x.program_id] or [0]))}
    # 컨설팅사가 바뀐 농장: 예전 컨설팅사의 프로그램·백신은 그쪽 기록에만 남긴다
    theirs = {i for i, p in progs.items() if p.consultancy_id not in (None, farm.consultancy_id)}
    fps = [x for x in fps if x.program_id not in theirs]
    progs = {i: p for i, p in progs.items() if i not in theirs}
    items: dict[int, list[ProgramItem]] = {}
    for it in db.query(ProgramItem).filter(ProgramItem.program_id.in_(progs or [0])).order_by(ProgramItem.age_days, ProgramItem.sort_order):
        items.setdefault(it.program_id, []).append(it)
    given = db.query(Vaccination).filter(Vaccination.flock_id == flock.id).order_by(Vaccination.date, Vaccination.id).all()
    ids = {i.vaccine_id for xs in items.values() for i in xs} | {v.vaccine_id for v in given}
    vac = {v.id: v for v in db.query(Vaccine).filter(Vaccine.id.in_(ids or [0]))}
    given = [v for v in given if v.vaccine_id not in vac or vac[v.vaccine_id].consultancy_id in (None, farm.consultancy_id)]
    planned = {i.id: i.age_days for xs in items.values() for i in xs}

    rec.farm_id, rec.farm_name, rec.region = farm.id, farm.name, farm.region
    rec.flock_code = next((x.code for x in reversed(locs) if x.code), None)
    rec.houses = [{"name": houses[x.house_id].name, "kind": houses[x.house_id].kind, "from": _iso(x.from_date), "to": _iso(x.to_date)}
                  for x in locs if x.house_id in houses]
    rec.breed, rec.hatchery = flock.breed, flock.hatchery
    rec.placed_on, rec.placed_count, rec.closed_on = flock.placed_on, flock.placed_count, flock.closed_on
    last = fps[-1] if fps else None
    rec.state = "unset" if not last else "on" if last.program_id else "off"
    used = next((x for x in reversed(fps) if x.program_id in progs), None)
    rec.program_id = used.program_id if used else None
    rec.program_label = progs[used.program_id].label if used else None
    rec.periods = [{
        "program_id": x.program_id, "name": progs[x.program_id].name if x.program_id in progs else None,
        "version": progs[x.program_id].version if x.program_id in progs else None,
        "label": progs[x.program_id].label if x.program_id in progs else None,
        "from": _iso(x.from_date), "to": _iso(x.to_date), "reason": x.reason, "set_by": names.get(x.set_by),
        "items": [{"age_days": i.age_days, **_vaccine(vac.get(i.vaccine_id)), "route": i.route or (vac[i.vaccine_id].route if i.vaccine_id in vac else None),
                   "dose": i.dose, "mix_group": i.mix_group, "optional": bool(i.optional), "condition": i.condition}
                  for i in items.get(x.program_id, [])],
    } for x in fps]
    rec.shots = [{"date": _iso(v.date), "age_days": age_days(flock, v.date), **_vaccine(vac.get(v.vaccine_id)), "route": v.route,
                  "birds": v.birds, "lot": v.lot, "planned_age": planned.get(v.program_item_id), "by": names.get(v.performed_by)} for v in given]
    if with_lay:
        rec.lay = _lay(db, flock)


def _today() -> dt.date:
    from .vaccines import local_today

    return local_today()


def sync(db: Session, flock_ids: set[int], with_lay: bool = False) -> int:
    """이 계군들의 보관 기록을 지금 내용으로 맞춘다. 프로그램 적용도 접종도 없는 계군은 만들지 않는다."""
    flock_ids = {i for i in flock_ids if i}
    if not flock_ids:
        return 0
    have: dict[int, list[ProgramUse]] = {}
    for r in db.query(ProgramUse).filter(ProgramUse.flock_id.in_(flock_ids)):
        have.setdefault(r.flock_id, []).append(r)
    worth = set(have) | {i for (i,) in db.query(FlockProgram.flock_id).filter(FlockProgram.flock_id.in_(flock_ids)).distinct()} \
        | {i for (i,) in db.query(Vaccination.flock_id).filter(Vaccination.flock_id.in_(flock_ids)).distinct()}
    if not worth:
        return 0
    flocks = db.query(Flock).filter(Flock.id.in_(worth)).all()
    farms = {f.id: f for f in db.query(Farm).filter(Farm.id.in_({x.farm_id for x in flocks} or {0}))}
    names = {i: n for i, n in db.query(User.id, User.name)}
    n = 0
    for fl in flocks:
        farm = farms.get(fl.farm_id)
        if not farm:
            continue
        on = managed(farm)
        mine = None
        for r in have.get(fl.id, []):
            if r.consultancy_id == farm.consultancy_id:
                mine = r
            elif r.left_on is None:  # 다른 컨설팅사로 옮겼다: 예전 컨설팅사 것은 마지막으로 맞춘 내용 그대로 굳힌다
                r.left_on = _today()
                n += 1
        if mine is None:
            if not on:
                continue
            mine = ProgramUse(consultancy_id=farm.consultancy_id, flock_id=fl.id)
            _fill(db, mine, fl, farm, names, True)
            if mine.periods or mine.shots:
                db.add(mine)
                n += 1
            continue
        elif not on:
            if mine.left_on is None:
                _fill(db, mine, fl, farm, names, True)
                mine.left_on = _today()
                n += 1
            continue
        _fill(db, mine, fl, farm, names, with_lay or mine.left_on is not None or mine.lay is None)
        mine.left_on = None
        n += 1
    db.flush()
    return n


def sync_all(db: Session) -> int:
    """하루 한 번: 이벤트가 놓친 것(한꺼번에 고치는 작업)과 산란 성적 요약까지 모두 맞춘다."""
    ids = {i for (i,) in db.query(FlockProgram.flock_id).distinct()} | {i for (i,) in db.query(Vaccination.flock_id).distinct()} \
        | {i for (i,) in db.query(ProgramUse.flock_id).filter(ProgramUse.left_on.is_(None))}
    n = sync(db, ids, with_lay=True)
    db.commit()
    return n


def lines(r: ProgramUse, today: dt.date) -> list[dict]:
    """보관한 일정과 실제 접종을 한 줄씩 맞춘 것. 프로그램을 중간에 바꿨으면 그 기간에 들어오는 항목만 본다 (접종 일정 화면과 같은 규칙).

    status: done(접종함) | missed(날짜가 지났는데 기록 없음) | upcoming | optional(조건부라 안 한 것) | extra(일정 밖 접종)"""
    from ..settings import AGE_DAY_BASE

    stop = min((d for d in (r.closed_on, r.left_on) if d), default=None)
    left = list(r.shots)
    out = []
    for n, p in enumerate(r.periods):
        a, b = dt.date.fromisoformat(p["from"]), dt.date.fromisoformat(p["to"]) if p["to"] else None
        for i in p["items"]:
            day = r.placed_on + dt.timedelta(days=i["age_days"] - AGE_DAY_BASE)
            if (day < a and n) or (b and day > b):
                continue
            hit = next((s for s in left if s["planned_age"] == i["age_days"] and s["vaccine"] == i["vaccine"]), None)
            if hit:
                left.remove(hit)
            elif stop and day > stop:
                continue
            out.append({"program": p["label"], "planned_age": i["age_days"], "planned_on": day.isoformat(), "vaccine": i["vaccine"], "kind": i["kind"],
                        "components": i["components"], "route": (hit or i)["route"] or i["route"], "dose": i["dose"], "condition": i["condition"],
                        "date": hit["date"] if hit else None, "age": hit["age_days"] if hit else None, "lot": hit["lot"] if hit else None,
                        "birds": hit["birds"] if hit else None, "by": hit["by"] if hit else None,
                        "status": "done" if hit else "optional" if i["optional"] else "missed" if day < today else "upcoming"})
    out += [{"program": None, "planned_age": None, "planned_on": None, "vaccine": s["vaccine"], "kind": s["kind"], "components": s["components"],
             "route": s["route"], "dose": None, "condition": None, "date": s["date"], "age": s["age_days"], "lot": s["lot"], "birds": s["birds"],
             "by": s["by"], "status": "extra"} for s in left]
    return sorted(out, key=lambda x: x["date"] or x["planned_on"])


# ---------- 저장할 때마다 ----------

@event.listens_for(Session, "after_flush")
def _collect(session: Session, _ctx) -> None:
    if session.info.get("program_use_busy"):
        return
    flocks, farms = session.info.setdefault(KEY, (set(), set()))
    for o in [*session.new, *session.dirty, *session.deleted]:
        if isinstance(o, Flock):
            flocks.add(o.id)
        elif isinstance(o, (FlockLocation, FlockProgram, Vaccination)):
            flocks.add(o.flock_id)
        elif isinstance(o, Farm):
            farms.add(o.id)


@event.listens_for(Session, "before_commit")
def _apply(session: Session) -> None:
    if session.info.get("program_use_busy"):
        return
    session.flush()
    flocks, farms = session.info.pop(KEY, (set(), set()))
    if not (flocks or farms):
        return
    session.info["program_use_busy"] = True
    try:
        if farms:
            flocks |= {i for (i,) in session.query(ProgramUse.flock_id).filter(ProgramUse.farm_id.in_(farms))}
        sync(session, flocks)
    finally:
        session.info["program_use_busy"] = False


@event.listens_for(Session, "after_rollback")
def _forget(session: Session) -> None:
    session.info.pop(KEY, None)
