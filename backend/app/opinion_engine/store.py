"""소견 사례 저장 (LabOpinionCase): 성적서·엑셀에서 온 소견을 문장으로 나눠 특징과 함께 둔다."""
from __future__ import annotations

import datetime as dt
import hashlib
import os
import unicodedata

from sqlalchemy.orm import Session

from ..models import LabOpinionCase, LabSample, LabSubmission, SeroResult
from .features import _positive, features
from .text import norm, segments


def _key(opinion: str, farm: str | None, day) -> str:
    return hashlib.sha1(f"{norm(opinion)}|{norm(farm or '')}|{day}".encode()).hexdigest()[:40]

def add_case(db: Session, cid: int | None, *, kind: str, opinion: str, source: str, submission_id: int | None = None,
             file_name=None, sheet=None, farm_label=None, house_label=None, sampled_on=None, age_days=None,
             target=None, disease=None, positive=None, sero_rows=None) -> LabOpinionCase | None:
    op = (opinion or "").strip()
    if len(norm(op)) < 4:
        return None
    key = _key(op, farm_label, sampled_on)
    if db.query(LabOpinionCase.id).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.key == key).first():
        return None
    c = LabOpinionCase(consultancy_id=cid, kind=kind, source=source, submission_id=submission_id, key=key,
                       file_name=(unicodedata.normalize("NFC", os.path.basename(file_name)) if file_name else None), sheet=sheet,
                       farm_label=farm_label, house_label=house_label, sampled_on=sampled_on, age_days=age_days,
                       target=(target or None) and str(target)[:120], disease=disease, positive=positive,
                       opinion=op, segments=segments(op) if kind == "serology" else [{"ags": [], "label": "", "text": norm(op)}],
                       features=features(sero_rows or [], age_days) if kind == "serology" else {})
    db.add(c)
    return c

def add_report(db: Session, s: LabSubmission) -> LabOpinionCase | None:
    """성적서 하나의 소견을 사례로 (발행할 때). 같은 성적서의 예전 사례는 바꾼다."""
    db.query(LabOpinionCase).filter(LabOpinionCase.submission_id == s.id).delete()
    if not (s.opinion or "").strip():
        return None
    rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).all() if s.kind == "serology" else []
    pos = _positive(db.query(LabSample).filter(LabSample.submission_id == s.id).all())[0] if s.kind != "serology" else None
    return add_case(db, s.consultancy_id, kind=s.kind, opinion=s.opinion, source="report", submission_id=s.id,
                    file_name=s.file_name, sheet=s.sheet, farm_label=s.farm_label, house_label=s.house_label,
                    sampled_on=s.sampled_on or s.requested_on, age_days=s.age_days, target=s.title or s.target,
                    disease=s.disease, positive=pos, sero_rows=rows)

def _day(v):
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None

def add_items(db: Session, cid: int | None, items: list[dict], kind: str) -> int:
    n = 0
    for it in items:
        if not (it.get("opinion") or "").strip():
            continue
        if kind == "serology":
            c = add_case(db, cid, kind="serology", opinion=it["opinion"], source="file", file_name=it.get("_file"),
                         sheet=it.get("sheet"), farm_label=it.get("farm"), house_label=it.get("house"),
                         sampled_on=_day(it.get("sampled_on")), age_days=it.get("age_days"), sero_rows=it.get("sero") or [])
        else:
            pos = _positive(it.get("samples") or [])[0]
            c = add_case(db, cid, kind="culture" if kind == "culture" else (it.get("kind") or "pcr"), opinion=it["opinion"], source="file", file_name=it.get("_file"),
                         sheet=it.get("sheet"), farm_label=it.get("farm"), house_label=it.get("house"),
                         sampled_on=_day(it.get("sampled_on") or it.get("requested_on") or it.get("issued_on")),
                         age_days=it.get("age_days"), target=it.get("title") or it.get("target"), disease=it.get("disease"), positive=pos)
        if c is not None:
            db.flush()
            n += 1
    return n
