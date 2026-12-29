"""검사 접수번호 자동 매기기: {기관}{연도 2자리}-{분야}-{4자리}. 예) BS26-PCR-0050

- 분야별로 해마다 1번부터 따로 센다. PCR과 실시간 PCR은 같이, ELISA 항체가와 혈청 분포표도 같이, 세균은 따로.
- 한 번에 접수한 같은 분야 검사들은 번호 하나를 같이 쓴다 (예: 같은 시료의 APV·IBV·AIV PCR).
- 다음 번호는 그 컨설팅사가 지금까지 쓴 번호(엑셀에서 가져온 것 포함) 중 가장 큰 것 + 1.
- 기관 약자와 분야 글자는 성적서 양식 설정(LabLetterhead.numbering)에서 바꾼다.
"""
from __future__ import annotations

import datetime as dt
import re

from sqlalchemy.orm import Session

from ..models import Consultancy, LabLetterhead, LabSubmission

GROUPS = ("pcr", "serology", "culture", "other")
DEFAULT = {"prefix": "", "pcr": "PCR", "serology": "SERO", "culture": "Bact", "other": "ETC"}
WIDTH = 4


def settings(db: Session, cid: int | None) -> dict:
    lh = db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == cid).first() if cid else None
    return {**DEFAULT, **{k: v for k, v in ((lh.numbering if lh else None) or {}).items() if k in DEFAULT and v is not None}}


def head(db: Session, cid: int | None, kind: str, day: dt.date) -> str:
    s = settings(db, cid)
    return f"{s['prefix']}{day:%y}-{s.get(kind) or DEFAULT['other']}-"


def next_no(db: Session, cid: int | None, kind: str, day: dt.date | None = None, *, lock: bool = False) -> str:
    """다음 번호. lock: 두 사람이 동시에 저장해도 같은 번호가 나오지 않게 컨설팅사 줄을 잠근다 (PostgreSQL)."""
    if lock and cid:
        db.query(Consultancy.id).filter(Consultancy.id == cid).with_for_update().first()
    h = head(db, cid, kind, day or dt.date.today())
    top = 0
    esc = h.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")
    for (v,) in db.query(LabSubmission.report_no).filter(LabSubmission.consultancy_id == cid, LabSubmission.report_no.ilike(f"{esc}%", escape="\\")):
        m = re.fullmatch(r"\s*(\d{1,6})\s*", v[len(h):])
        if m:
            top = max(top, int(m[1]))
    return f"{h}{top + 1:0{WIDTH}d}"


def for_order(db: Session, cid: int | None, kind: str, day: dt.date, siblings: list[LabSubmission]) -> str:
    """같은 접수의 같은 분야 검사가 이미 받은 번호가 있으면 그 번호, 없으면 새 번호."""
    for s in siblings:
        if s.kind == kind and s.report_no:
            return s.report_no
    return next_no(db, cid, kind, day, lock=True)
