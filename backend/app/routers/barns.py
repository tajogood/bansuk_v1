"""3D 계사 대시보드: 계사마다 크기·환기·안쪽 배치·센서를 저장하고, 지금 날씨로 환기 계산을 돌려 경고를 낸다."""
from __future__ import annotations

import copy
import datetime as dt
import json
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import BarnLayout, DailyRecord, Farm, House, SensorReading, User, VentDesign
from ..security import BANSUK_ROLES, current_user, require_farm, require_house_write, require_manage, worker_houses
from ..services import daily as daily_svc
from ..services import assimilate, stats, ventilation, weather, weather_engine
from ..services.flocks import age_label
from ..services.vaccines import local_now, local_today
from .ventilation import EXAMPLE, Control, Spec, _days, _live_hours, _row, _spec, known_of, one_storey

router = APIRouter(prefix="/api/farms/{farm_id}/barns", tags=["barns"])
_runs: dict[str, tuple[float, dict]] = {}  # 같은 계사를 여럿이 볼 때 다시 풀지 않게
_fits: dict[str, dict | None] = {}  # 잰 값에 맞춘 조건
RUN_S = 600
AHEAD_H = 48  # 경고를 찾는 앞 시간
FRESH_H = 24  # 이보다 오래된 센서 값은 지금 값으로 보지 않는다

KINDS = Literal["cage", "nest", "perch", "wall", "box", "feed", "water", "egg", "light", "heater", "stir", "fan", "sensor", "panel", "door", "camera", "silo"]


class Item(BaseModel):
    """안에 놓은 것 하나. x, z 는 가운데 자리(앞 끝·왼벽에서 m), y 는 바닥에서 아래쪽까지, q 는 층(0부터)."""
    id: str = Field(min_length=1, max_length=24, pattern=r"^[A-Za-z0-9_-]+$")
    kind: KINDS
    name: str = Field(default="", max_length=40)
    x: float = Field(ge=-40, le=340)
    z: float = Field(ge=-40, le=100)
    y: float = Field(default=0, ge=0, le=20)
    len: float = Field(default=1, ge=0.05, le=300)
    wid: float = Field(default=1, ge=0.02, le=60)
    hei: float = Field(default=1, ge=0.02, le=20)
    q: int = Field(default=0, ge=0, le=2)
    auto: bool = False  # 구조를 고를 때 자동으로 놓은 것


class Options(BaseModel):
    # 일일기록·엑셀의 온도가 뜻하는 것. mean: 센서 여러 개의 평균, set: 설정값, sensor: 센서 하나, unknown: 모름
    means: Literal["mean", "set", "sensor", "unknown"] = "unknown"
    sensor: str | None = Field(default=None, max_length=24)


class LayoutIn(BaseModel):
    spec: Spec
    control: Control | None = None
    items: list[Item] = Field(default_factory=list, max_length=300)
    options: Options = Options()

    @field_validator("items")
    @classmethod
    def _ids(cls, v):
        if len({i.id for i in v}) != len(v):
            raise ValueError("같은 이름표를 쓰는 물건이 있습니다")
        return v


class LiveIn(BaseModel):
    """저장하지 않은 계사를 미리 계산해 볼 때만 layout 을 보낸다."""
    layout: LayoutIn | None = None


class ReadingIn(BaseModel):
    sensor: str = Field(min_length=1, max_length=24)
    temp: float | None = Field(default=None, ge=-30, le=60)
    rh: float | None = Field(default=None, ge=0, le=100)
    co2: float | None = Field(default=None, ge=0, le=50000)
    nh3: float | None = Field(default=None, ge=0, le=1000)


class ReadingsIn(BaseModel):
    at: dt.datetime | None = None
    rows: list[ReadingIn] = Field(min_length=1, max_length=100)
    fill_daily: bool = False  # 그날 일일기록의 온도·습도 칸이 비어 있으면 채운다


def _house(db: Session, farm_id: int, house_id: int) -> House:
    h = db.get(House, house_id)
    if not h or h.farm_id != farm_id:
        raise HTTPException(404, "계사를 찾을 수 없습니다")
    return h


def _layout(b: BarnLayout | None) -> dict | None:
    return b and {"spec": one_storey(Spec(**b.spec).model_dump()), "control": b.control, "items": [{**i, "q": 0} for i in b.items or []], "options": Options(**(b.options or {})).model_dump(), "updated_at": b.updated_at.isoformat() if b.updated_at else None}


def _start(h: House, known: dict) -> dict:
    """처음 만들 때 채워 둘 값: 예시 계사에 이 계사가 아는 값(면적·수수·방식)을 얹는다."""
    sp = {**EXAMPLE, **{k: v for k, v in known.items() if k in EXAMPLE}}
    if h.capacity and "birds" not in known:
        sp["birds"] = h.capacity
    sp["birds"] = max(100, min(500000, sp["birds"]))
    if h.area_m2:
        sp["length"] = max(10, min(300, round(h.area_m2 / sp["width"])))
    if sp["housing"] == "floor":
        sp.update(height=3.5, tiers=1)
    elif not known.get("tiers"):
        sp["tiers"] = 4
        sp["height"] = 3.5
    sp["fans"] = min(80, max(1, ventilation.size_fans(sp)))
    return Spec(**sp).model_dump()


def _record(r: DailyRecord | None) -> dict | None:
    return r and {"date": r.date.isoformat(), "temp_min": r.temp_min, "temp_max": r.temp_max, "humidity": r.humidity, "birds": r.bird_count, "mortality": r.mortality}


def _looks_set(recs: list[DailyRecord]) -> bool:
    """온도가 날마다 똑같으면 잰 값이 아니라 설정값일 수 있다 (최근 2주에 5번 넘게 적었고 모두 같을 때)."""
    v = {(r.temp_min, r.temp_max) for r in recs[-14:] if r.temp_min is not None or r.temp_max is not None}
    n = sum(1 for r in recs[-14:] if r.temp_min is not None or r.temp_max is not None)
    return n >= 5 and len(v) == 1


def _latest(db: Session, farm_id: int, house_id: int | None = None) -> dict[int, dict[str, dict]]:
    """센서마다 마지막으로 잰 값."""
    q = db.query(SensorReading).filter(SensorReading.farm_id == farm_id, SensorReading.at >= local_now() - dt.timedelta(days=30))
    if house_id:
        q = q.filter(SensorReading.house_id == house_id)
    out: dict[int, dict[str, dict]] = {}
    for r in q.order_by(SensorReading.at):
        out.setdefault(r.house_id, {})[r.sensor] = _reading(r)
    return out


def _reading(r: SensorReading) -> dict:
    return {"sensor": r.sensor, "at": r.at.isoformat(timespec="minutes"), "temp": r.temp, "rh": r.rh, "co2": r.co2, "nh3": r.nh3, "source": r.source}


def _can(db: Session, user: User) -> tuple[bool, set[int] | None]:
    """(배치를 고칠 수 있는지, 값을 넣을 수 있는 계사들. None 이면 모두)"""
    edit = user.role in BANSUK_ROLES or user.role in ("farm_owner", "farm_manager")
    return edit, set() if user.role == "farm_viewer" else worker_houses(db, user)


@router.get("")
def barns(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    farm = db.get(Farm, farm_id)
    today = local_today()
    live = {it["house"].id: it for it in stats.current_houses(db, farm, today)}
    saved = {b.house_id: b for b in db.query(BarnLayout).filter(BarnLayout.farm_id == farm_id)}
    designs: dict[int, list] = {}
    for d in db.query(VentDesign).filter(VentDesign.farm_id == farm_id, VentDesign.house_id.isnot(None)).order_by(VentDesign.id):
        designs.setdefault(d.house_id, []).append({"id": d.id, "name": d.name, "spec": one_storey(Spec(**d.spec).model_dump()), "control": d.control})
    read = _latest(db, farm_id)
    edit, mine = _can(db, user)
    houses = []
    for h in sorted((h for h in farm.houses if h.active), key=lambda h: (h.sort_order or 0, h.id)):
        it = live.get(h.id)
        recs = it["recs"] if it else []
        known = known_of(h, recs)
        temps = [r for r in recs if r.temp_min is not None or r.temp_max is not None or r.humidity is not None]
        houses.append({"id": h.id, "name": h.name, "kind": h.kind, "flock": {**age_label(it["flock"], today), "breed": it["flock"].breed, "code": it["loc"].code} if it else None,
                       "layout": _layout(saved.get(h.id)), "start": _start(h, known), "designs": designs.get(h.id, []), "known": known, "looks_set": _looks_set(recs),
                       "record": _record(temps[-1] if temps else recs[-1] if recs else None), "readings": read.get(h.id, {}), "can_input": mine is None or h.id in mine})
    return {"farm": {"id": farm.id, "name": farm.name}, "fans": ventilation.FANS, "comfort": ventilation.COMFORT, "hot": ventilation.HOT, "can_edit": edit, "has_weather": bool(weather.point_of(farm)), "houses": houses}


@router.put("/{house_id}")
def save(farm_id: int, house_id: int, body: LayoutIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    h = _house(db, farm_id, house_id)
    b = db.query(BarnLayout).filter(BarnLayout.house_id == house_id).one_or_none()
    if not b:
        b = BarnLayout(farm_id=farm_id, house_id=house_id)
        db.add(b)
    b.spec, b.control, b.items = one_storey(_spec(body.spec)), body.control.model_dump() if body.control else None, [i.model_dump() for i in body.items]
    b.options, b.updated_by = body.options.model_dump(), user.id
    audit(db, user.id, "barn_layout_saved", target_farm_id=farm_id, detail={"house": h.name, "items": len(b.items)})
    db.commit()
    return _layout(b)


@router.delete("/{house_id}")
def remove(farm_id: int, house_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """3D 배치만 지운다. 계사와 생산 기록, 센서 값은 그대로 둔다."""
    require_manage(db, user, farm_id)
    h = _house(db, farm_id, house_id)
    if db.query(BarnLayout).filter(BarnLayout.house_id == house_id).delete():
        audit(db, user.id, "barn_layout_removed", target_farm_id=farm_id, detail={"house": h.name})
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- 센서 값

@router.get("/{house_id}/readings")
def readings(farm_id: int, house_id: int, days: int = Query(default=7, ge=1, le=90), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    _house(db, farm_id, house_id)
    q = db.query(SensorReading).filter(SensorReading.house_id == house_id, SensorReading.at >= local_now() - dt.timedelta(days=days)).order_by(SensorReading.at)
    return {"rows": [_reading(r) for r in q.limit(20000)]}


@router.post("/{house_id}/readings")
def add_readings(farm_id: int, house_id: int, body: ReadingsIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_house_write(db, user, farm_id, house_id)
    if user.role == "farm_viewer":
        raise HTTPException(403, "보기만 할 수 있는 계정입니다")
    _house(db, farm_id, house_id)
    b = db.query(BarnLayout).filter(BarnLayout.house_id == house_id).one_or_none()
    known = {i["id"] for i in (b.items if b else []) if i["kind"] == "sensor"}
    now = local_now()
    at = (body.at.replace(tzinfo=None) if body.at else now).replace(second=0, microsecond=0)
    if at > now + dt.timedelta(minutes=10):
        raise HTTPException(422, "앞으로 올 시각의 값은 넣을 수 없습니다")
    done = 0
    for r in body.rows:
        if r.sensor not in known:
            raise HTTPException(422, "계사에 없는 센서입니다")
        v = {k: getattr(r, k) for k in ("temp", "rh", "co2", "nh3")}
        if all(x is None for x in v.values()):
            continue
        row = db.query(SensorReading).filter(SensorReading.house_id == house_id, SensorReading.sensor == r.sensor, SensorReading.at == at).one_or_none()
        if not row:
            row = SensorReading(farm_id=farm_id, house_id=house_id, sensor=r.sensor, at=at, source="manual")
            db.add(row)
        for k, x in v.items():
            if x is not None:
                setattr(row, k, x)
        row.entered_by = user.id
        done += 1
    if not done:
        raise HTTPException(422, "값을 하나 이상 넣어 주세요")
    db.flush()
    filled = _fill_daily(db, user, house_id, at.date()) if body.fill_daily else []
    db.commit()
    return {"saved": done, "filled": filled, "readings": _latest(db, farm_id, house_id).get(house_id, {})}


def _fill_daily(db: Session, user: User, house_id: int, day: dt.date) -> list[str]:
    """그날 일일기록이 있고 온도·습도 칸이 비어 있을 때만 센서 평균으로 채운다. 농장이 적은 값은 건드리지 않는다."""
    rec = daily_svc.get_record(db, house_id, day)
    if not rec:
        return []
    rows = db.query(SensorReading).filter(SensorReading.house_id == house_id, SensorReading.at >= dt.datetime.combine(day, dt.time()), SensorReading.at < dt.datetime.combine(day + dt.timedelta(days=1), dt.time())).all()
    by: dict[dt.datetime, list[float]] = {}
    for r in rows:
        if r.temp is not None:
            by.setdefault(r.at, []).append(r.temp)
    means = [sum(v) / len(v) for v in by.values()]  # 한 때마다 센서들의 평균
    hum = [r.rh for r in rows if r.rh is not None]
    out = []
    if means and rec.temp_min is None and rec.temp_max is None:
        rec.temp_min, rec.temp_max = round(min(means), 1), round(max(means), 1)
        out.append("temp")
    if hum and rec.humidity is None:
        rec.humidity = round(sum(hum) / len(hum), 1)
        out.append("humidity")
    if out:
        audit(db, user.id, "daily_filled_by_sensor", target_farm_id=rec.farm_id, detail={"house": house_id, "date": day.isoformat(), "fields": out})
    return out


# ---------------------------------------------------------------- 지금 날씨로 계산

def _wx(db: Session, farm: Farm) -> tuple[list[dict], str]:
    """어제 0시부터 앞 3일의 시간별 날씨."""
    today = local_today()
    first = today - dt.timedelta(days=1)
    hrs = [h for h in _live_hours(farm) if h["at"][:10] >= first.isoformat()]
    if len(hrs) >= 48:
        return hrs[:97], "hourly"
    rows = [_row(x, 500) for x in _days(db, farm, today) if x.date >= first][:4]
    if len(rows) < 2:
        raise HTTPException(409, "이 농장의 날씨 자료가 아직 없습니다. 농장 위치를 먼저 정해 주세요")
    return ventilation.hourly_curve(rows), "daily"


def _fresh(spec: dict, known: dict) -> dict:
    """수수·체중·산란량은 저장할 때가 아니라 마지막 기록의 값을 쓴다."""
    sp = {**spec, **{k: known[k] for k in ("weight_kg", "egg_kg") if k in known}}
    if known.get("birds"):
        n = sp["floors"]
        have = sp.get("floor_birds")
        if n > 1 and have and sum(have) > 0:
            k = known["birds"] / sum(have)
            sp["floor_birds"] = [round(x * k) for x in have]
            sp["birds"] = max(100, max(sp["floor_birds"]))
        else:
            sp["birds"] = max(100, round(known["birds"] / n))
    return sp


def cell_at(st: dict, sp: dict, x: float, y: float, z: float) -> int:
    """72칸 가운데 그 자리의 칸 (barn.ts 의 어림과 같은 차례)."""
    H = sp["height"] * (sp["floors"] if ventilation.shared(sp) else 1)
    f = lambda v, n: min(n - 1, max(0, int(v * n)))  # noqa: E731
    return f(x / sp["length"], 12) * 6 + f(y / H, 3) * 2 + (1 if min(z, sp["width"] - z) > sp["width"] / 4 else 0)


def _step_of(steps: list[dict], at: str) -> int:
    """그 시각에 가장 가까운 걸음 (15분 간격)."""
    t = dt.datetime.fromisoformat(at)
    a = dt.datetime.fromisoformat(steps[0]["at"])
    b = dt.datetime.fromisoformat(steps[1]["at"])
    return max(0, min(len(steps) - 1, round((t - a) / (b - a))))


def _alerts(sp: dict, h: House, layout: dict, floors: list[dict], shared: bool, now: int, record: dict | None, read: dict[str, dict], fit: dict | None = None) -> list[dict]:
    """경고. 문장은 화면에서 code 와 값으로 만든다. 기준은 닭의 쾌적 범위(농촌진흥청)와 농장이 정한 상한."""
    out: list[dict] = []
    add = lambda level, code, **v: out.append({"level": level, "code": code, **v})  # noqa: E731
    lo, _hi = ventilation.COMFORT
    laying = h.kind != "rearing"  # 육추·육성은 알맞은 온도가 일령마다 달라 쾌적 범위로 보지 않는다
    for f, fl in enumerate(floors):
        if fl["empty"]:
            continue
        st = fl["run"]["steps"]
        ahead = st[now:now + AHEAD_H * 4 + 1]
        tag = {"floor": f} if len(floors) > 1 else {}

        def first(cond, key, pick, level, code, **v):
            hit = [s for s in ahead if cond(s)]  # noqa: B023
            if len(hit) >= 2:  # 15분 한 번만 넘은 것은 알리지 않는다
                w = pick(hit, key=lambda s: s[key])
                add(level(w[key]) if callable(level) else level, code, at=hit[0]["at"], peak_at=w["at"], value=w[key], hours=round(len(hit) / 4, 1), now=bool(cond(ahead[0])), **tag, **v)  # noqa: B023

        if laying:
            first(lambda s: s["mean"] < lo, "mean", min, lambda v: "danger" if v < lo - 6 else "warn", "cold", limit=lo)
            first(lambda s: s["mean"] >= ventilation.HOT, "mean", max, "danger", "hot", limit=ventilation.HOT)
        if shared and f:
            continue  # 한 공간이면 아래 값은 건물에 하나
        first(lambda s: s["co2"] > sp["co2_max"], "co2", max, "warn", "co2", limit=sp["co2_max"])
        first(lambda s: s["rh"] > sp["rh_max"], "rh", max, "warn", "rh", limit=sp["rh_max"])
        first(lambda s: not s["end"] and s["fans"] > 0 and s["arc"] > 75 and s["out"] < sp["target"] - 5, "arc", max, "warn", "drop")

    # 센서: 최근에 잰 값이 쾌적 범위를 벗어났는지, 계산과 크게 다른지
    names = {i["id"]: i for i in layout["items"] if i["kind"] == "sensor"}
    stamp = local_now()
    for sid, i in names.items():
        r = read.get(sid)
        if not r or stamp - dt.datetime.fromisoformat(r["at"]) > dt.timedelta(hours=FRESH_H):
            continue
        if r["temp"] is not None:
            fl = floors[0 if shared else min(i["q"], len(floors) - 1)]
            steps = fl["run"]["steps"]
            if laying and (r["temp"] < lo or r["temp"] >= ventilation.HOT):
                add("danger" if r["temp"] >= ventilation.HOT or r["temp"] < lo - 6 else "warn", "sensor_cold" if r["temp"] < lo else "sensor_hot", sensor=sid, value=r["temp"], at=r["at"], limit=lo if r["temp"] < lo else ventilation.HOT)
            if r["at"] >= steps[0]["at"]:
                s = steps[_step_of(steps, r["at"])]
                y = i["y"] + (i["q"] * sp["height"] if shared else 0)
                calc = s["cells"][cell_at(s, sp, i["x"], y, i["z"])]
                # 잰 값은 모두 계산에 반영한다. 다른 센서들과 크게 다른 자리는 한번 살펴보라고 알린다
                if fit and sid in fit["apart"]:
                    add("info", "sensor_gap", sensor=sid, value=r["temp"], calc=round(calc, 1), at=r["at"])
        if r["co2"] is not None and r["co2"] > sp["co2_max"]:
            add("warn", "sensor_co2", sensor=sid, value=r["co2"], at=r["at"], limit=sp["co2_max"])
    return sorted(out, key=lambda a: ({"danger": 0, "warn": 1, "info": 2}[a["level"]], a.get("at") or ""))


@router.post("/{house_id}/live")
def live(farm_id: int, house_id: int, body: LiveIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    farm, h = db.get(Farm, farm_id), _house(db, farm_id, house_id)
    b = db.query(BarnLayout).filter(BarnLayout.house_id == house_id).one_or_none()
    layout = {**body.layout.model_dump(), "spec": one_storey(_spec(body.layout.spec))} if body.layout else _layout(b)
    if not layout:
        raise HTTPException(409, "아직 만들지 않은 계사입니다")
    it = next((x for x in stats.current_houses(db, farm, local_today()) if x["house"].id == h.id), None)
    recs = it["recs"] if it else []
    temps = [r for r in recs if r.temp_min is not None or r.temp_max is not None or r.humidity is not None]
    record, opt = _record(temps[-1] if temps else None), layout["options"]
    sp = _fresh(layout["spec"], known_of(h, recs))
    aim = None
    if opt["means"] == "set" and record:  # 적은 온도가 설정값이면 조절기의 목표로 쓴다
        v = [x for x in (record["temp_min"], record["temp_max"]) if x is not None]
        if v:
            aim = sp["target"] = max(10.0, min(34.0, sum(v) / len(v)))
    wx, source = _wx(db, farm)
    where = {i["id"]: {k: i[k] for k in "xyz"} for i in layout["items"] if i["kind"] == "sensor"}
    used = [_reading(r) for r in db.query(SensorReading).filter(SensorReading.house_id == house_id, SensorReading.at >= dt.datetime.fromisoformat(wx[0]["at"]), SensorReading.at <= local_now()).order_by(SensorReading.at).limit(20000)]
    used = [r for r in used if r["sensor"] in where]
    daily = None  # 어제 적은 온도도 잰 값이면 쓴다. 센서로 잰 날은 센서가 먼저
    if record and not used and opt["means"] in ("mean", "sensor") and record["date"] == wx[0]["at"][:10] and (opt["means"] == "mean" or opt["sensor"] in where):
        daily = {"lo": record["temp_min"], "hi": record["temp_max"], "date": record["date"], "at": opt["sensor"] if opt["means"] == "sensor" else None}
        daily = daily if daily["lo"] is not None or daily["hi"] is not None else None
    key = json.dumps([house_id, where, [(r["sensor"], r["at"], r["temp"], r["rh"], r["co2"]) for r in used], daily, sp, layout["control"], wx[0]["at"], len(wx), wx[24]["t"], source], sort_keys=True)
    hit = _runs.get(key)
    if not hit or time.time() - hit[0] > RUN_S:
        if len(_runs) > 40:
            _runs.clear()
        fit = None
        if it and (used or daily):  # 잰 값이 있으면 그 값에 맞는 조건을 찾아 다시 푼다
            # 조건 찾기는 몇 초 걸리므로 잰 값이나 계사가 바뀔 때만 다시 한다
            same = json.dumps([house_id, where, [(r["sensor"], r["at"], r["temp"], r["rh"], r["co2"]) for r in used], daily, sp, layout["control"], wx[0]["at"], len(wx)], sort_keys=True)
            if same not in _fits:
                if len(_fits) > 40:
                    _fits.clear()
                _fits[same] = assimilate.fit(sp, wx, layout["control"], where, used, daily)
            fit = copy.deepcopy(_fits[same])
        got = ventilation.building(fit["spec"] if fit else sp, wx, layout["control"])
        if fit:
            assimilate.correct(sp, got[0]["steps"], fit)
            got[0]["summary"].update(ventilation.summary(got[0]["steps"]))
            fit = {**assimilate.public(fit, got[0]["steps"]), "daily": daily}
        _runs[key] = hit = (time.time(), {"fit": fit, "floors": [{"run": {"steps": x["steps"], "summary": x["summary"]}, "empty": bool(x["empty"])} for x in got]})
    floors, shared = hit[1]["floors"], ventilation.shared(sp)
    steps = floors[0]["run"]["steps"]
    now = _step_of(steps, local_now().isoformat(timespec="minutes"))
    read = _latest(db, farm_id, house_id).get(house_id, {})
    alerts = _alerts(sp, h, layout, floors, shared, now, record, read, hit[1]["fit"]) if it else []
    compare = None
    if record and it and opt["means"] != "set" and record["date"] >= steps[0]["at"][:10] and (record["temp_min"] is not None or record["temp_max"] is not None):
        day = [s for s in steps[:now + 1] if s["at"][:10] == record["date"]]
        if day:
            pick = lambda s: s["mean"]  # noqa: E731
            one = next((i for i in layout["items"] if i["id"] == opt["sensor"] and i["kind"] == "sensor"), None) if opt["means"] == "sensor" else None
            if one:
                day = [s for s in floors[0 if shared else min(one["q"], len(floors) - 1)]["run"]["steps"][:now + 1] if s["at"][:10] == record["date"]]
                pick = lambda s: s["cells"][cell_at(s, sp, one["x"], one["y"] + (one["q"] * sp["height"] if shared else 0), one["z"])]  # noqa: E731
            v = [pick(s) for s in day]
            compare = {"min": round(min(v), 1), "max": round(max(v), 1), "hours": round(len(day) / 4)}
    wx_warn = [{"title": w["rule"]["title"], "level": w["level"], "phase": w["phase"], "start": w["start"], "end": w["end"], "guidance": (w["rule"].get("guidance") or [])[:2]} for w in _outlook(db, farm) if w["phase"] != "after"]
    return {"spec": sp, "floors": floors, "shared": shared, "now": now, "has_flock": bool(it), "weather": wx, "weather_source": source, "alerts": alerts, "weather_warnings": wx_warn, "record": record, "compare": compare, "aim": aim, "readings": read, "fit": hit[1]["fit"]}


def _outlook(db: Session, farm: Farm) -> list[dict]:
    try:
        return weather_engine.outlook(db, farm)["warnings"]
    except Exception:  # noqa: BLE001 — 날씨 주의 때문에 화면이 깨지면 안 된다
        return []
