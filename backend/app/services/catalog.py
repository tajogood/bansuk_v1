"""대시보드 항목 목록: 생산일보에서 나오는 항목과 그 농장에 실제로 있는지.

농장마다 일보가 달라 항목도 다르다 (예: 어떤 농장은 왕·특·대·중·소란, 체중·균일도, 외기온도, 사료 회사·종류를 적고
다른 농장은 합격란·경란·방란, 수탉 수를 적는다). 대시보드의 '항목 추가'에는 그 농장 기록에 실제로 값이 있는
항목만 보여 준다 — 없는 항목으로 빈 카드가 생기지 않도록.

- core: 기본 대시보드에 처음부터 놓는 공통 항목. 그 농장에 값이 있을 때만 놓는다.
- 그 밖의 항목은 '이 농장 일보 항목'으로 골라 넣는다.

농장 합계는 항목마다 맞는 방식으로 낸다: 수량은 합, 비율은 합계끼리 나눈 값(산란율 = 전체 산란수 ÷ 산란 계사 수수),
난중은 산란수로 가중한 평균, 온도·체중은 평균. 글자 항목(사료 회사·종류)은 동별 값만 있다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from typing import Callable

from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm
from ..settings import EGG_GRADES
from .metrics import compute, total_eggs

Rec = DailyRecord


def _sum(field: str) -> Callable:
    def f(rs: list[Rec]):
        xs = [getattr(r, field) for r in rs if getattr(r, field) is not None]
        return sum(xs) if xs else None
    return f


def _avg(field: str) -> Callable:
    def f(rs: list[Rec]):
        xs = [getattr(r, field) for r in rs if getattr(r, field) is not None]
        return round(sum(xs) / len(xs), 2) if xs else None
    return f


def _ratio(num: Callable[[Rec], float | None], den: Callable[[Rec], float | None], scale: float, digits: int,
           laying_only: bool = False) -> Callable:
    """합계끼리 나눈다 (두 값이 다 있는 동만)."""
    def f(rs: list[Rec]):
        a = b = 0.0
        for r in rs:
            if laying_only and getattr(r, "_kind", "laying") != "laying":
                continue
            x, y = num(r), den(r)
            if x is not None and y:
                a += x
                b += y
        return round(a / b * scale, digits) if b else None
    return f


def _eggs(r: Rec):
    return total_eggs(r)


def _mass(r: Rec):
    e = total_eggs(r)
    return e * r.egg_weight / 1000 if e and r.egg_weight else None


def _egg_weight_farm(rs: list[Rec]):
    a = b = 0.0
    for r in rs:
        e = total_eggs(r)
        if e and r.egg_weight:
            a += e * r.egg_weight
            b += e
    return round(a / b, 2) if b else None


def _m(key: str) -> Callable[[Rec], float | None]:
    return lambda r: compute(r).get(key)


# (key, 이름, 단위, 묶음, 종류, 소수 자리, 공통 기본 여부, 동별 값, 농장 합계, 산란 계사만)
METRICS: list[dict] = []


def _add(key, label, unit, group, house, farm, digits=0, core=False, kind="num", laying=False, agg="sum", help=None):
    METRICS.append({"key": key, "label": label, "unit": unit, "group": group, "house": house, "farm": farm,
                    "digits": digits, "core": core, "kind": kind, "laying": laying, "agg": agg, "help": help})


_add("birds", "현재 수수", "수", "기본", lambda r: r.bird_count, _sum("bird_count"), core=True)
_add("mortality", "폐사", "수", "기본", lambda r: r.mortality, _sum("mortality"), core=True)
_add("mort_rate", "폐사율", "%", "기본", lambda r: round(r.mortality / r.bird_count * 100, 3) if r.mortality is not None and r.bird_count else None,
     _ratio(lambda r: r.mortality, lambda r: r.bird_count, 100, 3), digits=3, agg="ratio")
_add("cull", "도태", "수", "기본", lambda r: r.cull, _sum("cull"))
_add("male_count", "수탉 수", "수", "기본", lambda r: r.male_count, _sum("male_count"))
_add("male_mortality", "수탉 폐사", "수", "기본", lambda r: r.male_mortality, _sum("male_mortality"))
_add("shipped", "출하·전출", "수", "기본", lambda r: r.shipped, _sum("shipped"))

_add("lay_rate", "산란율", "%", "산란", _m("lay_rate"),
     _ratio(_eggs, lambda r: r.bird_count, 100, 1, laying_only=True), digits=1, core=True, laying=True, agg="ratio")
_add("total_eggs", "하루 산란수", "개", "산란", _eggs, lambda rs: sum(e for e in (_eggs(r) for r in rs) if e) or None,
     core=True, laying=True)
_add("egg_weight", "평균 난중", "g", "산란", lambda r: r.egg_weight, _egg_weight_farm, digits=1, core=True, laying=True, agg="wavg")
_add("egg_mass", "산란 중량", "kg", "산란", _mass, lambda rs: round(sum(x for x in (_mass(r) for r in rs) if x), 1) or None,
     digits=1, laying=True)

_add("feed_kg", "사료 소비", "kg", "사료·물", lambda r: r.feed_kg, _sum("feed_kg"))
_add("feed_per_bird_g", "수당 사료", "g", "사료·물", _m("feed_per_bird_g"),
     _ratio(lambda r: r.feed_kg, lambda r: r.bird_count, 1000, 1), digits=1, core=True, agg="ratio")
_add("fcr", "사료요구율", "", "사료·물", _m("fcr"), _ratio(lambda r: r.feed_kg, _mass, 1, 2, laying_only=True),
     digits=2, core=True, laying=True, agg="ratio", help="사료 kg ÷ 계란 kg")
_add("water_l", "급수량", "L", "사료·물", lambda r: r.water_l, _sum("water_l"))
_add("water_per_bird_ml", "수당 음수", "mL", "사료·물", _m("water_per_bird_ml"),
     _ratio(lambda r: r.water_l, lambda r: r.bird_count, 1000, 1), digits=0, agg="ratio")
_add("water_feed_ratio", "수사비", "", "사료·물", _m("water_feed_ratio"),
     _ratio(lambda r: r.water_l, lambda r: r.feed_kg, 1, 2), digits=2, core=True, agg="ratio", help="급수량 ÷ 사료량")
_add("feed_in_kg", "사료 입고", "kg", "사료·물", lambda r: r.feed_in_kg, _sum("feed_in_kg"))
_add("feed_brand", "사료 회사", "", "사료·물", lambda r: r.feed_brand, None, kind="text", agg="text")
_add("feed_type", "사료 종류", "", "사료·물", lambda r: r.feed_type, None, kind="text", agg="text")

for code, name in EGG_GRADES.items():
    _add(f"egg_{code}", name, "개", "계란 등급", (lambda c: lambda r: r.egg(c))(code), _sum(f"egg_{code}"), laying=True)
_add("egg_floor", "방란(바닥란)", "개", "계란 등급", lambda r: r.egg_floor, _sum("egg_floor"), laying=True,
     help="위치 분류라 총산란에 더하지 않음")

_add("body_weight", "체중", "g", "체중", lambda r: r.body_weight, _avg("body_weight"), agg="avg")
_add("uniformity", "균일도", "%", "체중", lambda r: r.uniformity, _avg("uniformity"), digits=0, agg="avg")

_add("temp_min", "계사 최저 온도", "℃", "환경", lambda r: r.temp_min, _avg("temp_min"), digits=1, agg="avg")
_add("temp_max", "계사 최고 온도", "℃", "환경", lambda r: r.temp_max, _avg("temp_max"), digits=1, agg="avg")
_add("humidity", "습도", "%", "환경", lambda r: r.humidity, _avg("humidity"), digits=0, agg="avg")
_add("light_hours", "점등 시간", "시간", "환경", lambda r: r.light_hours, _avg("light_hours"), digits=1, agg="avg")
_add("out_temp_min", "외기 최저 온도", "℃", "환경", lambda r: r.out_temp_min, _avg("out_temp_min"), digits=1, agg="avg")
_add("out_temp_max", "외기 최고 온도", "℃", "환경", lambda r: r.out_temp_max, _avg("out_temp_max"), digits=1, agg="avg")

BY_KEY = {m["key"]: m for m in METRICS}
# 숫자 카드에 무엇을 보일지: 최근 값 / 7일 합계 / 7일 평균 (그 밖은 7일 평균)
KPI_MODE = {"birds": "last", "male_count": "last", "mortality": "sum7", "cull": "sum7", "male_mortality": "sum7",
            "shipped": "sum7", "feed_in_kg": "sum7", "feed_brand": "none", "feed_type": "none"}
# 어느 쪽이 좋아지는 것인지 (변화 색에 씀). 없으면 중립
BETTER = {"lay_rate": "up", "total_eggs": "up", "egg_mass": "up", "mortality": "down", "mort_rate": "down", "cull": "down",
          "fcr": "down", "egg_broken": "down", "egg_crack": "down", "egg_dirty": "down", "egg_blood": "down", "uniformity": "up"}
GROUPS = ["기본", "산란", "사료·물", "계란 등급", "체중", "환경"]


def _records(db: Session, farm: Farm, since: dt.date, until: dt.date | None = None) -> list[Rec]:
    q = db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= since)
    if until:
        q = q.filter(DailyRecord.date <= until)
    kinds = {h.id: h.kind for h in farm.houses}
    out = q.order_by(DailyRecord.date).all()
    for r in out:
        r._kind = kinds.get(r.house_id, "laying")
    return out


def last_date(db: Session, farm: Farm) -> dt.date | None:
    r = db.query(DailyRecord.date).filter(DailyRecord.farm_id == farm.id).order_by(DailyRecord.date.desc()).first()
    return r[0] if r else None


def catalog(db: Session, farm: Farm, window: int = 180) -> dict:
    """항목마다 이 농장에 값이 있는지. 최근 window 일에 7일 넘게 값이 있으면 '있음'."""
    end = last_date(db, farm)
    if not end:
        return {"as_of": None, "metrics": [], "groups": GROUPS}
    recs = _records(db, farm, end - dt.timedelta(days=window))
    days: dict[str, set] = defaultdict(set)
    last: dict[str, dt.date] = {}
    for r in recs:
        for m in METRICS:
            try:
                v = m["house"](r)
            except Exception:  # noqa: BLE001 — 계산할 수 없는 값은 없는 것으로
                v = None
            if v not in (None, "", 0) or (v == 0 and m["key"] in ("mortality",)):
                days[m["key"]].add(r.date)
                last[m["key"]] = max(last.get(m["key"], r.date), r.date)
    out = []
    for m in METRICS:
        n = len(days.get(m["key"], ()))
        out.append({"key": m["key"], "label": m["label"], "unit": m["unit"], "group": m["group"], "kind": m["kind"],
                    "digits": m["digits"], "core": m["core"], "agg": m["agg"], "help": m["help"],
                    "kpi": KPI_MODE.get(m["key"], "avg7"), "better": BETTER.get(m["key"]),
                    "available": n >= 7, "days": n,
                    "last": last[m["key"]].isoformat() if m["key"] in last else None})
    return {"as_of": end.isoformat(), "metrics": out, "groups": GROUPS}


def series(db: Session, farm: Farm, keys: list[str], days: int = 90) -> dict:
    """날짜별 농장 합계와 동별 값."""
    keys = [k for k in keys if k in BY_KEY]
    end = last_date(db, farm)
    if not end or not keys:
        return {"dates": [], "houses": [], "data": {}}
    start = end - dt.timedelta(days=days - 1)
    recs = _records(db, farm, start, end)
    dates = [(start + dt.timedelta(days=i)).isoformat() for i in range(days)]
    idx = {d: i for i, d in enumerate(dates)}
    by_day: dict[str, list[Rec]] = defaultdict(list)
    for r in recs:
        by_day[r.date.isoformat()].append(r)
    houses = [h for h in sorted(farm.houses, key=lambda h: (h.sort_order or 0, h.id)) if h.active]
    data = {}
    for k in keys:
        m = BY_KEY[k]
        farm_vals: list = [None] * days
        hv: dict[int, list] = {h.id: [None] * days for h in houses}
        for d, rs in by_day.items():
            i = idx[d]
            use = [r for r in rs if not m["laying"] or r._kind == "laying"]
            for r in use:
                if r.house_id in hv:
                    v = m["house"](r)
                    hv[r.house_id][i] = round(v, 4) if isinstance(v, float) else v
            if m["farm"] and use:
                v = m["farm"](use)
                farm_vals[i] = round(v, 4) if isinstance(v, float) else v
        data[k] = {"farm": farm_vals, "houses": {str(h): v for h, v in hv.items() if any(x is not None for x in v)}}
    return {"as_of": end.isoformat(), "dates": dates,
            "houses": [{"id": h.id, "name": h.name, "kind": h.kind} for h in houses], "data": data}
