"""그룹(회사) 단위 화면. 컨설팅사 직원은 관리하는 모든 농장의 그룹, 농장 계정은 자기 농장이 속한 그룹의 '자기 농장'만.

그룹이 없는 농장은 그 농장 하나로 된 그룹으로 본다 (id = -농장 id, 이름 = 농장 이름)."""
from __future__ import annotations

from types import SimpleNamespace

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Farm, FarmGroup, User
from ..security import current_user, managed_farm_ids
from ..services.vaccines import local_today

router = APIRouter(prefix="/api/groups", tags=["groups"])


def _visible(db: Session, user: User, group: FarmGroup) -> list[int]:
    ids = [f.id for f in db.query(Farm).filter(Farm.group_id == group.id, Farm.active.is_(True))]
    allowed = managed_farm_ids(db, user)
    if allowed is not None:
        ids = [i for i in ids if i in allowed]
    return ids


def _single_farms(db: Session, user: User) -> list[Farm]:
    """그룹이 없는, 볼 수 있는 운영 중 농장."""
    q = db.query(Farm).filter(Farm.group_id.is_(None), Farm.active.is_(True))
    allowed = managed_farm_ids(db, user)
    if allowed is not None:
        q = q.filter(Farm.id.in_(allowed or [0]))
    return q.all()


@router.get("")
def list_groups(user: User = Depends(current_user), db: Session = Depends(get_db)):
    out = []
    for g in db.query(FarmGroup).order_by(FarmGroup.name):
        ids = _visible(db, user, g)
        if ids:
            out.append({"id": g.id, "name": g.name, "single": False,
                        "farms": [{"id": f.id, "name": f.name} for f in db.query(Farm).filter(Farm.id.in_(ids)).order_by(Farm.name)]})
    for f in _single_farms(db, user):
        out.append({"id": -f.id, "name": f.name, "single": True, "farms": [{"id": f.id, "name": f.name}]})
    out.sort(key=lambda x: x["name"])
    return {"groups": out}


def _ids(db: Session, user: User, group_id: int):
    if group_id < 0:  # 그룹이 없는 농장 하나
        f = db.get(Farm, -group_id)
        if not f or not f.active:
            raise HTTPException(404, "그룹이 없습니다")
        allowed = managed_farm_ids(db, user)
        return [f.id] if allowed is None or f.id in allowed else []
    g = db.get(FarmGroup, group_id)
    if not g:
        raise HTTPException(404, "그룹이 없습니다")
    return _visible(db, user, g)


@router.get("/{group_id}/egg-quality")
def egg_quality(group_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """그룹 농장들의 정란(합격란)·방란 현황. 농장마다 세는 방법이 달라 그룹 합계는 내지 않는다."""
    from ..services.eggquality import farm_quality

    ids = _ids(db, user, group_id)
    if not ids:
        raise HTTPException(403, "이 그룹의 농장을 볼 권한이 없습니다")
    farms = db.query(Farm).filter(Farm.id.in_(ids), Farm.active.is_(True)).order_by(Farm.name).all()
    out = [farm_quality(db, f, weeks=12) for f in farms]
    for q in out:
        q.pop("months", None)
    return {"farms": out}


@router.get("/{group_id}/dashboard")
def dashboard(group_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from ..services.groupdash import group_dashboard

    if group_id < 0:  # 그룹이 없는 농장 하나
        f = db.get(Farm, -group_id)
        if not f or not f.active:
            raise HTTPException(404, "그룹이 없습니다")
        allowed = managed_farm_ids(db, user)
        ids = [f.id] if allowed is None or f.id in allowed else []
        g = SimpleNamespace(id=group_id, name=f.name)
    else:
        g = db.get(FarmGroup, group_id)
        if not g:
            raise HTTPException(404, "그룹이 없습니다")
        ids = _visible(db, user, g)
    if not ids:
        raise HTTPException(403, "이 그룹의 농장을 볼 권한이 없습니다")
    out = group_dashboard(db, g, ids, local_today())
    db.commit()
    return out
