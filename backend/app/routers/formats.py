"""플랫폼 관리자 콘솔: 농장 엑셀 양식 점검.

농장 엑셀을 읽을 때마다 남긴 FormatCheck 를 보여 준다. 양식이 바뀌어 파서가 못 읽거나 일부 항목을 놓치면
여기 '살펴볼 것'으로 남고, 개발자(플랫폼 관리자)가 파서를 고친 뒤 '다시 점검'하거나 새 기준으로 받아들인다.
값(생산 기록)은 보이지 않는다: 이름표·항목 이름, 채워진 비율, 기록 수·기간만.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..importers import LABELS
from ..models import Consultancy, Farm, FormatCheck, User
from ..security import ROLE_LABELS
from ..services import format_check as fc
from .platform import platform_user

router = APIRouter(prefix="/api/platform/formats", tags=["platform"])
OPEN = ("warn", "error")


def _iso(x):
    return x.isoformat() if x else None


def _row(c: FormatCheck, farms: dict, cname: dict, users: dict, bases: dict) -> dict:
    f = farms.get(c.farm_id)
    fp = c.fingerprint or {}
    b = bases.get(c.base_id)
    u = users.get(c.uploaded_by)
    return {
        "id": c.id, "level": c.level, "findings": c.findings or [], "error": c.error,
        "farm": {"id": c.farm_id, "name": f.name if f else "?"},
        "consultancy": cname.get(f.consultancy_id) if f else None,
        "importer": {"code": c.importer, "label": LABELS.get(c.importer, c.importer)},
        "filename": c.filename, "created_at": _iso(c.created_at),
        "uploaded_by": {"name": u.name, "role": ROLE_LABELS.get(u.role, u.role)} if u else None,
        "shape": {"sheets": fp.get("n_sheets"), "rows": fp.get("rows"), "first": fp.get("first"), "last": fp.get("last"),
                  "houses": len(fp.get("houses") or []), "metrics": len(fp.get("metrics") or {}), "labels": len(fp.get("labels") or {})},
        "base": {"id": b.id, "created_at": _iso(b.created_at), "filename": b.filename} if b else None,
        "accepted": c.accepted, "resolved_at": _iso(c.resolved_at), "resolution": c.resolution,
        "can_recheck": bool(c.file_key),
    }


@router.get("")
def overview(show: str = "open", _: User = Depends(platform_user), db: Session = Depends(get_db)):
    farms = {f.id: f for f in db.query(Farm).all()}
    cname = dict(db.query(Consultancy.id, Consultancy.name).all())
    q = db.query(FormatCheck).order_by(FormatCheck.id.desc())
    checks = q.limit(400).all()
    latest: dict[tuple, FormatCheck] = {}
    for c in checks:
        latest.setdefault((c.farm_id, c.importer), c)
    open_ = [c for c in checks if c.level in OPEN and not c.resolved_at]
    rows = open_ if show == "open" else checks[:200]
    ids = {c.uploaded_by for c in rows if c.uploaded_by}
    users = {u.id: u for u in db.query(User).filter(User.id.in_(ids or [0]))}
    bases = {b.id: b for b in db.query(FormatCheck).filter(FormatCheck.id.in_({c.base_id for c in rows if c.base_id} or [0]))}
    # 엑셀 양식이 지정된 농장마다 마지막 점검
    farm_rows = []
    for f in sorted((f for f in farms.values() if f.importer), key=lambda f: (cname.get(f.consultancy_id) or "", f.name)):
        last = latest.get((f.id, f.importer))
        base = fc.baseline(db, f.id, f.importer)
        farm_rows.append({"farm": {"id": f.id, "name": f.name}, "consultancy": cname.get(f.consultancy_id), "active": f.active,
                          "importer": {"code": f.importer, "label": LABELS.get(f.importer, f.importer)},
                          "last": {"id": last.id, "level": last.level, "at": _iso(last.created_at), "filename": last.filename} if last else None,
                          "base_at": _iso(base.created_at) if base else None,
                          "open": sum(1 for c in open_ if c.farm_id == f.id)})
    return {"open": len(open_), "errors": sum(1 for c in open_ if c.level == "error"),
            "farms": farm_rows, "checks": [_row(c, farms, cname, users, bases) for c in rows]}


class ResolveIn(BaseModel):
    resolution: str = Field(pattern="^(accepted|fixed|ignored)$")


def _get(db: Session, cid: int) -> FormatCheck:
    c = db.get(FormatCheck, cid)
    if not c:
        raise HTTPException(404, "점검 기록이 없습니다")
    return c


@router.post("/{check_id}/resolve")
def resolve(check_id: int, body: ResolveIn, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    """accepted: 이 파일의 양식을 새 기준으로 삼음 · fixed: 파서를 고쳤음 · ignored: 문제 아님(기준은 그대로)."""
    c = _get(db, check_id)
    if body.resolution == "accepted":
        if c.level == "error" and not (c.fingerprint or {}).get("rows"):
            raise HTTPException(400, "읽지 못한 파일은 기준으로 삼을 수 없습니다. 파서를 고친 뒤 '다시 점검'해 주세요")
        c.accepted = True
    c.resolved_at, c.resolved_by, c.resolution = fc._now(), me.id, body.resolution
    audit(db, me.id, "format_check_resolved", target_farm_id=c.farm_id, detail={"check": c.id, "resolution": body.resolution})
    db.commit()
    return {"ok": True}


@router.post("/{check_id}/reopen")
def reopen(check_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    c = _get(db, check_id)
    if c.resolution == "accepted":
        c.accepted = False
    c.resolved_at = c.resolved_by = c.resolution = None
    db.commit()
    return {"ok": True}


@router.post("/{check_id}/recheck")
def recheck(check_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    """같은 원본을 지금 파서로 다시 읽어 새 점검을 남긴다 (파서를 고친 뒤 확인용). 기록은 반영하지 않는다."""
    c = _get(db, check_id)
    try:
        new = fc.recheck(db, c, me.id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    if new.level not in OPEN and not c.resolved_at:
        c.resolved_at, c.resolved_by, c.resolution = fc._now(), me.id, "fixed"
    audit(db, me.id, "format_rechecked", target_farm_id=c.farm_id, detail={"check": c.id, "new": new.id, "level": new.level})
    db.commit()
    farms = {c.farm_id: db.get(Farm, c.farm_id)}
    cname = dict(db.query(Consultancy.id, Consultancy.name).all())
    bases = {b.id: b for b in db.query(FormatCheck).filter(FormatCheck.id == new.base_id)} if new.base_id else {}
    return _row(new, farms, cname, {me.id: me}, bases)
