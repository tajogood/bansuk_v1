"""계군 비교: x축을 주령으로 맞춰 고른 계군들의 성적을 겹쳐 본다. 계산은 services/flockcompare.py. 단가·수익은 다루지 않는다."""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Farm, Flock, ProgramUse, User
from ..security import BANSUK_ROLES, cid_eq, current_user, managed_farm_ids
from ..services import flockcompare as svc

router = APIRouter(prefix="/api/flock-compare", tags=["flock-compare"])


def _farms(db: Session, user: User) -> set[int]:
    """농장 계정은 자기 농장, 컨설팅사는 지금 컨설팅하는 농장만 (빠진 농장은 보관 기록으로 본다)."""
    ids = managed_farm_ids(db, user)
    if user.role not in BANSUK_ROLES:
        return ids
    return {i for (i,) in db.query(Farm.id).filter(Farm.id.in_(ids or [0]), Farm.active.is_(True))}


@router.get("/options")
def options(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """고를 수 있는 계군. 농장 계정은 자기 농장, 컨설팅사는 관리 농장과 보관 기록."""
    return {"max": svc.MAX, "flocks": svc.options(db, _farms(db, user), user.role in BANSUK_ROLES)}


@router.get("")
def compare(keys: str = Query(max_length=200), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """keys = f계군번호, r보관기록번호를 쉼표로 이은 것. 적은 순서대로 돌려준다."""
    want = list(dict.fromkeys(k for k in keys.split(",") if k))
    if not want or len(want) > svc.MAX or not all(re.fullmatch(r"[fr]\d{1,9}", k) for k in want):
        raise HTTPException(400, f"계군은 1개에서 {svc.MAX}개까지 고를 수 있습니다")
    staff, allowed = user.role in BANSUK_ROLES, _farms(db, user)
    flocks = db.query(Flock).filter(Flock.id.in_([int(k[1:]) for k in want if k[0] == "f"] or [0]), Flock.farm_id.in_(allowed or [0])).all()
    kept = (db.query(ProgramUse).filter(ProgramUse.id.in_([int(k[1:]) for k in want if k[0] == "r"] or [0]), cid_eq(ProgramUse.consultancy_id),
                                        ProgramUse.left_on.isnot(None)).all() if staff else [])
    if len(flocks) + len(kept) != len(want):
        raise HTTPException(404, "볼 수 없는 계군이 섞여 있습니다")
    out = svc.compare(db, flocks, kept, allowed, staff)
    out["flocks"].sort(key=lambda x: want.index(x["key"]))
    return out
