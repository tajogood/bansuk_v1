"""계정을 만들거나 고친다 (서버가 있는 컴퓨터에서 직접 실행).

  python -m app.account <아이디> --role admin --consultancy <컨설팅사> --name "관리자" --password <비밀번호>
  python -m app.account <아이디> --role farm_owner --farms 가나농장,다라농장 --name "가나그룹" --password <비밀번호>

- 아이디: 영문 아이디(예: bansuk) 또는 이메일. 같은 아이디가 있으면 그 계정을 고친다.
- --consultancy: 컨설팅사 이름(일부만 적어도 됨). 없으면 --create 로 새로 만든다. 컨설팅사 직원(admin 등)에 필요.
- --farms: 농장 이름(일부만 적어도 됨)을 쉼표로. 농장 계정에 필요. 한 이름이 여러 농장에 맞으면 멈춘다.
- --only-new: 이미 있는 아이디면 아무것도 바꾸지 않고 넘어간다 (비밀번호를 바꾼 계정을 되돌리지 않게).
- --password: 바로 쓸 비밀번호 (첫 로그인 때 바꾸라고 하지 않는다). 없으면 임시 비밀번호를 만들어 한 번 보여 준다.
비밀번호는 해시만 저장한다.
"""
from __future__ import annotations

import argparse
import sys

from .audit import audit
from .db import SessionLocal
from .models import Consultancy, Farm, User, UserFarm
from .security import (BANSUK_ROLES, PLATFORM_ROLE, ROLE_LABELS, find_user_by_email, hash_pin,
                       set_contact, set_temp_pin, valid_email)

FARM_ROLES = ("farm_owner", "farm_manager", "farm_worker", "farm_viewer")


def _one(rows: list, what: str, name: str):
    if not rows:
        raise SystemExit(f"{what}을(를) 찾지 못했습니다: {name}")
    exact = [r for r in rows if r.name == name]
    if len(exact) == 1:
        return exact[0]
    if len(rows) > 1:
        raise SystemExit(f"{what} '{name}'이(가) 여럿에 맞습니다: {', '.join(r.name for r in rows)}")
    return rows[0]


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.account", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("login_id")
    ap.add_argument("--role", required=True, choices=[r for r in ROLE_LABELS])
    ap.add_argument("--name")
    ap.add_argument("--consultancy")
    ap.add_argument("--create", action="store_true", help="컨설팅사가 없으면 새로 만든다")
    ap.add_argument("--farms", help="농장 이름(일부)을 쉼표로")
    ap.add_argument("--phone", help="연락처 (선택)")
    ap.add_argument("--password")
    ap.add_argument("--only-new", action="store_true", help="같은 아이디가 이미 있으면 건드리지 않는다 (설치 스크립트용)")
    a = ap.parse_args(argv)
    if not valid_email(a.login_id):
        print("아이디를 확인해 주세요 (영문 소문자·숫자 3자 이상, 또는 이메일)")
        return 2
    db = SessionLocal()
    try:
        if a.only_new and find_user_by_email(db, a.login_id):
            print(f"이미 있는 계정이라 그대로 둡니다: {a.login_id}")
            return 0
        cid = None
        if a.role in BANSUK_ROLES:
            if not a.consultancy:
                raise SystemExit("컨설팅사 직원 계정은 --consultancy 가 필요합니다")
            rows = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
            if not rows and a.create:
                from .consultancies import seed_consultancy

                c = Consultancy(name=a.consultancy, active=True)
                db.add(c)
                db.flush()
                seed_consultancy(db, c.id)  # 기본 백신 목록·규칙
                print(f"컨설팅사를 만들었습니다: {c.name}")
            else:
                c = _one(rows, "컨설팅사", a.consultancy)
            cid = c.id
        farms: list[Farm] = []
        if a.role in FARM_ROLES:
            if not a.farms:
                raise SystemExit("농장 계정은 --farms 가 필요합니다")
            for n in [x.strip() for x in a.farms.split(",") if x.strip()]:
                farms.append(_one(db.query(Farm).filter(Farm.active.is_(True), Farm.name.contains(n)).all(), "농장", n))
        u = find_user_by_email(db, a.login_id)
        made = u is None
        if made:
            u = User(name=a.name or a.login_id, role=a.role, pin_hash="")
            db.add(u)
        if a.name:
            u.name = a.name
        u.role, u.active = a.role, True
        u.consultancy_id = cid if a.role in BANSUK_ROLES else None
        set_contact(db, u, a.login_id, a.phone, email_required=False)
        temp = None
        if a.password:
            u.pin_hash = hash_pin(a.password)
            u.must_change_pin, u.temp_expires_at, u.failed_count, u.locked_until = False, None, 0, None
        elif made:
            temp = set_temp_pin(u)
        db.flush()
        if a.role in FARM_ROLES or a.role == PLATFORM_ROLE:
            db.query(UserFarm).filter_by(user_id=u.id).delete()
            for f in farms:
                db.add(UserFarm(user_id=u.id, farm_id=f.id))
        audit(db, None, "user_created" if made else "user_updated", target_user_id=u.id, detail={"role": a.role, "by": "cli"})
        db.commit()
        where = f" · {db.get(Consultancy, cid).name}" if cid else (f" · {', '.join(f.name for f in farms)}" if farms else "")
        print(f"계정을 {'만들었습니다' if made else '고쳤습니다'}: {u.email} ({ROLE_LABELS.get(a.role, a.role)}{where})"
              + (f" / 임시 비밀번호 {temp}" if temp else ""))
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
