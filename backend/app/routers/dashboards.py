"""대시보드 편집: 항목 목록, 항목 값, 배치(농장 기본 + 사람마다 바꾼 배치) 저장."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import DashboardLayout, Farm, FarmGroup, User
from ..security import BANSUK_ROLES, accessible_farm_ids, current_cid, current_user, require_farm
from ..services import catalog as cat

router = APIRouter(prefix="/api", tags=["dashboards"])

BOARDS = {"farm_ops", "exec", "flock_status", "stats", "group", "bansuk_home", "benchmark", "biosecurity"}
WIDGET_TYPES = {"kpi", "trend", "houses", "grades", "texts", "weekly", "flow", "treemap", "section"}


def _farm(db: Session, user: User, farm_id: int) -> Farm:
    require_farm(db, user, farm_id)
    f = db.get(Farm, farm_id)
    if not f:
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    return f


@router.get("/farms/{farm_id}/catalog")
def get_catalog(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """이 농장 일보에서 나오는 항목과 실제로 값이 있는지 (대시보드 '항목 추가' 목록)."""
    return cat.catalog(db, _farm(db, user, farm_id))


@router.get("/farms/{farm_id}/series")
def get_series(farm_id: int, keys: str = Query(..., max_length=2000), days: int = 90,
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    """항목의 날짜별 농장 합계와 동별 값."""
    return cat.series(db, _farm(db, user, farm_id), [k.strip() for k in keys.split(",") if k.strip()][:40],
                      days=max(7, min(days, 400)))


# ---------------------------------------------------------------- 배치

class Item(BaseModel):
    i: str = Field(min_length=1, max_length=60)
    type: str
    x: int = Field(ge=0, le=24)
    y: int = Field(ge=0, le=2000)
    w: int = Field(ge=1, le=12)
    h: int = Field(ge=1, le=200)
    metric: str | None = Field(default=None, max_length=40)
    section: str | None = Field(default=None, max_length=40)
    opts: dict[str, Any] | None = None


class LayoutIn(BaseModel):
    v: int = 1
    items: list[Item] = Field(max_length=80)


def _scope_check(db: Session, user: User, scope: str) -> tuple[bool, bool]:
    """(볼 수 있음, 기본 배치를 고칠 수 있음)."""
    bansuk = user.role in BANSUK_ROLES
    if scope == "all":
        return bansuk, user.role == "admin" or user.role == "bansuk_vet"
    kind, _, sid = scope.partition(":")
    if not sid.lstrip("-").isdigit():
        raise HTTPException(400, "잘못된 범위입니다")
    allowed = accessible_farm_ids(db, user)
    if kind == "group" and int(sid) < 0:  # 그룹이 없는 농장 하나 = 그 농장만의 그룹 → 농장 범위와 같게
        kind, sid = "farm", str(-int(sid))
    if kind == "farm":
        fid = int(sid)
        if not db.get(Farm, fid):
            raise HTTPException(404, "농장을 찾을 수 없습니다")
        can_see = fid in allowed
        return can_see, can_see and (bansuk or user.role in ("farm_owner", "farm_manager"))
    if kind == "group":
        g = db.get(FarmGroup, int(sid))
        if not g:
            raise HTTPException(404, "그룹을 찾을 수 없습니다")
        ids = {f.id for f in db.query(Farm).filter(Farm.group_id == g.id, Farm.active.is_(True))}
        mine = ids & allowed
        if bansuk:
            return bool(mine), bool(mine)
        # 그룹 기본 배치는 그 그룹 농장을 모두 볼 수 있는 농장주만
        return bool(mine), bool(ids) and ids <= allowed and user.role == "farm_owner"
    raise HTTPException(400, "잘못된 범위입니다")


def _key(scope: str) -> str:
    """'all'(컨설팅사 전체) 배치는 컨설팅사마다 따로 저장한다."""
    if scope != "all":
        return scope
    cid = current_cid()
    return f"all:c{'-' if cid is None else cid}"


def _row(db: Session, board: str, scope: str, user_id: int | None) -> DashboardLayout | None:
    scope = _key(scope)
    q = db.query(DashboardLayout).filter(DashboardLayout.board == board, DashboardLayout.scope == scope)
    q = q.filter(DashboardLayout.user_id.is_(None)) if user_id is None else q.filter(DashboardLayout.user_id == user_id)
    return q.first()


def _board(board: str) -> str:
    if board not in BOARDS:
        raise HTTPException(404, "없는 대시보드입니다")
    return board


@router.get("/dashboards/{board}")
def get_layout(board: str, scope: str = Query(..., max_length=30), user: User = Depends(current_user),
               db: Session = Depends(get_db)):
    see, edit = _scope_check(db, user, scope)
    if not see:
        raise HTTPException(403, "볼 수 없는 대시보드입니다")
    d = _row(db, _board(board), scope, None)
    m = _row(db, board, scope, user.id)
    return {"default": d.layout if d else None, "mine": m.layout if m else None, "can_edit_default": edit}


@router.put("/dashboards/{board}")
def put_layout(board: str, body: LayoutIn, scope: str = Query(..., max_length=30),
               target: Literal["default", "mine"] = "mine", user: User = Depends(current_user),
               db: Session = Depends(get_db)):
    see, edit = _scope_check(db, user, scope)
    if not see or (target == "default" and not edit):
        raise HTTPException(403, "이 대시보드의 기본 배치를 바꿀 권한이 없습니다")
    for it in body.items:
        if it.type not in WIDGET_TYPES:
            raise HTTPException(400, f"알 수 없는 항목 종류: {it.type}")
        if it.metric and it.metric not in cat.BY_KEY:
            raise HTTPException(400, f"알 수 없는 항목: {it.metric}")
    if len({it.i for it in body.items}) != len(body.items):
        raise HTTPException(400, "같은 항목이 두 번 있습니다")
    uid = None if target == "default" else user.id
    row = _row(db, _board(board), scope, uid)
    data = body.model_dump(exclude_none=True)
    if row:
        row.layout, row.updated_by = data, user.id
    else:
        db.add(DashboardLayout(board=board, scope=_key(scope), user_id=uid, layout=data, updated_by=user.id))
    if target == "default":
        audit(db, user.id, "dashboard_default_saved", detail={"board": board, "scope": scope, "items": len(body.items)})
    db.commit()
    return get_layout(board, scope, user, db)


@router.delete("/dashboards/{board}")
def delete_layout(board: str, scope: str = Query(..., max_length=30), target: Literal["default", "mine"] = "mine",
                  user: User = Depends(current_user), db: Session = Depends(get_db)):
    """내 배치 지우기(농장 기본으로 돌아감) 또는 기본 배치 지우기(처음 구성으로 돌아감)."""
    see, edit = _scope_check(db, user, scope)
    if not see or (target == "default" and not edit):
        raise HTTPException(403, "권한이 없습니다")
    row = _row(db, _board(board), scope, None if target == "default" else user.id)
    if row:
        db.delete(row)
        db.commit()
    return get_layout(board, scope, user, db)
