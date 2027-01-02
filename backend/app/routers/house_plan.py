"""계사 일정표: 지난 계군 기록과 앞으로의 예정. 계산은 services/housecal.py."""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Farm, House, HousePlan, User
from ..security import BANSUK_ROLES, current_user, require_farm, require_manage, worker_houses
from ..services import housecal
from ..services.vaccines import local_now, local_today

router = APIRouter(prefix="/api/farms/{farm_id}/house-schedule", tags=["house-plan"])


class PlanIn(BaseModel):
    house_id: int
    kind: Literal["in", "out", "clean", "work"]
    start: dt.date
    end: dt.date
    count: int | None = Field(default=None, ge=1, le=2_000_000)
    note: str | None = Field(default=None, max_length=300)
    done: bool = False


def _out(db: Session, user: User, farm_id: int) -> dict:
    out = housecal.schedule(db, db.get(Farm, farm_id), local_today(), worker_houses(db, user))
    out["can_edit"] = user.role in BANSUK_ROLES or user.role in ("farm_owner", "farm_manager")
    return out


@router.get("")
def read(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    return _out(db, user, farm_id)


def _save(db: Session, user: User, farm_id: int, body: PlanIn, p: HousePlan) -> dict:
    h = db.get(House, body.house_id)
    if not h or h.farm_id != farm_id:
        raise HTTPException(400, "이 농장의 계사가 아닙니다")
    if body.end < body.start:
        raise HTTPException(400, "끝 날짜가 시작보다 빠릅니다")
    if (body.end - body.start).days > 366:
        raise HTTPException(400, "한 일정은 1년까지 잡을 수 있습니다")
    for k, v in body.model_dump().items():
        setattr(p, k, v)
    db.add(p)
    db.flush()
    audit(db, user.id, "house_plan_saved", target_farm_id=farm_id, detail={"id": p.id, "house": h.name, "kind": p.kind, "start": p.start.isoformat()})
    db.commit()
    return _out(db, user, farm_id)


@router.post("")
def create(farm_id: int, body: PlanIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    return _save(db, user, farm_id, body, HousePlan(farm_id=farm_id, created_by=user.id, created_at=local_now()))


def _mine(db: Session, farm_id: int, plan_id: int) -> HousePlan:
    p = db.get(HousePlan, plan_id)
    if not p or p.farm_id != farm_id:
        raise HTTPException(404, "일정을 찾을 수 없습니다")
    return p


@router.put("/{plan_id}")
def update(farm_id: int, plan_id: int, body: PlanIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    return _save(db, user, farm_id, body, _mine(db, farm_id, plan_id))


@router.delete("/{plan_id}")
def remove(farm_id: int, plan_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    db.delete(_mine(db, farm_id, plan_id))
    audit(db, user.id, "house_plan_deleted", target_farm_id=farm_id, detail={"id": plan_id})
    db.commit()
    return _out(db, user, farm_id)
