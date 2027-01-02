"""프로그램 적용 기록 보관 (표 program_use).

계군에 어떤 프로그램을 언제부터 언제까지 적용했고 실제로 무엇을 접종했는지, 그 뒤 생산일보가 어땠는지를 농장 기록과
따로 떼어 복사해 둔다 (일보는 표 program_use_day 에 하루 한 줄). 농장이 컨설팅 대상에서 빠진 뒤에도 컨설팅사가 자기
프로그램의 운영 실적을 잃지 않게 하려는 것이다.

- 육성 → 산란: 같은 계군을 옮겨 적었으면 계군 번호가 같아 그대로 이어진다. 산란동 여러 곳으로 나눠 들어가 계군이 새로
  만들어졌으면 '출신'으로 잇는다. 컨설팅사가 정한 것(FlockOrigin)이 먼저이고, 없으면 같은 농장에서 부화일이 같은 육성
  계군이 꼭 하나일 때만 저절로 잇는다. 육성 때의 접종과 일보는 육성 계군 기록에 한 번만 두고 볼 때 합친다.

- 맞추는 때: 계군·계사 이력·프로그램 적용·접종·농장 정보를 저장할 때마다 (아래 이벤트), 그리고 하루 한 번 전체(sync_all).
- 빠진 것으로 보는 때: 농장이 사용 안 함이 되거나, 계약이 '검사만 의뢰'로 바뀌거나, 다른 컨설팅사로 옮겼을 때.
  그 시점까지의 내용으로 마지막으로 맞추고 left_on 을 적는다. 그 뒤 농장에서 바뀐 것은 반영하지 않는다 (계약이 끝난 농장의 새 기록이다).
  다시 컨설팅 대상이 되면 left_on 을 지우고 이어서 맞춘다.
- 담지 않는 것: 단가·금액, 일보의 메모와 적은 사람, 농장주 이름·연락처.
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy import event, inspect
from sqlalchemy.orm import Session

from ..models import (DailyRecord, DailyValues, Farm, Flock, FlockLocation, FlockOrigin, FlockProgram, House, ProgramItem, ProgramUse,
                      ProgramUseDay, User, Vaccination, Vaccine, VaccineProgram)

from .flocks import age_days

KEY = "program_use"
DAY_FIELDS = ["bird_count"] + [k for k in DailyValues.__annotations__]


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


def hatched(f: Flock) -> dt.date:
    """부화한 날 (1일령)."""
    return f.placed_on - dt.timedelta(days=age_days(f, f.placed_on) - 1)


def sources(db: Session, farm_ids: set[int]) -> dict[int, tuple[str, int | None, int | None]]:
    """이 농장들의 계군 → (manual|auto, 육성 계군 번호, 프로그램 번호). 정한 것도 없고 이을 것도 없으면 빠진다."""
    flocks = {f.id: f for f in db.query(Flock).filter(Flock.farm_id.in_(farm_ids or {0}))}
    out: dict[int, tuple[str, int | None, int | None]] = {}
    said = set()
    for o in db.query(FlockOrigin).filter(FlockOrigin.flock_id.in_(flocks or [0])):
        said.add(o.flock_id)
        if o.source_flock_id or o.program_id:
            out[o.flock_id] = ("manual", o.source_flock_id, o.program_id)
    first: dict[int, tuple[dt.date, str]] = {}
    for fid, d, kind in (db.query(FlockLocation.flock_id, FlockLocation.from_date, House.kind).join(House, House.id == FlockLocation.house_id)
                         .filter(FlockLocation.flock_id.in_(flocks or [0])).order_by(FlockLocation.from_date, FlockLocation.id)):
        first.setdefault(fid, (d, kind))
    young: dict[tuple, list[int]] = {}
    for i, (_, kind) in first.items():
        if kind == "rearing":
            young.setdefault((flocks[i].farm_id, hatched(flocks[i])), []).append(i)
    for i, (d, kind) in first.items():
        if kind == "rearing" or i in said:
            continue
        hit = [x for x in young.get((flocks[i].farm_id, hatched(flocks[i])), []) if first[x][0] <= d]
        if len(hit) == 1:
            out[i] = ("auto", hit[0], None)
    return out


def _origin(db: Session, src: tuple[str, int | None, int | None] | None, cid: int | None) -> dict | None:
    """출신 육성 계군의 (이 컨설팅사) 프로그램. 육성 때 프로그램을 적용한 적이 없으면 물려받은 것도 없다."""
    if not src:
        return None
    how, sid, pid = src
    out = {"how": how, "flock_id": sid, "code": None, "farm": None, "house": None}
    if sid:
        f = db.get(Flock, sid)
        if not f:
            return None
        q = (db.query(VaccineProgram).join(FlockProgram, FlockProgram.program_id == VaccineProgram.id)
             .filter(FlockProgram.flock_id == sid).order_by(FlockProgram.from_date.desc(), FlockProgram.id.desc()))
        prog = next((p for p in q if p.consultancy_id in (None, cid)), None)
        loc = f.locations[0] if f.locations else None
        house = db.get(House, loc.house_id) if loc else None
        out.update(code=loc.code if loc else None, farm=db.get(Farm, f.farm_id).name, house=house.name if house else None)
    else:
        prog = db.get(VaccineProgram, pid)
        prog = prog if prog and prog.consultancy_id in (None, cid) else None
    return {**out, "program_id": prog.id, "label": prog.label} if prog else None


def _days(db: Session, rec: ProgramUse) -> None:
    """생산일보를 지금 기록과 같게 맞춘다. 농장의 원본이 통째로 사라졌으면 보관한 것은 그대로 둔다."""
    rows = (db.query(DailyRecord, House.name, House.kind).join(House, House.id == DailyRecord.house_id)
            .filter(DailyRecord.flock_id == rec.flock_id).all())
    if not rows:
        return
    have = {(x.date, x.house): x for x in db.query(ProgramUseDay).filter(ProgramUseDay.use_id == rec.id)}
    for r, name, kind in rows:
        x = have.pop((r.date, name), None)
        if x is None:
            x = ProgramUseDay(use_id=rec.id, date=r.date, house=name)
            db.add(x)
        x.stage = "rearing" if kind == "rearing" else "laying"
        for k in DAY_FIELDS:
            v = getattr(r, k)
            if getattr(x, k) != v:
                setattr(x, k, v)
    for x in have.values():  # 다른 계군으로 옮겨 붙었거나 지운 날
        db.delete(x)


def _fill(db: Session, rec: ProgramUse, flock: Flock, farm: Farm, names: dict[int, str], with_lay: bool, origin: dict | None) -> None:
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
    rec.origin, rec.hatched_on = origin, hatched(flock)
    rec.state = _state(last, origin)
    used = next((x for x in reversed(fps) if x.program_id in progs), None)
    rec.program_id = used.program_id if used else origin["program_id"] if origin else None
    rec.program_label = progs[used.program_id].label if used else origin["label"] if origin else None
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


def _state(last: FlockProgram | None, origin: dict | None) -> str:
    """on > 직접 정한 출신 > 적용 안 함 > 저절로 이은 출신 > 기록 없음."""
    if last and last.program_id:
        return "on"
    if origin and (origin["how"] == "manual" or not last):
        return "from"
    return "off" if last else "unset"


def _today() -> dt.date:
    from .vaccines import local_today

    return local_today()


def sync(db: Session, flock_ids: set[int], with_lay: bool = False, children: bool = True) -> int:
    """이 계군들의 보관 기록을 지금 내용으로 맞춘다. 프로그램 적용도 접종도 출신도 없는 계군은 만들지 않는다.

    children: 이 육성 계군에서 나온 산란 계군까지 (프로그램이 바뀌면 물려받은 쪽도 바뀐다)."""
    flock_ids = {i for i in flock_ids if i}
    if not flock_ids:
        return 0
    farm_ids = {i for (i,) in db.query(Flock.farm_id).filter(Flock.id.in_(flock_ids)).distinct()}
    src = sources(db, farm_ids)
    if children:
        far = {i for (i,) in db.query(FlockOrigin.flock_id).filter(FlockOrigin.source_flock_id.in_(flock_ids))}
        more = {i for (i,) in db.query(Flock.farm_id).filter(Flock.id.in_(far or {0})).distinct()} - farm_ids
        if more:
            src |= sources(db, more)
        flock_ids |= far | {i for i, s in src.items() if s[1] in flock_ids}
    have: dict[int, list[ProgramUse]] = {}
    for r in db.query(ProgramUse).filter(ProgramUse.flock_id.in_(flock_ids)):
        have.setdefault(r.flock_id, []).append(r)
    worth = set(have) | {i for (i,) in db.query(FlockProgram.flock_id).filter(FlockProgram.flock_id.in_(flock_ids)).distinct()} \
        | {i for (i,) in db.query(Vaccination.flock_id).filter(Vaccination.flock_id.in_(flock_ids)).distinct()} \
        | (set(src) & flock_ids)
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
            _fill(db, mine, fl, farm, names, True, _origin(db, src.get(fl.id), farm.consultancy_id))
            if mine.periods or mine.shots or mine.origin:
                db.add(mine)
                db.flush()
                if mine.program_id:
                    _days(db, mine)
                n += 1
            continue
        elif not on:
            if mine.left_on is None:
                _fill(db, mine, fl, farm, names, True, _origin(db, src.get(fl.id), farm.consultancy_id))
                if mine.program_id:
                    _days(db, mine)
                mine.left_on = _today()
                n += 1
            continue
        _fill(db, mine, fl, farm, names, with_lay or mine.left_on is not None or mine.lay is None, _origin(db, src.get(fl.id), farm.consultancy_id))
        mine.left_on = None
        if mine.program_id:
            _days(db, mine)
        elif not (mine.periods or mine.shots):  # 출신을 지워 남은 것이 없다
            db.query(ProgramUseDay).filter(ProgramUseDay.use_id == mine.id).delete(synchronize_session=False)
            db.delete(mine)
        n += 1
    db.flush()
    return n


def sync_all(db: Session) -> int:
    """하루 한 번: 이벤트가 놓친 것(한꺼번에 고치는 작업)과 산란 성적 요약까지 모두 맞춘다."""
    ids = {i for (i,) in db.query(FlockProgram.flock_id).distinct()} | {i for (i,) in db.query(Vaccination.flock_id).distinct()} \
        | {i for (i,) in db.query(ProgramUse.flock_id).filter(ProgramUse.left_on.is_(None))} | {i for (i,) in db.query(FlockOrigin.flock_id)}
    n = sync(db, ids, with_lay=True)
    db.commit()
    return n


def source_of(db: Session, r: ProgramUse) -> ProgramUse | None:
    """물려받은 기록의 육성 쪽 보관 기록."""
    sid = (r.origin or {}).get("flock_id")
    if not sid:
        return None
    return db.query(ProgramUse).filter(ProgramUse.flock_id == sid, ProgramUse.consultancy_id.is_(None) if r.consultancy_id is None
                                       else ProgramUse.consultancy_id == r.consultancy_id).first()


def start_of(r: ProgramUse) -> dt.date:
    """이 계군이 (육성에서 나와) 지금 계군으로 시작한 날."""
    return min((dt.date.fromisoformat(h["from"]) for h in r.houses), default=r.placed_on)


def lines(r: ProgramUse, today: dt.date, src: ProgramUse | None = None) -> list[dict]:
    """한 계군의 접종 전체. 육성 계군에서 물려받았으면 옮기기 전까지는 육성 쪽, 그 뒤는 이 계군의 것."""
    if not r.origin:
        return _lines(r, today)
    cut = start_of(r)
    own = [x for x in _lines(r, today) if x["date"] or x["planned_on"] >= cut.isoformat()]
    if not src:
        return own
    got = {(x["program"], x["planned_age"], x["vaccine"]) for x in own if x["planned_age"] is not None}
    # 육성 계군이 나뉘어 나간 뒤의 일정은 이 계군에 이어 적용했을 때만 이쪽에서 센다
    old = [x for x in _lines(src, today) if (x["date"] or x["planned_on"]) < cut.isoformat() and (x["program"], x["planned_age"], x["vaccine"]) not in got]
    return sorted(old + own, key=lambda x: x["date"] or x["planned_on"])


def _lines(r: ProgramUse, today: dt.date) -> list[dict]:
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
    flocks, farms, daily = session.info.setdefault(KEY, (set(), set(), set()))
    for o in [*session.new, *session.dirty, *session.deleted]:
        if isinstance(o, Flock):
            flocks.add(o.id)
        elif isinstance(o, (FlockLocation, FlockProgram, Vaccination, FlockOrigin)):
            flocks.add(o.flock_id)
        elif isinstance(o, DailyRecord):
            daily.add(o.flock_id)
            daily.update(inspect(o).attrs.flock_id.history.deleted or ())  # 다른 계군으로 옮겨 붙은 날
        elif isinstance(o, Farm):
            farms.add(o.id)


@event.listens_for(Session, "before_commit")
def _apply(session: Session) -> None:
    if session.info.get("program_use_busy"):
        return
    session.flush()
    flocks, farms, daily = session.info.pop(KEY, (set(), set(), set()))
    if not (flocks or farms or daily):
        return
    session.info["program_use_busy"] = True
    try:
        if farms:
            flocks |= {i for (i,) in session.query(ProgramUse.flock_id).filter(ProgramUse.farm_id.in_(farms))}
        sync(session, flocks, with_lay=bool(daily & flocks))
        sync(session, daily - flocks, with_lay=True, children=False)
    finally:
        session.info["program_use_busy"] = False


@event.listens_for(Session, "after_rollback")
def _forget(session: Session) -> None:
    session.info.pop(KEY, None)
