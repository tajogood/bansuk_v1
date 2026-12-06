"""컨설팅사 단위 초기 설정.

컨설팅사마다 백신 목록과 엔진 규칙을 따로 가진다. 새 컨설팅사에는 기본 백신 제품과 기본 규칙만 넣고,
매뉴얼 프로그램(천등산)은 처음부터 쓰던 기본 컨설팅사에만 넣는다 (프로그램은 각 컨설팅사의 노하우).
"""
from __future__ import annotations

from sqlalchemy.orm import Session

from .models import Consultancy
from .security import consultancy_scope


def default_cid(db: Session) -> int | None:
    """처음부터 쓰던 컨설팅사 (가장 먼저 만든 것). 컨설팅사가 하나도 없으면 None(시험용 묶음)."""
    c = db.query(Consultancy).order_by(Consultancy.id).first()
    return c.id if c else None


def seed_consultancy(db: Session, cid: int | None, *, programs: bool = False) -> None:
    from .services.check_engine import ensure_rules
    from .vaccine_library import ensure_library, ensure_vaccines

    with consultancy_scope(cid):
        if programs:
            ensure_library(db)
        else:
            ensure_vaccines(db)
            db.commit()
        ensure_rules(db)


def seed_all(db: Session) -> None:
    """서버 시작 때: 모든 컨설팅사에 빠진 기본 자료를 채운다 (이미 있는 것은 그대로)."""
    first = default_cid(db)
    ids = [c.id for c in db.query(Consultancy).filter(Consultancy.active.is_(True)).order_by(Consultancy.id)] or [None]
    for cid in ids:
        seed_consultancy(db, cid, programs=cid == first)
