"""검사 접수번호 자동 매기기: {기관}{연도 2자리}-{분야}-{4자리}. 예) BS26-PCR-0050

- 분야별로 해마다 1번부터 따로 센다. PCR과 실시간 PCR은 같이, ELISA 항체가와 혈청 분포표도 같이, 세균은 따로.
- 한 번에 접수한 같은 분야 검사들은 번호 하나를 같이 쓴다 (예: 같은 시료의 APV·IBV·AIV PCR).
- 다음 번호는 그 컨설팅사가 지금까지 쓴 번호(엑셀에서 가져온 것 포함) 중 가장 큰 것 + 1.
- 기관 약자와 분야 글자는 성적서 양식 설정(LabLetterhead.numbering)에서 바꾼다.
"""
from __future__ import annotations

import datetime as dt
import re
from collections import defaultdict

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


def real_no(v: str | None) -> bool:
    """접수번호로 쓸 만한 값인지. '5', '12.0' 같은 순번이나 '접수구분' 같은 칸 이름은 번호가 아니다."""
    v = (v or "").strip()
    return bool(re.search(r"\d", v)) and not re.fullmatch(r"\d+(\.\d+)?", v)


def give(db: Session, s: LabSubmission, *, lock: bool = True) -> None:
    """번호가 없으면 다음 번호를 붙인다."""
    if not s.report_no:
        s.report_no = next_no(db, s.consultancy_id, s.kind, s.requested_on or s.sampled_on, lock=lock)
        s.report_no_auto = True


def fill_serology(db: Session) -> dict:
    """번호 없이 가져온 혈청 성적서에 규칙대로 번호를 붙인다 (서버를 켤 때, 한꺼번에 가져온 뒤. 다 붙었으면 할 일이 없다).

    - 채취일 순서로 그 해 번호를 매기고, 같은 농장(의뢰처)에서 같은 날 채혈한 것은 한 접수로 보고 같은 번호를 쓴다.
    - 기관 약자를 정한 컨설팅사만. 원본에 적힌 순번은 report_no_src에 남긴다.
    - 채취일이 없거나 입추일보다 빠르면(잘못 적힌 날짜) 어느 해인지 알 수 없어 비워 둔다."""
    out = {"filled": 0, "numbers": 0, "skipped": 0}
    for (cid,) in db.query(LabLetterhead.consultancy_id).filter(LabLetterhead.consultancy_id.isnot(None)).all():
        if not settings(db, cid)["prefix"]:
            continue
        groups: dict[tuple, list[LabSubmission]] = defaultdict(list)
        for s in db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.kind == "serology",
                                                LabSubmission.status != "requested", LabSubmission.source == "import"):
            if real_no(s.report_no):
                continue
            day = s.sampled_on or s.requested_on
            if day is None or (s.placed_on and day < s.placed_on - dt.timedelta(days=1)):
                out["skipped"] += 1
                continue
            label = "".join((s.farm_label or str(s.id)).split())
            who = f"f{s.farm_id}" if s.farm_id else f"c{s.client_id}" if s.client_id else f"n{label}"
            groups[(day, who)].append(s)
        top: dict[int, int] = {}
        for (day, _), xs in sorted(groups.items(), key=lambda kv: (kv[0][0], min(x.id for x in kv[1]))):
            h = head(db, cid, "serology", day)
            if day.year not in top:
                top[day.year] = int(next_no(db, cid, "serology", day)[len(h):]) - 1
            top[day.year] += 1
            for s in xs:
                s.report_no_src = s.report_no_src or s.report_no
                s.report_no, s.report_no_auto = f"{h}{top[day.year]:0{WIDTH}d}", True
                out["filled"] += 1
            out["numbers"] += 1
        db.commit()
    return out


def serology_state(db: Session) -> list[str]:
    """서버 기록에 남길 한 줄: 컨설팅사 약자별로 번호가 붙은 혈청 성적서와 빈 것."""
    rows = []
    for (cid,) in db.query(LabLetterhead.consultancy_id).filter(LabLetterhead.consultancy_id.isnot(None)).all():
        q = db.query(LabSubmission.report_no, LabSubmission.report_no_auto).filter(
            LabSubmission.consultancy_id == cid, LabSubmission.kind == "serology", LabSubmission.status != "requested").all()
        if q:
            auto = {no for no, a in q if a}
            rows.append(f"{settings(db, cid)['prefix'] or '약자 없음'}: 전체 {len(q)}장, 자동 {sum(bool(a) for _, a in q)}장"
                        f"(번호 {len(auto)}개), 원래 번호 {sum(real_no(no) and not a for no, a in q)}장, 비어 있음 {sum(not real_no(no) for no, _ in q)}장")
    return rows
