"""그룹(회사) 단위 화면. 반석은 모든 그룹, 농장 계정은 자기 농장이 속한 그룹의 '자기 농장'만."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Farm, FarmGroup, User
from ..security import accessible_farm_ids, current_user
from ..services.vaccines import local_today

router = APIRouter(prefix="/api/groups", tags=["groups"])


def _visible(db: Session, user: User, group: FarmGroup) -> list[int]:
    ids = [f.id for f in db.query(Farm).filter(Farm.group_id == group.id, Farm.active.is_(True))]
    allowed = accessible_farm_ids(db, user)
    if allowed is not None:
        ids = [i for i in ids if i in allowed]
    return ids


@router.get("")
def list_groups(user: User = Depends(current_user), db: Session = Depends(get_db)):
    out = []
    for g in db.query(FarmGroup).order_by(FarmGroup.name):
        ids = _visible(db, user, g)
        if ids:
            out.append({"id": g.id, "name": g.name, "farms": [{"id": f.id, "name": f.name} for f in db.query(Farm).filter(Farm.id.in_(ids)).order_by(Farm.name)]})
    return {"groups": out}


@router.get("/{group_id}/dashboard")
def dashboard(group_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from ..services.groupdash import group_dashboard

    g = db.get(FarmGroup, group_id)
    if not g:
        raise HTTPException(404, "그룹이 없습니다")
    ids = _visible(db, user, g)
    if not ids:
        raise HTTPException(403, "이 그룹의 농장을 볼 권한이 없습니다")
    out = group_dashboard(db, g, ids, local_today())
    db.commit()
    return out
