"""플랫폼 관리자 전용: 컨설팅사 등록과 각 컨설팅사의 관리자 계정.

플랫폼 관리자는 농장·기록·백신 프로그램을 보지 않는다. 컨설팅사를 만들고, 그 컨설팅사의 첫 관리자
계정을 만들어 주면 나머지(농장·직원·프로그램)는 그 컨설팅사 관리자가 직접 한다.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..consultancies import seed_consultancy
from ..db import get_db
from ..models import Consultancy, Farm, User
from ..security import (
    BANSUK_ROLES,
    PLATFORM_ROLE,
    current_user,
    find_user_by_phone,
    now,
    revoke_tokens,
    set_temp_pin,
    valid_phone,
)

router = APIRouter(prefix="/api/platform", tags=["platform"])


def platform_user(user: User = Depends(current_user)) -> User:
    if user.role != PLATFORM_ROLE:
        raise HTTPException(403, "플랫폼 관리자만 쓸 수 있습니다")
    return user


class ConsultancyIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    note: str | None = Field(default=None, max_length=300)
    active: bool = True


class AdminIn(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    phone: str


def _admin_dict(u: User) -> dict:
    status = "inactive" if not u.active else ("temp" if u.must_change_pin else "active")
    return {"id": u.id, "name": u.name, "phone": u.phone, "status": status,
            "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None}


def _dict(db: Session, c: Consultancy) -> dict:
    farms = db.query(func.count(Farm.id)).filter(Farm.consultancy_id == c.id, Farm.active.is_(True)).scalar() or 0
    staff = db.query(func.count(User.id)).filter(User.consultancy_id == c.id, User.role.in_(BANSUK_ROLES), User.active.is_(True)).scalar() or 0
    admins = db.query(User).filter(User.consultancy_id == c.id, User.role == "admin").order_by(User.name).all()
    return {"id": c.id, "name": c.name, "note": c.note, "active": c.active, "farms": farms, "staff": staff,
            "admins": [_admin_dict(u) for u in admins], "created_at": c.created_at.isoformat() if c.created_at else None}


def _get(db: Session, cid: int) -> Consultancy:
    c = db.get(Consultancy, cid)
    if not c:
        raise HTTPException(404, "컨설팅사가 없습니다")
    return c


@router.get("/consultancies")
def list_consultancies(_: User = Depends(platform_user), db: Session = Depends(get_db)):
    return {"consultancies": [_dict(db, c) for c in db.query(Consultancy).order_by(Consultancy.active.desc(), Consultancy.name)]}


@router.post("/consultancies")
def create_consultancy(body: ConsultancyIn, user: User = Depends(platform_user), db: Session = Depends(get_db)):
    name = body.name.strip()
    if db.query(Consultancy).filter(func.lower(Consultancy.name) == name.lower()).first():
        raise HTTPException(409, "같은 이름의 컨설팅사가 있습니다")
    c = Consultancy(name=name, note=(body.note or "").strip() or None, active=body.active)
    db.add(c)
    db.flush()
    audit(db, user.id, "consultancy_created", detail={"consultancy_id": c.id, "name": name})
    db.commit()
    seed_consultancy(db, c.id)  # 기본 백신 제품과 엔진 기본 규칙 (프로그램은 비어 있음)
    return _dict(db, c)


@router.patch("/consultancies/{cid}")
def update_consultancy(cid: int, body: ConsultancyIn, user: User = Depends(platform_user), db: Session = Depends(get_db)):
    c = _get(db, cid)
    name = body.name.strip()
    dup = db.query(Consultancy).filter(func.lower(Consultancy.name) == name.lower(), Consultancy.id != c.id).first()
    if dup:
        raise HTTPException(409, "같은 이름의 컨설팅사가 있습니다")
    was_active = c.active
    c.name, c.note, c.active = name, (body.note or "").strip() or None, body.active
    if was_active and not body.active:
        # 끈 컨설팅사의 직원은 로그인할 수 없게 (농장 계정은 그대로: 다른 컨설팅사로 옮길 수 있게)
        for u in db.query(User).filter(User.consultancy_id == c.id, User.role.in_(BANSUK_ROLES), User.active.is_(True)):
            u.active = False
            revoke_tokens(db, u.id)
    audit(db, user.id, "consultancy_updated", detail={"consultancy_id": c.id, "active": c.active})
    db.commit()
    return _dict(db, c)


@router.post("/consultancies/{cid}/admins")
def create_admin(cid: int, body: AdminIn, user: User = Depends(platform_user), db: Session = Depends(get_db)):
    c = _get(db, cid)
    if not valid_phone(body.phone):
        raise HTTPException(400, "휴대폰 번호를 확인해 주세요 (010으로 시작하는 10~11자리)")
    if find_user_by_phone(db, body.phone):
        raise HTTPException(409, "이미 이 번호로 만든 계정이 있습니다")
    u = User(name=body.name.strip(), role="admin", consultancy_id=c.id, created_by=user.id)
    u.set_phone(body.phone)
    temp = set_temp_pin(u)
    db.add(u)
    db.flush()
    audit(db, user.id, "user_created", target_user_id=u.id, detail={"role": "admin", "consultancy_id": c.id})
    db.commit()
    return {"admin": _admin_dict(u), "temp_pin": temp}


@router.post("/admins/{user_id}/reset-pin")
def reset_admin_pin(user_id: int, user: User = Depends(platform_user), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u or u.role != "admin":
        raise HTTPException(404, "관리자 계정이 없습니다")
    temp = set_temp_pin(u)
    u.locked_until, u.failed_count = None, 0
    revoke_tokens(db, u.id)
    audit(db, user.id, "pin_reset", target_user_id=u.id)
    db.commit()
    return {"admin": _admin_dict(u), "temp_pin": temp, "at": now().isoformat()}
