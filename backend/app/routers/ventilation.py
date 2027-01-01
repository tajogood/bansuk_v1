"""계사 환기 시뮬레이션: 계사·팬·날씨를 넣고 안쪽 온습도를 계산한다. 팬을 직접 움직이지는 않는다."""
from __future__ import annotations

import datetime as dt
import logging
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import DailyRecord, Farm, User, VentDesign, WeatherDay
from ..security import current_user, require_manage
from ..services import fan_choice, stats, ventilation, weather
from ..services.vaccines import local_today

router = APIRouter(prefix="/api/farms/{farm_id}/ventilation", tags=["ventilation"])
log = logging.getLogger("bansuk")
_live: dict[str, tuple[float, list[dict]]] = {}
LIVE_S = 3 * 3600
HOURLY = "temperature_2m,relative_humidity_2m,shortwave_radiation,wind_speed_10m,rain,snowfall,cloud_cover,wind_direction_10m"

# 처음 보여 줄 가상 계사 (화면에 '예시값'이라고 알린다)
EXAMPLE = {"length": 100, "width": 16, "height": 5, "u_wall": 0.4, "u_roof": 0.35, "tightness": "normal", "birds": 100000, "weight_kg": 1.9, "egg_kg": 0.05, "housing": "cage", "tiers": 8,
           "heat_adj": 100, "fan_id": "munters-em50n-15", "fan_watts": 1500, "fan_curve": [[0, 42000], [25, 38000], [50, 33000]], "fans": 20, "fan_condition": 90,
           "inlet": "combi", "tunnel_on": 22, "side_area": 50, "inlet_area": 80, "pad_area": 0, "pad_eff": 68, "pad_on": 28, "free_area": 60,
           "target": 21, "co2_max": 3000, "rh_max": 75, "dp_target": 20, "manure": "semiweekly", "floors": 1, "shaft_area": 2, "floor_birds": None, "floor_kind": "walk", "deck_open": 40, "void_width": 3,
           "cage_form": "h", "rows": 0, "nests": "one", "perch": True}


class Spec(BaseModel):
    length: float = Field(ge=10, le=300)
    width: float = Field(ge=5, le=60)
    height: float = Field(ge=2, le=20)
    u_wall: float = Field(ge=0.1, le=6)
    u_roof: float = Field(ge=0.1, le=6)
    tightness: Literal["tight", "normal", "loose"]
    birds: int = Field(ge=100, le=500000)
    weight_kg: float = Field(ge=0.03, le=4)
    egg_kg: float = Field(ge=0, le=0.08)
    housing: Literal["cage", "floor"]
    tiers: int = Field(ge=1, le=14)
    heat_adj: float = Field(ge=50, le=150)
    fan_id: str = Field(max_length=40)
    fan_watts: float = Field(ge=50, le=20000)
    fan_curve: list[tuple[float, float]] = Field(min_length=2, max_length=12)
    fans: int = Field(ge=1, le=80)
    fan_condition: float = Field(ge=30, le=110)
    inlet: Literal["combi", "end", "side"]
    tunnel_on: float = Field(ge=0, le=40)
    side_area: float = Field(ge=0.5, le=500)
    inlet_area: float = Field(ge=0.5, le=500)
    pad_area: float = Field(ge=0, le=500)
    pad_eff: float = Field(ge=20, le=95)
    pad_on: float = Field(ge=15, le=40)
    free_area: float = Field(ge=20, le=100)
    target: float = Field(ge=10, le=34)
    co2_max: float = Field(ge=1000, le=10000)
    rh_max: float = Field(ge=40, le=100)
    dp_target: float = Field(ge=5, le=60)
    manure: Literal["daily", "semiweekly"] = "semiweekly"  # 계분벨트를 비우는 주기
    floors: int = Field(default=1, ge=1, le=3)  # 층수. 다른 값은 모두 한 층 기준
    # 여러 층의 구조. walk: 케이지 사이 복도에만 바닥(한 공간), side: 양옆 바닥에 가운데가 뚫림(한 공간), sealed: 층마다 막힘
    floor_kind: Literal["walk", "side", "sealed"] = "sealed"
    deck_open: float = Field(default=40, ge=0, le=95)  # 복도 바닥판의 구멍 비율 %
    void_width: float = Field(default=3, ge=0.5, le=40)  # 가운데 뚫린 폭 m
    # 계사 안 구조물 (CFD 와 그림). cage_form h: 수직으로 쌓고 단마다 분뇨벨트, a: 계단식. rows: 케이지 줄 수 (0 이면 폭에 맞춰)
    cage_form: Literal["h", "a"] = "h"
    rows: int = Field(default=0, ge=0, le=16)
    nests: Literal["none", "one", "both"] = "one"  # 평사의 산란상: 한쪽 벽, 양쪽 벽
    perch: bool = True  # 평사의 횃대
    floor_birds: list[int] | None = Field(default=None, max_length=3)  # 층마다 수수 (1층부터). 0 이면 빈 층, 없으면 모두 birds
    shaft_area: float = Field(default=2, ge=0, le=30)  # 층 사이로 뚫린 구멍 ㎡

    @field_validator("fan_curve")
    @classmethod
    def _curve(cls, v):
        if any(b[0] <= a[0] or b[1] >= a[1] for a, b in zip(v, v[1:], strict=False)) or v[0][0] != 0 or v[-1][1] < 0:
            raise ValueError("풍량표는 정압 0부터 시작하고 정압이 오를수록 풍량이 줄어야 합니다")
        return v

    @field_validator("floor_birds")
    @classmethod
    def _floor_birds(cls, v):
        if v and any(not 0 <= x <= 500000 for x in v):
            raise ValueError("층별 수수를 확인해 주세요")
        return v


class Control(BaseModel):
    fans: float = Field(ge=0, le=80)
    speed: float = Field(default=100, ge=20, le=100)
    opening: float = Field(default=50, ge=1, le=100)
    night_fans: float | None = Field(default=None, ge=0, le=80)
    night_from: int = Field(default=20, ge=0, le=23)
    night_to: int = Field(default=7, ge=0, le=23)


class Wx(BaseModel):
    kind: Literal["live", "hot", "cold", "swing", "manual"]
    t_min: float | None = Field(default=None, ge=-35, le=45)
    t_max: float | None = Field(default=None, ge=-35, le=48)
    rh: float | None = Field(default=None, ge=5, le=100)  # 최저 기온 때 습도


class SimIn(BaseModel):
    spec: Spec
    control: Control
    weather: Wx


class Obs(BaseModel):
    """계사에서 잰 값 하나. 팬 대수가 한 시간 넘게 그대로였을 때 잰 것이어야 한다."""
    hour: int = Field(ge=0, le=23)
    t_out: float = Field(ge=-35, le=48)
    rh_out: float = Field(default=60, ge=5, le=100)
    fans: float = Field(gt=0, le=80)
    t_in: float = Field(ge=-20, le=50)


class CalIn(BaseModel):
    spec: Spec
    obs: list[Obs] = Field(min_length=1, max_length=40)


class CheckIn(BaseModel):
    spec: Spec
    sweep: bool = True


class MyFan(BaseModel):
    """직접 넣은 팬 후보."""
    id: str = Field(min_length=1, max_length=40, pattern="^my-")
    name: str = Field(min_length=1, max_length=60)
    curve: list[tuple[float, float]] = Field(min_length=2, max_length=12)
    watts: float = Field(ge=50, le=20000)
    vfd: bool = False
    size_mm: int = Field(default=1380, ge=300, le=2500)

    _c = field_validator("curve")(Spec._curve.__func__)


class Quote(BaseModel):
    per_bird: float = Field(default=6, ge=2, le=16)
    spare: bool = True
    years: int = Field(default=10, ge=1, le=25)
    kwh_won: float = Field(default=fan_choice.KWH_WON, ge=0, le=1000)
    base_won: float = Field(default=fan_choice.BASE_WON, ge=0, le=20000)
    install: float = Field(default=0, ge=0, le=10_000_000)  # 대당 시공비
    prices: dict[str, float] = Field(default_factory=dict)
    mine: list[MyFan] = Field(default_factory=list, max_length=20)

    @field_validator("prices")
    @classmethod
    def _p(cls, v):
        if any(not 0 < x < 100_000_000 for x in v.values()):
            raise ValueError("팬 가격을 확인해 주세요")
        return v


class ChooseIn(BaseModel):
    spec: Spec
    quote: Quote


class DesignIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    house_id: int | None = None
    spec: Spec
    control: Control
    quote: Quote | None = None


def _farm(db: Session, user: User, farm_id: int) -> Farm:
    require_manage(db, user, farm_id)
    return db.get(Farm, farm_id)


def _days(db: Session, farm: Farm, today: dt.date) -> list[WeatherDay]:
    p = weather.point_of(farm)
    if not p:
        return []
    return [w for w in weather.series(db, p[0], today - dt.timedelta(days=730), today + dt.timedelta(days=7)) if None not in (w.t_min, w.t_max, w.dew_mean)]


def _row(w: WeatherDay, sun: float = 0) -> dict:
    return {"date": w.date.isoformat(), "t_min": w.t_min, "t_max": w.t_max, "dew": w.dew_mean, "sun": sun, "wind": round((w.wind_max or 14) * 0.5 / 3.6, 1)}  # 하루 최대풍속(km/h)의 절반을 평균으로 본다


def _pick(days: list[WeatherDay], kind: str, today: dt.date) -> list[dict]:
    """지난 2년에서 가장 덥던/춥던/하루 새 가장 크게 바뀐 날을 가운데에 둔 이틀."""
    past = [w for w in days if w.date < today]
    if len(past) < 30:
        return []
    by = {w.date: w for w in past}
    one = dt.timedelta(days=1)
    if kind == "hot":
        c = max(past, key=lambda w: w.t_max)
    elif kind == "cold":
        c = min(past, key=lambda w: w.t_min)
    else:  # 낮 최고에서 다음 날 새벽까지 가장 크게 떨어진 때
        c = max((w for w in past if w.date + one in by), key=lambda w: w.t_max - by[w.date + one].t_min, default=past[-1])
    a = c.date if kind == "swing" else c.date - one
    return [_row(by.get(a + one * i, c), 800 if kind == "hot" else 500) for i in range(2)]


def _live_hours(farm: Farm) -> list[dict]:
    p = weather.point_of(farm)
    if not p or not weather.enabled():
        return []
    hit = _live.get(p[0])
    if not hit or time.time() - hit[0] > LIVE_S:
        try:
            d = weather._get(weather.FORECAST_URL, {"latitude": p[1], "longitude": p[2], "hourly": HOURLY, "forecast_days": 4, "past_days": 1,
                                                    "timezone": "Asia/Seoul"})["hourly"]
            none = [None] * len(d["time"])
            col = [d.get(k) or none for k in HOURLY.split(",")]
            hrs = [{"at": a, "t": t, "rh": r, "sun": s or 0, "wind": (w or 0) / 3.6, "rain": rn or 0, "snow": sn or 0, "cloud": c, "dir": dr} for a, t, r, s, w, rn, sn, c, dr in
                   zip(d["time"], *col, strict=True) if t is not None and r is not None]
            _live[p[0]] = hit = (time.time(), hrs)
        except Exception as e:  # noqa: BLE001 — 못 받으면 모아 둔 하루 값으로 그린다
            log.warning("시간별 예보 받기 실패: %s", e)
            return []
    return hit[1]


def _weather(db: Session, farm: Farm, w: Wx) -> tuple[list[dict], str]:
    """(시간별 날씨, 출처 코드)"""
    today = local_today()
    if w.kind == "manual":
        if w.t_min is None or w.t_max is None or w.rh is None or w.t_max < w.t_min:
            raise HTTPException(422, "최저·최고 기온과 습도를 확인해 주세요")
        dew = _dew(w.t_min, w.rh)
        return ventilation.hourly_curve([{"date": (today + dt.timedelta(days=i)).isoformat(), "t_min": w.t_min, "t_max": w.t_max, "dew": dew, "sun": 600} for i in range(2)]), "manual"
    if w.kind == "live":
        hrs = [h for h in _live_hours(farm) if h["at"][:10] >= today.isoformat()]
        if len(hrs) >= 24:
            return hrs[:73], "hourly"
        rows = [_row(x, 500) for x in _days(db, farm, today) if x.date >= today][:3]
    else:
        rows = _pick(_days(db, farm, today), w.kind, today)
    if not rows:
        raise HTTPException(409, "이 농장의 날씨 자료가 아직 없습니다. 농장 위치를 정하거나 날씨를 직접 넣어 주세요")
    return ventilation.hourly_curve(rows), "daily"


def _dew(t: float, rh: float) -> float:
    import math

    g = math.log(rh / 100) + 17.625 * t / (243.04 + t)
    return 243.04 * g / (17.625 - g)


def known_of(h, recs: list[DailyRecord]) -> dict:
    """기록과 계사 정보에서 아는 값: 수수, 체중, 산란량, 사육 방식, 단수."""
    last = next((r for r in reversed(recs) if r.bird_count), None)
    body = next((r.body_weight for r in reversed(recs) if r.body_weight), None)
    eggs = [(sum(getattr(r, f"egg_{g}") or 0 for g in _grades()) / r.bird_count, r.egg_weight) for r in recs[-7:] if r.bird_count and r.egg_weight]
    known = {"birds": last.bird_count if last else None, "weight_kg": round(body if body < 10 else body / 1000, 2) if body else None,
             "egg_kg": round(sum(a * b for a, b in eggs) / len(eggs) / 1000, 3) if eggs else (0 if h.kind == "rearing" else None),
             "housing": None if not h.housing else "cage" if h.housing in ("cage", "aviary") else "floor", "tiers": h.tiers}
    ok = {"birds": (1, 500000), "weight_kg": (0.03, 4), "egg_kg": (0, 0.08), "tiers": (1, 14)}  # 단위를 잘못 적은 기록은 쓰지 않는다
    return {k: v for k, v in known.items() if v is not None and (k not in ok or ok[k][0] <= v <= ok[k][1])}


@router.get("")
def options(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    today = local_today()
    houses = [{"id": it["house"].id, "name": it["house"].name, "known": known_of(it["house"], it["recs"]), "area_m2": it["house"].area_m2} for it in stats.current_houses(db, farm, today)]
    days = _days(db, farm, today)
    wx = {}
    for k in ("hot", "cold", "swing"):
        p = _pick(days, k, today)
        if p:
            d = p[0] if k == "swing" else p[1]
            wx[k] = {"date": d["date"], "t_min": p[1]["t_min"] if k == "swing" else d["t_min"], "t_max": d["t_max"]}
    ex = {**EXAMPLE, "fans": min(80, ventilation.size_fans(EXAMPLE))}
    return {"farm": {"id": farm.id, "name": farm.name}, "fans": ventilation.FANS, "example": ex, "houses": houses, "weather": wx, "has_live": bool(weather.point_of(farm)),
            "comfort": ventilation.COMFORT, "hot": ventilation.HOT, "assume": ventilation.ASSUME, "zones": ventilation.NX * ventilation.NJ, "quote": Quote().model_dump(), "ref_price": fan_choice.REF_PRICE, "designs": _designs(db, farm_id)}


def _grades() -> list[str]:
    from ..settings import EGG_GRADES

    return list(EGG_GRADES)


def _spec(s: Spec) -> dict:
    d = s.model_dump()
    if d["fan_id"] != "custom" and d["fan_id"] not in {f["id"] for f in ventilation.FANS}:
        raise HTTPException(422, "모르는 팬입니다")
    return d


@router.post("/simulate")
def simulate(farm_id: int, body: SimIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    spec = _spec(body.spec)
    wx, source = _weather(db, farm, body.weather)
    mine, auto = (ventilation.building(spec, wx, c) for c in (body.control.model_dump(), None))
    return {"floors": [{"mine": a, "auto": b, "empty": a["empty"]} for a, b in zip(mine, auto, strict=True)], "shared": ventilation.shared(spec), "weather_source": source}


@router.post("/choose-fan")
def choose_fan(farm_id: int, body: ChooseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """팬 모델·대수 추천 (가격과 전기료까지)."""
    farm = _farm(db, user, farm_id)
    today = local_today()
    days = _days(db, farm, today)
    hot = _pick(days, "hot", today)
    if not hot:
        raise HTTPException(409, "이 농장의 날씨 자료가 아직 없습니다. 농장 위치를 먼저 정해 주세요")
    year = [_row(w) for w in days if today - dt.timedelta(days=365) <= w.date < today]
    if len(year) < 300:
        raise HTTPException(409, "지난 1년 날씨가 모자라 전기료를 셈할 수 없습니다. 날씨가 다 모인 뒤 다시 해 주세요")
    q = body.quote.model_dump()
    fans = [{**f, "price": q["prices"].get(f["id"])} for f in [*ventilation.FANS, *q["mine"]]]
    return fan_choice.recommend(_spec(body.spec), fans, hot[1], year, q)


@router.post("/calibrate")
def calibrate(farm_id: int, body: CalIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """계사에서 잰 온도에 계산을 맞춘다."""
    _farm(db, user, farm_id)
    return ventilation.calibrate(_spec(body.spec), [o.model_dump() for o in body.obs])


@router.post("/check")
def check(farm_id: int, body: CheckIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """새 계사 점검: 이 지역 지난 2년에서 가장 덥던 날·춥던 날을 버티는지."""
    farm = _farm(db, user, farm_id)
    today = local_today()
    days = _days(db, farm, today)
    hot, cold = _pick(days, "hot", today), _pick(days, "cold", today)
    if not hot:
        raise HTTPException(409, "이 농장의 날씨 자료가 아직 없습니다. 농장 위치를 먼저 정해 주세요")
    year = [_row(w) for w in days if today - dt.timedelta(days=365) <= w.date < today]
    out = ventilation.check_design(_spec(body.spec), ventilation.hourly_curve(hot), ventilation.hourly_curve(cold), year, body.sweep)
    return {**out, "hot_day": hot[1], "cold_day": cold[1]}


def one_storey(spec: dict) -> dict:
    """건물은 모두 단층이다. 예전에 여러 층으로 저장한 것은 전체 수수를 한 층에 담는다."""
    n = spec.get("floors") or 1
    if n == 1:
        return {**spec, "floor_birds": None}
    birds = sum(spec["floor_birds"]) if spec.get("floor_birds") else spec["birds"] * n
    return {**spec, "floors": 1, "floor_birds": None, "birds": max(100, min(500_000, birds))}


def _designs(db: Session, farm_id: int) -> list[dict]:
    return [{"id": d.id, "name": d.name, "house_id": d.house_id, "spec": one_storey({"manure": "semiweekly", "floors": 1, "shaft_area": 2, "floor_birds": None, "floor_kind": "sealed", "deck_open": 40, "void_width": 3, "cage_form": "h", "rows": 0, "nests": "one", "perch": True, **d.spec}), "control": d.control, "quote": d.quote or None}
            for d in db.query(VentDesign).filter(VentDesign.farm_id == farm_id).order_by(VentDesign.id)]


@router.post("/designs")
def save(farm_id: int, body: DesignIn, design_id: int | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    farm = _farm(db, user, farm_id)
    if body.house_id and body.house_id not in {h.id for h in farm.houses}:
        raise HTTPException(422, "이 농장의 계사가 아닙니다")
    if design_id:
        d = db.query(VentDesign).filter(VentDesign.id == design_id, VentDesign.farm_id == farm_id).one_or_none()
        if not d:
            raise HTTPException(404, "설계가 없습니다")
    else:
        if db.query(VentDesign).filter(VentDesign.farm_id == farm_id).count() >= 40:
            raise HTTPException(422, "한 농장에 설계를 40개까지 저장합니다")
        d = VentDesign(farm_id=farm_id, created_by=user.id)
        db.add(d)
    d.name, d.house_id, d.spec, d.control = body.name.strip(), body.house_id, _spec(body.spec), body.control.model_dump()
    if body.quote:
        d.quote = body.quote.model_dump()
    db.commit()
    return {"id": d.id, "designs": _designs(db, farm_id)}


@router.delete("/designs/{design_id}")
def remove(farm_id: int, design_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _farm(db, user, farm_id)
    n = db.query(VentDesign).filter(VentDesign.id == design_id, VentDesign.farm_id == farm_id).delete()
    db.commit()
    if not n:
        raise HTTPException(404, "설계가 없습니다")
    return {"designs": _designs(db, farm_id)}
