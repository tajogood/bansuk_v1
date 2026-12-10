"""관리 농장 주변 발생: 나라 공식 발생(검역본부) + 다른 컨설팅사 발생.

가까운 정도는 행정구역으로 본다 (농장 좌표가 대부분 없어서 거리 대신):
  sigungu  관리 농장과 같은 시·군
  sido     같은 시·도
  None     그 밖
다른 컨설팅사 발생은 지역·질병·날짜·확인 여부만 보인다 (농장·컨설팅사 이름 없음).
공식 발생은 농장주 이름·번지 없이 읍·면·동까지만 저장·표시한다.
"""
from __future__ import annotations

import datetime as dt
from collections import Counter

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..db import get_db
from ..lab_catalog import DISEASE_LABELS
from ..models import Farm, JobStatus, OfficialOutbreak, User
from ..security import BANSUK_ROLES, accessible_farm_ids, current_user
from ..services import official_outbreaks
from .epidemic import collect

router = APIRouter(prefix="/api", tags=["outbreaks"])
NOTIFIABLE = {"hpai", "lpai", "nd", "fowl_typhoid", "aiv"}


def _farm_places(db: Session, farm_ids: set[int]) -> list[tuple[str, str, str]]:
    """(농장 이름, 시·도, 시·군) — region 이 '충남 논산' 꼴."""
    out = []
    for f in db.query(Farm).filter(Farm.id.in_(farm_ids or [0]), Farm.active.is_(True)):
        toks = (f.region or "").split()
        if toks:
            out.append((f.name, toks[0], toks[1] if len(toks) > 1 else ""))
    return out


def _near(places, sido: str | None, sigungu: str | None) -> tuple[str | None, list[str]]:
    if not sido:
        return None, []
    same_sgg = [n for n, s, g in places if s == sido and g and sigungu and (g == sigungu or g.startswith(sigungu) or sigungu.startswith(g))]
    if same_sgg:
        return "sigungu", same_sgg
    same_sido = [n for n, s, _ in places if s == sido]
    return ("sido", same_sido) if same_sido else (None, [])


def around(db: Session, user: User, days: int = 60, today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    start = today - dt.timedelta(days=days - 1)
    staff = user.role in BANSUK_ROLES
    places = _farm_places(db, accessible_farm_ids(db, user))

    official = []
    for o in (db.query(OfficialOutbreak)
              .filter(OfficialOutbreak.poultry.is_(True), OfficialOutbreak.occurred_on >= start, OfficialOutbreak.occurred_on <= today)
              .order_by(OfficialOutbreak.occurred_on.desc())):
        near, farms = _near(places, o.sido, o.sigungu)
        row = {"id": o.id, "date": o.occurred_on.isoformat(), "disease": o.disease, "disease_name": o.disease_name,
               "species": o.species, "place": o.place, "sido": o.sido, "sigungu": o.sigungu, "heads": o.heads,
               "agency": o.agency, "ceased_on": o.ceased_on.isoformat() if o.ceased_on else None, "near": near,
               "notifiable": o.disease in NOTIFIABLE}
        if staff:
            row["farms"] = farms
        official.append(row)

    shared = []
    for e in collect(db, start, today, scope="all"):
        if e["own"]:
            continue
        near, farms = _near(places, e["region"], e["sigungu"])
        row = {"date": e["date"].isoformat(), "disease": e["disease"], "disease_name": DISEASE_LABELS.get(e["disease"], e["disease"]),
               "sido": e["region"] or None, "sigungu": e["sigungu"] or None, "confirmed": e["confirmed"], "source": e["source"],
               "near": near, "notifiable": e["disease"] in NOTIFIABLE}
        if staff:
            row["farms"] = farms
        shared.append(row)
    shared.sort(key=lambda r: r["date"], reverse=True)

    rank = {"sigungu": 0, "sido": 1, None: 2}
    official.sort(key=lambda r: (rank[r["near"]], -int(r["date"].replace("-", ""))))
    shared.sort(key=lambda r: (rank[r["near"]], -int(r["date"].replace("-", ""))))
    job = db.get(JobStatus, "official")
    last = db.query(func.max(OfficialOutbreak.fetched_at)).scalar()
    return {
        "days": days, "from": start.isoformat(), "to": today.isoformat(),
        "official_configured": official_outbreaks.enabled(),
        "official_synced_at": last.isoformat() if last else None,
        "official_error": job.last_error if job and job.last_error_at and (not job.last_ok_at or job.last_error_at > job.last_ok_at) else None,
        "official": official[:300], "shared": shared[:300],
        "summary": {
            "official": len(official), "official_near": sum(1 for r in official if r["near"]),
            "official_sigungu": sum(1 for r in official if r["near"] == "sigungu"),
            "official_diseases": [{"name": n, "count": c} for n, c in Counter(r["disease_name"] for r in official).most_common(6)],
            "shared": len(shared), "shared_near": sum(1 for r in shared if r["near"]),
            "shared_sigungu": sum(1 for r in shared if r["near"] == "sigungu"),
        },
    }


@router.get("/outbreaks/around")
def outbreaks_around(days: int = Query(60, ge=7, le=365), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return around(db, user, days)
