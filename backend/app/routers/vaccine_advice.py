"""백신프로그램 추천·검증·변경 이력, 상황 신호, 농장 백신 특성, 판매처.

모두 관리자·수의사 계정 전용 (농장주는 결과로 정해진 접종 일정만 본다).
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import (
    DailyRecord,
    Farm,
    FarmVaccineProfile,
    Flock,
    FlockLocation,
    FlockProgram,
    ProgramUse,
    House,
    ProgramItem,
    User,
    Vaccine,
    VaccineOffer,
    VaccineProgram,
    VaccineSignal,
    VaccineSupplier,
)
from ..security import BANSUK_ROLES, cid_eq, consultancy_farm_ids, current_cid, current_user, owned, require_own_farm
from ..services import vaccine_rules as rules
from ..services import vaccines as svc
from ..services.flockcompare import kept_weeks, lay_weeks
from ..services.flocks import age_days
from ..services.metrics import total_eggs
from ..services.program_use import start_of

router = APIRouter(prefix="/api", tags=["vaccine-advice"])


def _bansuk(user: User = Depends(current_user)) -> User:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "관리자·수의사 계정만 할 수 있습니다")
    return user


# ---------------------------------------------------------------------------
# 추천
# ---------------------------------------------------------------------------

def _context(db: Session, flock_id: int | None, program_id: int | None, farm_id: int | None, as_of: dt.date | None):
    today = svc.local_today()
    flock = db.get(Flock, flock_id) if flock_id else None
    if flock_id and not flock:
        raise HTTPException(404, "계군을 찾을 수 없습니다")
    if flock:
        require_own_farm(db, flock.farm_id)
    farm = db.get(Farm, flock.farm_id if flock else farm_id) if (flock or farm_id) else None
    if farm_id and not farm:
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    if farm:
        require_own_farm(db, farm.id)
    program = None
    if program_id:
        program = owned(db, VaccineProgram, program_id, "프로그램을 찾을 수 없습니다")
    elif flock:
        cur = svc.current_assignment(db, flock.id)
        program = db.get(VaccineProgram, cur.program_id) if cur and cur.program_id else None
        if program is not None and program.consultancy_id != current_cid():
            program = None
    if program is None and farm:
        program = (
            db.query(VaccineProgram).filter(VaccineProgram.farm_id == farm.id, VaccineProgram.active.is_(True), cid_eq(VaccineProgram.consultancy_id))
            .order_by(VaccineProgram.version.desc(), VaccineProgram.id.desc()).first()
        )
    # 아직 입추 전 계군은 입추일, 아니면 오늘 기준
    ref = as_of or (max(flock.placed_on, today) if flock and flock.placed_on > today else today)
    cur_age = None
    if flock and flock.status != "closed" and flock.placed_on <= today:
        cur_age = age_days(flock, today)
    return today, flock, farm, program, ref, cur_age


def _flock_brief(db: Session, f: Flock, today: dt.date) -> dict:
    loc = db.query(FlockLocation).filter(FlockLocation.flock_id == f.id).order_by(FlockLocation.from_date.desc()).first()
    house = db.get(House, loc.house_id) if loc else None
    return {
        "id": f.id, "name": f.name, "code": f.code, "placed_on": f.placed_on.isoformat(), "placed_count": f.placed_count, "status": f.status,
        "hatchery": f.hatchery,
        "age_days": age_days(f, min(today, f.closed_on) if f.closed_on else today) if f.placed_on <= today else 0,
        "house": house.name if house else None, "house_kind": house.kind if house else None,
    }


def _program_brief(p: VaccineProgram | None) -> dict | None:
    if not p:
        return None
    return {"id": p.id, "name": p.name, "version": p.version, "label": p.label, "farm_id": p.farm_id}


def _compute(db, flock, farm, program, ref, cur_age):
    items = rules.items_of(db, program.id if program else None)
    signals = rules.gather_signals(db, farm, flock, ref)
    sugg = rules.suggest(db, items, signals, cur_age)
    return items, signals, sugg


@router.get("/vaccine-advice")
def advice(flock_id: int | None = None, program_id: int | None = None, farm_id: int | None = None, as_of: dt.date | None = None,
           user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    today, flock, farm, program, ref, cur_age = _context(db, flock_id, program_id, farm_id, as_of)
    items, signals, sugg = _compute(db, flock, farm, program, ref, cur_age)
    sig_d, sug_d = rules.as_dicts(signals, sugg)
    return {
        "context": {
            "as_of": ref.isoformat(), "today": today.isoformat(), "current_age": cur_age,
            "farm": {"id": farm.id, "name": farm.name, "region": farm.region} if farm else None,
            "flock": _flock_brief(db, flock, today) if flock else None,
            "program": _program_brief(program),
        },
        "items": items,
        "signals": sig_d,
        "suggestions": sug_d,
        "validation": rules.validate(items, db),
    }


class AdviceIn(BaseModel):
    flock_id: int | None = None
    program_id: int | None = None
    farm_id: int | None = None
    as_of: dt.date | None = None
    accepted: list[str] = Field(default_factory=list, max_length=60)


class ApplyIn(AdviceIn):
    reason: str | None = Field(default=None, max_length=1000)
    name: str | None = Field(default=None, max_length=100)  # 기준 프로그램이 없을 때 새 프로그램 이름
    assign: bool = True  # 계군에 바로 적용


def _accepted(body: AdviceIn, db: Session):
    today, flock, farm, program, ref, cur_age = _context(db, body.flock_id, body.program_id, body.farm_id, body.as_of)
    items, signals, sugg = _compute(db, flock, farm, program, ref, cur_age)
    want = set(body.accepted)
    chosen = [s for s in sugg if s.id in want]
    new_items, done = rules.apply(db, items, chosen)
    return today, flock, farm, program, items, new_items, done


@router.post("/vaccine-advice/preview")
def preview(body: AdviceIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    _, _, _, _, items, new_items, done = _accepted(body, db)
    return {"items": new_items, "validation": rules.validate(new_items, db), "diff": rules.diff(items, new_items), "applied": [s.id for s in done]}


@router.post("/vaccine-advice/apply")
def apply_advice(body: ApplyIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    today, flock, farm, program, items, new_items, done = _accepted(body, db)
    if not done and not body.reason:
        raise HTTPException(400, "반영할 제안을 고르세요")
    reason = (body.reason or "").strip() or None
    log = [{"rule": s.rule, "id": s.id, "text": s.title, "reason": s.reason, "evidence": s.evidence} for s in done]
    if reason:
        log.append({"rule": "vet", "text": reason, "reason": None})
    if program:
        from sqlalchemy import func

        top = db.query(func.max(VaccineProgram.version)).filter(VaccineProgram.name == program.name, cid_eq(VaccineProgram.consultancy_id)).scalar() or program.version
        p = VaccineProgram(name=program.name, consultancy_id=current_cid(), version=top + 1, based_on_id=program.id, farm_id=program.farm_id or (farm.id if farm else None),
                           description=program.description, active=True, created_by=user.id,
                           ref_date=flock.placed_on if flock else today, change_log=log)
    else:
        if not (body.name or "").strip():
            raise HTTPException(400, "새 프로그램 이름을 적어 주세요")
        if db.query(VaccineProgram).filter(VaccineProgram.name == body.name.strip(), cid_eq(VaccineProgram.consultancy_id)).first():
            raise HTTPException(400, "같은 이름의 프로그램이 이미 있습니다")
        p = VaccineProgram(name=body.name.strip(), consultancy_id=current_cid(), version=1, farm_id=farm.id if farm else None, active=True, created_by=user.id,
                           ref_date=flock.placed_on if flock else today, change_log=log)
    db.add(p)
    db.flush()
    from ..services import programs as eng

    eng.set_items(db, p, new_items)
    eng.record(db, p, "advice", user.id, "; ".join([s.title for s in done] + ([reason] if reason else [])), source=program, force=True)
    audit(db, user.id, "program_version", detail={"program_id": p.id, "from": program.id if program else None, "rules": [s.id for s in done]})
    if flock and body.assign:
        start = max(today, flock.placed_on)
        cur = svc.current_assignment(db, flock.id)
        if cur and start < cur.from_date:
            start = cur.from_date
        summary = ", ".join(s.title for s in done)[:400]
        svc.assign(db, flock, p, start, (reason or summary or None), user.id)
        audit(db, user.id, "program_assigned", target_farm_id=flock.farm_id, detail={"flock_id": flock.id, "program_id": p.id})
    db.commit()
    return {"program": _program_brief(p), "applied": [s.id for s in done], "assigned": bool(flock and body.assign)}


# ---------------------------------------------------------------------------
# 검증 · 변경 이력 · 산란 성적
# ---------------------------------------------------------------------------

@router.get("/programs/{program_id}/check")
def check(program_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    owned(db, VaccineProgram, program_id, "프로그램을 찾을 수 없습니다")
    return {"validation": rules.validate(rules.items_of(db, program_id), db)}


class CheckIn(BaseModel):
    items: list[dict] = Field(default_factory=list, max_length=150)
    base_program_id: int | None = None  # 주면 그 버전과 비교한 바뀐 곳도 돌려준다


class FitIn(BaseModel):
    items: list[dict] = Field(default_factory=list, max_length=150)
    index: int | None = None  # 고르는 줄 (items 안 위치). 없으면 새 줄
    age_days: int = Field(ge=0, le=1200)


def _parse_items(vac: dict, raw: list[dict]) -> list[dict]:
    out = []
    for it in raw:
        try:
            age, vid = int(it.get("age_days")), int(it.get("vaccine_id"))
        except (TypeError, ValueError):
            out.append(None)
            continue
        d = rules.item_dict(vac.get(vid), age, it.get("route"), it.get("note"), vid)
        d.update(dose=it.get("dose"), mix_group=(it.get("mix_group") or None), optional=bool(it.get("optional")),
                 condition=it.get("condition"), window_days=it.get("window_days"))
        out.append(d)
    return out


@router.post("/programs/vaccine-fit")
def vaccine_fit(body: FitIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """줄 하나에 넣을 백신 고르기: 백신마다 그 일령에 맞는지(추천·가능·맞지 않음), 이유, 보통 용량.

    - 맞지 않음: 그 백신을 넣으면 엔진 점검에 '위험'·'확인 필요'가 새로 생기거나, 알려진 보통 접종 시기 밖
    - 추천: 보통 접종 시기 안이거나 빠진 기본 질병을 채우고, 새 경고가 없음
    - 가능: 그 밖 (시기 정보가 없는 약품 등)
    """
    from ..i18n import current_lang
    from ..services import check_engine
    from ..services.vaccine_knowledge import typical_dose, typical_range

    en = current_lang() == "en"
    vac = {v.id: v for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id))}
    parsed = _parse_items(vac, body.items)
    others = [it for i, it in enumerate(parsed) if it is not None and i != body.index]
    rule_list = check_engine.load_checks(db)

    def key(w):
        return (w["code"], w["text"])

    base = {key(w) for w in check_engine.validate(others, rules=rule_list)}
    missing = {c["disease"] for c in rules.coverage(others) if c["missing"]}
    age = body.age_days
    out = []
    for v in sorted(vac.values(), key=lambda x: x.name):
        cand = rules.item_dict(v, age, None, None, v.id)  # 경로는 백신 기본 경로로 본다
        # 그 일령이 걸린 경고만 이 백신 탓으로 본다. '마렉 없음'·'산란 전 EDS 없음'처럼 일정 전체에서 빠진 것을
        # 알리는 경고(일령 없음)는 다른 줄 문제라, 작성 중인 일정에서 모든 백신이 '맞지 않음'이 되지 않게 뺀다
        new = [w for w in check_engine.validate(sorted(others + [cand], key=lambda x: x["age_days"]), rules=rule_list)
               if key(w) not in base and w["ages"] and age in w["ages"]]
        bad = [w for w in new if w["level"] in ("error", "warn")]
        why: list[str] = []
        ranges = typical_range(cand["diseases"], v.kind)
        in_any = [r for r in ranges if r[1] <= age <= r[2]]
        # 150일보다 넓은 시기(예: IB 1일령~산란기 내내)는 '언제든'이라 추천 근거로 쓰지 않는다
        narrow_in = [r for r in in_any if r[2] - r[1] <= 150]
        outside = [r for r in ranges if r not in in_any]
        # 빠진 질병을 채운다고 보는 건 그 성분이 지금 일령에 맞을 때만 (1일령 혼합사독이 EDS를 '채운다'고 하지 않게)
        off_d = {r[0] for r in outside}
        fills = sorted((set(cand["diseases"]) & missing) - off_d)

        def rng(d, lo, hi, ok):
            if en:
                return f"{rules.dname(d)} day {lo}–{hi}" + (" ✓" if ok else " usually")
            return f"{rules.dname(d)} {lo}~{hi}일령" + (" 안" if ok else "이 보통")

        if bad:
            status = "off"
        elif ranges and not in_any:  # 혼합백신은 성분 하나라도 시기 안이면 맞지 않음으로 보지 않는다
            status = "off"
        elif outside:  # 혼합백신 성분 일부만 시기 안 → 넣을 수는 있지만 추천은 아님
            status = "ok"
        elif narrow_in or fills:
            status = "good"
        else:
            status = "ok"
        if status == "off" and not bad:
            why += [rng(d, lo, hi, False) for d, lo, hi in outside]
        if status == "good":
            if fills:
                why.append(("Fills missing " if en else "빠진 질병 채움: ") + "·".join(rules.dname(d) for d in fills))
            why += [rng(d, lo, hi, True) for d, lo, hi in narrow_in]
        if status != "off":
            why += [rng(d, lo, hi, False) for d, lo, hi in outside]
        for w in bad[:2]:
            why.insert(0, w.get("rule") or w["text"])
        dose = (v.dose_default, "기본 용량 (메모)" if not en else "Default dose (note)") if v.dose_default else typical_dose(v.kind, cand["route"] or v.route, cand["diseases"], en)
        out.append({"vaccine_id": v.id, "status": status, "reasons": why[:3], "level": bad[0]["level"] if bad else None,
                    "dose": dose[0] if dose else None, "dose_note": dose[1] if dose else None})
    rank = {"good": 0, "ok": 1, "off": 2}
    out.sort(key=lambda x: rank[x["status"]])
    return {"age_days": age, "vaccines": out}


@router.post("/programs/check")
def check_draft(body: CheckIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """편집 중인 일정 검증 (저장 전)."""
    vac = {v.id: v for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id))}
    items = []
    for it in body.items:
        try:
            age, vid = int(it.get("age_days")), int(it.get("vaccine_id"))
        except (TypeError, ValueError):
            continue
        d = rules.item_dict(vac.get(vid), age, it.get("route"), it.get("note"), vid)
        d.update(dose=it.get("dose"), mix_group=(it.get("mix_group") or None), optional=bool(it.get("optional")),
                 condition=it.get("condition"), window_days=it.get("window_days"))
        items.append(d)
    items.sort(key=lambda x: x["age_days"])
    out = {"validation": rules.validate(items, db), "coverage": rules.coverage(items)}
    if body.base_program_id:
        out["diff"] = rules.diff(rules.items_of(db, body.base_program_id), items)
    return out


def lay_stats(db: Session, flock: Flock) -> dict | None:
    """계군 산란 성적: 산란 기록이 있는 날의 평균 산란율, 7일 평균 최고, 기록 일수."""
    by_day: dict[dt.date, list[int]] = {}
    for r in db.query(DailyRecord).filter(DailyRecord.flock_id == flock.id):
        eggs = total_eggs(r)
        if eggs is None or not r.bird_count:
            continue
        d = by_day.setdefault(r.date, [0, 0])
        d[0] += eggs
        d[1] += r.bird_count
    days = sorted((day, e / n * 100) for day, (e, n) in by_day.items() if n and e > 0)
    if not days:
        return None
    rates = [r for _, r in days]
    peak = max((sum(rates[i:i + 7]) / len(rates[i:i + 7]) for i in range(0, max(1, len(rates) - 6))), default=None)
    return {
        "days": len(days),
        "avg_lay": round(sum(rates) / len(rates), 1),
        "peak7_lay": round(peak, 1) if peak is not None else None,
        "first": days[0][0].isoformat(),
        "last": days[-1][0].isoformat(),
        "last_age": age_days(flock, days[-1][0]),
    }


@router.get("/programs/{program_id}/lineage")
def lineage(program_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """같은 이름의 모든 버전: 바뀐 것, 사유, 적용 계군과 산란 성적 (운영 실적)."""
    p = owned(db, VaccineProgram, program_id, "프로그램을 찾을 수 없습니다")
    today = svc.local_today()
    versions = db.query(VaccineProgram).filter(VaccineProgram.name == p.name, VaccineProgram.status != "discarded", cid_eq(VaccineProgram.consultancy_id)).order_by(VaccineProgram.version).all()
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    farms = {f.id: f.name for f in db.query(Farm.id, Farm.name)}
    items = {v.id: rules.items_of(db, v.id) for v in versions}
    # 컨설팅 대상에서 빠진 농장은 지금 기록을 보지 않고, 빠질 때 보관한 내용으로 보여 준다
    left: dict[int, list] = {}
    gone = set()
    for r in db.query(ProgramUse).filter(cid_eq(ProgramUse.consultancy_id), ProgramUse.left_on.isnot(None)):
        gone.add(r.flock_id)
        for per in r.periods:
            if per["program_id"]:
                left.setdefault(per["program_id"], []).append((r, per))
        if r.origin and not any(per["program_id"] for per in r.periods):
            left.setdefault(r.program_id, []).append((r, {"from": start_of(r).isoformat()}))
    heirs: dict[int, list] = {}
    for r in db.query(ProgramUse).filter(cid_eq(ProgramUse.consultancy_id), ProgramUse.left_on.is_(None)):
        if r.origin:
            heirs.setdefault(r.origin["program_id"], []).append(r)
    out = []
    prev = None
    for v in versions:
        base = v.based_on_id if v.based_on_id in items else (prev.id if prev else None)
        flocks = []
        seen = set()
        for fp in db.query(FlockProgram).filter(FlockProgram.program_id == v.id).order_by(FlockProgram.from_date):
            if fp.flock_id in seen or fp.flock_id in gone:
                continue
            seen.add(fp.flock_id)
            f = db.get(Flock, fp.flock_id)
            if not f:
                continue
            flocks.append({**_flock_brief(db, f, today), "farm": farms.get(f.farm_id), "from": fp.from_date.isoformat(), "lay": lay_stats(db, f), "lay_weeks": lay_weeks(db, f)})
        for r in heirs.get(v.id, []):  # 육성 때 이 버전을 적용한 계군에서 나온 산란 계군
            f = db.get(Flock, r.flock_id)
            if f and r.flock_id not in seen:
                seen.add(r.flock_id)
                flocks.append({**_flock_brief(db, f, today), "farm": farms.get(f.farm_id), "from": start_of(r).isoformat(), "lay": lay_stats(db, f), "lay_weeks": lay_weeks(db, f),
                               "origin": r.origin["code"] or r.origin["label"]})
        for r, per in left.get(v.id, []):
            if r.flock_id not in seen:
                seen.add(r.flock_id)
                end = min(x for x in (r.closed_on, r.left_on) if x)
                flocks.append({"id": r.flock_id, "name": None, "code": r.flock_code, "placed_on": r.placed_on.isoformat(), "placed_count": r.placed_count,
                               "status": "closed", "hatchery": r.hatchery, "age_days": (end - (r.hatched_on or r.placed_on)).days + 1,
                               "house": r.houses[-1]["name"] if r.houses else None, "house_kind": r.houses[-1]["kind"] if r.houses else None,
                               "farm": r.farm_name, "from": per["from"], "lay": r.lay, "lay_weeks": kept_weeks(db, r), "use_id": r.id, "left_on": r.left_on.isoformat()})
        out.append({
            "id": v.id, "version": v.version, "label": v.label, "active": v.active, "status": v.status, "farm": farms.get(v.farm_id) if v.farm_id else None,
            "created_at": v.created_at.isoformat() if v.created_at else None, "created_by": names.get(v.created_by),
            "ref_date": v.ref_date.isoformat() if v.ref_date else None, "description": v.description,
            "change_log": v.change_log or [], "diff": rules.diff(items[base], items[v.id]) if base else [],
            "items": items[v.id], "validation": rules.validate(items[v.id], db), "coverage": rules.coverage(items[v.id]), "flocks": flocks,
        })
        prev = v
    return {"name": p.name, "versions": out}


# ---------------------------------------------------------------------------
# 상황 신호
# ---------------------------------------------------------------------------

class SignalIn(BaseModel):
    scope: Literal["national", "region", "farm"] = "national"
    region: str | None = Field(default=None, max_length=40)
    farm_id: int | None = None
    disease: str = Field(min_length=1, max_length=40)
    kind: Literal["outbreak", "damage", "risk"] = "outbreak"
    from_date: dt.date
    to_date: dt.date | None = None
    note: str | None = Field(default=None, max_length=500)


def _signal_dict(s: VaccineSignal, farms: dict, names: dict, today: dt.date) -> dict:
    return {
        "id": s.id, "scope": s.scope, "region": s.region, "farm_id": s.farm_id, "farm": farms.get(s.farm_id), "disease": s.disease,
        "kind": s.kind, "from_date": s.from_date.isoformat(), "to_date": s.to_date.isoformat() if s.to_date else None,
        "note": s.note, "created_by": names.get(s.created_by),
        "active": s.from_date <= today and (s.to_date is None or s.to_date >= today),
    }


@router.get("/vaccine-signals")
def list_signals(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    today = svc.local_today()
    farms = {f.id: f.name for f in db.query(Farm.id, Farm.name)}
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    manual = [_signal_dict(s, farms, names, today) for s in db.query(VaccineSignal).filter(cid_eq(VaccineSignal.consultancy_id)).order_by(VaccineSignal.from_date.desc(), VaccineSignal.id.desc())]
    # 반석 데이터에서 자동으로 잡힌 유행 (전체 농장 기준, 지역별 건수 포함)
    from .epidemic import collect

    from ..services.check_engine import suggest_config

    E = suggest_config(db)["engine"]
    lookback, trend_min = int(E["lookback_days"]), int(E["all_farms_min"])
    events = collect(db, today - dt.timedelta(days=lookback), today, scope="all")  # 모든 컨설팅사 발생 (건수·지역만)
    auto: dict[str, dict] = {}
    for e in events:
        a = auto.setdefault(e["disease"], {"disease": e["disease"], "count": 0, "confirmed": 0, "regions": {}, "farms": set(), "last": e["date"]})
        a["count"] += 1
        a["confirmed"] += 1 if e.get("confirmed") else 0
        if e["region"]:
            a["regions"][e["region"]] = a["regions"].get(e["region"], 0) + 1
        a["farms"].add(e["farm_id"])
        a["last"] = max(a["last"], e["date"])
    auto_list = sorted(
        ({**a, "farms": len(a["farms"]), "last": a["last"].isoformat(), "trending": a["count"] >= trend_min,
          "regions": sorted(a["regions"].items(), key=lambda x: -x[1])} for a in auto.values()),
        key=lambda a: -a["count"],
    )
    profiles = {p.farm_id: p for p in db.query(FarmVaccineProfile)}
    farm_rows = [
        {"id": f.id, "name": f.name, "region": f.region, "flags": (profiles[f.id].flags if f.id in profiles else []) or [],
         "note": profiles[f.id].note if f.id in profiles else None}
        for f in db.query(Farm).filter(Farm.active.is_(True), cid_eq(Farm.consultancy_id)).order_by(Farm.name)
    ]
    return {"manual": manual, "auto": auto_list, "lookback_days": lookback, "farms": farm_rows,
            "flags": [{"code": k, "label": rules._t(v, rules.PROFILE_FLAGS_EN[k])} for k, v in rules.PROFILE_FLAGS.items()]}


def _check_signal(body: SignalIn, db: Session) -> None:
    if body.scope == "farm" and (not body.farm_id or body.farm_id not in consultancy_farm_ids(db, current_cid())):
        raise HTTPException(400, "농장을 골라 주세요")
    if body.scope == "region" and not (body.region or "").strip():
        raise HTTPException(400, "지역을 적어 주세요")
    if body.to_date and body.to_date < body.from_date:
        raise HTTPException(400, "끝나는 날이 시작일보다 앞입니다")


@router.post("/vaccine-signals")
def create_signal(body: SignalIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    _check_signal(body, db)
    s = VaccineSignal(**{**body.model_dump(), "region": (body.region or "").strip() or None,
                         "farm_id": body.farm_id if body.scope == "farm" else None}, created_by=user.id, consultancy_id=current_cid())
    db.add(s)
    db.flush()
    audit(db, user.id, "vaccine_signal_saved", detail={"signal_id": s.id})
    db.commit()
    return {"id": s.id}


@router.put("/vaccine-signals/{signal_id}")
def update_signal(signal_id: int, body: SignalIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    s = owned(db, VaccineSignal, signal_id, "상황 신호를 찾을 수 없습니다")
    _check_signal(body, db)
    for k, v in body.model_dump().items():
        setattr(s, k, v)
    s.region = (body.region or "").strip() or None
    s.farm_id = body.farm_id if body.scope == "farm" else None
    audit(db, user.id, "vaccine_signal_saved", detail={"signal_id": s.id})
    db.commit()
    return {"id": s.id}


@router.delete("/vaccine-signals/{signal_id}")
def delete_signal(signal_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    s = owned(db, VaccineSignal, signal_id, "상황 신호를 찾을 수 없습니다")
    db.delete(s)
    audit(db, user.id, "vaccine_signal_deleted", detail={"signal_id": signal_id})
    db.commit()
    return {"ok": True}


class ProfileIn(BaseModel):
    flags: list[str] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=2000)


@router.put("/farms/{farm_id}/vaccine-profile")
def save_profile(farm_id: int, body: ProfileIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    if not db.get(Farm, farm_id):
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    require_own_farm(db, farm_id)
    bad = [f for f in body.flags if f not in rules.PROFILE_FLAGS]
    if bad:
        raise HTTPException(400, "모르는 농장 특성입니다")
    p = db.get(FarmVaccineProfile, farm_id) or FarmVaccineProfile(farm_id=farm_id)
    p.flags = sorted(set(body.flags))
    p.note = (body.note or "").strip() or None
    db.add(p)
    audit(db, user.id, "farm_vaccine_profile_saved", target_farm_id=farm_id)
    db.commit()
    return {"farm_id": farm_id, "flags": p.flags, "note": p.note}


# ---------------------------------------------------------------------------
# 판매처 · 단가
# ---------------------------------------------------------------------------

class SupplierIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    contact: str | None = Field(default=None, max_length=60)
    phone: str | None = Field(default=None, max_length=40)
    region: str | None = Field(default=None, max_length=60)
    note: str | None = Field(default=None, max_length=2000)
    active: bool = True


def _supplier_dict(s: VaccineSupplier, n_offers: int = 0) -> dict:
    return {"id": s.id, "name": s.name, "contact": s.contact, "phone": s.phone, "region": s.region, "note": s.note, "active": s.active, "offers": n_offers}


@router.get("/vaccine-suppliers")
def list_suppliers(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    from sqlalchemy import func

    counts = dict(db.query(VaccineOffer.supplier_id, func.count(VaccineOffer.id)).group_by(VaccineOffer.supplier_id).all())
    return {"suppliers": [_supplier_dict(s, counts.get(s.id, 0)) for s in db.query(VaccineSupplier).filter(cid_eq(VaccineSupplier.consultancy_id)).order_by(VaccineSupplier.active.desc(), VaccineSupplier.name)]}


def _clean(body: SupplierIn) -> dict:
    d = body.model_dump()
    for k in ("contact", "phone", "region", "note"):
        d[k] = (d[k] or "").strip() or None
    d["name"] = d["name"].strip()
    return d


@router.post("/vaccine-suppliers")
def create_supplier(body: SupplierIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    s = VaccineSupplier(**_clean(body), consultancy_id=current_cid())
    db.add(s)
    db.flush()
    audit(db, user.id, "vaccine_supplier_saved", detail={"supplier_id": s.id})
    db.commit()
    return _supplier_dict(s)


@router.put("/vaccine-suppliers/{supplier_id}")
def update_supplier(supplier_id: int, body: SupplierIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    s = owned(db, VaccineSupplier, supplier_id, "판매처를 찾을 수 없습니다")
    for k, v in _clean(body).items():
        setattr(s, k, v)
    audit(db, user.id, "vaccine_supplier_saved", detail={"supplier_id": s.id})
    db.commit()
    return _supplier_dict(s)


class OfferIn(BaseModel):
    supplier_id: int
    unit: str | None = Field(default=None, max_length=40)
    price: int | None = Field(default=None, ge=0, le=100_000_000)
    note: str | None = Field(default=None, max_length=300)


def offers_of(db: Session) -> dict[int, list[dict]]:
    sup = {s.id: s for s in db.query(VaccineSupplier).filter(cid_eq(VaccineSupplier.consultancy_id))}
    out: dict[int, list[dict]] = {}
    for o in db.query(VaccineOffer).order_by(VaccineOffer.price.is_(None), VaccineOffer.price):
        s = sup.get(o.supplier_id)
        if not s:
            continue
        out.setdefault(o.vaccine_id, []).append({"supplier_id": s.id, "supplier": s.name, "phone": s.phone, "active": s.active,
                                                 "unit": o.unit, "price": o.price, "note": o.note})
    return out


@router.put("/vaccines/{vaccine_id}/offers")
def set_offers(vaccine_id: int, body: list[OfferIn], user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    owned(db, Vaccine, vaccine_id, "백신을 찾을 수 없습니다")
    ids = [o.supplier_id for o in body]
    if len(set(ids)) != len(ids):
        raise HTTPException(400, "같은 판매처가 두 번 들어 있습니다")
    if ids and db.query(VaccineSupplier).filter(VaccineSupplier.id.in_(ids), cid_eq(VaccineSupplier.consultancy_id)).count() != len(ids):
        raise HTTPException(400, "없는 판매처가 들어 있습니다")
    db.query(VaccineOffer).filter(VaccineOffer.vaccine_id == vaccine_id).delete()
    for o in body:
        db.add(VaccineOffer(vaccine_id=vaccine_id, supplier_id=o.supplier_id, unit=(o.unit or "").strip() or None, price=o.price,
                            note=(o.note or "").strip() or None))
    audit(db, user.id, "vaccine_saved", detail={"vaccine_id": vaccine_id, "offers": len(body)})
    db.commit()
    return {"offers": offers_of(db).get(vaccine_id, [])}
