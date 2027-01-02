"""아침 조언 API: 농장 대시보드의 포스트잇, 농장의 답, 컨설팅사의 조언 규칙.

돈 이야기(손익분기·단가)는 농장주에게만 보낸다. 컨설팅사 화면에는 그 조언이 있었다는 것도 보이지 않는다."""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..advice_rules import DEFAULT_RULES
from ..audit import audit
from ..db import get_db
from ..models import AdviceNote, AdviceRule, Farm, User
from ..security import BANSUK_ROLES, current_user, managed_farm_ids, require_farm, user_cid, worker_houses
from ..services import advice as A
from ..services.advice_signals import METRICS, MONEY
from ..services.vaccines import local_today

router = APIRouter(tags=["advice"])
BUILTIN = {r["code"]: r for r in DEFAULT_RULES}


def _visible(n: AdviceNote, user: User, mine: set[int] | None) -> list[dict] | None:
    """이 사람이 볼 수 있는 계사만. 볼 것이 없으면 None."""
    if n.kind in A.MONEY_KINDS and user.role != "farm_owner":
        return None
    houses = [h for h in n.houses if mine is None or h["id"] is None or h["id"] in mine]
    return houses or None


def _may(n: AdviceNote, houses: list[dict], user: User) -> bool:
    """답할 수 있나. 동 담당은 그 조언의 동을 모두 맡았을 때만 (남의 동 경고까지 접어 버리지 않게)."""
    return user.role in ("farm_owner", "farm_manager") or (user.role == "farm_worker" and len(houses) == len(n.houses))


def _note(n: AdviceNote, houses: list[dict]) -> dict:
    return {"id": n.id, "day": n.day.isoformat(), "as_of": n.as_of.isoformat() if n.as_of else None, "first_on": n.first_on.isoformat(),
            "days": (n.day - n.first_on).days + 1, "code": n.code, "group": n.group, "kind": n.kind, "level": n.level, "title": n.title, "why": n.why, "todo": n.todo,
            "houses": [{"id": h["id"], "flock_id": h.get("flock_id"), "name": h["name"], "level": h["level"], "facts": h["facts"]} for h in houses],
            "source": n.source, "source_url": n.source_url, "answer": n.answer, "answer_note": n.answer_note, "result": n.result}


@router.get("/api/farms/{farm_id}/advice")
def farm_advice(farm_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """오늘 조언과 최근 2주에 답한 조언. 부를 때마다 최신 일보로 다시 맞춘다."""
    require_farm(db, user, farm_id)
    farm, today, mine = db.get(Farm, farm_id), local_today(), worker_houses(db, user)
    notes, as_of = A.refresh(db, farm, today)
    out = [{**_note(n, hs), "can_answer": _may(n, hs, user)} for n in notes if (hs := _visible(n, user, mine))]
    past = (db.query(AdviceNote).filter(AdviceNote.farm_id == farm_id, AdviceNote.day < today, AdviceNote.day >= today - dt.timedelta(days=14), AdviceNote.answer.isnot(None))
            .order_by(AdviceNote.day.desc(), AdviceNote.rank).limit(30).all())
    history = [_note(n, hs) for n in past if (hs := _visible(n, user, mine))]
    db.commit()
    return {"today": today.isoformat(), "as_of": as_of.isoformat() if as_of else None, "notes": out, "history": history}


class AnswerIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    answer: Literal["found", "ok", "done"] | None
    note: str = Field("", max_length=500)


@router.put("/api/advice/{note_id}/answer")
def answer(note_id: int, data: AnswerIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """농장의 답: 문제 있었음(found) / 이상 없었음(ok) / 했음(done). null 이면 답을 거둔다."""
    n = db.get(AdviceNote, note_id)
    if not n:
        raise HTTPException(404, "조언을 찾을 수 없습니다")
    require_farm(db, user, n.farm_id)
    houses = _visible(n, user, worker_houses(db, user))
    if not houses:
        raise HTTPException(404, "조언을 찾을 수 없습니다")
    if not _may(n, houses, user):
        raise HTTPException(403, "이 조언에 답할 권한이 없습니다")
    n.answer, n.answer_note = data.answer, data.note if data.answer else ""
    n.answered_by = user.id if data.answer else None
    n.answered_at = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) if data.answer else None
    db.commit()
    return {**_note(n, houses), "can_answer": True}


# ---------- 규칙 (컨설팅사) ----------

def staff(user: User) -> None:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 계정만 쓸 수 있습니다")


def editor(user: User) -> None:
    if user.role not in ("admin", "bansuk_vet"):
        raise HTTPException(403, "규칙은 관리자·수의사만 고칠 수 있습니다")


class Cond(BaseModel):
    m: str
    op: Literal[">=", "<=", ">", "<", "=="]
    v: float


class RuleIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(min_length=1, max_length=120)
    group: Literal["advice", "care"] = "advice"
    level: Literal["danger", "warn", "info"] = "warn"
    why: str = Field("", max_length=2000)
    todo: str = Field("", max_length=2000)
    house_kind: Literal["all", "laying", "rearing"] = "all"
    months: list[int] = []
    conditions: list[Cond] = Field(min_length=1, max_length=8)
    min_days: int = Field(1, ge=1, le=14)
    quiet_days: int = Field(3, ge=0, le=60)
    source: str = Field("", max_length=200)
    enabled: bool = True


def _check(data: RuleIn, old: AdviceRule | None = None) -> None:
    ms = {c.m for c in data.conditions}
    if ms - METRICS.keys() or any(m < 1 or m > 12 for m in data.months):
        raise HTTPException(422, "조건 항목이나 달을 확인하세요")
    if ms & MONEY and not (old and old.kind in A.MONEY_KINDS) or (old and old.kind in A.MONEY_KINDS and not ms <= MONEY):
        raise HTTPException(422, "손익·단가는 다른 조건과 섞거나 새 규칙에 쓸 수 없습니다")


def _kind(data: RuleIn) -> str:
    """묶는 종류: 첫 조건이 짚는 계열."""
    fam = next((A.FAMILY[c.m] for c in data.conditions if c.m in A.FAMILY), "other")
    return fam[:20] if not fam.startswith("wx_") else "weather"


def rule_dict(r: AdviceRule) -> dict:
    b = BUILTIN.get(r.code) if r.builtin else None
    changed = bool(b) and any(getattr(r, k) != b.get(k, d) for k, d in (("title", ""), ("level", ""), ("why", ""), ("todo", ""), ("conditions", []), ("min_days", 1),
                                                                     ("quiet_days", 3), ("months", []), ("house_kind", "all")))
    return {"id": r.id, "code": r.code, "group": r.group, "kind": r.kind, "level": r.level, "title": r.title, "why": r.why, "todo": A.lines(r.todo), "house_kind": r.house_kind,
            "months": r.months, "conditions": r.conditions, "min_days": r.min_days, "quiet_days": r.quiet_days, "origin": r.origin, "source": r.source, "source_url": r.source_url,
            "builtin": r.builtin, "changed": changed, "enabled": r.enabled, "reviewed_at": r.reviewed_at.isoformat() if r.reviewed_at else None, "testable": A.testable(r)}


@router.get("/api/advice/rules")
def list_rules(db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff(user)
    cid = user_cid(db, user)
    rules = A.rules_of(db, cid, only_enabled=False)
    sc = A.scores(db, cid, managed_farm_ids(db, user), local_today() - dt.timedelta(days=90))
    db.commit()
    return {"rules": [{**rule_dict(r), "score": None if r.kind in A.MONEY_KINDS else sc.get(r.id)} for r in rules],
            "metrics": {k: v for k, v in A.used_metrics().items() if k not in MONEY}, "can_edit": user.role in ("admin", "bansuk_vet")}


def _own(db: Session, user: User, rule_id: int) -> AdviceRule:
    r = db.get(AdviceRule, rule_id)
    if not r or r.consultancy_id != user_cid(db, user):
        raise HTTPException(404, "규칙을 찾을 수 없습니다")
    return r


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


@router.post("/api/advice/rules")
def create_rule(data: RuleIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    _check(data)
    cid = user_cid(db, user)
    r = AdviceRule(consultancy_id=cid, code="tmp", kind=_kind(data), origin="consultant", builtin=False, sort_order=5, updated_by=user.id, reviewed_by=user.id, reviewed_at=_now(),
                   **{**data.model_dump(), "conditions": [c.model_dump() for c in data.conditions]})
    r.code = f"new{_now():%y%m%d%H%M%S%f}"
    db.add(r)
    db.flush()
    r.code = f"own{r.id}"
    audit(db, user.id, "advice_rule_create", detail={"rule": r.id, "title": r.title})
    db.commit()
    return rule_dict(r)


@router.put("/api/advice/rules/{rule_id}")
def edit_rule(rule_id: int, data: RuleIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    r = _own(db, user, rule_id)
    _check(data, r)
    before = rule_dict(r)
    for k, v in data.model_dump(exclude={"group"} if r.builtin else set()).items():
        setattr(r, k, v)
    r.conditions = [c.model_dump() for c in data.conditions]
    if not r.builtin:
        r.kind = _kind(data)
    r.updated_by = r.reviewed_by = user.id  # 고쳐서 저장한 것은 내용을 확인한 것으로 본다
    r.reviewed_at = _now()
    audit(db, user.id, "advice_rule_edit", detail={"rule": r.id, "before": before})
    db.commit()
    return rule_dict(r)


@router.post("/api/advice/rules/{rule_id}/{act}")
def rule_act(rule_id: int, act: Literal["review", "on", "off", "reset"], db: Session = Depends(get_db), user: User = Depends(current_user)):
    """review 내용 확인 · on/off 켜고 끄기 · reset 기본값으로."""
    editor(user)
    r = _own(db, user, rule_id)
    if act == "review":
        r.reviewed_by, r.reviewed_at = user.id, _now()
    elif act == "reset":
        if not r.builtin or r.code not in BUILTIN:
            raise HTTPException(400, "기본 규칙만 되돌릴 수 있습니다")
        for k, v in {"house_kind": "all", "months": [], "min_days": 1, "quiet_days": 3, "check_days": 3, **BUILTIN[r.code]}.items():
            setattr(r, k, v)
        r.reviewed_by = r.reviewed_at = None
    else:
        r.enabled = act == "on"
    r.updated_by = user.id
    audit(db, user.id, f"advice_rule_{act}", detail={"rule": r.id, "title": r.title})
    db.commit()
    return rule_dict(r)


@router.delete("/api/advice/rules/{rule_id}")
def delete_rule(rule_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    r = _own(db, user, rule_id)
    if r.builtin:
        raise HTTPException(400, "기본 규칙은 지울 수 없습니다. 끄기만 할 수 있습니다")
    audit(db, user.id, "advice_rule_delete", detail={"rule": r.id, "title": r.title})
    db.query(AdviceNote).filter(AdviceNote.rule_id == r.id).update({"rule_id": None})
    db.delete(r)
    db.commit()
    return {"ok": True}


class PreviewIn(RuleIn):
    farm_id: int | None = None


@router.post("/api/advice/preview")
def preview(data: PreviewIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """이 규칙이 지난 60일 동안 있었다면 어느 농장·동에 몇 번 나갔을지 (저장하지 않는다)."""
    staff(user)
    _check(data)
    ids = managed_farm_ids(db, user)
    farms = [f for f in db.query(Farm).filter(Farm.id.in_(ids or [0]), Farm.active.is_(True)).order_by(Farm.name) if not data.farm_id or f.id == data.farm_id]
    tmp = AdviceRule(level=data.level, house_kind=data.house_kind, months=data.months, conditions=[c.model_dump() for c in data.conditions], min_days=data.min_days)
    if not A.testable(tmp):
        raise HTTPException(422, "일정·재고처럼 지금 상태로 보는 조건이 들어 있어 지난 기록으로 시험할 수 없습니다")
    return A.preview(db, farms, tmp, local_today())


@router.get("/api/advice/overview")
def overview(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """오늘 관리 농장마다 나간 조언과 농장의 답 (아침에 만들어 둔 것을 읽기만 한다)."""
    staff(user)
    ids, today = managed_farm_ids(db, user), local_today()
    names = dict(db.query(Farm.id, Farm.name).filter(Farm.id.in_(ids or [0]), Farm.active.is_(True)).all())
    rows: dict[int, list] = {}
    for n in db.query(AdviceNote).filter(AdviceNote.farm_id.in_(names or [0]), AdviceNote.day == today, AdviceNote.active.is_(True)).order_by(AdviceNote.rank):
        if hs := _visible(n, user, None):
            rows.setdefault(n.farm_id, []).append(_note(n, hs))
    out = [{"farm_id": i, "farm": names[i], "notes": sorted(x, key=lambda n: A.RANK[n["level"]])} for i, x in rows.items()]
    out.sort(key=lambda f: ([-sum(n["level"] == lv and not n["answer"] for n in f["notes"]) for lv in ("danger", "warn")], f["farm"]))
    return {"today": today.isoformat(), "farms": out}
