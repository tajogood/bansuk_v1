"""농장이 받아 쓰는 자료: 진료 자료, 생산 전망, 점검 서류."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Farm, User
from ..security import BANSUK_ROLES, current_user, require_farm, worker_houses
from ..services import clinic, farmdocs, outlook
from ..services.vaccines import local_today

router = APIRouter(prefix="/api/farms", tags=["farm-reports"])


def _farm(db: Session, user: User, farm_id: int) -> Farm:
    require_farm(db, user, farm_id)
    return db.get(Farm, farm_id)


def _now() -> dt.datetime:
    from zoneinfo import ZoneInfo

    from ..settings import LOCAL_TZ

    return dt.datetime.now(ZoneInfo(LOCAL_TZ)).replace(tzinfo=None)


class ClinicIn(BaseModel):
    house_ids: list[int] | None = Field(default=None, max_length=60)
    days: int = Field(default=28, ge=14, le=90)


@router.post("/{farm_id}/clinic")
def make_clinic(farm_id: int, body: ClinicIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    ids = set(body.house_ids) if body.house_ids is not None else None
    if ids is not None and ids - {h.id for h in farm.houses}:
        raise HTTPException(422, "이 농장의 계사가 아닙니다")
    mine = worker_houses(db, user)
    if mine is not None:  # 동 담당은 맡은 동만
        ids = mine if ids is None else ids & mine
    out = clinic.build(db, farm, ids, body.days, _now())
    if mine is not None:
        out["all_houses"] = [h for h in out["all_houses"] if h["id"] in mine]
    out["made_by"] = user.name
    audit(db, user.id, "clinic_made", target_farm_id=farm_id, detail={"houses": [h["house"] for h in out["houses"]]})
    db.commit()
    return out


@router.get("/{farm_id}/outlook")
def get_outlook(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    if user.role == "farm_worker":
        raise HTTPException(403, "생산 전망은 농장주와 관리인이 봅니다")
    return outlook.outlook(db, farm, local_today())


@router.get("/{farm_id}/documents")
def get_documents(farm_id: int, start: dt.date = Query(alias="from"), end: dt.date = Query(alias="to"), kinds: str | None = None,
                  user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    if user.role not in ("farm_owner", "farm_manager") and user.role not in BANSUK_ROLES:
        raise HTTPException(403, "점검 서류는 농장주나 관리인이 만듭니다")
    if end < start:
        raise HTTPException(422, "끝 날짜가 시작보다 빠릅니다")
    if (end - start).days > 366:
        raise HTTPException(422, "한 번에 1년까지 뽑을 수 있습니다")
    want = [k for k in (kinds.split(",") if kinds else farmdocs.KINDS) if k in farmdocs.KINDS]
    if not want:
        raise HTTPException(422, "서류를 하나 이상 골라 주세요")
    out = farmdocs.build(db, farm, start, end, want, local_today(), ship=user.role in ("farm_owner", "farm_manager"))
    audit(db, user.id, "documents_made", target_farm_id=farm_id, detail={"from": out["from"], "to": out["to"], "kinds": want})
    db.commit()
    return out
