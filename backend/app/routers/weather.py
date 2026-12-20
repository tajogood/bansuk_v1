"""기상 위험 엔진 화면용 API: 농장 날씨·주의, 전체 농장 현황, 규칙, 경험 사례."""
from __future__ import annotations

import datetime as dt
import threading
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import SessionLocal, get_db
from ..geo import region_key
from ..models import Farm, User, WeatherCase, WeatherDay, WeatherRule
from ..security import BANSUK_ROLES, current_user, managed_farm_ids, require_farm, user_cid
from ..services import weather as W
from ..services import weather_engine as E

router = APIRouter(tags=["weather"])


def staff(user: User) -> None:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 계정만 쓸 수 있습니다")


def editor(user: User) -> None:
    if user.role not in ("admin", "bansuk_vet"):
        raise HTTPException(403, "규칙은 관리자·수의사만 고칠 수 있습니다")


@router.get("/api/farms/{farm_id}/weather")
def farm_weather(farm_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_farm(db, user, farm_id)
    return E.outlook(db, db.get(Farm, farm_id))


@router.get("/api/weather/overview")
def overview(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """관리 농장마다 지금·곧 알릴 날씨 주의, 날씨를 마지막으로 받은 때."""
    staff(user)
    ids = managed_farm_ids(db, user)
    farms = [f for f in db.scalars(select(Farm).where(Farm.id.in_(ids), Farm.active.is_(True)).order_by(Farm.name))]
    rows = []
    for f in farms:
        o = E.outlook(db, f)
        rows.append({"farm_id": f.id, "farm": f.name, "region": region_key(f.region) or None, "point": o.get("point"),
                     "rough": o.get("rough"), "warnings": [w for w in o["warnings"] if w["phase"] != "after"],
                     "after": [w for w in o["warnings"] if w["phase"] == "after"],
                     "today": next((d for d in o["days"] if d["date"] == o.get("today")), None),
                     "has_weather": bool(o["days"])})
    cid = user_cid(db, user)
    last = db.scalar(select(func.max(WeatherDay.fetched_at)))
    return {"engine": E.ENGINE_NAME, "farms": rows, "fetched_at": last.isoformat() if last else None,
            "review": db.scalar(select(func.count()).select_from(WeatherCase).where(
                WeatherCase.consultancy_id == cid, WeatherCase.status == "review")) or 0,
            "syncing": _sync_state["running"], "sync_error": _sync_state["error"]}


_sync_state = {"running": False, "error": None}


@router.post("/api/weather/sync")
def sync_now(user: User = Depends(current_user)):
    """지금 날씨 받기 (처음에는 지난 2년을 받아 1~2분 걸릴 수 있어 뒤에서 돈다)."""
    editor(user)
    if _sync_state["running"]:
        return {"started": False, "running": True}

    def work():
        _sync_state.update(running=True, error=None)
        try:
            with SessionLocal() as db:
                r = W.sync(db)
                if r["failed"]:
                    _sync_state["error"] = f"지점 {len(r['failed'])}곳 받기 실패 (인터넷 연결 확인)"
        except Exception as e:  # noqa: BLE001
            _sync_state["error"] = str(e)
        finally:
            _sync_state["running"] = False
    threading.Thread(target=work, daemon=True).start()
    return {"started": True, "running": True}


# ---------- 규칙 ----------

class Cond(BaseModel):
    m: str
    op: Literal[">=", "<=", ">", "<"]
    v: float


class RuleIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(min_length=1, max_length=120)
    level: Literal["danger", "warn", "info"] = "warn"
    months: list[int] = []
    conditions: list[Cond] = Field(min_length=1, max_length=6)
    min_days: int = Field(1, ge=1, le=30)
    reason: str = ""
    guidance: str = ""
    enabled: bool = True


def check_rule(data: RuleIn) -> None:
    if any(c.m not in E.METRICS for c in data.conditions) or any(m < 1 or m > 12 for m in data.months):
        raise HTTPException(422, "조건 항목이나 달을 확인하세요")


@router.get("/api/weather/rules")
def list_rules(db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff(user)
    cid = user_cid(db, user)
    ev = E.evidence(db, cid)
    return {"engine": E.ENGINE_NAME, "metrics": {k: {"label": a, "unit": b} for k, (a, b) in E.METRICS.items()},
            "rules": [{**E.rule_dict(r), "evidence": ev.get(r.id, {"confirmed": 0, "review": 0, "farms": 0})}
                      for r in E.rules_of(db, cid, only_enabled=False)],
            "can_edit": user.role in ("admin", "bansuk_vet")}


def own_rule(db, user, rule_id) -> WeatherRule:
    r = db.get(WeatherRule, rule_id)
    if not r or r.consultancy_id != user_cid(db, user):
        raise HTTPException(404, "규칙을 찾을 수 없습니다")
    return r


@router.post("/api/weather/rules")
def create_rule(data: RuleIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    check_rule(data)
    cid = user_cid(db, user)
    code = f"exp{(db.scalar(select(func.max(WeatherRule.id))) or 0) + 1}"
    r = WeatherRule(consultancy_id=cid, code=code, source="experience", builtin=False, updated_by=user.id,
                    sort_order=100, **{**data.model_dump(), "conditions": [c.model_dump() for c in data.conditions]})
    db.add(r)
    db.flush()
    audit(db, user.id, "weather_rule_create", detail={"rule": r.id, "title": r.title})
    db.commit()
    return E.rule_dict(r)


@router.put("/api/weather/rules/{rule_id}")
def edit_rule(rule_id: int, data: RuleIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    check_rule(data)
    r = own_rule(db, user, rule_id)
    before = E.rule_dict(r)
    for k, v in data.model_dump().items():
        setattr(r, k, v)
    r.conditions = [c.model_dump() for c in data.conditions]
    r.updated_by = user.id
    audit(db, user.id, "weather_rule_edit", detail={"rule": r.id, "before": before})
    db.commit()
    return E.rule_dict(r)


@router.delete("/api/weather/rules/{rule_id}")
def delete_rule(rule_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    r = own_rule(db, user, rule_id)
    if r.builtin:
        raise HTTPException(400, "기본 규칙은 지울 수 없습니다. 끄기만 할 수 있습니다")
    audit(db, user.id, "weather_rule_delete", detail={"rule": r.id, "title": r.title})
    db.delete(r)
    db.commit()
    return {"ok": True}


class Preview(RuleIn):
    farm_id: int | None = None


@router.post("/api/weather/preview")
def preview(data: Preview, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """이 조건이면 지난 2년 동안 어떤 구간이 있었고, 그때 농장 폐사는 어땠나 (규칙을 만들기 전에 시험)."""
    staff(user)
    check_rule(data)
    tmp = WeatherRule(title=data.title, months=data.months, conditions=[c.model_dump() for c in data.conditions], min_days=data.min_days)
    today = dt.date.today()
    ids = managed_farm_ids(db, user)
    farms = [f for f in db.scalars(select(Farm).where(Farm.id.in_(ids), Farm.active.is_(True)))
             if not data.farm_id or f.id == data.farm_id]
    out, seen = [], {}
    for f in farms:
        p = W.point_of(f)
        if not p:
            continue
        days = seen.get(p[0])
        if days is None:
            days = seen[p[0]] = [w for w in W.series(db, p[0], today - dt.timedelta(days=730), today) if not w.forecast]
        for run in E.runs(tmp, days):
            e = E.effect(db, f.id, run[0].date, run[-1].date)
            out.append({"farm_id": f.id, "farm": f.name, "start": run[0].date.isoformat(), "end": run[-1].date.isoformat(),
                        "weather": E.summarize(run), "farm_effect": e, "spike": E.is_spike(e)})
    out.sort(key=lambda x: x["start"], reverse=True)
    withdata = [x for x in out if x["farm_effect"]]
    return {"episodes": out[:200], "total": len(out), "with_records": len(withdata),
            "spikes": sum(1 for x in withdata if x["spike"])}


# ---------- 경험 사례 ----------

def case_dict(c: WeatherCase, farms: dict, rules: dict) -> dict:
    return {"id": c.id, "farm_id": c.farm_id, "farm": farms.get(c.farm_id), "rule_id": c.rule_id,
            "rule": rules.get(c.rule_id), "start": c.start.isoformat(), "end": c.end.isoformat(), "status": c.status,
            "effect": c.effect, "summary": c.summary, "note": c.note, "auto": c.created_by is None,
            "decided_at": c.decided_at.isoformat() if c.decided_at else None}


@router.get("/api/weather/cases")
def list_cases(db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff(user)
    cid = user_cid(db, user)
    ids = managed_farm_ids(db, user)
    cases = list(db.scalars(select(WeatherCase).where(WeatherCase.consultancy_id == cid, WeatherCase.farm_id.in_(ids))
                            .order_by(WeatherCase.start.desc())))
    farms = {f.id: f.name for f in db.scalars(select(Farm).where(Farm.id.in_({c.farm_id for c in cases})))}
    rules = {r.id: r.title for r in db.scalars(select(WeatherRule).where(WeatherRule.consultancy_id == cid))}
    return {"cases": [case_dict(c, farms, rules) for c in cases]}


class CaseChange(BaseModel):
    status: Literal["review", "confirmed", "dismissed"] | None = None
    note: str | None = Field(None, max_length=2000)


@router.patch("/api/weather/cases/{case_id}")
def change_case(case_id: int, data: CaseChange, db: Session = Depends(get_db), user: User = Depends(current_user)):
    editor(user)
    c = db.get(WeatherCase, case_id)
    if not c or c.consultancy_id != user_cid(db, user) or c.farm_id not in managed_farm_ids(db, user):
        raise HTTPException(404, "사례를 찾을 수 없습니다")
    if data.status:
        c.status, c.decided_by, c.decided_at = data.status, user.id, dt.datetime.utcnow()
    if data.note is not None:
        c.note = data.note.strip()
    audit(db, user.id, "weather_case", target_farm_id=c.farm_id, detail={"case": c.id, "status": c.status})
    db.commit()
    return {"ok": True}


class CaseIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    farm_id: int
    rule_id: int | None = None
    start: dt.date
    end: dt.date
    effect: str = Field("mortality", max_length=20)
    note: str = Field(min_length=1, max_length=2000)


@router.post("/api/weather/cases")
def create_case(data: CaseIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """사람이 겪은 일을 직접 적는다: 이 농장, 이 기간, 이런 날씨에 이런 일. 그 기간 날씨·폐사는 자동으로 붙인다."""
    editor(user)
    if data.farm_id not in managed_farm_ids(db, user) or data.end < data.start or data.start > dt.date.today():
        raise HTTPException(422, "농장과 기간을 확인하세요")
    cid = user_cid(db, user)
    if data.rule_id:
        own_rule(db, user, data.rule_id)
    f = db.get(Farm, data.farm_id)
    p = W.point_of(f)
    run = W.series(db, p[0], data.start, data.end) if p else []
    c = WeatherCase(consultancy_id=cid, rule_id=data.rule_id, farm_id=f.id, start=data.start, end=data.end, status="confirmed",
                    effect=data.effect, note=data.note, created_by=user.id, decided_by=user.id, decided_at=dt.datetime.utcnow(),
                    summary={"weather": E.summarize(run) if run else None, "farm": E.effect(db, f.id, data.start, data.end)})
    db.add(c)
    try:
        db.flush()
    except Exception:  # noqa: BLE001
        db.rollback()
        raise HTTPException(409, "같은 농장·규칙·시작일 사례가 이미 있습니다")
    audit(db, user.id, "weather_case_create", target_farm_id=f.id, detail={"case": c.id})
    db.commit()
    return {"id": c.id}
