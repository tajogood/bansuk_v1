"""서버를 처음 띄울 때 반석 관리자 계정을 만든다.

관리자가 한 명도 없을 때만 동작한다. 로그인 이메일(BANSUK_ADMIN_EMAIL)과 이름은 환경변수로 정하고,
예전 설치처럼 BANSUK_ADMIN_PHONE 만 있으면 그 번호로 만든다 (첫 로그인 때 이메일을 등록한다).
임시 비밀번호는 BANSUK_ADMIN_INITIAL_PIN 이 있으면 그것을, 없으면 새로 만들어
서버 로그에 한 번만 출력한다. 첫 로그인에서 새 비밀번호를 정해야 한다.
"""
from __future__ import annotations

import logging
import os

from sqlalchemy.orm import Session

from .audit import audit
from .models import User
from .security import find_user_by_email, find_user_by_phone, hash_pin, set_contact, set_temp_pin, valid_email, valid_phone

log = logging.getLogger("bansuk")


def ensure_admin(db: Session) -> str | None:
    if db.query(User).filter(User.role.in_(("admin", "platform_admin")), User.active.is_(True)).first():
        return None
    from .consultancies import default_cid

    cid = default_cid(db)
    email = os.environ.get("BANSUK_ADMIN_EMAIL", "").strip()
    phone = os.environ.get("BANSUK_ADMIN_PHONE", "").strip()
    name = os.environ.get("BANSUK_ADMIN_NAME", "관리자")
    if not email and not phone:
        email = "admin@example.com"
    if email and not valid_email(email):
        raise RuntimeError("BANSUK_ADMIN_EMAIL 형식이 맞지 않습니다")
    if phone and not valid_phone(phone):
        raise RuntimeError("BANSUK_ADMIN_PHONE 형식이 맞지 않습니다")
    u = (find_user_by_email(db, email) if email else None) or (find_user_by_phone(db, phone) if phone else None)
    if u:  # 같은 이메일·번호의 계정이 있으면 관리자로 올림
        u.role, u.active, u.consultancy_id = "admin", True, cid
    else:
        u = User(name=name, role="admin", consultancy_id=cid)
        db.add(u)
    set_contact(db, u, email or None, phone or None, email_required=False)
    temp = set_temp_pin(u)
    given = os.environ.get("BANSUK_ADMIN_INITIAL_PIN")
    if given:
        u.pin_hash = hash_pin(given)
        temp = None
    db.flush()
    audit(db, None, "admin_bootstrap", target_user_id=u.id)
    db.commit()
    msg = f"관리자 계정을 만들었습니다: {email or phone}"
    msg += f", 임시 비밀번호 {temp} (첫 로그인 때 바꿔야 함)" if temp else " (임시 비밀번호는 BANSUK_ADMIN_INITIAL_PIN)"
    log.warning(msg)
    print(msg, flush=True)
    return temp
