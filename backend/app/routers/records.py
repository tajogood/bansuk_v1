"""방역·투약 기록부. 농장 직원(열람 제외)이 쓰고, 반석은 볼 수만 있다."""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import BiosecurityLog, House, Medicine, MedicationLog, User
from ..security import FARM_ROLES, current_user, require_farm, worker_houses
from ..services.records import active_withdrawals, withdrawal_until

router = APIRouter(prefix="/api/farms", tags=["records"])


def _writer(db: Session, user: User, farm_id: int) -> None:
    require_farm(db, user, farm_id)
    if user.role not in FARM_ROLES:
        raise HTTPException(403, "기록은 농장에서 입력합니다")


def _check_houses(db: Session, user: User, farm_id: int, ids: list[int]) -> list[int]:
    ids = sorted(set(ids))
    valid = {h.id for h in db.query(House).filter(House.farm_id == farm_id)}
    if any(i not in valid for i in ids):
        raise HTTPException(422, "이 농장의 계사가 아닙니다")
    mine = worker_houses(db, user)
    if mine is not None and any(i not in mine for i in ids):
        raise HTTPException(403, "담당이 아닌 동이 있습니다")
    return ids


def _med_dict(m: MedicationLog, names: dict[int, str], today: dt.date) -> dict:
    until = withdrawal_until(m)
    return {"id": m.id, "medicine_id": m.medicine_id, "medicine": m.medicine_name, "house_ids": m.house_ids or [],
            "houses": [names.get(i, "?") for i in (m.house_ids or [])],
            "start_date": m.start_date.isoformat(), "end_date": m.end_date.isoformat(), "dose": m.dose,
            "route": m.route, "reason": m.reason, "prescriber": m.prescriber, "withdrawal_days": m.withdrawal_days,
            "until": until.isoformat(), "active": until >= today, "note": m.note}


class MedIn(BaseModel):
    medicine_id: int | None = None
    medicine_name: str | None = Field(default=None, max_length=100)
    house_ids: list[int] = Field(min_length=1)
    start_date: dt.date
    end_date: dt.date
    dose: str | None = Field(default=None, max_length=100)
    route: Literal["water", "feed", "injection", "spray", "other"] = "water"
    reason: str | None = Field(default=None, max_length=200)
    prescriber: str | None = Field(default=None, max_length=60)
    withdrawal_days: int | None = Field(default=None, ge=0, le=365)
    note: str | None = Field(default=None, max_length=300)


@router.get("/{farm_id}/medications")
def list_meds(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    today = dt.date.today()
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    rows = (db.query(MedicationLog).filter(MedicationLog.farm_id == farm_id)
            .order_by(MedicationLog.start_date.desc(), MedicationLog.id.desc()).limit(300).all())
    return {"items": [_med_dict(m, names, today) for m in rows], "active": active_withdrawals(db, farm_id, today),
            "can_edit": user.role in FARM_ROLES}


def _apply_med(db: Session, user: User, farm_id: int, m: MedicationLog, body: MedIn) -> None:
    if body.end_date < body.start_date:
        raise HTTPException(422, "마지막 투약일이 시작일보다 빠릅니다")
    med = None
    if body.medicine_id:
        med = db.get(Medicine, body.medicine_id)
        if not med or med.farm_id != farm_id:
            raise HTTPException(422, "약품을 찾을 수 없습니다")
    name = (med.name if med else (body.medicine_name or "").strip())
    if not name:
        raise HTTPException(422, "약품을 고르거나 이름을 적어 주세요")
    wd = body.withdrawal_days if body.withdrawal_days is not None else (med.withdrawal_days if med else None)
    if wd is None:
        raise HTTPException(422, "휴약일수를 적어 주세요 (없으면 0)")
    m.medicine_id, m.medicine_name = (med.id if med else None), name
    m.house_ids = _check_houses(db, user, farm_id, body.house_ids)
    m.start_date, m.end_date, m.dose, m.route = body.start_date, body.end_date, body.dose, body.route
    m.reason, m.prescriber, m.withdrawal_days, m.note = body.reason, body.prescriber, wd, body.note


@router.post("/{farm_id}/medications")
def add_med(farm_id: int, body: MedIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _writer(db, user, farm_id)
    m = MedicationLog(farm_id=farm_id, created_by=user.id)
    _apply_med(db, user, farm_id, m, body)
    db.add(m)
    db.flush()
    audit(db, user.id, "medication_logged", target_farm_id=farm_id, detail={"id": m.id, "medicine": m.medicine_name})
    db.commit()
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    return _med_dict(m, names, dt.date.today())


def _own_med(db: Session, user: User, farm_id: int, mid: int) -> MedicationLog:
    _writer(db, user, farm_id)
    m = db.get(MedicationLog, mid)
    if not m or m.farm_id != farm_id:
        raise HTTPException(404, "기록이 없습니다")
    if user.role == "farm_worker":
        _check_houses(db, user, farm_id, m.house_ids or [])
    return m


@router.put("/{farm_id}/medications/{mid}")
def edit_med(farm_id: int, mid: int, body: MedIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    m = _own_med(db, user, farm_id, mid)
    _apply_med(db, user, farm_id, m, body)
    audit(db, user.id, "medication_updated", target_farm_id=farm_id, detail={"id": m.id})
    db.commit()
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    return _med_dict(m, names, dt.date.today())


@router.delete("/{farm_id}/medications/{mid}")
def del_med(farm_id: int, mid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    m = _own_med(db, user, farm_id, mid)
    audit(db, user.id, "medication_deleted", target_farm_id=farm_id, detail={"id": m.id, "medicine": m.medicine_name})
    db.delete(m)
    db.commit()
    return {"ok": True}


# ---------- 방역 기록부 ----------
class BioIn(BaseModel):
    date: dt.date
    time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    kind: Literal["disinfect", "visitor", "vehicle"]
    area: str | None = Field(default=None, max_length=60)
    house_ids: list[int] = Field(default_factory=list)
    medicine_id: int | None = None
    product: str | None = Field(default=None, max_length=100)
    dilution: str | None = Field(default=None, max_length=40)
    person: str | None = Field(default=None, max_length=60)
    org: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=30)
    purpose: str | None = Field(default=None, max_length=100)
    vehicle_no: str | None = Field(default=None, max_length=20)
    disinfected: bool = True
    note: str | None = Field(default=None, max_length=300)


def _bio_dict(b: BiosecurityLog, names: dict[int, str]) -> dict:
    return {"id": b.id, "date": b.date.isoformat(), "time": b.time, "kind": b.kind, "area": b.area,
            "house_ids": b.house_ids or [], "houses": [names.get(i, "?") for i in (b.house_ids or [])],
            "medicine_id": b.medicine_id, "product": b.product, "dilution": b.dilution, "person": b.person,
            "org": b.org, "phone": b.phone, "purpose": b.purpose, "vehicle_no": b.vehicle_no,
            "disinfected": b.disinfected, "note": b.note}


@router.get("/{farm_id}/biosecurity")
def list_bio(farm_id: int, kind: str | None = None, days: int = 90, user: User = Depends(current_user),
             db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    since = dt.date.today() - dt.timedelta(days=max(1, min(days, 1100)))
    q = db.query(BiosecurityLog).filter(BiosecurityLog.farm_id == farm_id, BiosecurityLog.date >= since)
    if kind:
        q = q.filter(BiosecurityLog.kind == kind)
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    rows = q.order_by(BiosecurityLog.date.desc(), BiosecurityLog.time.desc(), BiosecurityLog.id.desc()).limit(500).all()
    last_dis = (db.query(BiosecurityLog.date).filter(BiosecurityLog.farm_id == farm_id, BiosecurityLog.kind == "disinfect")
                .order_by(BiosecurityLog.date.desc()).first())
    return {"items": [_bio_dict(b, names) for b in rows], "last_disinfect": last_dis[0].isoformat() if last_dis else None,
            "can_edit": user.role in FARM_ROLES}


def _apply_bio(db: Session, user: User, farm_id: int, b: BiosecurityLog, body: BioIn) -> None:
    if body.date > dt.date.today():
        raise HTTPException(422, "앞으로의 날짜는 적을 수 없습니다")
    if body.kind == "disinfect" and not (body.product or body.medicine_id):
        raise HTTPException(422, "소독제를 골라 주세요")
    if body.kind in ("visitor", "vehicle") and not (body.person or body.vehicle_no):
        raise HTTPException(422, "방문자 이름이나 차량 번호를 적어 주세요")
    product = body.product
    if body.medicine_id:
        med = db.get(Medicine, body.medicine_id)
        if not med or med.farm_id != farm_id:
            raise HTTPException(422, "약품을 찾을 수 없습니다")
        product = med.name
    for k, v in body.model_dump().items():
        setattr(b, k, v)
    b.product = product
    b.house_ids = _check_houses(db, user, farm_id, body.house_ids) if body.house_ids else []


@router.post("/{farm_id}/biosecurity")
def add_bio(farm_id: int, body: BioIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _writer(db, user, farm_id)
    b = BiosecurityLog(farm_id=farm_id, created_by=user.id)
    _apply_bio(db, user, farm_id, b, body)
    db.add(b)
    db.flush()
    audit(db, user.id, "biosecurity_logged", target_farm_id=farm_id, detail={"id": b.id, "kind": b.kind})
    db.commit()
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    return _bio_dict(b, names)


@router.delete("/{farm_id}/biosecurity/{bid}")
def del_bio(farm_id: int, bid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _writer(db, user, farm_id)
    b = db.get(BiosecurityLog, bid)
    if not b or b.farm_id != farm_id:
        raise HTTPException(404, "기록이 없습니다")
    if user.role == "farm_worker" and b.created_by != user.id:
        raise HTTPException(403, "본인이 쓴 기록만 지울 수 있습니다")
    audit(db, user.id, "biosecurity_deleted", target_farm_id=farm_id, detail={"id": b.id, "kind": b.kind})
    db.delete(b)
    db.commit()
    return {"ok": True}
