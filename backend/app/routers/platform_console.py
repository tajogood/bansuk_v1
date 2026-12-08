"""플랫폼 관리자 콘솔: 운영 현황(개요), 전체 계정, 시스템 상태, 변경 기록.

플랫폼 관리자는 플랫폼을 운영·개발하는 사람이다. 컨설팅사별 이용 현황(숫자)과 계정·시스템은 보지만,
농장의 생산 기록 내용·단가·수익·백신 프로그램 내용은 보지 않는다 (숫자 집계만).
"""
from __future__ import annotations

import datetime as dt
import os
import platform as pyplatform
import subprocess
import time
from collections import Counter, defaultdict
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, text
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import engine, get_db
from ..models import AuditLog, Consultancy, DailyRecord, Farm, Flock, House, ReferenceSet, User, UserFarm
from ..security import BANSUK_ROLES, PLATFORM_ROLE, ROLE_LABELS, now, revoke_tokens, set_temp_pin
from .platform import platform_user

router = APIRouter(prefix="/api/platform", tags=["platform"])
STARTED = time.time()
FARM_ROLES = ("farm_owner", "farm_manager", "farm_worker", "farm_viewer")
ACCOUNT_ACTIONS = {"consultancy_created", "consultancy_updated", "user_created", "user_updated", "user_unlocked", "staff_created",
                   "staff_updated", "staff_pin_reset", "pin_reset", "pin_set", "email_set", "farm_created", "farm_updated"}


def _iso(x) -> str | None:
    return x.isoformat() if x else None


def _status(u: User) -> str:
    if not u.active:
        return "inactive"
    if u.locked_until and u.locked_until > now():
        return "locked"
    if u.must_change_pin:
        return "expired" if u.temp_expires_at and u.temp_expires_at < now() else "temp"
    if not u.email_idx:
        return "no_id"
    return "active"


def _user_cids(db: Session) -> dict[int, int | None]:
    """계정마다 소속 컨설팅사 (직원은 소속, 농장 계정은 연결된 첫 농장의 컨설팅사)."""
    farm_cid = dict(db.query(Farm.id, Farm.consultancy_id).all())
    first_farm: dict[int, int] = {}
    for uid, fid in db.query(UserFarm.user_id, UserFarm.farm_id).order_by(UserFarm.farm_id):
        first_farm.setdefault(uid, fid)
    out = {}
    for u in db.query(User.id, User.role, User.consultancy_id):
        if u.role == PLATFORM_ROLE:
            out[u.id] = None
        elif u.role in BANSUK_ROLES:
            out[u.id] = u.consultancy_id
        else:
            out[u.id] = farm_cid.get(first_farm.get(u.id))
    return out


@router.get("/overview")
def overview(_: User = Depends(platform_user), db: Session = Depends(get_db)):
    today = dt.date.today()
    week_ago = today - dt.timedelta(days=7)
    cons = db.query(Consultancy).order_by(Consultancy.id).all()
    farms = db.query(Farm).all()
    farm_cid = {f.id: f.consultancy_id for f in farms}
    ucid = _user_cids(db)
    users = db.query(User).all()
    rec7 = Counter()
    for fid, n in db.query(DailyRecord.farm_id, func.count()).filter(DailyRecord.date >= week_ago).group_by(DailyRecord.farm_id):
        rec7[farm_cid.get(fid)] += n
    last_rec: dict[int | None, dt.date] = {}
    for fid, d in db.query(DailyRecord.farm_id, func.max(DailyRecord.date)).group_by(DailyRecord.farm_id):
        c = farm_cid.get(fid)
        if d and (c not in last_rec or d > last_rec[c]):
            last_rec[c] = d
    per = defaultdict(lambda: {"staff": 0, "farm_users": 0, "last_login": None})
    for u in users:
        c = ucid.get(u.id)
        if u.role in BANSUK_ROLES:
            per[c]["staff"] += 1
        elif u.role in FARM_ROLES:
            per[c]["farm_users"] += 1
        if u.last_login_at and (per[c]["last_login"] is None or u.last_login_at > per[c]["last_login"]):
            per[c]["last_login"] = u.last_login_at
    rows = []
    for c in cons:
        p = per[c.id]
        rows.append({"id": c.id, "name": c.name, "active": c.active,
                     "farms": sum(1 for f in farms if f.consultancy_id == c.id and f.active),
                     "staff": p["staff"], "farm_users": p["farm_users"], "records_7d": rec7.get(c.id, 0),
                     "last_record": _iso(last_rec.get(c.id)), "last_login": _iso(p["last_login"])})
    st = Counter(_status(u) for u in users)
    recent = sorted([u for u in users if u.last_login_at], key=lambda u: u.last_login_at, reverse=True)[:8]
    cname = {c.id: c.name for c in cons}
    total_rec = db.query(func.count(DailyRecord.id)).scalar() or 0
    return {
        "totals": {
            "consultancies": sum(1 for c in cons if c.active), "consultancies_all": len(cons),
            "farms": sum(1 for f in farms if f.active), "houses": db.query(func.count(House.id)).scalar() or 0,
            "flocks_active": db.query(func.count(Flock.id)).filter(Flock.status != "closed").scalar() or 0,
            "users": len(users), "users_active": sum(1 for u in users if u.active),
            "staff": sum(1 for u in users if u.role in BANSUK_ROLES), "farm_users": sum(1 for u in users if u.role in FARM_ROLES),
            "platform": sum(1 for u in users if u.role == PLATFORM_ROLE),
            "records": total_rec, "records_7d": sum(rec7.values()),
            "logins_7d": sum(1 for u in users if u.last_login_at and u.last_login_at.date() >= week_ago),
        },
        "status": dict(st),
        "consultancies": rows,
        "recent_logins": [{"name": u.name, "login": u.email or None, "role_label": ROLE_LABELS.get(u.role, u.role),
                           "consultancy": cname.get(ucid.get(u.id)), "at": _iso(u.last_login_at)} for u in recent],
    }


@router.get("/users")
def users(q: str = "", role: str = "", cid: int | None = None, _: User = Depends(platform_user), db: Session = Depends(get_db)):
    ucid = _user_cids(db)
    cname = dict(db.query(Consultancy.id, Consultancy.name).all())
    fname = dict(db.query(Farm.id, Farm.name).all())
    farms_of = defaultdict(list)
    for uid, fid in db.query(UserFarm.user_id, UserFarm.farm_id):
        farms_of[uid].append(fname.get(fid))
    out = []
    ql = q.strip().lower()
    for u in db.query(User).order_by(User.role, User.name):
        c = ucid.get(u.id)
        if role == "staff" and u.role not in BANSUK_ROLES:
            continue
        if role == "farm" and u.role not in FARM_ROLES:
            continue
        if role == "platform" and u.role != PLATFORM_ROLE:
            continue
        if cid is not None and c != cid:
            continue
        row = {"id": u.id, "name": u.name, "login": u.email or None, "phone": u.phone or None, "role": u.role,
               "role_label": ROLE_LABELS.get(u.role, u.role), "consultancy_id": c, "consultancy": cname.get(c),
               "farms": [x for x in farms_of.get(u.id, []) if x], "status": _status(u),
               "last_login_at": _iso(u.last_login_at), "created_at": _iso(u.created_at)}
        if ql and ql not in " ".join(str(v) for v in (u.name, row["login"], row["phone"], row["consultancy"], *row["farms"])).lower():
            continue
        out.append(row)
    return {"users": out, "roles": ROLE_LABELS}


def _user(db: Session, user_id: int) -> User:
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "계정이 없습니다")
    return u


@router.post("/users/{user_id}/reset-pin")
def reset_pin(user_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    u = _user(db, user_id)
    if u.id == me.id:
        raise HTTPException(400, "자기 비밀번호는 '비밀번호 바꾸기'로 바꿔 주세요")
    temp = set_temp_pin(u)
    revoke_tokens(db, u.id)
    audit(db, me.id, "pin_reset", target_user_id=u.id, detail={"by": "platform"})
    db.commit()
    return {"temp_pin": temp, "login": u.email or u.phone}


@router.post("/users/{user_id}/unlock")
def unlock(user_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    u = _user(db, user_id)
    u.locked_until, u.failed_count = None, 0
    audit(db, me.id, "user_unlocked", target_user_id=u.id, detail={"by": "platform"})
    db.commit()
    return {"ok": True}


class ActiveIn(BaseModel):
    active: bool


@router.post("/users/{user_id}/active")
def set_active(user_id: int, body: ActiveIn, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    u = _user(db, user_id)
    if u.id == me.id and not body.active:
        raise HTTPException(400, "자기 계정은 끌 수 없습니다")
    if u.role == PLATFORM_ROLE and not body.active:
        left = db.query(func.count(User.id)).filter(User.role == PLATFORM_ROLE, User.active.is_(True), User.id != u.id).scalar()
        if not left:
            raise HTTPException(400, "플랫폼 관리자가 한 명은 남아 있어야 합니다")
    u.active = body.active
    if not body.active:
        revoke_tokens(db, u.id)
    audit(db, me.id, "user_updated", target_user_id=u.id, detail={"active": body.active, "by": "platform"})
    db.commit()
    return {"ok": True}


def _git(*args: str) -> str | None:
    try:
        root = Path(__file__).resolve().parents[3]
        r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=3)
        return r.stdout.strip() or None if r.returncode == 0 else None
    except Exception:  # noqa: BLE001
        return None


def _dir_size(p: Path) -> tuple[int, int]:
    n = size = 0
    if p.exists():
        for f in p.rglob("*"):
            if f.is_file():
                n += 1
                size += f.stat().st_size
    return n, size


@router.get("/system")
def system(_: User = Depends(platform_user), db: Session = Depends(get_db)):
    from ..storage import _DIR as STORAGE_DIR

    try:
        rev = db.execute(text("select version_num from alembic_version")).scalar()
    except Exception:  # noqa: BLE001
        db.rollback()
        rev = None
    tables = {}
    for name, model in (("계정", User), ("컨설팅사", Consultancy), ("농장", Farm), ("계사", House), ("계군", Flock),
                        ("일일 기록", DailyRecord), ("변경 기록", AuditLog)):
        tables[name] = db.query(func.count(model.id)).scalar() or 0
    refs = db.query(ReferenceSet).all()
    newest = lambda rows: _iso(max((r.computed_at or r.created_at for r in rows if (r.computed_at or r.created_at)), default=None))  # noqa: E731
    files, size = _dir_size(Path(STORAGE_DIR))
    return {
        "version": {"commit": _git("rev-parse", "--short", "HEAD"), "commit_date": _git("log", "-1", "--format=%cI"),
                    "message": _git("log", "-1", "--format=%s"), "branch": _git("rev-parse", "--abbrev-ref", "HEAD")},
        "runtime": {"python": pyplatform.python_version(), "os": f"{pyplatform.system()} {pyplatform.release()}",
                    "db": engine.dialect.name, "migration": rev, "env": os.environ.get("BANSUK_ENV", "development"),
                    "started_at": dt.datetime.fromtimestamp(STARTED, dt.timezone.utc).isoformat(),
                    "uptime_s": int(time.time() - STARTED)},
        "tables": tables,
        "storage": {"files": files, "bytes": size},
        "jobs": {
            "breeder_tables": sum(1 for r in refs if r.kind == "official" and r.active),
            "data_refs": sum(1 for r in refs if r.kind == "data" and r.active), "data_refs_at": newest([r for r in refs if r.kind == "data"]),
            "farm_models": sum(1 for r in refs if r.kind == "model" and r.active),
            "farm_models_tried": len({r.farm_id for r in refs if r.kind == "model"}),
            "farm_models_at": newest([r for r in refs if r.kind == "model"]),
        },
    }


@router.get("/audit")
def audit_log(cid: int | None = None, action: str = "", limit: int = Query(200, le=1000),
              _: User = Depends(platform_user), db: Session = Depends(get_db)):
    q = db.query(AuditLog).order_by(AuditLog.id.desc())
    if cid is not None:
        q = q.filter(AuditLog.consultancy_id == cid)
    if action:
        q = q.filter(AuditLog.action == action)
    rows = q.limit(limit).all()
    ids = {r.actor_id for r in rows} | {r.target_user_id for r in rows}
    names = dict(db.query(User.id, User.name).filter(User.id.in_([i for i in ids if i] or [0])).all())
    fname = dict(db.query(Farm.id, Farm.name).all())
    cname = dict(db.query(Consultancy.id, Consultancy.name).all())
    actions = [a for (a,) in db.query(AuditLog.action).distinct().order_by(AuditLog.action)]
    return {"actions": actions, "roles": ROLE_LABELS, "rows": [{
        "id": r.id, "at": _iso(r.at), "action": r.action, "actor": names.get(r.actor_id) if r.actor_id else None,
        "consultancy": cname.get(r.consultancy_id), "target_user": names.get(r.target_user_id),
        "target_farm": fname.get(r.target_farm_id),
        # 계정·컨설팅사 작업만 내용을 보여 준다. 농장 작업(기록·단가·백신 등)은 무엇을 했는지만 남기고 내용은 숨긴다
        "detail": (r.detail or {}) if r.action in ACCOUNT_ACTIONS else {},
    } for r in rows]}
