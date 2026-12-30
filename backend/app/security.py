"""로그인, 비밀번호, 토큰, 권한.

- 계정은 반석 관리자가 만든다. 만들 때 쉬운 임시 비밀번호(숫자 6자리)를 주고,
  첫 로그인에서 본인이 새 비밀번호를 정해야 다른 화면을 쓸 수 있다.
- 농장 계정 비밀번호는 숫자 6자리 (현장에서 휴대폰 숫자 키패드로 넣는다).
  반석 계정은 영문과 숫자를 섞은 8자 이상.
- 비밀번호는 scrypt 해시만 저장. 토큰은 SHA-256 값만 저장.
- 5번 연속 틀리면 10분 잠금.
"""
from __future__ import annotations

import contextlib
import contextvars
import datetime as dt
import hashlib
import hmac
import os
import re
import secrets

from fastapi import Depends, Header, HTTPException, Request

from sqlalchemy.orm import Session

from .crypto import blind_index
from .db import get_db
from .models import AuthToken, User, UserFarm

# 컨설팅사 직원 역할 (이름은 처음 쓴 회사 이름을 따랐다). 자기 컨설팅사 농장 전체를 본다.
BANSUK_ROLES = {"bansuk_vet", "bansuk_staff", "admin"}
# 연구원: 같은 컨설팅사 소속이지만 검사 업무(접수함·결과 입력·성적서)와 농장 기본 정보만 본다. 생산 자료는 보지 않는다.
RESEARCHER_ROLE = "lab_researcher"
STAFF_ROLES = BANSUK_ROLES | {RESEARCHER_ROLE}  # 컨설팅사 소속 계정 전체
RESEARCHER_OK = ("/api/auth/", "/api/me", "/api/lab", "/api/notifications")
# 플랫폼 관리자: 컨설팅사를 등록하고 첫 관리자 계정을 만든다. 농장 자료는 보지 않는다.
PLATFORM_ROLE = "platform_admin"
# 농장 쪽 역할: 농장주(전부) · 관리인(단가·수익·직원 관리 빼고 전부) · 동 담당(맡은 동 입력) · 열람(보기만)
FARM_ROLES = {"farm_owner", "farm_manager", "farm_worker", "farm_viewer"}
FARM_STAFF_ROLES = {"farm_manager", "farm_worker", "farm_viewer"}
ROLE_LABELS = {
    "platform_admin": "플랫폼 관리자",
    "admin": "관리자",
    "bansuk_vet": "수의사",
    "lab_researcher": "연구원 (검사실)",
    "bansuk_staff": "직원 (운영)",
    "farm_owner": "농장주",
    "farm_manager": "관리인",
    "farm_worker": "동 담당",
    "farm_viewer": "열람",
}
MAX_FAILS = 5
LOCK_MINUTES = 10
TEMP_PIN_DAYS = 7
TOKEN_DAYS = {r: 180 for r in FARM_ROLES}  # 농장 휴대폰은 오래 유지
TOKEN_DAYS_DEFAULT = 30

_N, _R, _P = 2**14, 8, 1


def now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


# ---------- 비밀번호 ----------

def hash_pin(pin: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(pin.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${salt.hex()}${dk.hex()}"


def verify_pin(pin: str, stored: str) -> bool:
    try:
        parts = stored.split("$")
        if parts[0] == "scrypt":
            _, n, r, p, salt_hex, dk_hex = parts
            dk = hashlib.scrypt(pin.encode(), salt=bytes.fromhex(salt_hex), n=int(n), r=int(r), p=int(p), dklen=32)
        elif parts[0] == "pbkdf2":  # 이전 형식
            _, iters, salt_hex, dk_hex = parts
            dk = hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt_hex), int(iters))
        else:
            return False
        return hmac.compare_digest(dk.hex(), dk_hex)
    except (ValueError, TypeError):
        return False


def temp_pin() -> str:
    """임시 비밀번호: 전화로 불러주기 쉬운 숫자 6자리 (너무 단순한 것은 피함)."""
    while True:
        p = f"{secrets.randbelow(10**6):06d}"
        if not _too_simple_digits(p):
            return p


def _too_simple_digits(p: str) -> bool:
    if len(set(p)) <= 2:
        return True
    diffs = {(int(b) - int(a)) % 10 for a, b in zip(p, p[1:])}
    return len(diffs) == 1  # 123456, 987654 같은 연속


def pin_rule(role: str) -> dict:
    if role in STAFF_ROLES or role == PLATFORM_ROLE:
        return {"kind": "password", "rule": "영문과 숫자를 섞어 8자 이상"}
    return {"kind": "digits6", "rule": "숫자 6자리"}


def check_new_pin(user: User, new: str) -> str | None:
    """새 비밀번호가 규칙에 맞지 않으면 이유를 돌려준다."""
    if user.role in STAFF_ROLES or user.role == PLATFORM_ROLE:
        if len(new) < 8 or not re.search(r"[A-Za-z]", new) or not re.search(r"\d", new):
            return "영문과 숫자를 섞어 8자 이상으로 정해 주세요"
        if user.phone and user.phone[-4:] in new:
            return "휴대폰 번호 뒷자리는 넣지 마세요"
        if user.email and user.email.split("@")[0].lower() in new.lower() and len(user.email.split("@")[0]) >= 4:
            return "로그인 아이디는 넣지 마세요"
    else:
        if not re.fullmatch(r"\d{6}", new):
            return "숫자 6자리로 정해 주세요"
        if _too_simple_digits(new):
            return "같은 숫자 반복이나 123456 같은 연속 숫자는 쓸 수 없습니다"
        if user.phone and new in user.phone:
            return "휴대폰 번호의 일부는 쓸 수 없습니다"
    if verify_pin(new, user.pin_hash):
        return "지금 비밀번호와 다른 것으로 정해 주세요"
    return None


def set_temp_pin(user: User) -> str:
    p = temp_pin()
    user.pin_hash = hash_pin(p)
    user.must_change_pin = True
    user.temp_expires_at = now() + dt.timedelta(days=TEMP_PIN_DAYS)
    user.failed_count = 0
    user.locked_until = None
    return p


# ---------- 이메일·번호, 계정 찾기 ----------

# 로그인 아이디: 이메일 또는 영문 아이디 (영문 소문자로 시작·포함, 숫자·._- 가능, 3~50자. 숫자만은 번호와 헷갈려 안 됨)
EMAIL_RE = re.compile(r"[^@\s]+@[^@\s]+\.[A-Za-z]{2,}")
USERNAME_RE = re.compile(r"(?=[a-z0-9._-]*[a-z])[a-z0-9][a-z0-9._-]{2,49}")
LOGIN_ID_HELP = "아이디를 확인해 주세요 (영문 소문자·숫자 3자 이상, 또는 이메일)"


def normalize_email(email: str) -> str:
    """로그인 아이디 정리 (앞뒤 공백 없애고 소문자). 이름은 예전 그대로 둔다."""
    return (email or "").strip().lower()


def valid_email(email: str) -> bool:
    """로그인 아이디로 쓸 수 있는가 (이메일 또는 영문 아이디)."""
    e = normalize_email(email)
    return len(e) <= 254 and bool(EMAIL_RE.fullmatch(e) or USERNAME_RE.fullmatch(e))


def find_user_by_email(db: Session, email: str) -> User | None:
    return db.query(User).filter_by(email_idx=blind_index("email:" + normalize_email(email))).one_or_none()


def set_contact(db: Session, u: User, email: str | None, phone: str | None, *, email_required: bool = True) -> dict:
    """계정의 이메일(로그인 아이디)과 휴대폰 번호(연락처, 선택)를 확인해 넣는다. 바뀐 것을 돌려준다.
    email/phone 이 None 이면 그대로 둔다. phone 이 '' 이면 지운다."""
    from fastapi import HTTPException

    changed: dict = {}
    if email is not None:
        if not valid_email(email):
            raise HTTPException(400, LOGIN_ID_HELP)
        other = find_user_by_email(db, email)
        if other and other.id != u.id:
            raise HTTPException(409, "이미 이 아이디로 만든 계정이 있습니다")
        if normalize_email(email) != u.email:
            u.set_email(email)
            changed["email"] = True
    elif email_required and not u.email_idx:
        raise HTTPException(400, "로그인에 쓸 아이디를 넣어 주세요")
    if phone is not None:
        if phone.strip() == "":
            if u.phone_idx:
                u.set_phone(None)
                changed["phone"] = True
        else:
            if not valid_phone(phone):
                raise HTTPException(400, "휴대폰 번호를 확인해 주세요 (010으로 시작하는 10~11자리)")
            other = find_user_by_phone(db, phone)
            if other and other.id != u.id:
                raise HTTPException(409, "이미 이 번호로 만든 계정이 있습니다")
            if normalize_phone(phone) != u.phone:
                u.set_phone(phone)
                changed["phone"] = True
    return changed


def find_user_for_login(db: Session, ident: str) -> User | None:
    """로그인 아이디(이메일 또는 영문 아이디)로 찾는다. 아이디를 아직 정하지 않은 예전 계정만 휴대폰 번호로 찾는다."""
    ident = (ident or "").strip()
    if valid_email(ident):
        return find_user_by_email(db, ident)
    if not valid_phone(ident):
        return None
    u = find_user_by_phone(db, ident)
    return u if u and not u.email_idx else None


def normalize_phone(phone: str) -> str:
    return "".join(ch for ch in phone if ch.isdigit())


def valid_phone(phone: str) -> bool:
    return bool(re.fullmatch(r"01\d{8,9}", normalize_phone(phone)))


def find_user_by_phone(db: Session, phone: str) -> User | None:
    p = normalize_phone(phone or "")
    return db.query(User).filter_by(phone_idx=blind_index(p)).one_or_none() if p else None


# ---------- 토큰 ----------

def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def issue_token(db: Session, user: User) -> str:
    token = secrets.token_urlsafe(32)
    days = TOKEN_DAYS.get(user.role, TOKEN_DAYS_DEFAULT)
    db.add(AuthToken(token_hash=_token_hash(token), user_id=user.id, expires_at=now() + dt.timedelta(days=days)))
    db.commit()
    return token


def revoke_tokens(db: Session, user_id: int, keep: str | None = None) -> None:
    q = db.query(AuthToken).filter(AuthToken.user_id == user_id)
    if keep:
        q = q.filter(AuthToken.token_hash != _token_hash(keep))
    q.delete(synchronize_session=False)


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "로그인이 필요합니다")
    return authorization.split(" ", 1)[1].strip()


async def session_user(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> User:
    """로그인만 확인 (비밀번호 바꾸기 전에도 쓸 수 있는 곳: 내 정보, 비밀번호 변경, 로그아웃).

    async인 이유: 여기서 정한 컨설팅사 범위(_cid)가 이 요청의 화면 함수까지 이어지게 하려고.
    (동기 의존성은 별도 스레드에서 돌아 거기서 바꾼 값이 돌아오지 않는다.)"""
    row = db.get(AuthToken, _token_hash(_bearer(authorization)))
    if not row or row.expires_at < now():
        raise HTTPException(401, "로그인이 만료되었습니다. 다시 로그인해 주세요")
    user = db.get(User, row.user_id)
    if not user or not user.active:
        raise HTTPException(401, "사용할 수 없는 계정입니다")
    _cid.set(user_cid(db, user))
    return user


VIEWER_WRITE_OK = ("/api/auth/", "/api/notifications", "/api/dashboards/")  # 대시보드는 내 화면 배치만 (기본 배치는 라우터에서 막음)


PLATFORM_OK = ("/api/auth/", "/api/platform/", "/api/references-template")


def current_user(request: Request, user: User = Depends(session_user)) -> User:
    """일반 화면용: 임시 비밀번호 상태면 막는다. 열람 계정은 바꾸는 요청을 모두 막는다."""
    if user.must_change_pin:
        raise HTTPException(403, detail={"code": "pin_change_required", "message": "새 비밀번호를 정해야 합니다"})
    if not user.email_idx:
        raise HTTPException(403, detail={"code": "email_required", "message": "로그인에 쓸 아이디를 먼저 정해 주세요"})
    if user.role == PLATFORM_ROLE and not request.url.path.startswith(PLATFORM_OK):
        raise HTTPException(403, "플랫폼 관리자는 컨설팅사 관리 화면만 쓸 수 있습니다")
    if user.role == RESEARCHER_ROLE and not request.url.path.startswith(RESEARCHER_OK):
        raise HTTPException(403, "연구원 계정은 검사 업무 화면만 쓸 수 있습니다")
    if (user.role == "farm_viewer" and request.method not in ("GET", "HEAD", "OPTIONS")
            and not request.url.path.startswith(VIEWER_WRITE_OK)):
        raise HTTPException(403, "열람 계정은 볼 수만 있습니다")
    return user


def admin_user(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(403, "컨설팅사 관리자만 쓸 수 있습니다")
    return user


# ---------- 농장 권한 ----------

# ---------- 컨설팅사 범위 ----------
# 요청마다 로그인한 사람의 컨설팅사 id. 공유 자료(백신 목록·프로그램·규칙·공급처·신호·그룹)는
# 이 값으로 거른다. None은 '소속 없음' 묶음(시험용)이고, NO_CID는 아무것도 맞지 않는다.
# 요청 밖(주기 작업·초기 설정)에서는 consultancy_scope()로 정해 준다.
NO_CID = -1
_cid: contextvars.ContextVar[int | None] = contextvars.ContextVar("consultancy", default=None)


def user_cid(db: Session, user: User) -> int | None:
    if user.role == PLATFORM_ROLE:
        return NO_CID
    if user.role in STAFF_ROLES:
        return user.consultancy_id
    from .models import Farm

    row = (db.query(Farm.consultancy_id).join(UserFarm, UserFarm.farm_id == Farm.id)
           .filter(UserFarm.user_id == user.id).order_by(Farm.id).first())
    return row[0] if row else NO_CID


def current_cid() -> int | None:
    return _cid.get()


def cid_eq(col, cid: int | None = ...):
    """col이 지금 컨설팅사와 같다는 조건 (None끼리는 IS NULL로 비교)."""
    c = _cid.get() if cid is ... else cid
    return col.is_(None) if c is None else col == c


@contextlib.contextmanager
def consultancy_scope(cid: int | None):
    tok = _cid.set(cid)
    try:
        yield
    finally:
        _cid.reset(tok)


def set_scope(cid: int | None) -> None:
    """이 요청의 남은 처리를 cid 컨설팅사 범위로 (특정 농장을 다룰 때 그 농장의 컨설팅사로 맞춘다)."""
    _cid.set(cid)


def consultancy_farm_ids(db: Session, cid: int | None) -> set[int]:
    from .models import Farm

    if cid == NO_CID:
        return set()
    return {i for (i,) in db.query(Farm.id).filter(cid_eq(Farm.consultancy_id, cid))}


def owned(db: Session, model, obj_id, msg: str = "찾을 수 없습니다"):
    """지금 컨설팅사의 것만 꺼낸다 (다른 컨설팅사 것은 없는 것처럼 404)."""
    o = db.get(model, obj_id) if obj_id is not None else None
    if o is None or o.consultancy_id != current_cid():
        raise HTTPException(404, msg)
    return o


def require_own_farm(db: Session, farm_id: int | None) -> None:
    """프로그램·신호 등에 적는 농장이 지금 컨설팅사 농장인지."""
    if farm_id is not None and farm_id not in consultancy_farm_ids(db, current_cid()):
        raise HTTPException(404, "농장을 찾을 수 없습니다")


def staff_filter(cid: int | None = ...):
    """컨설팅사 직원 계정 조건 (기본: 지금 컨설팅사)."""
    from sqlalchemy import and_

    return and_(User.role.in_(BANSUK_ROLES), cid_eq(User.consultancy_id, cid))


def farm_cid(db: Session, farm_id: int | None) -> int | None:
    from .models import Farm

    f = db.get(Farm, farm_id) if farm_id else None
    return f.consultancy_id if f else NO_CID


def accessible_farm_ids(db: Session, user: User) -> set[int]:
    """볼 수 있는 농장 id. 컨설팅사 직원은 자기 컨설팅사 농장 전체, 농장 쪽 계정은 연결된 농장."""
    if user.role == PLATFORM_ROLE:
        return set()
    if user.role in STAFF_ROLES:
        return consultancy_farm_ids(db, user.consultancy_id)
    return {r.farm_id for r in db.query(UserFarm).filter(UserFarm.user_id == user.id)}


def managed_farm_ids(db: Session, user: User) -> set[int]:
    """운영 화면(현황·성적 비교·그룹·방역·접종)에 나오는 농장: 볼 수 있는 농장 중 '검사만 의뢰'한 농장을 뺀 것.
    검사만 의뢰한 농장은 성적서를 가져오며 생긴 의뢰처라 사양 기록이 없다 — 검사 화면에서만 다룬다."""
    from .models import Farm

    ids = accessible_farm_ids(db, user)
    if not ids:
        return ids
    lab_only = {i for (i,) in db.query(Farm.id).filter(Farm.id.in_(ids), Farm.contract_type == "test_only")}
    return ids - lab_only


def require_farm(db: Session, user: User, farm_id: int) -> None:
    if farm_id not in accessible_farm_ids(db, user):
        raise HTTPException(403, "이 농장에 대한 권한이 없습니다")
    from .models import Farm

    f = db.get(Farm, farm_id)
    if f is not None:
        set_scope(f.consultancy_id)


def require_manage(db: Session, user: User, farm_id: int) -> None:
    """계군·출하·기준 정보처럼 농장 운영을 바꾸는 일: 반석, 농장주, 관리인."""
    require_farm(db, user, farm_id)
    if user.role not in BANSUK_ROLES and user.role not in ("farm_owner", "farm_manager"):
        raise HTTPException(403, "농장주나 관리인만 할 수 있습니다")


def require_owner(db: Session, user: User, farm_id: int) -> None:
    """단가·수익·직원 관리: 농장주만 (반석도 볼 수 없다)."""
    require_farm(db, user, farm_id)
    if user.role != "farm_owner":
        raise HTTPException(403, "농장주만 볼 수 있습니다")


def sees_prices(user: User) -> bool:
    """출하 단가·금액: 농장주와 관리인. 반석과 다른 직원에게는 숨긴다."""
    return user.role in ("farm_owner", "farm_manager")


def worker_houses(db: Session, user: User) -> set[int] | None:
    """동 담당이면 맡은 계사 id, 아니면 None(제한 없음)."""
    if user.role != "farm_worker":
        return None
    from .models import UserHouse

    return {r.house_id for r in db.query(UserHouse).filter(UserHouse.user_id == user.id)}


def require_house_write(db: Session, user: User, farm_id: int, house_id: int) -> None:
    require_farm(db, user, farm_id)
    allowed = worker_houses(db, user)
    if allowed is not None and house_id not in allowed:
        raise HTTPException(403, "맡은 계사만 입력할 수 있습니다")
