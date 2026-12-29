"""사장용 경영 대시보드: 월별 생산·매출·비용·마진, 거래처, 가동률, 계군 수익성."""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import BirdShipment, DailyRecord, EggShipment, Farm, House
from .farmops import GRADES, briefing, day_money, economics, price_gaps


def _month(d: dt.date) -> str:
    return f"{d.year}-{d.month:02d}"


def _shift_month(d: dt.date, n: int) -> dt.date:
    m = d.month - 1 + n
    return dt.date(d.year + m // 12, m % 12 + 1, 1)


def exec_dashboard(db: Session, farm: Farm) -> dict:
    e = economics(db, farm.id)
    prices = dict(e.egg_prices or {})  # 농장이 넣은 단가만
    last = db.query(func.max(DailyRecord.date)).filter(DailyRecord.farm_id == farm.id).scalar()
    if last is None:
        return {"as_of": None, "months": [], "kpi": None, "buyers": [], "flocks": [], "capacity": None, "grades": {}}
    start = _shift_month(last.replace(day=1), -12)
    recs = db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= start).all()

    m: dict[str, dict] = defaultdict(lambda: {"eggs": 0.0, "bird_days": 0.0, "feed_kg": 0.0, "est_revenue": 0.0,
                                               "feed_cost": 0.0, "other_cost": 0.0, "deaths": 0, "days": set(),
                                               "egg_revenue": 0.0, "trays_sold": 0.0, "bird_revenue": 0.0})
    grade_mix: dict[str, float] = defaultdict(float)
    for r in recs:
        b = m[_month(r.date)]
        money = day_money(r, prices, e.feed_price, e.other_cost)
        eggs = sum(getattr(r, f"egg_{g}", None) or 0 for g in GRADES)
        b["eggs"] += eggs
        b["bird_days"] += (r.bird_count or 0) if eggs else 0
        b["feed_kg"] += r.feed_kg or 0
        b["deaths"] += (r.mortality or 0) + (r.cull or 0)
        b["days"].add(r.date)
        if money:
            b["est_revenue"] += money["revenue"]
            b["feed_cost"] += money["feed_cost"]
            b["other_cost"] += money["other_cost"]
        if r.date > last - dt.timedelta(days=30):
            for g in GRADES:
                grade_mix[g] += getattr(r, f"egg_{g}", None) or 0

    for s in db.query(EggShipment).filter(EggShipment.farm_id == farm.id, EggShipment.date >= start):
        b = m[_month(s.date)]
        b["trays_sold"] += s.trays
        b["egg_revenue"] += s.trays * (s.price or 0)
    for s in db.query(BirdShipment).filter(BirdShipment.farm_id == farm.id, BirdShipment.date >= start):
        m[_month(s.date)]["bird_revenue"] += s.count * (s.price or 0)

    months = []
    for i in range(13):
        key = _month(_shift_month(start, i))
        b = m.get(key)
        if not b:
            months.append({"month": key, "eggs": None})
            continue
        # 마진은 생산액(생산량 × 설정 단가) 기준: 출고 시점과 상관없이 달끼리 비교되게. 실제 출고 매출은 따로.
        revenue = b["est_revenue"]
        cost = b["feed_cost"] + b["other_cost"]
        months.append({
            "month": key, "days": len(b["days"]), "eggs": round(b["eggs"]), "trays": round(b["eggs"] / 30),
            "lay": round(b["eggs"] / b["bird_days"] * 100, 1) if b["bird_days"] else None,
            "feed_kg": round(b["feed_kg"]), "deaths": b["deaths"],
            "trays_sold": round(b["trays_sold"]), "egg_revenue": round(b["egg_revenue"]), "bird_revenue": round(b["bird_revenue"]),
            "est_revenue": round(b["est_revenue"]), "revenue": round(revenue), "sales": round(b["egg_revenue"] + b["bird_revenue"]),
            "feed_cost": round(b["feed_cost"]), "other_cost": round(b["other_cost"]), "margin": round(revenue - cost),
            "feed_cost_per_egg": round(b["feed_cost"] / b["eggs"], 1) if b["eggs"] else None,
        })

    # 이번 달(기준일까지)과 지난달 같은 기간 비교
    def period(a: dt.date, z: dt.date) -> dict:
        rs = [r for r in recs if a <= r.date <= z]
        eggs = sum(sum(getattr(r, f"egg_{g}", None) or 0 for g in GRADES) for r in rs)
        mon = [day_money(r, prices, e.feed_price, e.other_cost) for r in rs]
        mon = [x for x in mon if x]
        rev_est = sum(x["revenue"] for x in mon)
        cost = sum(x["feed_cost"] + x["other_cost"] for x in mon)
        ships = db.query(EggShipment).filter(EggShipment.farm_id == farm.id, EggShipment.date >= a, EggShipment.date <= z).all()
        sold = sum(s.trays * (s.price or 0) for s in ships)
        trays = sum(s.trays for s in ships if s.price)
        rev = rev_est
        return {"eggs": round(eggs), "revenue": round(rev), "sales": round(sold), "cost": round(cost),
                "feed_cost": round(sum(x["feed_cost"] for x in mon)), "margin": round(rev - cost),
                "avg_price": round(sold / trays) if trays else None, "days": len({r.date for r in rs})}

    m0 = last.replace(day=1)
    pm0 = _shift_month(m0, -1)
    pm_end = min(pm0.replace(day=min(last.day, 28)) if last.day > 28 else pm0.replace(day=last.day), m0 - dt.timedelta(days=1))
    kpi = {"this": period(m0, last), "prev": period(pm0, pm_end), "label_this": f"{m0.month}/1 ~ {last.month}/{last.day}",
           "label_prev": f"{pm0.month}/1 ~ {pm_end.month}/{pm_end.day}"}
    y0 = dt.date(last.year - 1, last.month, 1)
    kpi["last_year"] = period(y0, dt.date(last.year - 1, last.month, min(last.day, 28)))

    # 거래처: 최근 90일
    since = last - dt.timedelta(days=90)
    by_buyer: dict[str, dict] = defaultdict(lambda: {"trays": 0.0, "revenue": 0.0, "priced": 0.0})
    for s in db.query(EggShipment).filter(EggShipment.farm_id == farm.id, EggShipment.date > since):
        x = by_buyer[s.buyer]
        x["trays"] += s.trays
        if s.price:
            x["revenue"] += s.trays * s.price
            x["priced"] += s.trays
    total_rev = sum(x["revenue"] for x in by_buyer.values()) or 1
    buyers = sorted(({"buyer": k, "trays": round(v["trays"]), "revenue": round(v["revenue"]),
                      "share": round(v["revenue"] / total_rev * 100, 1), "avg_price": round(v["revenue"] / v["priced"]) if v["priced"] else None}
                     for k, v in by_buyer.items()), key=lambda x: -x["revenue"])

    # 가동률: 지금 수수 / 수용 두수
    houses = db.query(House).filter(House.farm_id == farm.id, House.active.is_(True)).all()
    cap = sum(h.capacity or 0 for h in houses) or (farm.licensed_birds or 0)
    br = briefing(db, farm, last)
    birds = sum(h.get("birds") or 0 for h in br["houses"])
    occupied = sum(1 for h in br["houses"] if not h.get("empty"))
    capacity = {"birds": birds, "capacity": cap or None, "rate": round(birds / cap * 100, 1) if cap else None,
                "houses": len(houses), "occupied": occupied}

    flocks = [{"house": h["house"], "age_weeks": h.get("age_weeks"), "age_days": h.get("age_days"), "flock_code": h.get("flock_code"), "birds": h.get("birds"), "lay": h.get("lay"),
               "std_lay": h.get("std_lay"), "std_lay_low": h.get("std_lay_low"), "money": h.get("money"), "cull": h.get("cull")}
              for h in br["houses"] if not h.get("empty") and h.get("kind") != "rearing"]
    flocks.sort(key=lambda x: (x["money"] or {}).get("profit", 0))
    tot = sum(grade_mix.values()) or 1
    # 단가가 빠졌으면 생산액·비용·마진을 비운다 (0으로 보이면 '이익 0'으로 읽힌다). 실제 출고 매출은 그대로
    missing = price_gaps(db, e)
    if missing:
        est = ("est_revenue", "revenue", "feed_cost", "other_cost", "margin", "feed_cost_per_egg", "cost")
        for row in months + [v for v in kpi.values() if isinstance(v, dict)]:
            for k in est:
                if k in row:
                    row[k] = None
    return {"as_of": last.isoformat(), "months": months, "kpi": kpi, "buyers": buyers[:8], "capacity": capacity,
            "flocks": flocks, "grades": {g: round(v / tot * 100, 1) for g, v in grade_mix.items() if v},
            "prices": {"feed_price": e.feed_price, "other_cost": e.other_cost}, "price_missing": missing,
            "references": br.get("references") or []}
