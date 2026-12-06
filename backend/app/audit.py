from __future__ import annotations

from sqlalchemy.orm import Session

from .models import AuditLog


def audit(
    db: Session,
    actor_id: int | None,
    action: str,
    *,
    target_user_id: int | None = None,
    target_farm_id: int | None = None,
    detail: dict | None = None,
) -> None:
    """관리 기록 한 줄. 커밋은 부르는 쪽에서 (같은 트랜잭션으로 남도록). 지금 컨설팅사 범위로 남긴다."""
    from .security import NO_CID, current_cid

    cid = current_cid()
    if target_farm_id is not None:
        from .models import Farm

        f = db.get(Farm, target_farm_id)
        if f is not None:
            cid = f.consultancy_id
    db.add(
        AuditLog(
            actor_id=actor_id,
            consultancy_id=None if cid == NO_CID else cid,
            action=action,
            target_user_id=target_user_id,
            target_farm_id=target_farm_id,
            detail=detail,
        )
    )
