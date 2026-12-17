"""'농장 데모 둘러보기': 로그인 없이 가상 농장의 농장주 화면을 본다 (app.demo_mode)."""
from __future__ import annotations

import secrets

from fastapi import APIRouter, HTTPException

from .. import demo_mode

router = APIRouter(prefix="/api/demo", tags=["demo"])


@router.get("")
def available():
    return {"available": demo_mode.enabled()}


@router.post("/start")
def start():
    if not demo_mode.enabled():
        raise HTTPException(404, "데모를 쓸 수 없습니다")
    from ..db import SessionLocal
    from ..models import AuthToken, User
    from ..security import _token_hash, now
    from .auth import _me

    import datetime as dt

    tok = demo_mode.set_demo(True)  # 이 요청 안에서만 데모 DB
    try:
        with SessionLocal() as db:
            user = (db.query(User).filter(User.role == "farm_owner", User.active.is_(True))
                    .order_by(User.id).first())
            if user is None:
                raise HTTPException(503, "데모 자료를 준비하고 있습니다. 잠시 뒤에 다시 해 주세요")
            token = demo_mode.TOKEN_PREFIX + secrets.token_urlsafe(24)
            db.add(AuthToken(token_hash=_token_hash(token), user_id=user.id, expires_at=now() + dt.timedelta(hours=12)))
            db.commit()
            return {"token": token, "demo": True, **_me(db, user)}
    finally:
        demo_mode.reset(tok)
