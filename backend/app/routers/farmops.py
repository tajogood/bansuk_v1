"""농장 운영: 아침 브리핑, 단가 설정, 사료 실측, 계란 출고, 노계 출하.

농장주는 자기 농장만, 반석은 모든 농장.
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import BirdShipment, EggShipment, Farm, FeedStockCheck, Flock, House, User
from ..services.references import options as ref_options
from ..services.references import resolver
from ..security import current_user, require_farm, require_manage, require_owner, sees_prices


def require_sales(db: Session, user: User, farm_id: int) -> None:
    """출하(판매) 기록은 농장주·관리인만. 반석은 볼 수만 있고 단가도 숨긴다."""
    require_farm(db, user, farm_id)
    if user.role not in ("farm_owner", "farm_manager"):
        raise HTTPException(403, "출하 기록은 농장주나 관리인만 할 수 있습니다")
from ..services import farmops, stats
from ..services.vaccines import local_today
from ..services.records import active_withdrawals
from ..services.flocks import age_days, current_location, flock_location_at, last_bird_count, relink_records

router = APIRouter(prefix="/api", tags=["farmops"])


def _farm(db: Session, user: User, farm_id: int) -> Farm:
    require_farm(db, user, farm_id)
    f = db.get(Farm, farm_id)
    if not f:
        raise HTTPException(404, "농장이 없습니다")
    return f


@router.get("/farms/{farm_id}/briefing")
def get_briefing(farm_id: int, ref: int | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """ref: 동별 기준 비교에 잠깐 쓸 비교 기준 (없으면 계군 품종에 맞게 자동)."""
    farm = _farm(db, user, farm_id)
    out = farmops.briefing(db, farm, dt.date.today(), ref)
    db.commit()  # 단가 기본값을 처음 만들었을 수 있다
    if user.role != "farm_owner":
        # 단가·수익은 농장주만 (반석과 직원에게는 보내지 않는다)
        out["money"] = None
        out["economics"] = None
        out["alerts"] = [a for a in out["alerts"] if a["kind"] != "cull"]
        for h in out["houses"]:
            h.pop("money", None)
            h.pop("cull", None)
    return out


class EconIn(BaseModel):
    egg_prices: dict[str, float] = Field(default_factory=dict)
    feed_price: float | None = Field(default=None, gt=0, lt=10000)
    other_cost: float | None = Field(default=None, ge=0, lt=10000)
    feed_alert_days: float = Field(default=1, ge=0, le=60)
    reference_set_id: int | None = None  # 농장 기본 비교 기준 (없으면 계군 품종에 맞춰 자동)


@router.get("/farms/{farm_id}/economics")
def get_econ(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_owner(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    db.commit()
    return {**farmops.econ_dict(e, db), "references": ref_options(db, farm_id)}


@router.put("/farms/{farm_id}/economics")
def put_econ(farm_id: int, body: EconIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_owner(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    e.egg_prices = {g: float(v) for g, v in body.egg_prices.items() if g in farmops.GRADES and 0 <= v < 100000}
    e.feed_price, e.other_cost, e.feed_alert_days = body.feed_price, body.other_cost, body.feed_alert_days
    if body.reference_set_id and body.reference_set_id not in {o["id"] for o in ref_options(db, farm_id)}:
        raise HTTPException(400, "고를 수 없는 비교 기준입니다")
    e.reference_set_id = body.reference_set_id
    audit(db, user.id, "economics_updated", target_farm_id=farm_id)
    db.commit()
    return {**farmops.econ_dict(e, db), "references": ref_options(db, farm_id)}


class StockIn(BaseModel):
    house_id: int
    date: dt.date
    kg: float = Field(ge=0, lt=1_000_000)


@router.post("/farms/{farm_id}/feed-stock")
def add_stock(farm_id: int, body: StockIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    h = db.get(House, body.house_id)
    if not h or h.farm_id != farm_id:
        raise HTTPException(404, "계사가 없습니다")
    db.add(FeedStockCheck(house_id=h.id, date=body.date, kg=body.kg, created_by=user.id))
    db.commit()
    return {"ok": True}


# ---------- 계란 출고 ----------

class EggIn(BaseModel):
    date: dt.date
    buyer: str = Field(min_length=1, max_length=100)
    grade: str
    trays: float = Field(gt=0, lt=1_000_000)
    price: float | None = Field(default=None, ge=0, lt=1_000_000)
    note: str | None = Field(default=None, max_length=300)


def _egg_dict(s: EggShipment) -> dict:
    return {"id": s.id, "date": s.date.isoformat(), "buyer": s.buyer, "grade": s.grade,
            "grade_label": farmops.GRADE_LABEL.get(s.grade, s.grade), "trays": s.trays, "price": s.price,
            "amount": round(s.trays * s.price) if s.price is not None else None, "note": s.note}


def _bird_dict(db: Session, s: BirdShipment) -> dict:
    h = db.get(House, s.house_id) if s.house_id else None
    f = db.get(Flock, s.flock_id) if s.flock_id else None
    return {"id": s.id, "date": s.date.isoformat(), "house": h.name if h else None, "flock": f.name if f else None,
            "flock_id": s.flock_id, "count": s.count, "buyer": s.buyer, "price": s.price, "avg_weight": s.avg_weight,
            "amount": round(s.count * s.price) if s.price is not None else None, "full": s.full, "note": s.note}


@router.get("/farms/{farm_id}/shipments")
def list_shipments(farm_id: int, days: int = 90, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _farm(db, user, farm_id)
    today = dt.date.today()
    since = today - dt.timedelta(days=max(1, min(days, 730)))
    eggs = (db.query(EggShipment).filter(EggShipment.farm_id == farm_id, EggShipment.date >= since)
            .order_by(EggShipment.date.desc(), EggShipment.id.desc()).all())
    birds = (db.query(BirdShipment).filter(BirdShipment.farm_id == farm_id)
             .order_by(BirdShipment.date.desc(), BirdShipment.id.desc()).limit(100).all())
    buyers = sorted({s.buyer for s in db.query(EggShipment.buyer).filter(EggShipment.farm_id == farm_id)} |
                    {s.buyer for s in db.query(BirdShipment.buyer).filter(BirdShipment.farm_id == farm_id) if s.buyer})
    # 노계 출하 대상: 지금 산란 중인 계군
    farm = db.get(Farm, farm_id)
    targets = []
    for h in farm.houses:
        loc = flock_location_at(db, h.id, today)
        if not loc:
            continue
        f = db.get(Flock, loc.flock_id)
        if f.status == "closed":
            continue
        targets.append({"house_id": h.id, "house": h.name, "flock_id": f.id, "flock": f.name,
                        "flock_code": f.code, "age_weeks": age_days(f, today) // 7, "age_days": age_days(f, today), "birds": last_bird_count(db, f.id, today + dt.timedelta(days=1))})
    e = farmops.economics(db, farm_id)
    db.commit()
    show = sees_prices(user)
    egg_rows = [_egg_dict(s) for s in eggs]
    bird_rows = [_bird_dict(db, s) for s in birds]
    if not show:
        for r in egg_rows + bird_rows:
            r["price"] = r["amount"] = None
    return {"eggs": egg_rows, "birds": bird_rows, "buyers": buyers, "prices_visible": show,
            "can_edit": user.role in ("farm_owner", "farm_manager"),
            "egg_stock": farmops.egg_stock(db, farm_id, today), "targets": targets,
            "egg_prices": farmops.econ_dict(e)["egg_prices"] if show else {}, "grade_labels": farmops.GRADE_LABEL,
            # 출고 규격 버튼: 이 농장이 일보에서 나누는 규격 + 혼합 (파란·혈란처럼 팔지 않는 것은 뺀다)
            "farm_grades": [g for g in (_farm_grades(db, farm_id)) if g not in ("broken", "blood")] + ["mixed"],
            "withdrawals": active_withdrawals(db, farm_id, today)}


@router.post("/farms/{farm_id}/egg-shipments")
def add_egg(farm_id: int, body: EggIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_sales(db, user, farm_id)
    if body.grade not in farmops.GRADE_LABEL:
        raise HTTPException(400, "규격을 고르세요")
    if body.date > dt.date.today():
        raise HTTPException(400, "앞으로의 날짜는 넣을 수 없습니다")
    s = EggShipment(farm_id=farm_id, date=body.date, buyer=body.buyer.strip(), grade=body.grade, trays=body.trays,
                    price=body.price, note=(body.note or "").strip() or None, created_by=user.id)
    db.add(s)
    audit(db, user.id, "egg_shipped", target_farm_id=farm_id, detail={"trays": body.trays, "grade": body.grade})
    db.commit()
    return _egg_dict(s)


@router.delete("/egg-shipments/{sid}")
def del_egg(sid: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    s = db.get(EggShipment, sid)
    if not s:
        raise HTTPException(404, "기록이 없습니다")
    require_sales(db, user, s.farm_id)
    db.delete(s)
    db.commit()
    return {"ok": True}


# ---------- 노계 출하 ----------

class BirdIn(BaseModel):
    flock_id: int
    date: dt.date
    count: int = Field(gt=0, lt=10_000_000)
    buyer: str | None = Field(default=None, max_length=100)
    price: float | None = Field(default=None, ge=0, lt=1_000_000)
    avg_weight: float | None = Field(default=None, gt=0, lt=20)
    full: bool = True
    reason: Literal["shipped", "culled"] = "shipped"
    note: str | None = Field(default=None, max_length=300)


@router.post("/farms/{farm_id}/bird-shipments")
def add_bird(farm_id: int, body: BirdIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_sales(db, user, farm_id)
    f = db.get(Flock, body.flock_id)
    if not f or f.farm_id != farm_id:
        raise HTTPException(404, "계군이 없습니다")
    if f.status == "closed":
        raise HTTPException(400, "이미 종료된 계군입니다")
    if body.date > dt.date.today():
        raise HTTPException(400, "앞으로의 날짜는 넣을 수 없습니다")
    cur = current_location(db, f.id)
    if cur and body.date < cur.from_date:
        raise HTTPException(400, "출하일이 지금 계사에 들어간 날보다 앞섭니다")
    s = BirdShipment(farm_id=farm_id, flock_id=f.id, house_id=cur.house_id if cur else None, date=body.date,
                     count=body.count, buyer=(body.buyer or "").strip() or None, price=body.price,
                     avg_weight=body.avg_weight, full=body.full, note=(body.note or "").strip() or None,
                     created_by=user.id)
    db.add(s)
    if not body.full and cur:
        # 일부 출하: 그날 기록의 '출하' 수수에 더해 자동 수수에서 뺀다
        from ..models import House as _H
        from ..services import daily as daily_svc

        house = db.get(_H, cur.house_id)
        rec = daily_svc.get_record(db, house.id, body.date)
        prev = (rec.shipped or 0) if rec else 0
        db.flush()
        daily_svc.upsert(db, house, body.date, {"shipped": prev + body.count}, user.id)
    if body.full:
        # 전량 출하: 계군 종료, 그날 이후 계사가 비어 다음 입추를 받을 수 있다
        if cur:
            cur.to_date = body.date
        note = f"출하 {body.count:,}수" + (f" · {s.buyer}" if s.buyer else "")
        f.status, f.closed_on, f.close_reason, f.close_note = "closed", body.date, body.reason, note
        db.flush()
        if cur:
            relink_records(db, {cur.house_id}, body.date)
    audit(db, user.id, "birds_shipped", target_farm_id=farm_id, detail={"flock_id": f.id, "count": body.count, "full": body.full})
    db.commit()
    return _bird_dict(db, s)


@router.get("/farms/{farm_id}/exec")
def exec_dash(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """사장용 경영 대시보드. 돈이 들어 있어 농장주만."""
    from ..services.execdash import exec_dashboard

    require_owner(db, user, farm_id)
    out = exec_dashboard(db, db.get(Farm, farm_id))
    db.commit()
    return out


@router.get("/farms/{farm_id}/egg-quality")
def egg_quality(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """정란(합격란)·방란 현황: 최근 7일·동별·주별·월별, 어떻게 셌는지 (돈 없음)."""
    from ..services.eggquality import farm_quality

    require_farm(db, user, farm_id)
    return farm_quality(db, db.get(Farm, farm_id))


@router.get("/farms/{farm_id}/flock-status")
def flock_status(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """계군 현황: 표준에서 벗어난 계군부터. 돈은 없어 농장 직원·반석 모두 볼 수 있다."""
    from ..services.flockboard import flock_board as build

    require_farm(db, user, farm_id)
    out = build(db, db.get(Farm, farm_id))
    for c in out["flocks"]:
        if user.role != "farm_owner":
            c["cull"] = None  # 손익분기는 단가에서 나온다
            c["reasons"] = [r for r in c["reasons"] if "손익분기" not in r]
    db.commit()
    return out


# ---------------------------------------------------------------- 경보 설정 · 통계 대시보드

class MetricSetting(BaseModel):
    mode: Literal["auto", "fixed", "off"] = "auto"
    fixed: float = Field(gt=0, lt=100)


class AlertSettingsIn(BaseModel):
    sensitivity: Literal["low", "normal", "high"] = "normal"
    metrics: dict[Literal["lay", "water", "feed", "mort"], MetricSetting] = Field(default_factory=dict)
    light: Literal["auto", "off"] = "auto"  # 산란동 점등이 줄었을 때


def _alert_payload(db: Session, farm: Farm, cfg: dict) -> dict:
    e = farmops.economics(db, farm.id)
    as_of = stats.as_of_date(db, farm, dt.date.today())
    pv = stats.preview(db, farm, resolver(db, farm), cfg, as_of) if as_of else None
    return {"settings": cfg, "defaults": stats.settings_of(None), "preview": pv, "preview_days": 90,
            "as_of": as_of.isoformat() if as_of else None, "labels": stats.LABEL}


@router.get("/farms/{farm_id}/alert-settings")
def get_alert_settings(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    out = _alert_payload(db, farm, stats.settings_of(e.alert_settings))
    db.commit()
    return out


@router.post("/farms/{farm_id}/alert-settings/preview")
def preview_alert_settings(farm_id: int, body: AlertSettingsIn, user: User = Depends(current_user),
                           db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    return _alert_payload(db, farm, stats.settings_of(body.model_dump()))


@router.put("/farms/{farm_id}/alert-settings")
def put_alert_settings(farm_id: int, body: AlertSettingsIn, user: User = Depends(current_user),
                       db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    farm = _farm(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    cfg = stats.settings_of(body.model_dump())
    e.alert_settings = cfg
    audit(db, user.id, "alert_settings_updated", target_farm_id=farm_id, detail=cfg)
    db.commit()
    return _alert_payload(db, farm, cfg)


@router.get("/farms/{farm_id}/stats")
def get_stats(farm_id: int, days: int = 90, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    out = stats.dashboard(db, farm, resolver(db, farm), stats.settings_of(e.alert_settings), dt.date.today(),
                          days=max(28, min(days, 180)))
    db.commit()
    out["farm"] = {"id": farm.id, "name": farm.name}
    out["can_edit"] = user.role not in ("farm_viewer", "farm_worker")
    return out


@router.get("/farms/{farm_id}/signals")
def get_signals(farm_id: int, days: int = 14, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """계사×날짜 상태(정상·관찰·주의·긴급·미입력)와 농장 등급·근거·다음 조치."""
    farm = _farm(db, user, farm_id)
    e = farmops.economics(db, farm_id)
    out = stats.farm_signals(db, farm, resolver(db, farm), stats.settings_of(e.alert_settings), local_today(),
                             days=max(7, min(days, 28)))
    db.commit()
    return out


def _farm_grades(db: Session, farm_id: int) -> list[str]:
    from ..models import FarmInputConfig
    from ..settings import DEFAULT_GRADES

    c = db.get(FarmInputConfig, farm_id)
    return list((c.grades if c else None) or DEFAULT_GRADES)
