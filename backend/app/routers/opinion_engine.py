"""소견 엔진 화면용 API (대표·운영부장·수의사): 모은 소견 현황·적중률, 문장 사전, 쓰지 않을 문장, 원문 사례 찾기."""
from __future__ import annotations

import difflib
import time

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import LabOpinionCase, OpinionExclude, User
from ..opinion_engine import evaluate, library, phrases as phrase_lib
from ..security import BANSUK_ROLES, current_cid, current_user

router = APIRouter(prefix="/api/opinion-engine", tags=["opinion-engine"])
_EVAL: dict[tuple, tuple[float, dict]] = {}  # (컨설팅사, 사례 수, 쓰지 않기 수) → (시각, 결과)


def _need(user: User) -> None:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "대표·운영부장·수의사 계정만 볼 수 있습니다")


@router.get("/summary")
def summary(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need(user)
    cid = current_cid()
    out = library.summary(db, cid)
    from ..demo_mode import is_demo

    key = (is_demo(), cid, out["total"], out["excluded"])
    hit = _EVAL.get(key)
    if not hit or time.time() - hit[0] > 3600:
        r = evaluate.run(db, cid)
        r["compose"] = phrase_lib.evaluate(phrase_lib.model(db, cid))
        hit = (time.time(), r)
        _EVAL.clear()
        _EVAL[key] = hit
    out["eval"] = hit[1]
    return out


@router.get("/phrases")
def phrases(kind: str = Query("serology"), antigen: str | None = None, q: str | None = Query(None, max_length=60),
            user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need(user)
    return {"items": library.phrases(db, current_cid(), kind, antigen, (q or "").strip() or None)}


@router.get("/phrase-library")
def phrase_library(antigen: str | None = None, q: str | None = Query(None, max_length=60),
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    """구절 사전: 지난 혈청 소견을 구절로 나눠 묶은 것, 잘 쓰인 조건."""
    _need(user)
    m = phrase_lib.model(db, current_cid())
    return {"items": phrase_lib.library(m, antigen, (q or "").strip() or None), "units": m.N,
            "topics": phrase_lib.TOPIC_NAMES, "rules": {"min_p": phrase_lib.MIN_P, "min_uses": phrase_lib.MIN_USES}}


class ExcludeIn(BaseModel):
    kind: str = Field(max_length=20)
    antigen: str | None = Field(default=None, max_length=30)
    text: str = Field(min_length=2, max_length=2000)


@router.post("/exclude")
def exclude(body: ExcludeIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need(user)
    cid = current_cid()
    if not library.is_excluded(library.excluded(db, cid), body.kind, body.antigen, body.text):
        db.add(OpinionExclude(consultancy_id=cid, kind=body.kind, antigen=body.antigen, text=body.text, created_by=user.id))
        audit(db, user.id, "opinion_excluded", detail={"kind": body.kind, "antigen": body.antigen})
        db.commit()
    return {"ok": True}


@router.post("/include")
def include(body: ExcludeIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """'쓰지 않기'를 되돌린다 (비슷한 규칙을 모두 지움)."""
    _need(user)
    cid = current_cid()
    sh = library.shape(body.text)
    for r in library.excluded(db, cid):
        if r.kind == body.kind and (not body.antigen or not r.antigen or r.antigen == body.antigen) \
                and difflib.SequenceMatcher(None, library.shape(r.text), sh).ratio() >= 0.9:
            db.delete(r)
    db.commit()
    return {"ok": True}


@router.get("/cases")
def cases(kind: str | None = None, q: str | None = Query(None, max_length=60), limit: int = Query(60, le=200),
          user: User = Depends(current_user), db: Session = Depends(get_db)):
    """원문 찾기: 소견 글·농장·파일·시트 이름에서."""
    _need(user)
    qq = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == current_cid())
    if kind:
        qq = qq.filter(LabOpinionCase.kind == kind)
    for w in (q or "").split()[:5]:
        pat = f"%{w}%"
        qq = qq.filter(LabOpinionCase.opinion.ilike(pat) | LabOpinionCase.farm_label.ilike(pat)
                       | LabOpinionCase.file_name.ilike(pat) | LabOpinionCase.sheet.ilike(pat))
    total = qq.count()
    rows = qq.order_by(LabOpinionCase.sampled_on.desc().nullslast(), LabOpinionCase.id.desc()).limit(limit).all()
    return {"total": total, "items": [
        {"id": c.id, "kind": c.kind, "source": c.source, "submission_id": c.submission_id, "farm": c.farm_label, "house": c.house_label,
         "date": c.sampled_on.isoformat() if c.sampled_on else None, "file": c.file_name, "sheet": c.sheet, "target": c.target,
         "positive": c.positive, "opinion": c.opinion, "has_features": bool(c.features),
         "antigens": sorted({a for seg in (c.segments or []) for a in seg.get("ags") or []})} for c in rows]}
