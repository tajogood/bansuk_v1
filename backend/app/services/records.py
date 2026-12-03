"""방역·투약 기록: 휴약 계산."""
from __future__ import annotations

import datetime as dt

from sqlalchemy.orm import Session

from ..models import House, MedicationLog


def withdrawal_until(m: MedicationLog) -> dt.date:
    """이 날짜 '이후'의 계란부터 출고할 수 있다 (마지막 투약일 + 휴약일수)."""
    return m.end_date + dt.timedelta(days=m.withdrawal_days or 0)


def active_withdrawals(db: Session, farm_id: int, day: dt.date) -> list[dict]:
    """오늘 기준 휴약 중(투약 중 포함)인 기록. 동별로 가장 늦게 끝나는 날을 함께 준다."""
    names = {h.id: h.name for h in db.query(House).filter(House.farm_id == farm_id)}
    out = []
    for m in db.query(MedicationLog).filter(MedicationLog.farm_id == farm_id, MedicationLog.start_date <= day,
                                            MedicationLog.end_date >= day - dt.timedelta(days=400)):
        until = withdrawal_until(m)
        if until < day:
            continue
        out.append({"id": m.id, "medicine": m.medicine_name, "house_ids": list(m.house_ids or []),
                    "houses": [names.get(i, "?") for i in (m.house_ids or [])],
                    "end_date": m.end_date.isoformat(), "until": until.isoformat(),
                    "dosing": m.end_date >= day, "days_left": (until - day).days})
    out.sort(key=lambda x: x["until"], reverse=True)
    return out


def house_withdrawals(items: list[dict]) -> dict[int, str]:
    """동 id → 휴약 끝나는 날 (가장 늦은 것)."""
    res: dict[int, str] = {}
    for w in items:
        for hid in w["house_ids"]:
            if hid not in res or w["until"] > res[hid]:
                res[hid] = w["until"]
    return res
