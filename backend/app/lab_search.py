"""검사 성적서 검색: 검색어 한 단어가 어느 칸에 들어 있는지.

field
- title   : 제목·검사질병·검사방법, 항원 이름(혈청), 집계 질병 이름
- content : 소견·현황·의뢰자·원본 파일·시트 이름, 시료 이름·값, 혈청 구분(층·차량), 접수 메모
- farm    : 성적서에 적힌 농장·계사 이름, 등록된 농장·계사·의뢰처·과제 이름
- no      : 접수번호(성적서·접수)
- all     : 위 전부
여러 단어는 모두 들어간 성적서만 (단어마다 이 조건을 AND로 건다).
"""
from __future__ import annotations

from sqlalchemy import exists, or_, select
from sqlalchemy.orm import Session

from .lab_catalog import ANTIGENS, DISEASE_LABELS
from .models import Farm, FlockLocation, House, LabClient, LabOrder, LabProject, LabSample, LabSubmission, SeroResult


def _like(w: str) -> str:
    return "%" + w.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _ilike(col, pat: str):
    return col.ilike(pat, escape="\\")


def word_filter(db: Session, w: str, field: str):
    pat, low = _like(w), w.lower()
    S = LabSubmission
    conds = []
    if field in ("all", "title"):
        conds += [_ilike(S.title, pat), _ilike(S.target, pat), _ilike(S.method, pat)]
        ags = [c for c, (label, _) in ANTIGENS.items() if low in label.lower() or low in c]
        if ags:
            conds.append(exists().where(SeroResult.submission_id == S.id, SeroResult.antigen.in_(ags)))
        dis = [c for c, label in DISEASE_LABELS.items() if low in label.lower() or low == c]
        if dis:
            conds.append(S.disease.in_(dis))
    if field in ("all", "content"):
        conds += [_ilike(S.opinion, pat), _ilike(S.status_note, pat), _ilike(S.requester, pat),
                  _ilike(S.file_name, pat), _ilike(S.sheet, pat)]
        conds.append(exists().where(LabSample.submission_id == S.id,
                                    or_(_ilike(LabSample.sample, pat), _ilike(LabSample.value, pat), _ilike(LabSample.house, pat))))
        conds.append(exists().where(SeroResult.submission_id == S.id,
                                    or_(_ilike(SeroResult.group_label, pat), _ilike(SeroResult.layer, pat))))
        conds.append(S.order_id.in_(select(LabOrder.id).where(_ilike(LabOrder.note, pat))))
    if field in ("all", "farm"):
        conds += [_ilike(S.farm_label, pat), _ilike(S.house_label, pat),
                  S.farm_id.in_(select(Farm.id).where(_ilike(Farm.name, pat))),
                  S.house_id.in_(select(House.id).where(_ilike(House.name, pat))),
                  S.client_id.in_(select(LabClient.id).where(_ilike(LabClient.name, pat))),
                  S.project_id.in_(select(LabProject.id).where(_ilike(LabProject.name, pat)))]
    if field in ("all", "no"):
        # 계군번호: 산란동 번호로 찾아도 육성 때 검사까지 (같은 계군)
        conds += [_ilike(S.flock_code, pat), S.flock_id.in_(select(FlockLocation.flock_id).where(_ilike(FlockLocation.code, pat)))]
        conds += [_ilike(S.report_no, pat), S.order_id.in_(select(LabOrder.id).where(_ilike(LabOrder.order_no, pat)))]
    return or_(*conds)


def _cut(text: str, w: str, width: int = 36) -> str | None:
    i = text.lower().find(w.lower())
    if i < 0:
        return None
    a, b = max(0, i - width), min(len(text), i + len(w) + width)
    return ("…" if a else "") + " ".join(text[a:b].split()) + ("…" if b < len(text) else "")


def snippet(db: Session, s: LabSubmission, words: list[str], visible: str = "") -> dict | None:
    """내용에서 찾은 경우 어디에 어떻게 들어 있는지 한 줄 (목록에 보여 준다).

    목록 줄에 이미 보이는 글(농장·계사·제목·접수번호)에 든 단어는 건너뛴다."""
    vis = visible.lower()
    words = [w for w in words if w.lower() not in vis]
    fields = [("opinion", s.opinion), ("status_note", s.status_note), ("requester", s.requester),
              ("file", s.file_name), ("sheet", s.sheet)]
    if s.order_id:
        o = db.get(LabOrder, s.order_id)
        fields.append(("order_note", o.note if o else None))
    for w in words:
        for key, text in fields:
            if text and (c := _cut(text, w)):
                return {"where": key, "text": c, "word": w}
        hit = db.query(LabSample.sample, LabSample.value).filter(
            LabSample.submission_id == s.id, or_(_ilike(LabSample.sample, _like(w)), _ilike(LabSample.value, _like(w)))).first()
        if hit:
            return {"where": "sample", "text": " · ".join(x for x in hit if x), "word": w}
    return None
