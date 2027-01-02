"""DB 연결 설정.

개발·테스트는 SQLite, 운영은 PostgreSQL을 쓴다. DATABASE_URL 환경변수로 바꾼다.
예) postgresql+psycopg://user:pass@host:5432/bansuk
"""
import os

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///./bansuk.db")

_connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=_connect_args, future=True)
_RealSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
_demo_maker = None


def _demo_session():
    """'농장 데모 둘러보기' 요청은 따로 된 데모 DB로 (app.demo_mode)."""
    global _demo_maker
    if _demo_maker is None:
        from .demo_mode import url

        u = url()
        demo_engine = create_engine(u, future=True, connect_args={"check_same_thread": False} if u.startswith("sqlite") else {})
        _demo_maker = sessionmaker(bind=demo_engine, autoflush=False, expire_on_commit=False)
    return _demo_maker()


def SessionLocal():  # noqa: N802 — 예전 sessionmaker 이름 그대로 (모든 곳이 이걸 부른다)
    from .demo_mode import is_demo
    from .services import flockcode, program_use  # noqa: F401 — 저장할 때 계군 고유번호·프로그램 적용 기록을 맞추는 이벤트 등록

    return _demo_session() if is_demo() else _RealSession()


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
