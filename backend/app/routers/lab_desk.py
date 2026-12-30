"""검사 접수함: 접수 → 결과 입력(연구원) → 입력 완료 → 발행(대표·운영팀장).

- 접수: 대표·운영팀장이 농장(관리·검사만) 또는 기관 의뢰처, 시료, 맡길 검사를 적는다. 검사마다 성적서가 하나씩 생긴다.
- 완료 예정일: 검사별 기본 소요일(컨설팅사 설정)로 계산하고, 사람이 바꿀 수 있다. 소요일이 없으면 예정일도 없다.
- 연구원: 접수함·결과 입력·성적서·의뢰처·과제와 농장 기본 정보(계사·현재 일령·특이사항)만 본다. 생산 자료는 없다.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..lab_catalog import ANTIGENS
from ..models import (
    Farm,
    Flock,
    House,
    LabClient,
    LabLetterhead,
    LabOrder,
    LabProject,
    LabSubmission,
    LabTurnaround,
    Notification,
    SeroResult,
    User,
    Vaccination,
    Vaccine,
)
from ..security import BANSUK_ROLES, RESEARCHER_ROLE, STAFF_ROLES, current_cid, current_user
from ..services import flockcode, labno
from ..services.flocks import age_days, flock_location_at
from .. import lab_letterhead as letterhead
from ..storage import storage
from .lab import KINDS, LabIn, _apply, _detail, _has_rows

router = APIRouter(prefix="/api/lab", tags=["lab-desk"])

CLIENT_KINDS = ("institute", "company", "hatchery", "person", "other")
STAGES = ("requested", "entering", "ready", "issued")


def _staff(u: User) -> None:
    if u.role not in STAFF_ROLES:
        raise HTTPException(403, "컨설팅사 계정만 쓸 수 있습니다")


def _boss(u: User) -> None:
    if u.role not in BANSUK_ROLES:
        raise HTTPException(403, "대표·운영팀장 계정만 할 수 있습니다")


def _d(v: dt.date | None) -> str | None:
    return v.isoformat() if v else None


def _clean(v: str | None) -> str | None:
    return (v or "").strip() or None


def _today() -> dt.date:
    return dt.date.today()


# ---------- 번호·예정일 ----------

def _next_no(db: Session, col, prefix: str, width: int) -> str:
    rows = db.query(col).filter(col.like(f"{prefix}%")).all()
    n = 0
    for (v,) in rows:
        m = re.match(rf"^{re.escape(prefix)}(\d+)$", v or "")
        if m:
            n = max(n, int(m.group(1)))
    return f"{prefix}{n + 1:0{width}d}"


def next_order_no(db: Session, day: dt.date) -> str:
    return _next_no(db, LabOrder.order_no, f"R{day:%y}-", 4)


def turnaround_days(rows: list[LabTurnaround], kind: str, target: str | None) -> int | None:
    """검사 이름에 들어 있는 가장 구체적인(긴) 항목 → 그 분야 기본값 → 없음."""
    t = (target or "").casefold()
    best: tuple[int, int] | None = None
    for r in rows:
        if r.kind != kind or not r.target:
            continue
        key = r.target.casefold().strip()
        if key and key in t and (best is None or len(key) > best[0]):
            best = (len(key), r.days)
    if best:
        return best[1]
    for r in rows:
        if r.kind == kind and not r.target:
            return r.days
    return None


def _ta_rows(db: Session) -> list[LabTurnaround]:
    return db.query(LabTurnaround).filter(LabTurnaround.consultancy_id == current_cid()).all()


def recompute_due(db: Session, o: LabOrder, subs: list[LabSubmission], rows: list[LabTurnaround] | None = None) -> None:
    rows = rows if rows is not None else _ta_rows(db)
    dues = []
    for s in subs:
        days = turnaround_days(rows, s.kind, s.target)
        s.due_on = o.received_on + dt.timedelta(days=days) if days is not None else None
        if s.due_on:
            dues.append(s.due_on)
    if not o.due_manual:
        # 소요일을 모르는 검사가 하나라도 있으면 아는 것 중 가장 늦은 날 (모두 모르면 예정일 없음)
        o.due_on = max(dues) if dues else None


def stage_of(subs: list[LabSubmission]) -> str:
    st = [s.status for s in subs]
    if not st:
        return "requested"
    if all(x == "issued" for x in st):
        return "issued"
    if all(x in ("ready", "issued") for x in st):
        return "ready"
    if any(x in ("draft", "ready", "issued") for x in st):
        return "entering"
    return "requested"


def due_state(due: dt.date | None, stage: str) -> dict:
    if stage == "issued":
        return {"state": "done", "days": None}
    if stage == "ready":
        return {"state": "ready", "days": (due - _today()).days if due else None}
    if not due:
        return {"state": "none", "days": None}
    n = (due - _today()).days
    return {"state": "late" if n < 0 else "today" if n == 0 else "upcoming", "days": n}


# ---------- 알림 ----------

def _who(db: Session, o: LabOrder | None, s: LabSubmission | None = None) -> str:
    fid = (o.farm_id if o else None) or (s.farm_id if s else None)
    cid = (o.client_id if o else None) or (s.client_id if s else None)
    if fid:
        f = db.get(Farm, fid)
        return f.name if f else ""
    if cid:
        c = db.get(LabClient, cid)
        return c.name if c else ""
    return ""


def _notify_users(db: Session, uids: set[int], kind: str, data: dict) -> None:
    for uid in uids:
        db.add(Notification(user_id=uid, kind=kind, data=data))


def notify_ready(db: Session, s: LabSubmission, actor: User) -> None:
    """연구원이 입력을 마치면 접수한 사람과 컨설팅사 관리자에게 '발행 결정' 알림."""
    o = db.get(LabOrder, s.order_id) if s.order_id else None
    uids = {u for (u,) in db.query(User.id).filter(User.role == "admin", User.active.is_(True),
                                                   User.consultancy_id == s.consultancy_id)}
    if o and o.requested_by:
        uids.add(o.requested_by)
    uids.discard(actor.id)
    _notify_users(db, uids, "lab_ready", {"lab_id": s.id, "order_id": s.order_id, "farm": _who(db, o, s),
                                          "target": s.target or "", "lab_kind": s.kind, "by": actor.name})


def _notify_new(db: Session, o: LabOrder, actor: User, tests: list[str]) -> None:
    uids = {u for (u,) in db.query(User.id).filter(User.role == RESEARCHER_ROLE, User.active.is_(True),
                                                   User.consultancy_id == o.consultancy_id)}
    uids.discard(actor.id)
    _notify_users(db, uids, "lab_order_new", {"order_id": o.id, "farm": _who(db, o), "tests": ", ".join(tests)[:120],
                                              "due": _d(o.due_on), "by": actor.name})


# ---------- 공통 꺼내기 ----------

def _order(db: Session, user: User, oid: int) -> LabOrder:
    o = db.get(LabOrder, oid)
    if not o or o.consultancy_id != user.consultancy_id:
        raise HTTPException(404, "접수 건을 찾을 수 없습니다")
    return o


def _subs(db: Session, oids: list[int]) -> dict[int, list[LabSubmission]]:
    out: dict[int, list[LabSubmission]] = {i: [] for i in oids}
    if oids:
        for s in db.query(LabSubmission).filter(LabSubmission.order_id.in_(oids)).order_by(LabSubmission.id):
            out.setdefault(s.order_id, []).append(s)
    return out


def _sample_text(samples: list) -> str:
    return ", ".join(f"{x.get('kind', '')} {x.get('count')}".strip() if x.get("count") else str(x.get("kind", ""))
                     for x in samples or [] if x)


def _order_brief(db: Session, o: LabOrder, subs: list[LabSubmission], cache: dict) -> dict:
    def get(model, i):
        if not i:
            return None
        k = (model.__name__, i)
        if k not in cache:
            cache[k] = db.get(model, i)
        return cache[k]

    farm, house, client, project = get(Farm, o.farm_id), get(House, o.house_id), get(LabClient, o.client_id), get(LabProject, o.project_id)
    req = get(User, o.requested_by)
    stage = stage_of(subs)
    origin = "client" if not farm else ("test_only" if farm.contract_type == "test_only" else "managed")
    return {
        "id": o.id,
        "order_no": o.order_no,
        "origin": origin,
        "farm_id": o.farm_id,
        "farm": farm.name if farm else None,
        "house_id": o.house_id,
        "house": house.name if house else o.house_label,
        "flock_code": o.flock_code,
        "client_id": o.client_id,
        "client": client.name if client else None,
        "project_id": o.project_id,
        "project": project.name if project else None,
        "species": o.species,
        "received_on": _d(o.received_on),
        "sampled_on": _d(o.sampled_on),
        "age_days": o.age_days,
        "samples": o.samples or [],
        "samples_text": _sample_text(o.samples),
        "note": o.note,
        "requested_by": req.name if req else None,
        "due_on": _d(o.due_on),
        "due_manual": o.due_manual,
        "stage": stage,
        "due": due_state(o.due_on, stage),
        "tests": [{"id": s.id, "kind": s.kind, "target": s.target, "report_no": s.report_no, "status": s.status,
                   "due_on": _d(s.due_on), "has_rows": s.status != "requested"} for s in subs],
        "done": sum(1 for s in subs if s.status in ("ready", "issued")),
    }


_SORT = {"late": 0, "today": 1, "upcoming": 2, "none": 3, "ready": 4, "done": 5}


# ---------- 접수함 ----------

@router.get("/orders")
def list_orders(
    view: Literal["open", "ready", "issued", "all"] = "open",
    q: str | None = None,
    client_id: int | None = None,
    project_id: int | None = None,
    farm_id: int | None = None,
    limit: int = Query(300, le=1000),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """open: 결과를 기다리는 건(지연 → 오늘 → 가까운 예정일 → 예정일 없음). ready: 발행 결정 대기. issued: 발행 끝."""
    _staff(user)
    base = db.query(LabOrder).filter(LabOrder.consultancy_id == user.consultancy_id)
    if client_id:
        base = base.filter(LabOrder.client_id == client_id)
    if project_id:
        base = base.filter(LabOrder.project_id == project_id)
    if farm_id:
        base = base.filter(LabOrder.farm_id == farm_id)
    orders = base.order_by(LabOrder.received_on.desc(), LabOrder.id.desc()).limit(2000).all()
    subs = _subs(db, [o.id for o in orders])
    cache: dict = {}
    items = [_order_brief(db, o, subs.get(o.id, []), cache) for o in orders]
    if q:
        k = q.strip().casefold()
        items = [i for i in items if any(k in (str(i.get(f) or "")).casefold()
                                         for f in ("farm", "client", "project", "order_no", "house", "flock_code", "samples_text"))
                 or any(k in (t["target"] or "").casefold() or k in (t["report_no"] or "").casefold() for t in i["tests"])]
    today = _today()
    month0 = today.replace(day=1)
    counts = {
        "late": sum(1 for i in items if i["due"]["state"] == "late"),
        "today": sum(1 for i in items if i["due"]["state"] == "today"),
        "week": sum(1 for i in items if i["due"]["state"] == "upcoming" and i["due"]["days"] <= 7),
        "none": sum(1 for i in items if i["due"]["state"] == "none"),
        "open": sum(1 for i in items if i["stage"] in ("requested", "entering")),
        "ready": sum(1 for i in items if i["stage"] == "ready"),
        "issued_month": sum(1 for i in items if i["stage"] == "issued" and i["received_on"] >= month0.isoformat()),
    }
    if view == "open":
        items = [i for i in items if i["stage"] in ("requested", "entering")]
        items.sort(key=lambda i: (_SORT[i["due"]["state"]], i["due_on"] or "9999", i["received_on"]))
    elif view == "ready":
        items = [i for i in items if i["stage"] == "ready"]
        items.sort(key=lambda i: (i["due_on"] or "9999", i["received_on"]))
    elif view == "issued":
        items = [i for i in items if i["stage"] == "issued"]
    return {"items": items[:limit], "counts": counts, "can_order": user.role in BANSUK_ROLES,
            "is_researcher": user.role == RESEARCHER_ROLE}


class SampleLine(BaseModel):
    kind: str = Field(min_length=1, max_length=40)
    count: int | None = Field(default=None, ge=0, le=100000)


class TestLine(BaseModel):
    kind: Literal["pcr", "serology", "culture", "other"]
    target: str = Field(min_length=1, max_length=120)
    method: str | None = Field(default=None, max_length=60)
    disease: str | None = Field(default=None, max_length=40)


class OrderIn(BaseModel):
    farm_id: int | None = None
    client_id: int | None = None
    house_id: int | None = None
    house_label: str | None = Field(default=None, max_length=120)
    project_id: int | None = None
    species: str | None = Field(default=None, max_length=30)
    received_on: dt.date | None = None
    sampled_on: dt.date | None = None
    age_days: int | None = Field(default=None, ge=0, le=5000)
    placed_on: dt.date | None = None
    samples: list[SampleLine] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=2000)
    due_on: dt.date | None = None  # 직접 정한 예정일 (비우면 소요일로 계산)
    tests: list[TestLine] = Field(default_factory=list, max_length=30)
    no_flock: bool = False  # 계군과 상관없는 시료 (사료·물·환경 등): 계군번호 없이 접수


def _need_flock(db: Session, o: LabOrder, body: OrderIn) -> None:
    """농장 검사는 계군번호가 있어야 누적으로 볼 수 있다. 계사와 입추일(또는 일령)이 있으면 번호는 자동."""
    if o.farm_id is None or body.no_flock:
        return
    farm = db.get(Farm, o.farm_id)
    flockcode.sync_lab(db, o, farm)
    if not o.flock_code:
        raise HTTPException(400, "계군번호를 만들 수 없습니다. 입추일이나 일령을 적어 주세요 (사료·환경 시료면 '계군 없는 시료'를 고르세요)")
    if not o.house_id and not o.house_label:
        raise HTTPException(400, "계군번호에 들어갈 계사를 고르거나 적어 주세요 (사료·환경 시료면 '계군 없는 시료'를 고르세요)")


def _sub_in(o: LabOrder, t: TestLine | LabSubmission, requester: str | None) -> LabIn:
    return LabIn(kind=t.kind, farm_id=o.farm_id, client_id=o.client_id, project_id=o.project_id, house_id=o.house_id,
                 requester=requester, requested_on=o.received_on, sampled_on=o.sampled_on, age_days=o.age_days,
                 placed_on=o.placed_on, method=t.method, target=t.target, disease=t.disease,
                 house_label=o.house_label, status_note=None)


def _fill_order(db: Session, o: LabOrder, body: OrderIn) -> None:
    if (body.farm_id is None) == (body.client_id is None):
        raise HTTPException(400, "의뢰처를 농장 또는 기관 중 하나로 골라 주세요")
    cid = current_cid()
    if body.farm_id:
        f = db.get(Farm, body.farm_id)
        if not f or f.consultancy_id != cid:
            raise HTTPException(404, "농장을 찾을 수 없습니다")
    if body.client_id:
        c = db.get(LabClient, body.client_id)
        if not c or c.consultancy_id != cid:
            raise HTTPException(404, "의뢰처를 찾을 수 없습니다")
    if body.project_id:
        p = db.get(LabProject, body.project_id)
        if not p or p.consultancy_id != cid:
            raise HTTPException(404, "과제를 찾을 수 없습니다")
    house = db.get(House, body.house_id) if body.house_id else None
    if body.house_id and (not house or house.farm_id != body.farm_id):
        raise HTTPException(400, "이 농장의 계사가 아닙니다")
    o.farm_id, o.client_id, o.project_id, o.house_id = body.farm_id, body.client_id, body.project_id, body.house_id
    o.house_label = _clean(body.house_label)
    o.species = _clean(body.species)
    o.received_on = body.received_on or o.received_on or _today()
    o.sampled_on = body.sampled_on
    o.placed_on = body.placed_on
    o.samples = [x.model_dump() for x in body.samples]
    o.note = _clean(body.note)
    # 관리 농장 계사: 채취일(없으면 접수일)의 계군으로 일령을 자동으로 (직접 적으면 그 값)
    o.flock_id, o.age_days = None, body.age_days
    day = o.sampled_on or o.received_on
    if house and day:
        loc = flock_location_at(db, house.id, day)
        if loc:
            o.flock_id = loc.flock_id
            fl = db.get(Flock, loc.flock_id)
            if o.age_days is None and fl:
                o.age_days = age_days(fl, day)
            if fl and not o.placed_on:
                o.placed_on = fl.placed_on
    o.due_manual = body.due_on is not None
    if body.due_on is not None:
        o.due_on = body.due_on


@router.post("/orders")
def create_order(body: OrderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """대표·운영팀장이 검사를 접수한다. 검사마다 성적서(접수됨 상태)를 만들고 연구원에게 알린다."""
    _boss(user)
    if not body.tests:
        raise HTTPException(400, "맡길 검사를 하나 이상 골라 주세요")
    o = LabOrder(consultancy_id=current_cid(), requested_by=user.id)
    _fill_order(db, o, body)
    _need_flock(db, o, body)
    o.order_no = next_order_no(db, o.received_on)
    db.add(o)
    db.flush()
    subs: list[LabSubmission] = []
    for t in body.tests:
        s = LabSubmission(created_by=user.id, source="manual", order_id=o.id)
        db.add(s)
        _apply(db, s, _sub_in(o, t, user.name))
        s.status = "requested"
        s.age_days = o.age_days
        s.flock_id = o.flock_id
        db.flush()
        s.report_no = labno.for_order(db, o.consultancy_id, s.kind, o.received_on, subs)
        s.report_no_auto = True
        subs.append(s)
    recompute_due(db, o, subs)
    db.flush()
    _notify_new(db, o, user, [t.target for t in body.tests])
    audit(db, user.id, "lab_order_created", target_farm_id=o.farm_id, detail={"order_id": o.id, "tests": len(subs)})
    db.commit()
    return order_detail(o.id, user, db)


@router.get("/orders/{oid}")
def order_detail(oid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _staff(user)
    o = _order(db, user, oid)
    subs = _subs(db, [o.id])[o.id]
    out = _order_brief(db, o, subs, {})
    out.update(placed_on=_d(o.placed_on), can_order=user.role in BANSUK_ROLES)
    out["farm_info"] = farm_brief(db, db.get(Farm, o.farm_id), focus_house=o.house_id) if o.farm_id else None
    c = db.get(LabClient, o.client_id) if o.client_id else None
    out["client_info"] = _client_dict(db, c) if c else None
    return out


@router.put("/orders/{oid}")
def update_order(oid: int, body: OrderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수 내용 고치기 (대표·운영팀장). 아직 발행하지 않은 성적서에 머리 정보를 다시 적는다. 검사 추가도 여기서."""
    _boss(user)
    o = _order(db, user, oid)
    had = o.flock_code
    _fill_order(db, o, body)
    if had:  # 예전에 계군 없이 받은 접수는 다른 칸만 고칠 수 있게 그대로 둔다
        _need_flock(db, o, body)
    subs = _subs(db, [o.id])[o.id]
    for s in subs:
        if s.status == "issued":
            continue
        s.farm_id, s.client_id, s.project_id, s.house_id = o.farm_id, o.client_id, o.project_id, o.house_id
        s.house_label, s.requested_on, s.sampled_on = o.house_label, o.received_on, o.sampled_on
        s.age_days, s.flock_id, s.placed_on = o.age_days, o.flock_id, o.placed_on
    have = {(s.kind, (s.target or "").strip()) for s in subs}
    for t in body.tests:
        if (t.kind, t.target.strip()) in have:
            continue
        s = LabSubmission(created_by=user.id, source="manual", order_id=o.id)
        db.add(s)
        _apply(db, s, _sub_in(o, t, user.name))
        s.status, s.age_days, s.flock_id = "requested", o.age_days, o.flock_id
        db.flush()
        s.report_no = labno.for_order(db, o.consultancy_id, s.kind, o.received_on, subs)
        s.report_no_auto = True
        subs.append(s)
    recompute_due(db, o, subs)
    audit(db, user.id, "lab_order_updated", target_farm_id=o.farm_id, detail={"order_id": o.id})
    db.commit()
    return order_detail(o.id, user, db)


class DueIn(BaseModel):
    due_on: dt.date | None = None  # 비우면 소요일로 다시 계산
    reason: str | None = Field(default=None, max_length=200)


@router.post("/orders/{oid}/due")
def set_due(oid: int, body: DueIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """완료 예정일 바꾸기 (연구원도 가능). 바뀌면 접수한 사람에게 알린다."""
    _staff(user)
    o = _order(db, user, oid)
    before = o.due_on
    subs = _subs(db, [o.id])[o.id]
    if body.due_on is None:
        o.due_manual = False
        recompute_due(db, o, subs)
    else:
        o.due_manual, o.due_on = True, body.due_on
    if o.due_on != before and o.requested_by and o.requested_by != user.id:
        _notify_users(db, {o.requested_by}, "lab_due_changed",
                      {"order_id": o.id, "farm": _who(db, o), "due": _d(o.due_on), "before": _d(before),
                       "reason": _clean(body.reason) or "", "by": user.name})
    audit(db, user.id, "lab_due_changed", target_farm_id=o.farm_id, detail={"order_id": o.id, "due": _d(o.due_on)})
    db.commit()
    return order_detail(o.id, user, db)


@router.delete("/orders/{oid}")
def delete_order(oid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """결과를 아직 하나도 넣지 않은 접수만 지운다 (잘못 접수한 경우)."""
    _boss(user)
    o = _order(db, user, oid)
    subs = _subs(db, [o.id])[o.id]
    if any(s.status != "requested" or _has_rows(db, s) for s in subs):
        raise HTTPException(409, "결과를 입력한 검사가 있어 지울 수 없습니다")
    for s in subs:
        db.delete(s)
    db.flush()
    db.delete(o)
    audit(db, user.id, "lab_order_deleted", detail={"order_id": oid})
    db.commit()
    return {"ok": True}


@router.delete("/orders/{oid}/tests/{sid}")
def delete_test(oid: int, sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    o = _order(db, user, oid)
    s = db.get(LabSubmission, sid)
    if not s or s.order_id != o.id:
        raise HTTPException(404, "검사를 찾을 수 없습니다")
    if s.status != "requested" or _has_rows(db, s):
        raise HTTPException(409, "결과를 입력한 검사는 지울 수 없습니다")
    db.delete(s)
    db.flush()
    recompute_due(db, o, _subs(db, [o.id])[o.id])
    db.commit()
    return order_detail(o.id, user, db)


@router.get("/targets")
def targets(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수할 때 고를 검사 목록: 이 컨설팅사가 실제로 해 온 검사 (많이 한 순)."""
    _staff(user)
    rows = (
        db.query(LabSubmission.kind, LabSubmission.target, LabSubmission.method, LabSubmission.disease, func.count(LabSubmission.id))
        .filter(LabSubmission.consultancy_id == user.consultancy_id, LabSubmission.target.isnot(None))
        .group_by(LabSubmission.kind, LabSubmission.target, LabSubmission.method, LabSubmission.disease)
        .all()
    )
    best: dict[tuple[str, str], dict] = {}
    for kind, target, method, disease, n in rows:
        k = (kind, target.strip())
        cur = best.get(k)
        if cur is None:
            best[k] = {"kind": kind, "target": target.strip(), "method": method, "disease": disease, "n": n}
        else:
            cur["n"] += n
            if not cur["method"] and method:
                cur["method"] = method
            if not cur["disease"] and disease:
                cur["disease"] = disease
    items = sorted(best.values(), key=lambda x: (-x["n"], x["target"]))
    return {"items": items[:300], "kinds": list(KINDS),
            "antigens": [{"code": c, "label": label} for c, (label, _d2) in ANTIGENS.items()]}


# ---------- 소요일 설정 ----------

class TaLine(BaseModel):
    kind: Literal["pcr", "serology", "culture", "other"]
    target: str | None = Field(default=None, max_length=120)
    days: int = Field(ge=0, le=365)


class TaIn(BaseModel):
    items: list[TaLine] = Field(default_factory=list, max_length=200)


def _ta_list(db: Session) -> list[dict]:
    return [{"id": r.id, "kind": r.kind, "target": r.target, "days": r.days}
            for r in sorted(_ta_rows(db), key=lambda r: (KINDS.index(r.kind) if r.kind in KINDS else 9, r.target or ""))]


@router.get("/turnaround")
def get_turnaround(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _staff(user)
    return {"items": _ta_list(db), "can_edit": user.role in BANSUK_ROLES}


@router.put("/turnaround")
def put_turnaround(body: TaIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """검사별 기본 소요일 (전체 바꾸기). 아직 끝나지 않은 접수의 예정일도 다시 계산한다 (사람이 정한 예정일은 그대로)."""
    _boss(user)
    cid = current_cid()
    seen = set()
    db.query(LabTurnaround).filter(LabTurnaround.consultancy_id == cid).delete()
    for x in body.items:
        k = (x.kind, (x.target or "").strip().casefold())
        if k in seen:
            continue
        seen.add(k)
        db.add(LabTurnaround(consultancy_id=cid, kind=x.kind, target=_clean(x.target), days=x.days))
    db.flush()
    rows = _ta_rows(db)
    orders = db.query(LabOrder).filter(LabOrder.consultancy_id == cid).all()
    subs = _subs(db, [o.id for o in orders])
    for o in orders:
        ss = subs.get(o.id, [])
        if stage_of(ss) != "issued":
            recompute_due(db, o, ss, rows)
    audit(db, user.id, "lab_turnaround_changed", detail={"items": len(seen)})
    db.commit()
    return {"items": _ta_list(db), "can_edit": True}


# ---------- 성적서 아래쪽 발행 기관 정보 (로고·직인·상호·주소) ----------

class LetterheadIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    name_en: str | None = Field(default=None, max_length=160)
    address: str | None = Field(default=None, max_length=200)
    contact: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=300)


class NumberingIn(BaseModel):
    prefix: str = Field(default="", max_length=6, pattern=r"^[A-Za-z0-9가-힣]*$")
    pcr: str = Field(default="PCR", min_length=1, max_length=8, pattern=r"^[A-Za-z0-9가-힣.]+$")
    serology: str = Field(default="SERO", min_length=1, max_length=8, pattern=r"^[A-Za-z0-9가-힣.]+$")
    culture: str = Field(default="Bact", min_length=1, max_length=8, pattern=r"^[A-Za-z0-9가-힣.]+$")
    other: str = Field(default="ETC", min_length=1, max_length=8, pattern=r"^[A-Za-z0-9가-힣.]+$")


def _numbering_out(db: Session, user: User) -> dict:
    cid = current_cid()
    return {**labno.settings(db, cid), "next": {k: labno.next_no(db, cid, k) for k in labno.GROUPS}, "can_edit": user.role in BANSUK_ROLES}


@router.get("/numbering")
def get_numbering(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수번호 규칙과 분야별 다음 번호."""
    _staff(user)
    return _numbering_out(db, user)


@router.put("/numbering")
def put_numbering(body: NumberingIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수번호 규칙 바꾸기. 이미 붙은 번호는 그대로, 다음 번호부터."""
    _boss(user)
    v = body.model_dump()
    if len({v[k].casefold() for k in labno.GROUPS}) < len(labno.GROUPS):
        raise HTTPException(400, "분야마다 다른 글자를 써 주세요")
    lh = _lh(db) or LabLetterhead(consultancy_id=current_cid())
    db.add(lh)
    lh.numbering = v
    audit(db, user.id, "lab_numbering_changed", detail=v)
    db.commit()
    return _numbering_out(db, user)


def _lh(db: Session) -> LabLetterhead | None:
    return db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == current_cid()).first()


def _lh_out(db: Session, user: User) -> dict:
    lh = _lh(db)
    out = letterhead.public(lh) or {f: None for f in (*letterhead.FIELDS, "logo", "stamp")}
    if lh:  # 글이 모두 비어 있어도 고칠 수 있게
        out.update({f: getattr(lh, f) for f in letterhead.FIELDS})
    out["can_edit"] = user.role in BANSUK_ROLES
    return out


@router.get("/letterhead")
def get_letterhead(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _staff(user)
    return _lh_out(db, user)


@router.put("/letterhead")
def put_letterhead(body: LetterheadIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """성적서 아래쪽 글: 상호·영문 이름·주소·연락처·안내 문구"""
    _boss(user)
    lh = _lh(db) or LabLetterhead(consultancy_id=current_cid())
    db.add(lh)
    for f in letterhead.FIELDS:
        setattr(lh, f, (getattr(body, f) or "").strip() or None)
    audit(db, user.id, "lab_letterhead_changed")
    db.commit()
    return _lh_out(db, user)


@router.post("/letterhead/{which}")
async def put_letterhead_image(which: Literal["logo", "stamp"], file: UploadFile = File(...),
                               user: User = Depends(current_user), db: Session = Depends(get_db)):
    """로고·직인 그림 바꾸기"""
    _boss(user)
    data = await file.read()
    lh = _lh(db) or LabLetterhead(consultancy_id=current_cid())
    db.add(lh)
    try:
        key = letterhead.save_image(current_cid(), which, data)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    old = getattr(lh, f"{which}_key")
    setattr(lh, f"{which}_key", key)
    audit(db, user.id, "lab_letterhead_image", detail={"which": which})
    db.commit()
    if old:
        storage.delete(old)
    return _lh_out(db, user)


@router.delete("/letterhead/{which}")
def delete_letterhead_image(which: Literal["logo", "stamp"], user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    lh = _lh(db)
    if lh and getattr(lh, f"{which}_key"):
        old = getattr(lh, f"{which}_key")
        setattr(lh, f"{which}_key", None)
        audit(db, user.id, "lab_letterhead_image", detail={"which": which, "removed": True})
        db.commit()
        storage.delete(old)
    return _lh_out(db, user)


@router.get("/letterhead/file/{cid}/{which}")
def letterhead_file(cid: int, which: Literal["logo", "stamp"], exp: int = Query(...), sig: str = Query(...),
                    db: Session = Depends(get_db)):
    """성적서의 로고·직인 그림 (서명 링크: 성적서를 볼 수 있는 사람에게만 링크가 나간다)"""
    lh = db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == cid).first()
    key = getattr(lh, f"{which}_key", None) if lh else None
    if not key or not letterhead.check_sig(cid, which, key, exp, sig):
        raise HTTPException(403, "그림 링크가 만료되었습니다. 화면을 새로 고쳐 주세요")
    return Response(storage.get(key), media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


# ---------- 의뢰처 (기관·회사·개인) ----------

def _client_dict(db: Session, c: LabClient, counts: dict | None = None) -> dict:
    return {"id": c.id, "name": c.name, "kind": c.kind, "aliases": c.aliases or [], "contact": c.contact, "phone": c.phone,
            "email": c.email, "sido": c.sido, "sigungu": c.sigungu, "address": c.address, "note": c.note, "active": c.active,
            "reports": (counts or {}).get(c.id, 0)}


class ClientIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Literal["institute", "company", "hatchery", "person", "other"] = "institute"
    aliases: list[str] = Field(default_factory=list, max_length=20)
    contact: str | None = Field(default=None, max_length=60)
    phone: str | None = Field(default=None, max_length=30)
    email: str | None = Field(default=None, max_length=120)
    sido: str | None = Field(default=None, max_length=20)
    sigungu: str | None = Field(default=None, max_length=30)
    address: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=2000)
    active: bool = True


def _put_client(c: LabClient, b: ClientIn) -> None:
    c.name = b.name.strip()
    c.kind = b.kind
    c.aliases = [a.strip() for a in b.aliases if a and a.strip()][:20]
    for k in ("contact", "phone", "email", "sido", "sigungu", "address", "note"):
        setattr(c, k, _clean(getattr(b, k)))
    c.active = b.active


@router.get("/clients")
def list_clients(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _staff(user)
    counts = dict(db.query(LabSubmission.client_id, func.count(LabSubmission.id))
                  .filter(LabSubmission.consultancy_id == user.consultancy_id, LabSubmission.client_id.isnot(None))
                  .group_by(LabSubmission.client_id).all())
    rows = db.query(LabClient).filter(LabClient.consultancy_id == user.consultancy_id).order_by(LabClient.active.desc(), LabClient.name)
    return {"items": [_client_dict(db, c, counts) for c in rows], "can_edit": user.role in BANSUK_ROLES}


def _dup_name(db: Session, name: str, skip: int | None = None) -> None:
    q = db.query(LabClient).filter(LabClient.consultancy_id == current_cid(), func.lower(LabClient.name) == name.strip().lower())
    if skip:
        q = q.filter(LabClient.id != skip)
    if q.first():
        raise HTTPException(409, "같은 이름의 의뢰처가 이미 있습니다")


@router.post("/clients")
def create_client(body: ClientIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    _dup_name(db, body.name)
    c = LabClient(consultancy_id=current_cid())
    _put_client(c, body)
    db.add(c)
    db.flush()
    audit(db, user.id, "lab_client_created", detail={"client_id": c.id})
    db.commit()
    return _client_dict(db, c)


@router.put("/clients/{cid}")
def update_client(cid: int, body: ClientIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    c = db.get(LabClient, cid)
    if not c or c.consultancy_id != current_cid():
        raise HTTPException(404, "의뢰처를 찾을 수 없습니다")
    _dup_name(db, body.name, skip=c.id)
    _put_client(c, body)
    audit(db, user.id, "lab_client_updated", detail={"client_id": c.id})
    db.commit()
    return _client_dict(db, c)


# ---------- 과제 ----------

class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    code: str | None = Field(default=None, max_length=60)
    client_id: int | None = None
    starts_on: dt.date | None = None
    ends_on: dt.date | None = None
    manager: str | None = Field(default=None, max_length=60)
    note: str | None = Field(default=None, max_length=2000)
    active: bool = True


def _project_dict(db: Session, p: LabProject, counts: dict | None = None, names: dict | None = None) -> dict:
    return {"id": p.id, "name": p.name, "code": p.code, "client_id": p.client_id,
            "client": (names or {}).get(p.client_id) if p.client_id else None,
            "starts_on": _d(p.starts_on), "ends_on": _d(p.ends_on), "manager": p.manager, "note": p.note,
            "active": p.active, "reports": (counts or {}).get(p.id, 0)}


@router.get("/projects")
def list_projects(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _staff(user)
    counts = dict(db.query(LabSubmission.project_id, func.count(LabSubmission.id))
                  .filter(LabSubmission.consultancy_id == user.consultancy_id, LabSubmission.project_id.isnot(None))
                  .group_by(LabSubmission.project_id).all())
    names = {c.id: c.name for c in db.query(LabClient).filter(LabClient.consultancy_id == user.consultancy_id)}
    rows = db.query(LabProject).filter(LabProject.consultancy_id == user.consultancy_id).order_by(
        LabProject.active.desc(), LabProject.starts_on.desc().nullslast(), LabProject.name)
    return {"items": [_project_dict(db, p, counts, names) for p in rows], "can_edit": user.role in BANSUK_ROLES}


def _put_project(db: Session, p: LabProject, b: ProjectIn) -> None:
    if b.client_id:
        c = db.get(LabClient, b.client_id)
        if not c or c.consultancy_id != current_cid():
            raise HTTPException(404, "의뢰처를 찾을 수 없습니다")
    if b.starts_on and b.ends_on and b.ends_on < b.starts_on:
        raise HTTPException(400, "끝나는 날이 시작일보다 빠릅니다")
    p.name = b.name.strip()
    p.client_id = b.client_id
    p.starts_on, p.ends_on, p.active = b.starts_on, b.ends_on, b.active
    for k in ("code", "manager", "note"):
        setattr(p, k, _clean(getattr(b, k)))


@router.post("/projects")
def create_project(body: ProjectIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    p = LabProject(consultancy_id=current_cid())
    _put_project(db, p, body)
    db.add(p)
    db.flush()
    audit(db, user.id, "lab_project_created", detail={"project_id": p.id})
    db.commit()
    return _project_dict(db, p)


@router.put("/projects/{pid}")
def update_project(pid: int, body: ProjectIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    p = db.get(LabProject, pid)
    if not p or p.consultancy_id != current_cid():
        raise HTTPException(404, "과제를 찾을 수 없습니다")
    _put_project(db, p, body)
    audit(db, user.id, "lab_project_updated", detail={"project_id": p.id})
    db.commit()
    return _project_dict(db, p)


# ---------- 농장 기본 정보 (연구원도 본다: 생산 자료 없음) ----------

def farm_brief(db: Session, f: Farm | None, focus_house: int | None = None, today: dt.date | None = None) -> dict | None:
    if not f:
        return None
    today = today or _today()
    houses = []
    for h in db.query(House).filter(House.farm_id == f.id, House.active.is_(True)).order_by(House.sort_order, House.id):
        loc = flock_location_at(db, h.id, today)
        fl = db.get(Flock, loc.flock_id) if loc else None
        last_vx = None
        if fl:
            v = (db.query(Vaccination, Vaccine.name).join(Vaccine, Vaccine.id == Vaccination.vaccine_id)
                 .filter(Vaccination.flock_id == fl.id).order_by(Vaccination.date.desc()).first())
            if v:
                last_vx = {"name": v[1], "date": _d(v[0].date), "age_days": age_days(fl, v[0].date)}
        houses.append({
            "id": h.id, "name": h.name, "flock_code": loc.code if loc else None, "kind": h.kind, "focus": h.id == focus_house,
            "flock": ({"id": fl.id, "name": fl.name, "code": loc.code, "placed_on": _d(fl.placed_on), "age_days": age_days(fl, today),
                       "breed": fl.breed, "placed_count": fl.placed_count, "status": fl.status, "last_vaccination": last_vx}
                      if fl else None),
        })
    last_sero = None
    hq = db.query(LabSubmission).filter(LabSubmission.farm_id == f.id, LabSubmission.kind == "serology",
                                        LabSubmission.status == "issued")
    if focus_house:
        hq = hq.filter(LabSubmission.house_id == focus_house)
    s = hq.order_by(LabSubmission.sampled_on.desc().nullslast(), LabSubmission.id.desc()).first()
    if s:
        rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).all()
        means: dict[str, list[float]] = {}
        for r in rows:
            if r.mean is not None:
                means.setdefault(r.antigen, []).append(r.mean)
        last_sero = {"id": s.id, "sampled_on": _d(s.sampled_on), "age_days": s.age_days,
                     "means": [{"antigen": a, "label": ANTIGENS.get(a, (a,))[0], "mean": round(sum(v) / len(v), 1)}
                               for a, v in means.items()]}
    return {"id": f.id, "name": f.name, "region": f.region, "address": f.address, "owner_name": f.owner_name,
            "phone": f.phone, "contract_type": f.contract_type, "note": f.note, "houses": houses, "last_sero": last_sero}


@router.get("/farms")
def lab_farms(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """농장 목록: 계사별 현재 계군·일령, 특이사항, 최근 검사 (연구원 화면)."""
    _staff(user)
    farms = db.query(Farm).filter(Farm.consultancy_id == user.consultancy_id, Farm.active.is_(True)).order_by(Farm.name).all()
    recent = dict(db.query(LabSubmission.farm_id, func.max(LabSubmission.sampled_on))
                  .filter(LabSubmission.consultancy_id == user.consultancy_id, LabSubmission.farm_id.isnot(None))
                  .group_by(LabSubmission.farm_id).all())
    open_ = dict(db.query(LabOrder.farm_id, func.count(LabOrder.id))
                 .join(LabSubmission, LabSubmission.order_id == LabOrder.id)
                 .filter(LabOrder.consultancy_id == user.consultancy_id, LabSubmission.status.in_(("requested", "draft")))
                 .group_by(LabOrder.farm_id).all())
    out = []
    for f in farms:
        b = farm_brief(db, f)
        b["last_tested"] = _d(recent.get(f.id))
        b["open_tests"] = open_.get(f.id, 0)
        out.append(b)
    return {"items": out, "can_edit": user.role in BANSUK_ROLES}


class FarmNoteIn(BaseModel):
    note: str | None = Field(default=None, max_length=2000)


@router.put("/farms/{fid}/note")
def farm_note(fid: int, body: FarmNoteIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _boss(user)
    f = db.get(Farm, fid)
    if not f or f.consultancy_id != current_cid():
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    f.note = _clean(body.note)
    audit(db, user.id, "farm_note_changed", target_farm_id=f.id)
    db.commit()
    return farm_brief(db, f)


class TestFarmIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    region: str | None = Field(default=None, max_length=100)  # 예: 충북 음성군
    address: str | None = Field(default=None, max_length=200)
    owner_name: str | None = Field(default=None, max_length=50)
    phone: str | None = Field(default=None, max_length=30)
    note: str | None = Field(default=None, max_length=2000)
    houses: list[str] = Field(default_factory=list, max_length=60)


@router.post("/farms")
def create_test_farm(body: TestFarmIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """처음 검사를 맡긴 농장을 '검사만 농장'으로 바로 등록 (접수 화면에서)."""
    _boss(user)
    cid = current_cid()
    name = body.name.strip()
    if db.query(Farm).filter(Farm.consultancy_id == cid, func.lower(Farm.name) == name.lower()).first():
        raise HTTPException(409, "같은 이름의 농장이 이미 있습니다")
    f = Farm(name=name, consultancy_id=cid, contract_type="test_only", region=_clean(body.region),
             address=_clean(body.address), owner_name=_clean(body.owner_name), phone=_clean(body.phone), note=_clean(body.note))
    db.add(f)
    db.flush()
    for i, hn in enumerate(h.strip() for h in body.houses if h and h.strip()):
        db.add(House(farm_id=f.id, name=hn[:50], sort_order=i))
    audit(db, user.id, "farm_created", target_farm_id=f.id, detail={"contract_type": "test_only", "via": "lab_desk"})
    db.commit()
    return farm_brief(db, f)


@router.get("/houses")
def lab_houses(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수 화면: 계사 목록과 오늘 일령."""
    _staff(user)
    f = db.get(Farm, farm_id)
    if not f or f.consultancy_id != user.consultancy_id:
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    return farm_brief(db, f)


@router.get("/flock-code")
def flock_code_preview(farm_id: int, house_id: int | None = None, label: str | None = None, day: dt.date | None = None,
                       placed_on: dt.date | None = None, age: int | None = None,
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    """접수·입력 화면: 저장하면 붙을 계군번호 미리 보기."""
    _staff(user)
    f = db.get(Farm, farm_id)
    if not f or f.consultancy_id != user.consultancy_id:
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    if not house_id and not (label or "").strip():
        return {"flock_code": None}
    return {"flock_code": flockcode.resolve(db, f, house_id=house_id, label=label, day=day, placed_on=placed_on, age=age)}


@router.get("/age")
def age_at(house_id: int, day: dt.date, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """계사와 날짜로 그날 일령 (접수 화면에서 채취일을 바꿀 때)."""
    _staff(user)
    h = db.get(House, house_id)
    f = db.get(Farm, h.farm_id) if h else None
    if not f or f.consultancy_id != user.consultancy_id:
        raise HTTPException(404, "계사를 찾을 수 없습니다")
    loc = flock_location_at(db, h.id, day)
    fl = db.get(Flock, loc.flock_id) if loc else None
    return {"age_days": age_days(fl, day) if fl else None, "placed_on": _d(fl.placed_on) if fl else None,
            "flock": fl.name if fl else None, "flock_code": loc.code if loc else None}

