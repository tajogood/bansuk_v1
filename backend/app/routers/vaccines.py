"""백신 마스터, 프로그램, 계군 적용, 접종 기록.

반석: 모두 관리 (반석이 직접 접종). 농장: 자기 계군의 프로그램·일정·접종 기록 보기.
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Flock, FlockProgram, PlannedVaccination, ProgramItem, ProgramUse, User, Vaccination, Vaccine, VaccineProgram
from ..security import BANSUK_ROLES, cid_eq, current_cid, current_user, owned, require_farm, require_own_farm, managed_farm_ids
from ..services import vaccines as svc
from ..services.flocks import age_days

router = APIRouter(prefix="/api", tags=["vaccines"])

Kind = Literal["live", "inactivated", "vector", "other"]
Route = Literal["spray", "drinking", "eye_drop", "nasal", "injection_im", "injection_sc", "wing_web", "in_ovo", "other"]


def _bansuk(user: User = Depends(current_user)) -> User:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "관리자·수의사 계정만 할 수 있습니다")
    return user


# ---------- 백신 ----------

class Component(BaseModel):
    disease: str = Field(min_length=1, max_length=40)
    strain: str | None = Field(default=None, max_length=80)


class VaccineIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    maker: str | None = Field(default=None, max_length=100)
    kind: Kind = "live"
    route: Route = "spray"
    components: list[Component] = Field(min_length=1, max_length=10)
    note: str | None = Field(default=None, max_length=2000)
    active: bool = True
    dose_default: str | None = Field(default=None, max_length=40)
    usage_note: str | None = Field(default=None, max_length=3000)
    traits_note: str | None = Field(default=None, max_length=3000)


def _vaccine_dict(v: Vaccine) -> dict:
    return {"id": v.id, "name": v.name, "maker": v.maker, "kind": v.kind, "route": v.route, "components": v.components or [], "note": v.note, "active": v.active,
            "dose_default": v.dose_default, "usage_note": v.usage_note, "traits_note": v.traits_note}


@router.get("/vaccines/{vaccine_id}/info")
def vaccine_info(vaccine_id: int, route: Route | None = None, age: int | None = None, _: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """알려진 용법·특성 (항원·균주·종류·경로별 일반 정보 + 반석 메모 + 쓰이는 프로그램)."""
    from ..i18n import current_lang
    from ..services import vaccine_knowledge as kb
    from .vaccine_advice import offers_of

    v = owned(db, Vaccine, vaccine_id, "백신을 찾을 수 없습니다")
    return {**kb.info(db, v, en=current_lang() == "en", route=route, age=age), "offers": offers_of(db).get(v.id, [])}


@router.get("/vaccines")
def list_vaccines(_: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from .vaccine_advice import offers_of

    offers = offers_of(db)
    return {"vaccines": [{**_vaccine_dict(v), "offers": offers.get(v.id, [])} for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id)).order_by(Vaccine.active.desc(), Vaccine.name)]}


@router.post("/vaccines")
def create_vaccine(body: VaccineIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    v = Vaccine(**{**body.model_dump(), "components": [c.model_dump() for c in body.components]}, consultancy_id=current_cid())
    db.add(v)
    db.flush()
    audit(db, user.id, "vaccine_saved", detail={"vaccine_id": v.id})
    db.commit()
    return _vaccine_dict(v)


@router.put("/vaccines/{vaccine_id}")
def update_vaccine(vaccine_id: int, body: VaccineIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    v = owned(db, Vaccine, vaccine_id, "백신을 찾을 수 없습니다")
    for k, val in body.model_dump().items():
        setattr(v, k, val)
    v.components = [c.model_dump() for c in body.components]
    audit(db, user.id, "vaccine_saved", detail={"vaccine_id": v.id})
    db.commit()
    return _vaccine_dict(v)


# ---------- 프로그램 (편집 엔진: services/programs.py) ----------

class ItemIn(BaseModel):
    age_days: int = Field(ge=0, le=1200)
    vaccine_id: int
    route: Route | None = None
    note: str | None = Field(default=None, max_length=300)
    dose: str | None = Field(default=None, max_length=40)
    mix_group: str | None = Field(default=None, max_length=8)
    optional: bool = False
    condition: str | None = Field(default=None, max_length=200)
    window_days: int | None = Field(default=None, ge=0, le=60)


class ProgramIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=3000)
    active: bool = True
    farm_id: int | None = None  # 농장 전용 프로그램
    reason: str | None = Field(default=None, max_length=1000)  # 바꾸는 이유 (이력)
    draft: bool = False  # 초안으로 저장 (새로 만들기·새 버전)
    items: list[ItemIn] = Field(default_factory=list, max_length=150)


def _in_use(db: Session, program_id: int) -> int:
    return db.query(func.count(func.distinct(FlockProgram.flock_id))).filter(FlockProgram.program_id == program_id).scalar()


def _program_dict(db: Session, p: VaccineProgram, items: bool = False) -> dict:
    from ..models import ProgramRevision
    from ..services import vaccine_rules as rules

    d = {
        "id": p.id,
        "name": p.name,
        "version": p.version,
        "label": p.label,
        "based_on_id": p.based_on_id,
        "description": p.description,
        "active": p.active,
        "status": p.status,
        "farm_id": p.farm_id,
        "ref_date": p.ref_date.isoformat() if p.ref_date else None,
        "change_log": p.change_log or [],
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "flocks": _in_use(db, p.id),
        "item_count": db.query(func.count(ProgramItem.id)).filter(ProgramItem.program_id == p.id).scalar(),
        "revisions": db.query(func.count(ProgramRevision.id)).filter(ProgramRevision.program_id == p.id).scalar(),
    }
    if items:
        full = rules.items_of(db, p.id)
        ids = [it.id for it in db.query(ProgramItem).filter(ProgramItem.program_id == p.id).order_by(ProgramItem.age_days, ProgramItem.sort_order)]
        d["items"] = [{**x, "id": i} for x, i in zip(full, ids)]
        d["validation"] = rules.validate(full, db)
        d["coverage"] = rules.coverage(full)
    return d


def _check_vaccines(db: Session, items: list[ItemIn]) -> None:
    ids = {i.vaccine_id for i in items}
    if ids and db.query(func.count(Vaccine.id)).filter(Vaccine.id.in_(ids), cid_eq(Vaccine.consultancy_id)).scalar() != len(ids):
        raise HTTPException(400, "없는 백신이 들어 있습니다")


def _items(body: ProgramIn) -> list[dict]:
    return [i.model_dump() for i in body.items]


def _name_free(db: Session, name: str, family_of: str | None = None) -> None:
    if name != family_of and db.query(VaccineProgram).filter(VaccineProgram.name == name, cid_eq(VaccineProgram.consultancy_id)).first():
        raise HTTPException(400, "같은 이름의 프로그램이 이미 있습니다")


def _get(db: Session, program_id: int) -> VaccineProgram:
    return owned(db, VaccineProgram, program_id, "프로그램을 찾을 수 없습니다")


@router.get("/programs")
def list_programs(all: bool = False, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    q = db.query(VaccineProgram).filter(cid_eq(VaccineProgram.consultancy_id))
    if not all:
        q = q.filter(VaccineProgram.status != "discarded")
    ps = q.order_by(VaccineProgram.active.desc(), VaccineProgram.name, VaccineProgram.version.desc()).all()
    return {"programs": [_program_dict(db, p) for p in ps]}


@router.get("/programs/compare")
def compare(a: int | None = None, b: int | None = None, a_rev: int | None = None, b_rev: int | None = None,
            user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """두 버전(또는 저장 이력 두 개)의 일정 비교."""
    from ..models import ProgramRevision
    from ..services import vaccine_rules as rules

    def side(pid, rid):
        if rid:
            r = db.get(ProgramRevision, rid)
            if not r:
                raise HTTPException(404, "이력을 찾을 수 없습니다")
            p = _get(db, r.program_id)
            items, label = r.items or [], f"{p.label if p else r.family} · #{r.id}"
            created = r.created_at.isoformat() if r.created_at else None
        elif pid:
            p = _get(db, pid)
            items, label, created = rules.items_of(db, p.id), p.label, p.created_at.isoformat() if p.created_at else None
        else:
            raise HTTPException(400, "비교할 두 버전을 고르세요")
        return {"label": label, "created_at": created, "items": items, "validation": rules.validate(items, db), "coverage": rules.coverage(items)}

    left, right = side(a, a_rev), side(b, b_rev)
    return {"a": left, "b": right, "diff": rules.diff(left["items"], right["items"])}


@router.get("/programs/revisions/{rev_id}")
def get_revision(rev_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from ..models import ProgramRevision
    from ..services import vaccine_rules as rules

    r = db.get(ProgramRevision, rev_id)
    if not r:
        raise HTTPException(404, "이력을 찾을 수 없습니다")
    _get(db, r.program_id)
    return {"id": r.id, "program_id": r.program_id, "action": r.action, "items": r.items or [], "meta": r.meta,
            "validation": rules.validate(r.items or [], db), "coverage": rules.coverage(r.items or [])}


@router.get("/programs/{program_id}")
def get_program(program_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    return _program_dict(db, _get(db, program_id), items=True)


@router.post("/programs")
def create_program(body: ProgramIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from ..services import programs as eng

    _check_vaccines(db, body.items)
    require_own_farm(db, body.farm_id)
    name = body.name.strip()
    _name_free(db, name)
    p = VaccineProgram(name=name, consultancy_id=current_cid(), description=body.description, active=body.active, version=1, created_by=user.id,
                       farm_id=body.farm_id, status="draft" if body.draft else "published",
                       change_log=[{"rule": "vet", "text": body.reason.strip()}] if (body.reason or "").strip() else None)
    db.add(p)
    db.flush()
    eng.set_items(db, p, _items(body))
    eng.record(db, p, "create", user.id, body.reason, force=True)
    audit(db, user.id, "program_saved", detail={"program_id": p.id})
    db.commit()
    return _program_dict(db, p, items=True)


@router.put("/programs/{program_id}")
def update_program(program_id: int, body: ProgramIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """초안·적용 안 된 확정 버전은 그대로 고친다(이력 남음). 계군에 적용된 확정 버전은 일정 대신 새 버전으로."""
    from ..services import programs as eng

    p = _get(db, program_id)
    if p.status == "discarded":
        raise HTTPException(400, "버린 초안은 고칠 수 없습니다")
    _check_vaccines(db, body.items)
    eng.ensure_baseline(db, p)
    used = _in_use(db, p.id)
    changed = not eng.same_schedule(eng.raw_items(db, p.id), _items(body))
    if used and changed and p.status == "published":
        raise HTTPException(409, detail={"code": "program_in_use", "message": "계군에 적용된 프로그램이라 일정을 바꾸려면 새 버전으로 저장해야 합니다", "flocks": used})
    name = body.name.strip()
    if name != p.name:
        _name_free(db, name)
        eng.rename_family(db, p.name, name)
    p.description, p.active = body.description, body.active
    if "farm_id" in body.model_fields_set:
        require_own_farm(db, body.farm_id)
        p.farm_id = body.farm_id
    if changed:
        eng.set_items(db, p, _items(body))
    for f in db.query(Flock).join(FlockProgram, FlockProgram.flock_id == Flock.id).filter(FlockProgram.program_id == p.id, FlockProgram.to_date.is_(None)):
        f.program_name = p.label
    eng.record(db, p, "edit" if changed else "meta", user.id, body.reason)
    audit(db, user.id, "program_saved", detail={"program_id": p.id})
    db.commit()
    return _program_dict(db, p, items=True)


@router.post("/programs/{program_id}/new-version")
def new_version(program_id: int, body: ProgramIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from ..services import programs as eng

    base = _get(db, program_id)
    _check_vaccines(db, body.items)
    if "farm_id" in body.model_fields_set:
        require_own_farm(db, body.farm_id)
    p = VaccineProgram(name=base.name, consultancy_id=base.consultancy_id, version=eng.next_version(db, base.name), based_on_id=base.id, description=body.description,
                       active=True, created_by=user.id, status="draft" if body.draft else "published",
                       farm_id=body.farm_id if "farm_id" in body.model_fields_set else base.farm_id,
                       change_log=[{"rule": "vet", "text": body.reason.strip()}] if (body.reason or "").strip() else None)
    db.add(p)
    db.flush()
    eng.set_items(db, p, _items(body))
    eng.record(db, p, "version", user.id, body.reason, source=base, force=True)
    audit(db, user.id, "program_version", detail={"program_id": p.id, "from": base.id})
    db.commit()
    return _program_dict(db, p, items=True)


class PublishIn(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)
    retire_previous: bool = False  # 같은 계보의 이전 확정 버전을 '사용 안 함'으로


@router.post("/programs/{program_id}/publish")
def publish(program_id: int, body: PublishIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from ..services import programs as eng

    p = _get(db, program_id)
    if p.status != "draft":
        raise HTTPException(400, "초안만 확정할 수 있습니다")
    if not db.query(ProgramItem).filter(ProgramItem.program_id == p.id).first():
        raise HTTPException(400, "접종 항목이 없는 초안은 확정할 수 없습니다")
    p.status, p.active = "published", True
    if (body.reason or "").strip():
        p.change_log = (p.change_log or []) + [{"rule": "vet", "text": body.reason.strip()}]
    if body.retire_previous:
        for v in eng.family(db, p.name):
            if v.id != p.id and v.status == "published" and v.active:
                v.active = False
                eng.record(db, v, "meta", user.id, f"v{p.version} 확정으로 사용 중지")
    eng.record(db, p, "publish", user.id, body.reason, force=True)
    audit(db, user.id, "program_saved", detail={"program_id": p.id, "publish": True})
    db.commit()
    return _program_dict(db, p, items=True)


@router.post("/programs/{program_id}/discard")
def discard(program_id: int, body: PublishIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from ..services import programs as eng

    p = _get(db, program_id)
    if p.status != "draft":
        raise HTTPException(400, "초안만 버릴 수 있습니다")
    p.status, p.active = "discarded", False
    eng.record(db, p, "discard", user.id, body.reason, force=True)
    audit(db, user.id, "program_saved", detail={"program_id": p.id, "discard": True})
    db.commit()
    return {"ok": True}


class ForkIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    farm_id: int | None = None
    reason: str | None = Field(default=None, max_length=1000)
    draft: bool = True


@router.post("/programs/{program_id}/fork")
def fork(program_id: int, body: ForkIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """다른 농장·다른 목적으로 쓸 새 프로그램을 이 버전에서 복제 (원본 이력과 연결)."""
    from ..services import programs as eng

    src = _get(db, program_id)
    require_own_farm(db, body.farm_id)
    name = body.name.strip()
    _name_free(db, name)
    p = VaccineProgram(name=name, consultancy_id=src.consultancy_id, version=1, based_on_id=src.id, description=src.description, active=True, created_by=user.id,
                       farm_id=body.farm_id, status="draft" if body.draft else "published",
                       change_log=[{"rule": "vet", "text": f"{src.label}에서 복제" + (f": {body.reason.strip()}" if (body.reason or "").strip() else "")}])
    db.add(p)
    db.flush()
    eng.set_items(db, p, eng.raw_items(db, src.id))
    eng.record(db, p, "fork", user.id, body.reason or f"{src.label}에서 복제", source=src, force=True)
    audit(db, user.id, "program_saved", detail={"program_id": p.id, "fork_of": src.id})
    db.commit()
    return _program_dict(db, p, items=True)


ACTION_KO = {"create": "새로 만듦", "edit": "일정 수정", "meta": "정보 수정", "version": "새 버전", "publish": "확정",
             "discard": "초안 버림", "fork": "복제해 만듦", "advice": "추천 반영", "import": "매뉴얼에서 가져옴", "baseline": "이력 시작"}


@router.get("/programs/{program_id}/history")
def history(program_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """같은 계보(이름)의 모든 저장 이력. 이력이 생기기 전 버전은 만든 날짜 기준 한 줄로 보여 준다."""
    from ..i18n import current_lang
    from ..models import ProgramRevision
    from ..services import programs as eng

    p = _get(db, program_id)
    versions = eng.family(db, p.name)
    vmap = {v.id: v for v in versions}
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    revs = db.query(ProgramRevision).filter(ProgramRevision.program_id.in_(list(vmap))).order_by(ProgramRevision.id).all()
    have = {r.program_id for r in revs}
    en = current_lang() == "en"
    out = []
    for v in versions:
        if v.id not in have:
            out.append({"id": None, "program_id": v.id, "version": v.version, "label": v.label, "action": "baseline",
                        "action_label": "History starts" if en else ACTION_KO["baseline"], "status": v.status,
                        "created_at": v.created_at.isoformat() if v.created_at else None, "created_by": names.get(v.created_by),
                        "reason": "; ".join(c.get("text", "") for c in (v.change_log or [])) or None, "diff": [], "meta_changes": [],
                        "source": vmap[v.based_on_id].label if v.based_on_id in vmap else None, "item_count": None})
    for r in revs:
        v = vmap[r.program_id]
        src = db.get(VaccineProgram, r.source_program_id) if r.source_program_id else None
        out.append({"id": r.id, "program_id": v.id, "version": v.version, "label": v.label, "action": r.action,
                    "action_label": r.action if en else ACTION_KO.get(r.action, r.action), "status": r.status,
                    "created_at": r.created_at.isoformat() if r.created_at else None, "created_by": names.get(r.created_by),
                    "reason": r.reason, "diff": r.diff or [], "meta_changes": r.meta_changes or [],
                    "source": src.label if src else None, "item_count": len(r.items or [])})
    out.sort(key=lambda x: (x["created_at"] or "", x["id"] or 0), reverse=True)
    forks = [{"id": f.id, "label": f.label} for f in db.query(VaccineProgram).filter(
        VaccineProgram.based_on_id.in_(list(vmap)), VaccineProgram.name != p.name, cid_eq(VaccineProgram.consultancy_id))]
    return {"name": p.name, "revisions": out, "forks": forks,
            "versions": [{"id": v.id, "version": v.version, "label": v.label, "status": v.status, "active": v.active} for v in versions]}


# ---------- 계군 적용 · 접종 ----------

def _flock(db: Session, user: User, flock_id: int) -> Flock:
    f = db.get(Flock, flock_id)
    if not f:
        raise HTTPException(404, "계군을 찾을 수 없습니다")
    require_farm(db, user, f.farm_id)
    return f


def _vaccination_dict(v: Vaccination, vac: dict, names: dict, houses: dict) -> dict:
    vv = vac.get(v.vaccine_id)
    return {
        "id": v.id,
        "date": v.date.isoformat(),
        "vaccine": {"id": vv.id, "name": vv.name, "kind": vv.kind} if vv else None,
        "route": v.route or (vv.route if vv else None),
        "birds": v.birds,
        "lot": v.lot,
        "program_item_id": v.program_item_id,
        "performed_by": names.get(v.performed_by),
        "house": houses.get(v.house_id),
        "note": v.note,
    }


@router.get("/flocks/{flock_id}/vaccination")
def flock_vaccination(flock_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    f = _flock(db, user, flock_id)
    from ..models import Farm, House

    today = svc.local_today()
    progs = {p.id: p for p in db.query(VaccineProgram)}
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    vac = {v.id: v for v in db.query(Vaccine)}
    houses = {h.id: h.name for h in db.query(House).filter(House.farm_id == f.farm_id)}
    assigns = db.query(FlockProgram).filter(FlockProgram.flock_id == f.id).order_by(FlockProgram.from_date, FlockProgram.id).all()
    cur = svc.current_assignment(db, f.id)
    farm = db.get(Farm, f.farm_id)
    return {
        "flock": {
            "id": f.id,
            "name": f.name,
            "code": f.code,
            "placed_on": f.placed_on.isoformat(),
            "placed_count": f.placed_count,
            "status": f.status,
            "age_days": age_days(f, min(today, f.closed_on) if f.closed_on else today),
            "farm": {"id": farm.id, "name": farm.name} if farm else None,
            "closed_on": f.closed_on.isoformat() if f.closed_on else None,
        },
        "current": {"program_id": cur.program_id, "label": progs[cur.program_id].label if cur.program_id in progs else None, "from": cur.from_date.isoformat()} if cur else None,
        "history": [
            {
                "id": a.id,
                "program_id": a.program_id,
                "label": progs[a.program_id].label if a.program_id in progs else None,
                "from": a.from_date.isoformat(),
                "to": a.to_date.isoformat() if a.to_date else None,
                "reason": a.reason,
                "set_by": names.get(a.set_by),
            }
            for a in assigns
        ],
        "origin": next((u.origin for u in db.query(ProgramUse).filter(ProgramUse.flock_id == f.id, cid_eq(ProgramUse.consultancy_id), ProgramUse.left_on.is_(None))), None),
        "schedule": svc.schedule(db, f, today),
        "vaccinations": [
            _vaccination_dict(v, vac, names, houses)
            for v in db.query(Vaccination).filter(Vaccination.flock_id == f.id).order_by(Vaccination.date.desc(), Vaccination.id.desc())
        ],
        "can_edit": user.role in BANSUK_ROLES,
    }


class AssignIn(BaseModel):
    program_id: int | None = None  # None = 프로그램 중단
    from_date: dt.date
    reason: str | None = Field(default=None, max_length=500)


@router.post("/flocks/{flock_id}/program")
def set_program(flock_id: int, body: AssignIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    f = _flock(db, user, flock_id)
    prog = None
    if body.program_id is not None:
        prog = db.get(VaccineProgram, body.program_id)
        if not prog or prog.consultancy_id != current_cid():
            raise HTTPException(400, "프로그램을 찾을 수 없습니다")
        if prog.status != "published":
            raise HTTPException(400, "초안은 확정한 뒤 계군에 적용할 수 있습니다")
    if body.from_date < f.placed_on:
        raise HTTPException(400, "입추일보다 앞선 날짜입니다")
    try:
        svc.assign(db, f, prog, body.from_date, body.reason, user.id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    audit(db, user.id, "program_assigned", target_farm_id=f.farm_id, detail={"flock_id": f.id, "program_id": body.program_id})
    db.commit()
    return flock_vaccination(flock_id, user, db)


class VaccinationIn(BaseModel):
    date: dt.date
    vaccine_id: int
    route: Route | None = None
    birds: int | None = Field(default=None, ge=0, le=2_000_000)
    lot: str | None = Field(default=None, max_length=60)
    program_item_id: int | None = None
    planned_id: int | None = None
    performed_by: int | None = None
    note: str | None = Field(default=None, max_length=500)


@router.post("/flocks/{flock_id}/vaccinations")
def add_vaccination(flock_id: int, body: VaccinationIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    f = _flock(db, user, flock_id)
    vx = db.get(Vaccine, body.vaccine_id)
    if not vx or vx.consultancy_id != current_cid():
        raise HTTPException(400, "백신을 찾을 수 없습니다")
    if body.date < f.placed_on or body.date > svc.local_today() + dt.timedelta(days=1):
        raise HTTPException(400, "접종일을 확인해 주세요")
    if body.program_item_id is not None:
        it = db.get(ProgramItem, body.program_item_id)
        ip = db.get(VaccineProgram, it.program_id) if it else None
        if not it or not ip or ip.consultancy_id != current_cid():
            raise HTTPException(400, "프로그램 항목을 찾을 수 없습니다")
        if db.query(Vaccination).filter(Vaccination.flock_id == f.id, Vaccination.program_item_id == it.id).first():
            raise HTTPException(409, "이 항목은 이미 접종 기록이 있습니다")
    if body.planned_id is not None:
        pl = db.get(PlannedVaccination, body.planned_id)
        if not pl or pl.flock_id != f.id:
            raise HTTPException(400, "접종 일정을 찾을 수 없습니다")
        if db.query(Vaccination).filter(Vaccination.planned_id == pl.id).first():
            raise HTTPException(409, "이 일정은 이미 접종 기록이 있습니다")
    from ..models import FlockLocation

    loc = (
        db.query(FlockLocation)
        .filter(FlockLocation.flock_id == f.id, FlockLocation.from_date <= body.date)
        .order_by(FlockLocation.from_date.desc())
        .first()
    )
    v = Vaccination(
        flock_id=f.id,
        house_id=loc.house_id if loc else None,
        date=body.date,
        vaccine_id=body.vaccine_id,
        route=body.route,
        birds=body.birds,
        lot=(body.lot or "").strip() or None,
        program_item_id=body.program_item_id,
        planned_id=body.planned_id,
        performed_by=body.performed_by or user.id,
        note=(body.note or "").strip() or None,
        created_by=user.id,
    )
    db.add(v)
    audit(db, user.id, "vaccination_added", target_farm_id=f.farm_id, detail={"flock_id": f.id})
    db.commit()
    return flock_vaccination(flock_id, user, db)


@router.delete("/vaccinations/{vaccination_id}")
def delete_vaccination(vaccination_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    v = db.get(Vaccination, vaccination_id)
    if not v:
        raise HTTPException(404, "접종 기록을 찾을 수 없습니다")
    f = _flock(db, user, v.flock_id)
    db.delete(v)
    audit(db, user.id, "vaccination_deleted", target_farm_id=f.farm_id, detail={"flock_id": f.id})
    db.commit()
    return flock_vaccination(f.id, user, db)


class PlannedIn(BaseModel):
    vaccine_id: int
    planned_on: dt.date
    route: Route | None = None
    note: str | None = Field(default=None, max_length=500)


@router.post("/flocks/{flock_id}/planned")
def add_planned(flock_id: int, body: PlannedIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """한 번짜리 접종 일정 추가 (접종 일정판·달력)."""
    f = _flock(db, user, flock_id)
    vx = db.get(Vaccine, body.vaccine_id)
    if not vx or vx.consultancy_id != current_cid():
        raise HTTPException(400, "백신을 찾을 수 없습니다")
    if body.planned_on < f.placed_on:
        raise HTTPException(400, "입추일보다 앞선 날짜입니다")
    if f.closed_on and body.planned_on > f.closed_on:
        raise HTTPException(400, "출하·종료된 뒤의 날짜입니다")
    p = PlannedVaccination(flock_id=f.id, vaccine_id=body.vaccine_id, planned_on=body.planned_on, route=body.route,
                           note=(body.note or "").strip() or None, created_by=user.id)
    db.add(p)
    audit(db, user.id, "vaccination_planned", target_farm_id=f.farm_id, detail={"flock_id": f.id, "date": body.planned_on.isoformat()})
    db.commit()
    return {"id": p.id}


@router.delete("/planned/{planned_id}")
def delete_planned(planned_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    p = db.get(PlannedVaccination, planned_id)
    if not p:
        raise HTTPException(404, "접종 일정을 찾을 수 없습니다")
    f = _flock(db, user, p.flock_id)
    if db.query(Vaccination).filter(Vaccination.planned_id == p.id).first():
        raise HTTPException(409, "이미 접종한 일정은 지울 수 없습니다. 접종 기록을 먼저 지우세요")
    db.delete(p)
    audit(db, user.id, "vaccination_plan_deleted", target_farm_id=f.farm_id, detail={"flock_id": f.id})
    db.commit()
    return {"ok": True}


@router.get("/vaccination/targets")
def plan_targets(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """일정을 잡을 수 있는 농장·계군 목록 (지금 계사에 있는 계군)."""
    from ..models import Farm, FlockLocation, House

    today = svc.local_today()
    farms = {f.id: f for f in db.query(Farm).filter(Farm.active.is_(True), Farm.id.in_(managed_farm_ids(db, user) or [0]))}
    progs = {p.id: p for p in db.query(VaccineProgram).filter(cid_eq(VaccineProgram.consultancy_id))}
    out: dict[int, dict] = {}
    for fl in db.query(Flock).filter(Flock.status != "closed").order_by(Flock.placed_on.desc()):
        farm = farms.get(fl.farm_id)
        if not farm:
            continue
        loc = db.query(FlockLocation).filter(FlockLocation.flock_id == fl.id).order_by(FlockLocation.from_date.desc()).first()
        house = db.get(House, loc.house_id) if loc else None
        cur = svc.current_assignment(db, fl.id)
        out.setdefault(farm.id, {"farm": {"id": farm.id, "name": farm.name}, "flocks": []})["flocks"].append(
            {
                "id": fl.id,
                "name": fl.name,
                "code": fl.code,
                "house": house.name if house else None,
                "house_kind": house.kind if house else None,
                "status": fl.status,
                "placed_on": fl.placed_on.isoformat(),
                "age_days": age_days(fl, today),
                "program": progs[cur.program_id].label if cur and cur.program_id in progs else None,
            }
        )
    for v in out.values():
        v["flocks"].sort(key=lambda x: (x["house"] or "", x["placed_on"]))
    return {"farms": sorted(out.values(), key=lambda x: x["farm"]["name"])}


@router.get("/vaccination/due")
def due(days: int = 14, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """모든 농장의 밀린 접종과 앞으로 N일 안의 접종."""
    return {"items": svc.due_board(db, managed_farm_ids(db, user), min(max(days, 1), 60)), "today": svc.local_today().isoformat()}


@router.get("/farms/{farm_id}/vaccination/upcoming")
def farm_upcoming(farm_id: int, days: int = 14, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """농장 화면용: 이 농장의 밀린 접종과 앞으로 N일 안의 접종 (농장주도 봄)."""
    require_farm(db, user, farm_id)
    items = svc.due_board(db, {farm_id}, min(max(days, 1), 60))
    return {"items": items, "today": svc.local_today().isoformat()}
