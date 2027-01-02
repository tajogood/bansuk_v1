"""프로그램 적용 현황과 보관 기록 (컨설팅사 전용). 보관 방식은 services/program_use.py."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Farm, Flock, FlockLocation, FlockProgram, House, ProgramUse, User, VaccineProgram
from ..security import cid_eq, managed_farm_ids
from ..services.flocks import age_days
from ..services.program_use import lines
from ..services.vaccines import local_today
from .vaccines import _bansuk

router = APIRouter(prefix="/api/program-use", tags=["program-use"])


def _brief(r: ProgramUse, today: dt.date) -> dict:
    st = [x["status"] for x in lines(r, today)]
    return {
        "id": r.id, "farm": r.farm_name, "region": r.region, "flock_id": r.flock_id, "code": r.flock_code,
        "houses": [h["name"] for h in r.houses], "breed": r.breed, "placed_on": r.placed_on.isoformat(), "placed_count": r.placed_count,
        "closed_on": r.closed_on.isoformat() if r.closed_on else None, "state": r.state, "label": r.program_label,
        "programs": [p["label"] for p in r.periods if p["label"]], "shots": len(r.shots), "due": st.count("done") + st.count("missed"), "done": st.count("done"),
        "lay": r.lay, "left_on": r.left_on.isoformat() if r.left_on else None, "updated_at": r.updated_at.isoformat() if r.updated_at else None,
    }


@router.get("")
def listing(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """지금 있는 계군의 적용 여부(적용 중·적용 안 함·기록 없음)와 지금까지 쌓인 보관 기록."""
    today = local_today()
    farms = {f.id: f for f in db.query(Farm).filter(Farm.active.is_(True), Farm.id.in_(managed_farm_ids(db, user) or [0]))}
    flocks = db.query(Flock).filter(Flock.farm_id.in_(farms or [0]), Flock.status != "closed").all()
    ids = [f.id for f in flocks] or [0]
    cur: dict[int, FlockProgram] = {}
    for x in db.query(FlockProgram).filter(FlockProgram.flock_id.in_(ids), FlockProgram.to_date.is_(None)).order_by(FlockProgram.from_date, FlockProgram.id):
        cur[x.flock_id] = x
    locs: dict[int, FlockLocation] = {}
    for x in db.query(FlockLocation).filter(FlockLocation.flock_id.in_(ids)).order_by(FlockLocation.from_date, FlockLocation.id):
        locs[x.flock_id] = x
    houses = {h.id: h for h in db.query(House).filter(House.farm_id.in_(farms or [0]))}
    progs = {p.id: p for p in db.query(VaccineProgram).filter(VaccineProgram.id.in_({x.program_id for x in cur.values() if x.program_id} or {0}))}
    out = []
    for f in flocks:
        a, loc = cur.get(f.id), locs.get(f.id)
        h = houses.get(loc.house_id) if loc else None
        out.append({
            "flock_id": f.id, "farm_id": f.farm_id, "farm": farms[f.farm_id].name, "house": h.name if h else None, "house_kind": h.kind if h else None,
            "code": loc.code if loc else None, "placed_on": f.placed_on.isoformat(), "age_days": age_days(f, today) if f.placed_on <= today else 0,
            "state": "unset" if not a else "on" if a.program_id else "off",
            "program_id": a.program_id if a else None, "label": progs[a.program_id].label if a and a.program_id in progs else None,
            "since": a.from_date.isoformat() if a else None, "reason": a.reason if a else None,
        })
    order = {h.id: (h.sort_order or 0, h.id) for h in houses.values()}
    out.sort(key=lambda x: (x["farm"], x["farm_id"], order.get(locs[x["flock_id"]].house_id, (0, 0)) if x["flock_id"] in locs else (0, 0), x["placed_on"]))
    recs = db.query(ProgramUse).filter(cid_eq(ProgramUse.consultancy_id)).order_by(ProgramUse.placed_on.desc(), ProgramUse.id.desc()).all()
    return {"today": today.isoformat(), "flocks": out, "records": [_brief(r, today) for r in recs]}


@router.get("/lines")
def all_lines(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """내려받기용: 보관 기록 전체를 접종 한 줄씩 펼친 것."""
    today = local_today()
    recs = db.query(ProgramUse).filter(cid_eq(ProgramUse.consultancy_id)).order_by(ProgramUse.placed_on, ProgramUse.id)
    return {"rows": [{"farm": r.farm_name, "code": r.flock_code, "breed": r.breed, "placed_on": r.placed_on.isoformat(), **x} for r in recs for x in lines(r, today)]}


@router.get("/{rec_id}")
def detail(rec_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    r = db.query(ProgramUse).filter(ProgramUse.id == rec_id, cid_eq(ProgramUse.consultancy_id)).first()
    if not r:
        raise HTTPException(404, "기록을 찾을 수 없습니다")
    return {**_brief(r, local_today()), "house_spans": r.houses, "hatchery": r.hatchery,
            "periods": [{k: v for k, v in p.items() if k != "items"} for p in r.periods], "lines": lines(r, local_today())}
