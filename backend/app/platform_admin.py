"""플랫폼 관리자 계정 만들기 (서버가 있는 컴퓨터에서 직접 실행).

  python -m app.platform_admin admin@example.com "이름" [010-1234-5678]

로그인 아이디는 이메일. 휴대폰 번호는 연락처로만 (선택).
임시 비밀번호(숫자 6자리)를 한 번만 출력한다. 첫 로그인 때 새 비밀번호(영문+숫자 8자 이상)를 정해야 한다.
같은 이메일의 계정이 이미 있으면 바꾸지 않고 멈춘다.
"""
from __future__ import annotations

import sys

from .audit import audit
from .db import SessionLocal
from .models import User
from .security import PLATFORM_ROLE, find_user_by_email, set_contact, set_temp_pin, valid_email


def main(argv: list[str]) -> int:
    if len(argv) < 1:
        print(__doc__)
        return 2
    email, name = argv[0], (argv[1] if len(argv) > 1 else "플랫폼 관리자")
    phone = argv[2] if len(argv) > 2 else None
    if not valid_email(email):
        print("이메일을 확인해 주세요 (예: admin@example.com)")
        return 2
    db = SessionLocal()
    try:
        if find_user_by_email(db, email):
            print("이미 이 이메일로 만든 계정이 있습니다. 다른 이메일을 쓰세요.")
            return 1
        u = User(name=name, role=PLATFORM_ROLE)
        try:
            set_contact(db, u, email, phone)
        except Exception as e:  # noqa: BLE001  (HTTPException: 번호 형식·중복)
            print(getattr(e, "detail", e))
            return 2
        temp = set_temp_pin(u)
        db.add(u)
        db.flush()
        audit(db, None, "user_created", target_user_id=u.id, detail={"role": PLATFORM_ROLE})
        db.commit()
        print(f"플랫폼 관리자 계정을 만들었습니다: {u.email} / 임시 비밀번호 {temp} (7일 안에 첫 로그인)")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
