"""프로그램 적용 현황과 보관 기록 (컨설팅사 전용). 보관 방식은 services/program_use.py."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Farm, Flock, FlockLocation, FlockOrigin, FlockProgram, House, ProgramUse, ProgramUseDay, User, VaccineProgram
from ..security import cid_eq, current_cid, managed_farm_ids
from ..services.flocks import age_days
from ..services.metrics import compute
from ..services.program_use import DAY_FIELDS, hatched, lines, source_of, start_of
from ..services.vaccines import local_now, local_today
from .vaccines import _bansuk

router = APIRouter(prefix="/api/program-use", tags=["program-use"])


def _brief(r: ProgramUse, today: dt.date, src: ProgramUse | None, days: int) -> dict:
    st = [x["status"] for x in lines(r, today, src)]
    own = [p["label"] for p in r.periods if p["label"]]
    return {
        "id": r.id, "farm": r.farm_name, "region": r.region, "flock_id": r.flock_id, "code": r.flock_code,
        "houses": [h["name"] for h in r.houses], "breed": r.breed, "placed_on": r.placed_on.isoformat(), "placed_count": r.placed_count,
        "closed_on": r.closed_on.isoformat() if r.closed_on else None, "state": r.state, "label": r.program_label, "origin": r.origin,
        "programs": own or ([r.origin["label"]] if r.origin else []), "shots": st.count("done") + st.count("extra"),
        "due": st.count("done") + st.count("missed"), "done": st.count("done"), "days": days,
        "lay": r.lay, "left_on": r.left_on.isoformat() if r.left_on else None, "updated_at": r.updated_at.isoformat() if r.updated_at else None,
    }


def _mine(db: Session):
    return db.query(ProgramUse).filter(cid_eq(ProgramUse.consultancy_id))


@router.get("")
def listing(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """지금 있는 계군의 적용 여부(적용 중·육성 때 적용·적용 안 함·기록 없음)와 지금까지 쌓인 보관 기록."""
    today = local_today()
    farms = {f.id: f for f in db.query(Farm).filter(Farm.active.is_(True), Farm.id.in_(managed_farm_ids(db, user) or [0]))}
    flocks = db.query(Flock).filter(Flock.farm_id.in_(farms or [0]), Flock.status != "closed").all()
    ids = [f.id for f in flocks] or [0]
    cur: dict[int, FlockProgram] = {}
    for x in db.query(FlockProgram).filter(FlockProgram.flock_id.in_(ids), FlockProgram.to_date.is_(None)).order_by(FlockProgram.from_date, FlockProgram.id):
        cur[x.flock_id] = x
    locs: dict[int, FlockLocation] = {}
    first: dict[int, FlockLocation] = {}
    for x in db.query(FlockLocation).filter(FlockLocation.flock_id.in_(ids)).order_by(FlockLocation.from_date, FlockLocation.id):
        locs[x.flock_id] = x
        first.setdefault(x.flock_id, x)
    houses = {h.id: h for h in db.query(House).filter(House.farm_id.in_(farms or [0]))}
    progs = {p.id: p for p in db.query(VaccineProgram).filter(VaccineProgram.id.in_({x.program_id for x in cur.values() if x.program_id} or {0}))}
    recs = _mine(db).order_by(ProgramUse.placed_on.desc(), ProgramUse.id.desc()).all()
    by_flock = {r.flock_id: r for r in recs}
    out = []
    for f in flocks:
        a, loc, r = cur.get(f.id), locs.get(f.id), by_flock.get(f.id)
        h = houses.get(loc.house_id) if loc else None
        origin = r.origin if r else None
        out.append({
            "flock_id": f.id, "farm_id": f.farm_id, "farm": farms[f.farm_id].name, "house": h.name if h else None, "house_kind": h.kind if h else None,
            "code": loc.code if loc else None, "placed_on": f.placed_on.isoformat(), "age_days": age_days(f, today) if f.placed_on <= today else 0,
            "began": first[f.id].from_date.isoformat() if f.id in first else f.placed_on.isoformat(),
            "state": r.state if r else "off" if a else "unset",
            "program_id": a.program_id if a else None, "label": progs[a.program_id].label if a and a.program_id in progs else None,
            "origin": origin, "since": a.from_date.isoformat() if a else None, "reason": a.reason if a else None,
        })
    order = {h.id: (h.sort_order or 0, h.id) for h in houses.values()}
    out.sort(key=lambda x: (x["farm"], x["farm_id"], order.get(locs[x["flock_id"]].house_id, (0, 0)) if x["flock_id"] in locs else (0, 0), x["placed_on"]))
    n = dict(db.query(ProgramUseDay.use_id, func.count(ProgramUseDay.id)).filter(ProgramUseDay.use_id.in_([r.id for r in recs] or [0])).group_by(ProgramUseDay.use_id))
    src = {r.id: by_flock.get((r.origin or {}).get("flock_id")) for r in recs}
    return {"today": today.isoformat(), "flocks": out,
            "records": [_brief(r, today, src[r.id], n.get(r.id, 0) + (n.get(src[r.id].id, 0) if src[r.id] else 0)) for r in recs]}


@router.get("/lines")
def all_lines(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """내려받기용: 보관 기록 전체를 접종 한 줄씩 펼친 것."""
    today = local_today()
    recs = _mine(db).order_by(ProgramUse.placed_on, ProgramUse.id).all()
    by_flock = {r.flock_id: r for r in recs}
    return {"rows": [{"farm": r.farm_name, "code": r.flock_code, "breed": r.breed, "placed_on": r.placed_on.isoformat(), **x}
                     for r in recs for x in lines(r, today, by_flock.get((r.origin or {}).get("flock_id")))]}


class OriginIn(BaseModel):
    flock_ids: list[int] = Field(min_length=1, max_length=60)
    source_flock_id: int | None = None  # 이 육성 계군에서 나왔다
    program_id: int | None = None  # 육성 계군이 시스템에 없을 때: 이 프로그램 출신이다. 둘 다 없으면 이어진 것이 없다


@router.get("/origin-options")
def origin_options(flock_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """이 산란 계군이 나왔을 만한 육성 계군. 같은 농장, 부화일이 가까운 순서."""
    mine = managed_farm_ids(db, user)
    f = db.get(Flock, flock_id)
    if not f or f.farm_id not in mine:
        raise HTTPException(404, "계군을 찾을 수 없습니다")
    born = hatched(f)
    farms = {i: n for i, n in db.query(Farm.id, Farm.name).filter(Farm.id.in_(mine or [0]))}
    first: dict[int, tuple[FlockLocation, House]] = {}
    for loc, h in (db.query(FlockLocation, House).join(House, House.id == FlockLocation.house_id).filter(House.farm_id.in_(mine or [0]))
                   .order_by(FlockLocation.from_date, FlockLocation.id)):
        first.setdefault(loc.flock_id, (loc, h))
    used: dict[int, list[str]] = {}
    for fid, p in (db.query(FlockProgram.flock_id, VaccineProgram).join(VaccineProgram, VaccineProgram.id == FlockProgram.program_id)
                   .filter(cid_eq(VaccineProgram.consultancy_id)).order_by(FlockProgram.from_date, FlockProgram.id)):
        used.setdefault(fid, []).append(p.label)
    out = []
    for x in db.query(Flock).filter(Flock.farm_id.in_(mine or [0]), Flock.id != f.id):
        loc, h = first.get(x.id, (None, None))
        if not h or (h.kind != "rearing" and x.id not in used) or loc.from_date > start_day(db, f):
            continue
        if h.kind != "rearing" and (x.farm_id != f.farm_id or hatched(x) == born):
            continue  # 남의 산란동, 같이 나뉘어 들어간 옆 동
        out.append({"flock_id": x.id, "farm": farms[x.farm_id], "house": h.name, "code": loc.code, "placed_on": x.placed_on.isoformat(),
                    "gap_days": (hatched(x) - born).days, "programs": used.get(x.id, []), "same_farm": x.farm_id == f.farm_id})
    out.sort(key=lambda x: (not x["same_farm"], abs(x["gap_days"])))
    return {"flocks": out[:40]}


def start_day(db: Session, f: Flock) -> dt.date:
    return db.query(func.min(FlockLocation.from_date)).filter(FlockLocation.flock_id == f.id).scalar() or f.placed_on


@router.put("/origin")
def set_origin(body: OriginIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """산란 계군이 어느 육성 계군(또는 어느 프로그램) 출신인지 정한다. 나뉘어 들어간 여러 동을 한 번에."""
    mine = managed_farm_ids(db, user)
    if body.source_flock_id:
        s = db.get(Flock, body.source_flock_id)
        if not s or s.farm_id not in mine:
            raise HTTPException(400, "육성 계군을 찾을 수 없습니다")
        up = db.get(FlockOrigin, s.id)
        if s.id in body.flock_ids or (up and up.source_flock_id in body.flock_ids):
            raise HTTPException(400, "서로를 출신으로 정할 수 없습니다")
        if not (db.query(FlockProgram.id).join(VaccineProgram, VaccineProgram.id == FlockProgram.program_id)
                .filter(FlockProgram.flock_id == s.id, cid_eq(VaccineProgram.consultancy_id)).first()):
            raise HTTPException(400, "이 육성 계군에는 적용한 프로그램이 없습니다. 먼저 프로그램을 적용했다고 기록하세요")
    elif body.program_id:
        p = db.get(VaccineProgram, body.program_id)
        if not p or p.consultancy_id != current_cid() or p.status != "published":
            raise HTTPException(400, "프로그램을 찾을 수 없습니다")
    for i in dict.fromkeys(body.flock_ids):
        f = db.get(Flock, i)
        if not f or f.farm_id not in mine:
            raise HTTPException(404, "계군을 찾을 수 없습니다")
        if body.source_flock_id and hatched(s) > start_day(db, f):
            raise HTTPException(400, "이 계군이 들어온 뒤에 부화한 육성 계군입니다")
        o = db.get(FlockOrigin, i) or FlockOrigin(flock_id=i)
        o.source_flock_id, o.program_id = body.source_flock_id, None if body.source_flock_id else body.program_id
        o.set_by, o.set_at = user.id, local_now()
        db.add(o)
        audit(db, user.id, "flock_origin_set", target_farm_id=f.farm_id, detail={"flock_id": i, "source": o.source_flock_id, "program_id": o.program_id})
    db.commit()
    return {"ok": True}


def _rec(db: Session, rec_id: int) -> ProgramUse:
    r = _mine(db).filter(ProgramUse.id == rec_id).first()
    if not r:
        raise HTTPException(404, "기록을 찾을 수 없습니다")
    return r


@router.get("/{rec_id}")
def detail(rec_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    r = _rec(db, rec_id)
    src, today = source_of(db, r), local_today()
    n = db.query(func.count(ProgramUseDay.id)).filter(ProgramUseDay.use_id.in_([x.id for x in (r, src) if x])).scalar()
    return {**_brief(r, today, src, n), "house_spans": r.houses, "hatchery": r.hatchery,
            "periods": [{k: v for k, v in p.items() if k != "items"} for p in r.periods], "lines": lines(r, today, src)}


@router.get("/{rec_id}/days")
def days(rec_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """보관한 생산일보. 육성 계군에서 나왔으면 옮기기 전까지의 육성 일보도 앞에 붙인다."""
    r = _rec(db, rec_id)
    src, cut = source_of(db, r), start_of(r)
    born = (src.hatched_on if src else None) or r.hatched_on or r.placed_on  # 이어졌으면 육성 계군의 부화일로 센다
    q = db.query(ProgramUseDay)
    own = q.filter(ProgramUseDay.use_id == r.id).all()
    old = q.filter(ProgramUseDay.use_id == src.id, ProgramUseDay.date < cut).all() if src else []
    out = []
    for x in sorted(old + own, key=lambda x: (x.date, x.house)):
        m = compute(x)
        out.append({"date": x.date.isoformat(), "age_days": (x.date - born).days + 1, "house": x.house, "stage": x.stage,
                    **{k: getattr(x, k) for k in DAY_FIELDS},
                    **{k: m.get(k) for k in ("total_eggs", "lay_rate", "feed_per_bird_g", "water_per_bird_ml")}})
    return {"rows": out, "fields": [k for k in DAY_FIELDS if any(x[k] is not None for x in out)]}
