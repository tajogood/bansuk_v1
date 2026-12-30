"""질병 검사 결과 (반석 검사 성적서).

반석: 의뢰·결과 입력 (정성 검사의 시료별 양성/음성, 혈청 항체가 역가군 분포), 발행하면 농장에 알림.
농장: 발행된 자기 농장 결과만 본다.
부검 건에서 의뢰한 검사는 case_id로 이어지고, 최종 진단은 부검 건의 final_diagnosis에 적는다.
"""
from __future__ import annotations

import datetime as dt
import os
import tempfile
import unicodedata
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from .. import lab_letterhead, lab_search, opinion_engine, sero_grade
from ..lab_catalog import ANTIGENS, MAX_GROUP, mean_of
from ..lab_importers import LABELS as FORMAT_LABELS
from ..lab_importers import get_parser
from ..lab_importers.standard import template_bytes
from ..models import (
    Farm,
    Flock,
    House,
    LabClient,
    LabImage,
    LabLetterhead,
    LabOrder,
    LabProject,
    LabSample,
    LabSubmission,
    NecropsyCase,
    Notification,
    SeroResult,
    User,
    UserFarm,
)
from ..security import (
    BANSUK_ROLES,
    STAFF_ROLES,
    accessible_farm_ids,
    cid_eq,
    consultancy_farm_ids,
    current_cid,
    current_user,
    now,
    require_farm,
    set_scope,
)
from ..services import lab_history, labno
from ..services.flocks import age_days, flock_location_at
from ..storage import check_lab_sig, save_lab_file, save_lab_image, signed_lab_url, storage

router = APIRouter(prefix="/api/lab", tags=["lab"])

KINDS = ("pcr", "serology", "culture", "other")
POS_KO = {"front": "앞", "back": "뒤"}
RESULT_VALUES = ("positive", "negative", "suspect", "na")
MAX_IMPORT_BYTES = 20 * 1024 * 1024


def _is_bansuk(u: User) -> bool:
    """접수·발행·방역 반영을 정하는 사람 (대표·운영팀장 등 컨설팅사 직원)."""
    return u.role in BANSUK_ROLES


def _is_staff(u: User) -> bool:
    """컨설팅사 소속 전체 (연구원 포함): 모든 성적서를 보고 결과를 입력한다."""
    return u.role in STAFF_ROLES


def _need_bansuk(u: User) -> None:
    if not _is_bansuk(u):
        raise HTTPException(403, "대표·운영팀장 계정만 할 수 있습니다")


def _need_staff(u: User) -> None:
    if not _is_staff(u):
        raise HTTPException(403, "컨설팅사 계정만 할 수 있습니다")


def _get(db: Session, user: User, sid: int) -> LabSubmission:
    s = db.get(LabSubmission, sid)
    if not s:
        raise HTTPException(404, "검사 결과를 찾을 수 없습니다")
    if _is_staff(user):
        if s.consultancy_id != user.consultancy_id:
            raise HTTPException(404, "검사 결과를 찾을 수 없습니다")
        set_scope(s.consultancy_id)
        return s
    # 농장 쪽: 자기 농장의 발행한 결과만
    if s.farm_id is None or s.status != "issued":
        raise HTTPException(404, "검사 결과를 찾을 수 없습니다")
    require_farm(db, user, s.farm_id)
    return s


def _d(v: dt.date | None) -> str | None:
    return v.isoformat() if v else None


def _positive(db: Session, s: LabSubmission) -> bool:
    return (
        db.query(LabSample)
        .filter(LabSample.submission_id == s.id, LabSample.control.is_(False), LabSample.result == "positive")
        .count()
        > 0
    )


def _brief(db: Session, s: LabSubmission, farms: dict[int, str], houses: dict[int, str], names: dict | None = None) -> dict:
    names = names or {}
    out = {
        "id": s.id,
        "report_no": s.report_no,
        "kind": s.kind,
        "status": s.status,
        "farm_id": s.farm_id,
        "farm": farms.get(s.farm_id, "") if s.farm_id else "",
        "client_id": s.client_id,
        "client": names.get(("c", s.client_id), "") if s.client_id else "",
        "project_id": s.project_id,
        "project": names.get(("p", s.project_id), "") if s.project_id else "",
        "origin": names.get(("o", s.farm_id), "managed") if s.farm_id else "client",
        "order_id": s.order_id,
        "due_on": _d(s.due_on),
        "epi_share": s.epi_share,
        "house_id": s.house_id,
        "house": houses.get(s.house_id, "") if s.house_id else "",
        "flock_id": s.flock_id,
        "flock_code": s.flock_code,
        "case_id": s.case_id,
        "sampled_on": _d(s.sampled_on),
        "requested_on": _d(s.requested_on),
        "issued_on": _d(s.issued_on),
        "age_days": s.age_days,
        "method": s.method,
        "target": s.target,
        "disease": s.disease,
        "title": s.title,
        "form": s.form,
        "farm_label": s.farm_label,
        "house_label": s.house_label,
    }
    if s.kind == "serology":
        rows = db.query(SeroResult.antigen).filter(SeroResult.submission_id == s.id).distinct().all()
        out["antigens"] = sorted({r[0] for r in rows}, key=lambda a: list(ANTIGENS).index(a) if a in ANTIGENS else 99)
        # 역가군 분포가 없는 혈청 검사(응집·항원 ELISA)는 시료별 양성·음성으로 본다
        out["positive"] = None if rows or s.form != "other" else _positive(db, s)
    else:
        out["antigens"] = []
        out["positive"] = _positive(db, s)
    return out


def _img_dict(x: LabImage) -> dict:
    return {"id": x.id, "kind": x.kind, "caption": x.caption, "width": x.width, "height": x.height, "source": x.source,
            "marks": x.marks, "url": signed_lab_url(x.id, "full"), "thumb": signed_lab_url(x.id, "thumb")}


def _names(db: Session, subs: list[LabSubmission]) -> tuple[dict[int, str], dict[int, str]]:
    fids = {s.farm_id for s in subs if s.farm_id}
    hids = {s.house_id for s in subs if s.house_id}
    farms = {f.id: f.name for f in db.query(Farm).filter(Farm.id.in_(fids))} if fids else {}
    houses = {h.id: h.name for h in db.query(House).filter(House.id.in_(hids))} if hids else {}
    return farms, houses


def _other_names(db: Session, subs: list[LabSubmission]) -> dict:
    """의뢰처·과제 이름과 농장 계약 종류 (관리 농장 / 검사만 농장)."""
    out: dict = {}
    cids = {s.client_id for s in subs if s.client_id}
    pids = {s.project_id for s in subs if s.project_id}
    fids = {s.farm_id for s in subs if s.farm_id}
    if cids:
        out.update({("c", c.id): c.name for c in db.query(LabClient).filter(LabClient.id.in_(cids))})
    if pids:
        out.update({("p", p.id): p.name for p in db.query(LabProject).filter(LabProject.id.in_(pids))})
    if fids:
        out.update({("o", i): ("test_only" if t == "test_only" else "managed")
                    for i, t in db.query(Farm.id, Farm.contract_type).filter(Farm.id.in_(fids))})
    return out


def _detail(db: Session, user: User, s: LabSubmission) -> dict:
    farms, houses = _names(db, [s])
    out = _brief(db, s, farms, houses, _other_names(db, [s]))
    staff = _is_staff(user)
    client = db.get(LabClient, s.client_id) if s.client_id else None
    order = db.get(LabOrder, s.order_id) if s.order_id else None
    sero_rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).order_by(SeroResult.sort_order, SeroResult.id).all()
    lh = db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == s.consultancy_id).first() if s.consultancy_id else None
    out.update(
        letterhead=lab_letterhead.public(lh),
        requester=s.requester,
        requested_on=_d(s.requested_on),
        opinion=s.opinion,
        source=s.source,
        # 결과 입력·발행: 연구원 포함 컨설팅사 직원. 발행본 바로 고치기·소견·방역 반영은 대표·운영팀장
        # (연구원은 발행을 취소한 뒤 고친다)
        can_edit=staff and (s.status != "issued" or _is_bansuk(user)),
        can_issue=staff,
        can_opinion=_is_bansuk(user),
        is_staff=staff,
        client_info=(
            {"id": client.id, "name": client.name, "kind": client.kind, "contact": client.contact, "phone": client.phone,
             "email": client.email, "sido": client.sido, "sigungu": client.sigungu, "address": client.address}
            if client and staff else None
        ),
        order=({"id": order.id, "order_no": order.order_no, "received_on": _d(order.received_on), "species": order.species,
                "samples": order.samples or [], "note": order.note} if order and staff else None),
        epi=(
            {"share": s.epi_share, "sido": s.epi_sido, "sigungu": s.epi_sigungu, "place": s.epi_place,
             "species": s.epi_species, "note": s.epi_note, "at": s.epi_at.isoformat() if s.epi_at else None,
             "by": (db.get(User, s.epi_by).name if s.epi_by and db.get(User, s.epi_by) else None)}
            if staff and s.farm_id is None else None
        ),
        # 성적서에 입추일을 안 적었으면 등록된 계군의 입추일
        placed_on=_d(s.placed_on or (db.get(Flock, s.flock_id).placed_on if s.flock_id and not s.placed_text else None)),
        house_rows=s.house_rows or [],
        placed_text=s.placed_text,
        age_text=s.age_text,
        head_count=s.head_count,
        status_note=s.status_note,
        elisa=s.elisa,
        file_name=s.file_name if staff else None,
        has_file=bool(s.file_key) and staff,
        sheet=s.sheet,
        samples=[
            {"id": x.id, "sample": x.sample, "result": x.result, "value": x.value, "control": x.control,
             "od": x.od, "sp": x.sp, "titer": x.titer, "titer_group": x.titer_group, "house": x.house}
            for x in db.query(LabSample).filter(LabSample.submission_id == s.id).order_by(LabSample.sort_order, LabSample.id)
        ],
        images=[_img_dict(x) for x in db.query(LabImage).filter(LabImage.submission_id == s.id).order_by(LabImage.sort_order, LabImage.id)],
        sero=[
            {"id": x.id, "antigen": x.antigen, "group_label": x.group_label, "layer": x.layer, "position": x.position,
             "counts": x.counts or [], "n": x.n, "mean": x.mean}
            for x in sero_rows
        ],
        sero_eval=sero_grade.for_detail(db, s, sero_rows) if sero_rows else None,
    )
    case = db.get(NecropsyCase, s.case_id) if s.case_id else None
    out["case"] = (
        {"id": case.id, "status": case.status, "final_diagnosis": case.final_diagnosis, "suspected": case.suspected or [],
         "final_diseases": case.final_diseases or []}
        if case
        else None
    )
    return out


# ---------- 목록·카탈로그 ----------

@router.get("/catalog")
def catalog(_: User = Depends(current_user)):
    return {
        "antigens": [{"code": c, "label": label, "disease": dis} for c, (label, dis) in ANTIGENS.items()],
        "max_group": MAX_GROUP,
        "formats": [{"code": c, "label": label} for c, label in FORMAT_LABELS.items()],
    }


@router.get("")
def list_lab(
    farm_id: int | None = None,
    case_id: int | None = None,
    flock_id: int | None = None,
    kind: str | None = None,
    status: str | None = None,
    client_id: int | None = None,
    project_id: int | None = None,
    origin: Literal["managed", "test_only", "client"] | None = None,
    cum: int | None = Query(None, ge=2, le=50, description="같은 계군·같은 검사가 이 횟수 이상 쌓인 것만"),
    latest: bool = Query(False, description="cum과 함께: 계군마다 가장 최근 것만"),
    q: str | None = Query(None, max_length=100, description="검색어 (띄어 쓰면 모두 들어간 것)"),
    field: Literal["all", "title", "content", "farm", "no"] = "all",
    date_field: Literal["sampled", "requested", "issued"] = "sampled",
    date_from: dt.date | None = None,
    date_to: dt.date | None = None,
    limit: int = Query(200, le=500),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    words = [w for w in (q or "").split() if w][:6]
    q = db.query(LabSubmission)
    if _is_staff(user):
        q = q.filter(LabSubmission.consultancy_id == user.consultancy_id)
        if status:
            q = q.filter(LabSubmission.status == status)
        if client_id:
            q = q.filter(LabSubmission.client_id == client_id)
        if project_id:
            q = q.filter(LabSubmission.project_id == project_id)
        if origin == "client":
            q = q.filter(LabSubmission.farm_id.is_(None))
        elif origin:
            q = q.join(Farm, Farm.id == LabSubmission.farm_id).filter(
                Farm.contract_type == "test_only" if origin == "test_only" else Farm.contract_type != "test_only")
    else:
        ids = accessible_farm_ids(db, user)
        q = q.filter(LabSubmission.farm_id.in_(ids or [-1]), LabSubmission.status == "issued")  # 농장에는 발행한 결과만
    if farm_id:
        require_farm(db, user, farm_id)
        q = q.filter(LabSubmission.farm_id == farm_id)
    if case_id:
        q = q.filter(LabSubmission.case_id == case_id)
    if flock_id:
        q = q.filter(LabSubmission.flock_id == flock_id)
    if kind:
        q = q.filter(LabSubmission.kind == kind)
    day = func.coalesce(LabSubmission.sampled_on, LabSubmission.requested_on)
    col = {"sampled": day, "requested": LabSubmission.requested_on, "issued": LabSubmission.issued_on}[date_field]
    if date_from:
        q = q.filter(col >= date_from)
    if date_to:
        q = q.filter(col <= date_to)
    for w in words:
        q = q.filter(lab_search.word_filter(db, w, field))
    cums = None
    if cum:
        # 누적이 있는 성적서만: 볼 수 있는 농장 전체에서 센 다음 거른다
        fids = [farm_id] if farm_id else [i for (i,) in q.with_entities(LabSubmission.farm_id).distinct() if i]
        cums = lab_history.counts(db, fids)
        keep = [i for i, c in cums.items() if c["n"] >= cum and (c["latest"] or not latest)]
        q = q.filter(LabSubmission.id.in_(keep or [-1]))
    total = q.count() if (words or date_from or date_to or cum) else None
    subs = q.order_by(day.desc().nullslast(), LabSubmission.id.desc()).limit(limit).all()
    farms, houses = _names(db, subs)
    names = _other_names(db, subs)
    if cums is None:
        cums = lab_history.counts(db, {s.farm_id for s in subs if s.farm_id})
    items = []
    for s in subs:
        b = _brief(db, s, farms, houses, names)
        b["cum"] = cums.get(s.id, {}).get("n", 0)
        if words and field in ("all", "content"):
            shown = " ".join(str(b.get(k) or "") for k in ("farm", "client", "project", "house", "farm_label", "house_label",
                                                            "title", "target", "method", "report_no"))
            shown += " " + " ".join(ANTIGENS.get(a, (a,))[0] for a in b.get("antigens") or [])
            b["hit"] = lab_search.snippet(db, s, words, shown)
        items.append(b)
    return {"items": items, "total": total, "limit": limit, "can_edit": _is_bansuk(user), "is_staff": _is_staff(user)}


@router.get("/titers")
def titers(
    farm_id: int,
    house_id: int | None = None,
    flock_id: int | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """항체가 추이: 항원별 (채혈일, 일령, 구분, 평균, 시료수) 목록."""
    require_farm(db, user, farm_id)
    q = db.query(LabSubmission).filter(LabSubmission.farm_id == farm_id, LabSubmission.kind == "serology")
    if not _is_staff(user):
        q = q.filter(LabSubmission.status == "issued")
    if flock_id:
        q = q.filter(LabSubmission.flock_id == flock_id)
    elif house_id:
        q = q.filter(LabSubmission.house_id == house_id)
    subs = {s.id: s for s in q}
    series: dict[str, list[dict]] = {}
    if subs:
        for r in db.query(SeroResult).filter(SeroResult.submission_id.in_(subs)).order_by(SeroResult.sort_order, SeroResult.id):
            s = subs[r.submission_id]
            series.setdefault(r.antigen, []).append(
                {"submission_id": s.id, "sampled_on": _d(s.sampled_on), "age_days": s.age_days,
                 "group_label": r.group_label, "layer": r.layer, "position": r.position, "mean": r.mean, "n": r.n, "counts": r.counts or []}
            )
    for pts in series.values():
        pts.sort(key=lambda p: (p["sampled_on"] or "", p["group_label"] or ""))
    order = list(ANTIGENS)
    out = [{"antigen": a, "points": series[a]} for a in sorted(series, key=lambda a: order.index(a) if a in order else 99)]
    from ..i18n import current_lang
    from ..services.sero_spread import spread

    return {"series": out, "spread": spread(out, current_lang() == "en") if (house_id or flock_id) else []}


# ---------- 입력·수정 ----------

class SampleIn(BaseModel):
    sample: str = Field(min_length=1, max_length=120)
    result: Literal["positive", "negative", "suspect", "na"] = "na"
    value: str | None = Field(default=None, max_length=40)
    control: bool = False
    od: float | None = Field(default=None, ge=0, le=100)
    sp: float | None = Field(default=None, ge=-10, le=100)
    titer: int | None = Field(default=None, ge=0, le=10_000_000)
    titer_group: int | None = Field(default=None, ge=0, le=MAX_GROUP)
    house: str | None = Field(default=None, max_length=60)


class HouseRowIn(BaseModel):
    label: str = Field(default="", max_length=60)
    house_id: int | None = None
    placed_on: dt.date | None = None
    age_days: int | None = Field(default=None, ge=0, le=5000)


class ElisaIn(BaseModel):
    cutoff_sp: float | None = Field(default=None, ge=0, le=100)
    cutoff_titer: int | None = Field(default=None, ge=0, le=10_000_000)
    op: Literal[">", ">="] = ">"
    ranges: list[list[int | None]] = Field(default_factory=list, max_length=MAX_GROUP + 1)


class SeroIn(BaseModel):
    antigen: str
    group_label: str | None = Field(default=None, max_length=40)
    layer: str | None = Field(default=None, max_length=40)
    position: Literal["front", "back"] | None = None
    counts: list[int] = Field(default_factory=list, max_length=MAX_GROUP + 1)


class LabIn(BaseModel):
    kind: Literal["pcr", "serology", "culture", "other"] = "pcr"
    farm_id: int | None = None
    client_id: int | None = None  # 농장이 아닌 의뢰처 (farm_id 대신)
    project_id: int | None = None
    house_id: int | None = None
    case_id: int | None = None
    report_no: str | None = Field(default=None, max_length=40)
    requester: str | None = Field(default=None, max_length=60)
    requested_on: dt.date | None = None
    sampled_on: dt.date | None = None
    age_days: int | None = Field(default=None, ge=0, le=2000)
    method: str | None = Field(default=None, max_length=60)
    target: str | None = Field(default=None, max_length=120)
    disease: str | None = Field(default=None, max_length=40)
    opinion: str | None = Field(default=None, max_length=2000)
    title: str | None = Field(default=None, max_length=120)
    form: Literal["elisa", "gel", "qpcr", "sero_table", "culture", "other"] | None = None
    issued_on: dt.date | None = None
    placed_on: dt.date | None = None
    head_count: int | None = Field(default=None, ge=0, le=10_000_000)
    status_note: str | None = Field(default=None, max_length=500)
    farm_label: str | None = Field(default=None, max_length=120)
    house_label: str | None = Field(default=None, max_length=120)
    elisa: ElisaIn | None = None
    samples: list[SampleIn] = Field(default_factory=list, max_length=200)
    sero: list[SeroIn] = Field(default_factory=list, max_length=80)
    # 계사가 여럿인 성적서 (보내지 않으면 그대로 둔다)
    house_rows: list[HouseRowIn] | None = Field(default=None, max_length=60)
    placed_text: str | None = Field(default=None, max_length=300)
    age_text: str | None = Field(default=None, max_length=200)


def _apply(db: Session, s: LabSubmission, body: LabIn) -> None:
    if (body.farm_id is None) == (body.client_id is None):
        raise HTTPException(400, "의뢰처를 농장 또는 기관 중 하나로 골라 주세요")
    farm = db.get(Farm, body.farm_id) if body.farm_id else None
    if body.farm_id and (not farm or farm.id not in _mine_ids(db)):
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    if body.client_id:
        c = db.get(LabClient, body.client_id)
        if not c or c.consultancy_id != current_cid():
            raise HTTPException(404, "의뢰처를 찾을 수 없습니다")
    if body.project_id:
        p = db.get(LabProject, body.project_id)
        if not p or p.consultancy_id != current_cid():
            raise HTTPException(404, "과제를 찾을 수 없습니다")
    house = db.get(House, body.house_id) if body.house_id else None
    if body.house_id and (not house or not farm or house.farm_id != farm.id):
        raise HTTPException(400, "이 농장의 계사가 아닙니다")
    if body.case_id:
        c = db.get(NecropsyCase, body.case_id)
        if not c or not farm or c.farm_id != farm.id:
            raise HTTPException(400, "이 농장의 부검 건이 아닙니다")
    s.consultancy_id = current_cid()
    for x in body.sero:
        if x.antigen not in ANTIGENS:
            raise HTTPException(400, "모르는 항원입니다")
        if any(v < 0 or v > 100000 for v in x.counts):
            raise HTTPException(400, "역가군 마리 수가 올바르지 않습니다")
    if body.report_no != s.report_no:
        s.report_no_auto = False  # 사람이 적은 번호
    for k in ("kind", "farm_id", "client_id", "project_id", "house_id", "case_id", "report_no", "requester", "requested_on", "sampled_on",
              "method", "target", "disease", "opinion", "title", "form", "placed_on", "head_count", "status_note",
              "farm_label", "house_label"):
        v = getattr(body, k)
        setattr(s, k, (v.strip() or None) if isinstance(v, str) else v)
    if body.issued_on is not None or s.status != "issued":
        s.issued_on = body.issued_on
    s.elisa = body.elisa.model_dump() if body.elisa else None
    if "house_rows" in body.model_fields_set:
        rows = []
        for r in body.house_rows or []:
            hid = r.house_id
            if hid is not None:
                hh = db.get(House, hid)
                if not hh or not farm or hh.farm_id != farm.id:
                    hid = None
            rows.append({"label": r.label.strip(), "house_id": hid, "placed_on": r.placed_on.isoformat() if r.placed_on else None,
                         "age_days": r.age_days})
        s.house_rows = rows or None
    for k in ("placed_text", "age_text"):
        if k in body.model_fields_set:
            setattr(s, k, (getattr(body, k) or "").strip() or None)
    # 계군·일령: 계사와 채취일로 찾는다 (직접 적은 일령이 우선)
    s.flock_id = None
    s.age_days = body.age_days
    if house and s.sampled_on:
        loc = flock_location_at(db, house.id, s.sampled_on)
        if loc:
            s.flock_id = loc.flock_id
            if s.age_days is None:
                fl = db.get(Flock, loc.flock_id)
                s.age_days = age_days(fl, s.sampled_on)
    db.flush()
    db.query(LabSample).filter(LabSample.submission_id == s.id).delete()
    db.query(SeroResult).filter(SeroResult.submission_id == s.id).delete()
    # 시료 줄: PCR은 시료별 판정, ELISA는 시료별 O.D.·S/P·Titer·G (혈청 분포는 sero)
    for i, x in enumerate(body.samples):
        db.add(LabSample(submission_id=s.id, sample=x.sample.strip(), result=x.result, value=(x.value or "").strip() or None,
                         control=x.control, od=x.od, sp=x.sp, titer=x.titer, titer_group=x.titer_group,
                         house=(x.house or "").strip() or None, sort_order=i))
    if s.kind == "serology":
        for i, x in enumerate(body.sero):
            counts = list(x.counts)
            while counts and counts[-1] == 0:
                counts.pop()
            layer = (x.layer or "").strip() or None
            label = (x.group_label or "").strip() or " ".join(p for p in (layer, POS_KO.get(x.position or "")) if p) or None
            db.add(SeroResult(submission_id=s.id, antigen=x.antigen, group_label=label, layer=layer, position=x.position,
                              counts=counts, n=sum(counts), mean=mean_of(counts), sort_order=i))


@router.post("")
def create(body: LabIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_bansuk(user)
    s = LabSubmission(created_by=user.id, source="manual")
    db.add(s)
    _apply(db, s, body)
    labno.give(db, s)
    audit(db, user.id, "lab_created", target_farm_id=s.farm_id, detail={"lab_id": s.id, "kind": s.kind})
    db.commit()
    return _detail(db, user, s)


@router.get("/template.xlsx")
def template(user: User = Depends(current_user)):
    _need_bansuk(user)
    return Response(
        template_bytes(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=lab-template.xlsx"},
    )


@router.get("/next-no")
def next_no(kind: Literal["pcr", "serology", "culture", "other"], day: dt.date | None = None,
            user: User = Depends(current_user), db: Session = Depends(get_db)):
    """저장하면 붙을 접수번호 미리 보기 (저장할 때 다시 센다)."""
    _need_staff(user)
    return {"report_no": labno.next_no(db, user.consultancy_id, kind, day)}


@router.get("/flocks")
def lab_flocks(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """이 농장에서 검사한 적이 있는 계군 (최근 검사 순): 누적 추이에서 고른다."""
    require_farm(db, user, farm_id)
    return {"items": lab_history.flocks(db, farm_id, _is_staff(user))}


@router.get("/history")
def history(farm_id: int, code: str = Query(min_length=1, max_length=400), kind: str | None = None, target: str | None = None,
            report_id: int | None = None,
            user: User = Depends(current_user), db: Session = Depends(get_db)):
    """한 계군의 누적 검사: 항원별 역가군 추이와 계사 단면(앞·뒤 × 층), 그 밖의 검사는 같은 검사끼리 양성·음성 흐름.
    report_id: 그 성적서에 실어 내보낼 누적 (채취일까지, 발행했거나 입력을 마친 검사)."""
    require_farm(db, user, farm_id)
    rep = db.get(LabSubmission, report_id) if report_id else None
    if report_id and (rep is None or rep.farm_id != farm_id or (rep.status != "issued" and not _is_staff(user))):
        raise HTTPException(404, "성적서를 찾을 수 없습니다")
    from ..i18n import current_lang

    return lab_history.history(db, farm_id, code, _is_staff(user), kind=kind, target=target, en=current_lang() == "en", report=rep)


@router.get("/{sid}")
def get_one(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    out = _detail(db, user, _get(db, user, sid))
    db.commit()  # 혈청 비교 기준을 새로 계산했거나 발행본 등급을 처음 고정했으면 저장
    return out


@router.put("/{sid}")
def update(sid: int, body: LabIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    if s.status == "issued" and not _is_bansuk(user):
        raise HTTPException(403, "발행한 결과는 대표·운영팀장만 고칠 수 있습니다")
    if not _is_bansuk(user) and (body.farm_id != s.farm_id or body.client_id != s.client_id or body.project_id != s.project_id):
        raise HTTPException(403, "의뢰처·과제는 접수한 사람이 바꿉니다")
    if not _is_bansuk(user):
        body.opinion = s.opinion  # 소견은 운영부장·수의사가 쓴다 (연구원 화면에서 보낸 값은 쓰지 않음)
    _apply(db, s, body)
    db.flush()
    if s.status == "requested" and _has_rows(db, s):
        s.status = "draft"
    audit(db, user.id, "lab_updated", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    if s.status == "issued":
        sero_grade.freeze(db, s)  # 발행본을 고치면 고친 날 기준으로 다시 고정
        _notify(db, s, "lab_updated", user)
    db.commit()
    return _detail(db, user, s)


def _has_rows(db: Session, s: LabSubmission) -> bool:
    return bool(db.query(LabSample).filter(LabSample.submission_id == s.id).count()
                + db.query(SeroResult).filter(SeroResult.submission_id == s.id).count())


def _notify(db: Session, s: LabSubmission, kind: str, actor: User) -> None:
    if s.farm_id is None:
        return  # 농장이 아닌 의뢰처에는 계정이 없다 (성적서 파일을 내려받아 보낸다)
    farm = db.get(Farm, s.farm_id)
    house = db.get(House, s.house_id) if s.house_id else None
    owners = (
        db.query(User.id)
        .join(UserFarm, UserFarm.user_id == User.id)
        .filter(UserFarm.farm_id == s.farm_id, User.active.is_(True), User.role.in_(("farm_owner", "farm_manager")))
        .all()
    )
    data = {"farm": farm.name if farm else "", "house": house.name if house else "", "lab_id": s.id,
            "lab_kind": s.kind, "target": s.target or "", "by": actor.name}
    for (uid,) in owners:
        db.add(Notification(user_id=uid, case_id=s.case_id, kind=kind, data=data))


@router.post("/{sid}/issue")
def issue(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """발행. 연구원이 결과를 넣고 바로 발행하는 경우도 있어 컨설팅사 직원 모두 할 수 있다 (누가 했는지는 기록에 남는다)."""
    _need_staff(user)
    s = _get(db, user, sid)
    if s.status == "issued":
        raise HTTPException(409, "이미 발행한 결과입니다")
    if not _has_rows(db, s):
        raise HTTPException(400, "결과를 한 줄 이상 입력해 주세요")
    labno.give(db, s)  # 번호 없이 가져온 성적서는 발행할 때 붙인다
    lab_history.freeze(db, s)  # 누적에 실은 발행 전 검사를 고정
    s.status = "issued"
    s.issued_on = s.issued_on or dt.date.today()
    sero_grade.freeze(db, s)  # 혈청 분포 등급은 발행 시점 기준으로 고정
    opinion_engine.add_report(db, s)  # 소견을 소견 사례에 더한다 (다음 가이드에 쓰임)
    _notify(db, s, "lab_issued", user)
    audit(db, user.id, "lab_issued", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.commit()
    return _detail(db, user, s)


class OpinionIn(BaseModel):
    opinion: str | None = Field(default=None, max_length=4000)


@router.put("/{sid}/opinion")
def save_opinion(sid: int, body: OpinionIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """검사소견만 고치기 (대표·운영부장·수의사). 결과 표는 연구원이 넣고, 소견은 발행하는 사람이 쓴다."""
    _need_bansuk(user)
    s = _get(db, user, sid)
    s.opinion = (body.opinion or "").strip() or None
    if s.status == "issued":
        opinion_engine.add_report(db, s)  # 발행본 소견을 고치면 사례도 바꾼다
        _notify(db, s, "lab_updated", user)
    audit(db, user.id, "lab_opinion_saved", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.commit()
    return _detail(db, user, s)


@router.get("/{sid}/opinion-guide")
def opinion_guide(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """자동 소견 가이드: 통계 문장 + 비슷한 지난 소견 + 초안."""
    _need_staff(user)
    s = _get(db, user, sid)
    out = opinion_engine.guide(db, s)
    db.commit()  # 혈청 비교 기준을 새로 계산했으면 저장
    return out


@router.post("/{sid}/unissue")
def unissue(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    s.history_with = None
    s.status = "ready"
    s.sero_snapshot = None
    audit(db, user.id, "lab_unissued", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.commit()
    return _detail(db, user, s)


@router.post("/{sid}/complete")
def complete(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """연구원: 결과 입력을 마쳤다 → 대표·운영팀장에게 발행 결정 알림."""
    _need_staff(user)
    s = _get(db, user, sid)
    if s.status == "issued":
        raise HTTPException(409, "이미 발행한 결과입니다")
    if not _has_rows(db, s):
        raise HTTPException(400, "결과를 한 줄 이상 입력해 주세요")
    s.status = "ready"
    from .lab_desk import notify_ready

    notify_ready(db, s, user)
    audit(db, user.id, "lab_completed", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.commit()
    return _detail(db, user, s)


@router.post("/{sid}/reopen")
def reopen(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """입력 완료를 되돌려 다시 고친다 (발행 전만)."""
    _need_staff(user)
    s = _get(db, user, sid)
    if s.status != "ready":
        raise HTTPException(409, "입력 완료 상태가 아닙니다")
    s.status = "draft"
    audit(db, user.id, "lab_reopened", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.commit()
    return _detail(db, user, s)


class EpiIn(BaseModel):
    share: bool
    sido: str | None = Field(default=None, max_length=20)
    sigungu: str | None = Field(default=None, max_length=30)
    place: str | None = Field(default=None, max_length=100)
    species: str | None = Field(default=None, max_length=30)
    note: str | None = Field(default=None, max_length=300)


@router.post("/{sid}/epi")
def epi_decide(sid: int, body: EpiIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """농장이 아닌 의뢰처(연구기관 등)의 결과를 방역 현황·발생 공유에 넣을지 대표·운영팀장이 정한다.
    연구기관이 자체로 키우는 동물일 수 있어 자동으로 넣지 않는다. 넣을 때는 어느 지역인지 적는다."""
    _need_bansuk(user)
    s = _get(db, user, sid)
    if s.farm_id is not None:
        raise HTTPException(400, "농장 검사 결과는 발행하면 방역 현황에 바로 들어갑니다")
    sido = (body.sido or "").strip() or None
    if body.share:
        if not sido:
            raise HTTPException(400, "어느 시도에서 나온 시료인지 적어 주세요")
        if not s.disease:
            raise HTTPException(400, "집계할 질병을 먼저 정해 주세요")
    s.epi_share = body.share
    s.epi_sido = sido
    s.epi_sigungu = (body.sigungu or "").strip() or None
    s.epi_place = (body.place or "").strip() or None
    s.epi_species = (body.species or "").strip() or None
    s.epi_note = (body.note or "").strip() or None
    s.epi_by, s.epi_at = user.id, now()
    audit(db, user.id, "lab_epi_decided", detail={"lab_id": s.id, "share": body.share, "sido": sido})
    db.commit()
    return _detail(db, user, s)


@router.delete("/{sid}")
def delete(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_bansuk(user)
    s = _get(db, user, sid)
    if s.status == "issued":
        raise HTTPException(409, "발행한 결과는 먼저 발행을 취소해야 지울 수 있습니다")
    db.query(LabSample).filter(LabSample.submission_id == s.id).delete()
    db.query(SeroResult).filter(SeroResult.submission_id == s.id).delete()
    for im in db.query(LabImage).filter(LabImage.submission_id == s.id):
        storage.delete(im.key)
        storage.delete(im.thumb_key)
        db.delete(im)
    audit(db, user.id, "lab_deleted", target_farm_id=s.farm_id, detail={"lab_id": s.id})
    db.delete(s)
    db.commit()
    return {"ok": True}


# ---------- 성적서 파일 올리기 ----------

def _mine_ids(db: Session) -> set[int]:
    return consultancy_farm_ids(db, current_cid())


def _find_farm(db: Session, name: str | None) -> Farm | None:
    if not name:
        return None
    key = name.replace(" ", "")
    for f in db.query(Farm).filter(cid_eq(Farm.consultancy_id)).all():
        if f.name.replace(" ", "") == key:
            return f
    return None


def _find_house(db: Session, farm: Farm, name: str | None) -> House | None:
    if not name:
        return None
    key = name.replace(" ", "")
    for h in db.query(House).filter(House.farm_id == farm.id):
        if h.name.replace(" ", "") == key:
            return h
    return None


@router.post("/import")
async def import_file(
    format: str = Query("standard_xlsx"),
    file: UploadFile = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """성적서 파일을 읽어 '작성 중' 결과로 만든다. 확인 후 하나씩 발행한다."""
    _need_bansuk(user)
    try:
        parser = get_parser(format)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    data = await file.read()
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "파일이 너무 큽니다")
    suffix = os.path.splitext(file.filename or "")[1].lower() or ".xlsx"
    with tempfile.NamedTemporaryFile(suffix=suffix) as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            parsed = parser.parse(tmp.name)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except Exception as e:  # noqa: BLE001 - 깨진 파일
            raise HTTPException(400, "파일을 읽을 수 없습니다. 양식을 확인해 주세요") from e
    created, skipped = [], []
    for item in parsed:
        farm = _find_farm(db, item.get("farm"))
        if not farm:
            skipped.append({"farm": item.get("farm"), "reason": "unknown_farm"})
            continue
        house = _find_house(db, farm, item.get("house"))
        body = LabIn(
            kind=item.get("kind", "other"), farm_id=farm.id, house_id=house.id if house else None,
            report_no=item.get("report_no"), requester=item.get("requester"), requested_on=item.get("requested_on"),
            sampled_on=item.get("sampled_on"), age_days=item.get("age_days"), method=item.get("method"),
            target=item.get("target"), disease=item.get("disease"), opinion=item.get("opinion"),
            samples=[SampleIn(**x) for x in item.get("samples", [])],
            sero=[SeroIn(**x) for x in item.get("sero", []) if x["antigen"] in ANTIGENS],
        )
        s = LabSubmission(created_by=user.id, source="import")
        db.add(s)
        _apply(db, s, body)
        created.append(s.id)
    audit(db, user.id, "lab_imported", detail={"created": len(created), "skipped": len(skipped), "format": format})
    db.commit()
    return {"created": created, "skipped": skipped}


# ---------- 성적서 이미지 (겔 사진·증폭 곡선·사진) ----------

IMAGE_KINDS = ("gel", "amp", "chart", "photo", "other")


@router.get("/images/{img_id}/{size}")
def image_file(img_id: int, size: Literal["full", "thumb"], exp: int = Query(...), sig: str = Query(...), db: Session = Depends(get_db)):
    if not check_lab_sig(img_id, size, exp, sig):
        raise HTTPException(403, "이미지 링크가 만료되었습니다. 화면을 새로 고쳐 주세요")
    im = db.get(LabImage, img_id)
    if not im:
        raise HTTPException(404, "이미지를 찾을 수 없습니다")
    key, mt = (im.thumb_key, "image/jpeg") if size == "thumb" else (im.key, im.media_type)
    return Response(storage.get(key), media_type=mt, headers={"Cache-Control": "private, max-age=3600"})


@router.post("/{sid}/images")
async def add_images(sid: int, kind: str = Query("other"), files: list[UploadFile] = File(...),
                     user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    if kind not in IMAGE_KINDS:
        raise HTTPException(400, "모르는 이미지 종류입니다")
    if len(files) > 12:
        raise HTTPException(400, "한 번에 12장까지 올릴 수 있습니다")
    top = db.query(LabImage).filter(LabImage.submission_id == s.id).count()
    for i, f in enumerate(files):
        try:
            meta = save_lab_image(s.id, await f.read())
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        db.add(LabImage(submission_id=s.id, kind=kind, source="upload", sort_order=top + i, **meta))
    audit(db, user.id, "lab_updated", target_farm_id=s.farm_id, detail={"lab_id": s.id, "images": len(files)})
    db.commit()
    return _detail(db, user, s)


class LaneMark(BaseModel):
    label: str = Field(max_length=40)
    x: float = Field(ge=0, le=1)


class BandMark(BaseModel):
    label: str = Field(max_length=24)
    y: float = Field(ge=0, le=1)


class MarksIn(BaseModel):
    """겔 사진 위 레인 이름과 밴드 크기 표시 (사진 크기에 대한 비율)"""
    lanes: list[LaneMark] = Field(default_factory=list, max_length=40)
    bands: list[BandMark] = Field(default_factory=list, max_length=8)


class ImageIn(BaseModel):
    kind: Literal["gel", "amp", "chart", "photo", "other"] | None = None
    caption: str | None = Field(default=None, max_length=200)
    sort_order: int | None = Field(default=None, ge=0, le=1000)
    marks: MarksIn | None = None


@router.patch("/{sid}/images/{img_id}")
def edit_image(sid: int, img_id: int, body: ImageIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    im = db.get(LabImage, img_id)
    if not im or im.submission_id != s.id:
        raise HTTPException(404, "이미지를 찾을 수 없습니다")
    if body.kind is not None:
        im.kind = body.kind
    if body.caption is not None:
        im.caption = body.caption.strip() or None
    if body.sort_order is not None:
        im.sort_order = body.sort_order
    if "marks" in body.model_fields_set:
        m = body.marks
        lanes = [{"label": x.label.strip(), "x": round(x.x, 4)} for x in (m.lanes if m else []) if x.label.strip()]
        bands = [{"label": x.label.strip(), "y": round(x.y, 4)} for x in (m.bands if m else []) if x.label.strip()]
        im.marks = {"lanes": sorted(lanes, key=lambda v: v["x"]), "bands": bands} if lanes or bands else None
    db.commit()
    return _detail(db, user, s)


@router.delete("/{sid}/images/{img_id}")
def delete_image(sid: int, img_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    im = db.get(LabImage, img_id)
    if not im or im.submission_id != s.id:
        raise HTTPException(404, "이미지를 찾을 수 없습니다")
    storage.delete(im.key)
    storage.delete(im.thumb_key)
    db.delete(im)
    db.commit()
    return _detail(db, user, s)


@router.get("/{sid}/file")
def original_file(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _need_staff(user)
    s = _get(db, user, sid)
    if not s.file_key:
        raise HTTPException(404, "원본 파일이 없습니다")
    from urllib.parse import quote

    name = s.file_name or "report.xlsx"
    return Response(storage.get(s.file_key), media_type="application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


# ---------- 성적서 엑셀 인식: 미리보기 → 확인 → 반영 ----------

import base64  # noqa: E402
import io  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import secrets  # noqa: E402

from PIL import Image as PILImage  # noqa: E402

from ..lab_importers import report as report_parser  # noqa: E402

PREVIEW_DIR = "lab/tmp"


def _bare(name: str | None) -> str:
    """농장·계사 이름 비교용: 띄어쓰기·괄호 내용 빼기"""
    return re.sub(r"\(.*?\)|\s", "", name or "").lower()


def _match_farm(farms: list[Farm], label: str | None) -> tuple[Farm | None, list[Farm]]:
    if not label:
        return None, []
    k, kb = label.replace(" ", "").lower(), _bare(label)
    exact = [f for f in farms if f.name.replace(" ", "").lower() == k]
    if exact:
        return exact[0], exact
    bare = [f for f in farms if _bare(f.name) == kb]
    if len(bare) == 1:
        return bare[0], bare
    part = [f for f in farms if kb and (_bare(f.name) in kb or kb in _bare(f.name))]
    return (part[0] if len(part) == 1 else None), (bare or part)[:5]


def _match_house(houses: list[House], label: str | None) -> House | None:
    if not label:
        return None
    k = label.replace(" ", "").lower()
    for h in houses:
        if h.name.replace(" ", "").lower() == k:
            return h
    kb = _bare(label)
    stem = re.split(r"[-_/]", kb)[0]  # '3동-1호차(봉산부화장)' → '3동'
    for cand in (kb, stem):
        hit = [h for h in houses if _bare(h.name) == cand]
        if len(hit) == 1:
            return hit[0]
    return None


def _dups(db: Session, it: dict, farm_id: int | None, house_id: int | None) -> list[LabSubmission]:
    """같은 성적서로 보이는 기존 결과: 접수번호+검사가 같거나, (접수번호 없는 누적 혈청표) 농장·계사·채혈일이 같은 혈청 결과."""
    if it.get("report_no"):
        q = db.query(LabSubmission).filter(or_(LabSubmission.report_no == it["report_no"], LabSubmission.report_no_src == it["report_no"]), LabSubmission.farm_id.in_(_mine_ids(db) or [0]))
        return [x for x in q if _bare(x.target) == _bare(it.get("target")) or _bare(x.title) == _bare(it.get("title"))]
    if it.get("kind") != "serology":
        # 접수번호 없는 예전 PCR 성적서: 같은 시트 이름·검사·의뢰일
        q = db.query(LabSubmission).filter(LabSubmission.sheet == it.get("sheet"), or_(LabSubmission.report_no.is_(None), LabSubmission.report_no_auto),
                                           LabSubmission.farm_id.in_(_mine_ids(db) or [0]))
        rq = str(it.get("requested_on") or "")[:10]
        return [x for x in q if _bare(x.target) == _bare(it.get("target")) and (x.requested_on.isoformat() if x.requested_on else "") == rq]
    if not it.get("sampled_on"):
        return []
    d = it["sampled_on"] if isinstance(it["sampled_on"], dt.date) else dt.date.fromisoformat(str(it["sampled_on"])[:10])
    q = db.query(LabSubmission).filter(LabSubmission.sampled_on == d, LabSubmission.kind == "serology", or_(LabSubmission.report_no.is_(None), LabSubmission.report_no_auto),
                                       LabSubmission.farm_id.in_(_mine_ids(db) or [0]))
    flab, hlab = _bare(it.get("farm_label") or it.get("farm")), _bare(it.get("house_label") or it.get("house"))
    out = []
    for x in q:
        same_farm = (farm_id and x.farm_id == farm_id) or (flab and _bare(x.farm_label) == flab)
        same_house = (house_id and x.house_id == house_id) or (hlab and _bare(x.house_label) == hlab)
        if same_farm and same_house:
            out.append(x)
    return out


def house_fields(db: Session, it: dict, farm_id: int | None) -> dict:
    """성적서의 계사별 줄을 등록된 계사에 맞춰 LabIn 필드로 (가져오기·일괄 가져오기 공용)."""
    out: dict = {"placed_text": it.get("placed_text"), "age_text": it.get("age_text")}
    rows = it.get("house_rows") or []
    if rows:
        houses = db.query(House).filter(House.farm_id == farm_id).all() if farm_id else []
        out["house_rows"] = [
            HouseRowIn(label=r.get("label") or "", house_id=(h.id if (h := _match_house(houses, r.get("label"))) else None),
                       placed_on=r.get("placed_on"), age_days=r.get("age_days"))
            for r in rows
        ]
    return out


def _thumb_data_url(data: bytes) -> str | None:
    try:
        im = PILImage.open(io.BytesIO(data))
        im = im.convert("RGB")
        im.thumbnail((240, 160))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=75)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:  # noqa: BLE001
        return None


def _parse_any(name: str, data: bytes) -> list[dict]:
    suffix = os.path.splitext(name or "")[1].lower() or ".xlsx"
    if suffix not in (".xlsx", ".xlsm", ".xls"):
        raise ValueError("엑셀 파일(.xlsx, .xls)만 올릴 수 있습니다")
    with tempfile.NamedTemporaryFile(suffix=suffix) as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            return report_parser.parse(tmp.name)
        except ValueError:
            # 표준 입력 양식(여러 건을 한 시트에)일 수도 있다
            try:
                return [{**x, "form": "sero_table" if x.get("kind") == "serology" else "gel", "images": [], "warnings": []}
                        for x in get_parser("standard_xlsx").parse(tmp.name)]
            except Exception:  # noqa: BLE001
                raise ValueError("성적서를 찾지 못했습니다. '접수번호' 칸이 있는 검사 성적서 엑셀인지 확인해 주세요") from None


def _jsonable(v):
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    raise TypeError


@router.post("/import/preview")
async def import_preview(files: list[UploadFile] = File(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """성적서 엑셀(여러 개 가능)을 읽어 무엇이 들어갈지 보여 준다. 저장은 commit에서."""
    _need_bansuk(user)
    if len(files) > 30:
        raise HTTPException(400, "한 번에 30개 파일까지 올릴 수 있습니다")
    token = secrets.token_hex(12)
    storage.purge(PREVIEW_DIR, older_than=24 * 3600)  # 반영하지 않은 지난 미리보기 정리
    farms = db.query(Farm).filter(cid_eq(Farm.consultancy_id)).order_by(Farm.name).all()
    houses_by_farm: dict[int, list[House]] = {}
    for h in db.query(House).filter(House.farm_id.in_([f.id for f in farms] or [0])).order_by(House.sort_order, House.id):
        houses_by_farm.setdefault(h.farm_id, []).append(h)
    items, errors, stash = [], [], []
    for fi, f in enumerate(files):
        data = await f.read()
        if len(data) > MAX_IMPORT_BYTES:
            errors.append({"file": f.filename, "error": "파일이 너무 큽니다"})
            continue
        try:
            parsed = _parse_any(f.filename or "", data)
        except ValueError as e:
            errors.append({"file": f.filename, "error": str(e)})
            continue
        except Exception:  # noqa: BLE001
            errors.append({"file": f.filename, "error": "파일을 읽을 수 없습니다. 양식을 확인해 주세요"})
            continue
        storage.put(f"{PREVIEW_DIR}/{token}/f{fi}", data)
        for it in parsed:
            idx = len(stash)
            imgs = it.pop("images", []) or []
            for j, im in enumerate(imgs):
                storage.put(f"{PREVIEW_DIR}/{token}/i{idx}_{j}", im["data"])
            stash.append({**it, "file_index": fi, "file_name": f.filename, "images": [{"kind": im["kind"]} for im in imgs]})
            farm, cands = _match_farm(farms, it.get("farm"))
            house = _match_house(houses_by_farm.get(farm.id, []), it.get("house")) if farm else None
            dd = _dups(db, it, farm.id if farm else None, house.id if house else None)
            dup = {"id": dd[0].id, "status": dd[0].status} if dd else None
            pos = [x["sample"] for x in it.get("samples", []) if x["result"] == "positive" and not x.get("control")]
            items.append({
                "index": idx, "file": f.filename, "sheet": it.get("sheet"), "title": it.get("title"), "form": it.get("form"),
                "kind": it.get("kind"), "report_no": it.get("report_no"), "farm_label": it.get("farm"), "house_label": it.get("house"),
                "farm_id": farm.id if farm else None, "house_id": house.id if house else None,
                "farm_candidates": [{"id": x.id, "name": x.name} for x in cands],
                "sampled_on": _d(it.get("sampled_on")), "issued_on": _d(it.get("issued_on")), "age_days": it.get("age_days"),
                "house_rows": it.get("house_rows") or [], "placed_text": it.get("placed_text"), "age_text": it.get("age_text"),
                "method": it.get("method"), "target": it.get("target"), "disease": it.get("disease"),
                "samples": len(it.get("samples", [])), "positives": pos, "sero": len(it.get("sero", [])),
                "antigens": sorted({x["antigen"] for x in it.get("sero", [])}, key=lambda a: list(ANTIGENS).index(a) if a in ANTIGENS else 99),
                "layers": sorted({x["layer"] for x in it.get("sero", []) if x.get("layer")}),
                "has_position": any(x.get("position") for x in it.get("sero", [])),
                "opinion": it.get("opinion"), "warnings": it.get("warnings", []),
                "images": [{"kind": im["kind"], "thumb": _thumb_data_url(im["data"])} for im in imgs],
                "duplicate": dup,
            })
    storage.put(f"{PREVIEW_DIR}/{token}/items.json", json.dumps(stash, default=_jsonable, ensure_ascii=False).encode())
    return {
        "token": token, "items": items, "errors": errors,
        "farms": [{"id": x.id, "name": x.name, "houses": [{"id": h.id, "name": h.name} for h in houses_by_farm.get(x.id, [])]} for x in farms],
    }


class CommitItem(BaseModel):
    index: int = Field(ge=0)
    action: Literal["create", "replace", "skip"] = "create"
    farm_id: int | None = None
    house_id: int | None = None
    disease: str | None = Field(default=None, max_length=40)


class CommitIn(BaseModel):
    token: str = Field(pattern=r"^[0-9a-f]{24}$")
    items: list[CommitItem] = Field(max_length=200)


@router.post("/import/commit")
def import_commit(body: CommitIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """미리보기에서 확인한 성적서를 '작성 중' 결과로 만든다 (이미지·원본 파일 포함). 발행은 하나씩."""
    _need_bansuk(user)
    base = f"{PREVIEW_DIR}/{body.token}"
    try:
        stash = json.loads(storage.get(f"{base}/items.json"))
    except FileNotFoundError:
        raise HTTPException(410, "미리보기가 만료되었습니다. 파일을 다시 올려 주세요") from None
    file_keys: dict[int, str] = {}
    created, replaced, skipped = [], [], 0
    for ci in body.items:
        if ci.action == "skip":
            skipped += 1
            continue
        if ci.index >= len(stash):
            raise HTTPException(400, "미리보기와 맞지 않습니다. 다시 올려 주세요")
        it = stash[ci.index]
        if not ci.farm_id:
            raise HTTPException(400, f"{it.get('report_no') or it.get('title')}: 농장을 골라 주세요")
        require_farm(db, user, ci.farm_id)
        if ci.action == "replace":
            for x in _dups(db, it, ci.farm_id, ci.house_id):
                if x.status == "issued":
                    raise HTTPException(409, f"{x.report_no}: 발행한 결과는 바꿀 수 없습니다. 먼저 발행을 취소해 주세요")
                for im in db.query(LabImage).filter(LabImage.submission_id == x.id):
                    storage.delete(im.key)
                    storage.delete(im.thumb_key)
                    db.delete(im)
                db.query(LabSample).filter(LabSample.submission_id == x.id).delete()
                db.query(SeroResult).filter(SeroResult.submission_id == x.id).delete()
                db.delete(x)
                replaced.append(x.id)
            db.flush()
        fi = it["file_index"]
        if fi not in file_keys:
            file_keys[fi] = save_lab_file(it.get("file_name") or "report.xlsx", storage.get(f"{base}/f{fi}"))
        el = it.get("elisa")
        lab_in = LabIn(
            kind=it.get("kind") or "other", farm_id=ci.farm_id, house_id=ci.house_id, report_no=it.get("report_no"),
            requester=it.get("requester"), requested_on=it.get("requested_on"), sampled_on=it.get("sampled_on"),
            issued_on=it.get("issued_on"), age_days=it.get("age_days"), method=it.get("method"), target=it.get("target"),
            disease=ci.disease if ci.disease is not None else it.get("disease"), opinion=it.get("opinion"), title=it.get("title"),
            form=it.get("form"), placed_on=it.get("placed_on"), head_count=it.get("head_count"), status_note=it.get("status_note"),
            farm_label=it.get("farm_label") or it.get("farm"), house_label=it.get("house_label") or it.get("house"),
            elisa=ElisaIn(**el) if el else None,
            samples=[SampleIn(**{k: v for k, v in x.items() if k in SampleIn.model_fields}) for x in it.get("samples", [])],
            sero=[SeroIn(**x) for x in it.get("sero", []) if x.get("antigen") in ANTIGENS],
            **house_fields(db, it, ci.farm_id),
        )
        s = LabSubmission(created_by=user.id, source="import", file_key=file_keys[fi], file_name=unicodedata.normalize("NFC", it.get("file_name") or "") or None,
                          sheet=it.get("sheet"))
        db.add(s)
        _apply(db, s, lab_in)
        for j, im in enumerate(it.get("images", [])):
            try:
                meta = save_lab_image(s.id, storage.get(f"{base}/i{ci.index}_{j}"))
            except (ValueError, FileNotFoundError):
                continue
            db.add(LabImage(submission_id=s.id, kind=im.get("kind") or "other", source="import", sort_order=j, **meta))
        created.append(s.id)
    audit(db, user.id, "lab_imported", detail={"created": len(created), "replaced": len(replaced), "skipped": skipped, "format": "report_xlsx"})
    db.commit()
    storage.purge(base)
    return {"created": created, "replaced": replaced, "skipped": skipped}
