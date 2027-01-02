"""농장 운영: 동별 현황, 품종 표준 비교, 사료 재고, 수익성·손익분기, 계란 재고.

기준일은 '기록이 있는 마지막 날'이다 (오늘 아직 입력 전이면 어제). 비교는 그 전 7일 평균과 한다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy.orm import Session

from ..models import (DailyRecord, EggShipment, Farm, FarmEconomics, FeedStockCheck, Flock, House)
from .flocks import age_days, flock_location_at
from .metrics import compute

GRADES = ["jumbo", "xl", "l", "m", "s", "double", "mudae", "muzung", "crack", "broken", "pass", "light", "dirty", "fertile", "smallmed", "blood"]
GRADE_LABEL = {"jumbo": "왕란", "xl": "특란", "l": "대란", "m": "중란", "s": "소란", "double": "쌍란",
               "mudae": "무대", "muzung": "무중", "crack": "크랙", "broken": "파란", "mixed": "혼합",
               "pass": "합격란", "light": "경란", "dirty": "오란", "fertile": "유정란", "smallmed": "중소란", "blood": "혈란·파기"}
# 단가는 농장이 넣은 값만 쓴다. 예시 단가로 수익을 계산하지 않는다 (빠지면 '단가 입력 필요').

# 품종·주령별 기준값은 코드에 두지 않는다: services/references.py (DB의 품종사 기준표·자체 데이터·모델 기준)
from .references import band, resolver, standard  # noqa: E402,F401
from .references import options as ref_options  # noqa: E402


def economics(db: Session, farm_id: int) -> FarmEconomics:
    e = db.get(FarmEconomics, farm_id)
    if e is None:
        e = FarmEconomics(farm_id=farm_id, egg_prices={}, feed_price=None, other_cost=None, feed_alert_days=1)
        db.add(e)
        db.flush()
    return e


def farm_grades(db: Session, farm_id: int) -> list[str]:
    """이 농장이 입력하는 계란 규격."""
    from ..models import FarmInputConfig
    from ..settings import DEFAULT_GRADES

    cfg = db.get(FarmInputConfig, farm_id)
    return [g for g in ((cfg.grades if cfg else None) or DEFAULT_GRADES) if g in GRADES]


def price_gaps(db: Session, e: FarmEconomics) -> list[str]:
    """수익 계산에 빠진 단가 (이 농장 규격 중 단가가 없는 것, 사료 단가, 기타 비용)."""
    grades = farm_grades(db, e.farm_id)
    prices = e.egg_prices or {}
    out = [GRADE_LABEL.get(g, g) for g in grades if prices.get(g) is None]
    if e.feed_price is None:
        out.append("사료 단가")
    if e.other_cost is None:
        out.append("기타 비용")
    return out


def econ_dict(e: FarmEconomics, db: Session | None = None) -> dict:
    return {"egg_prices": dict(e.egg_prices or {}), "feed_price": e.feed_price, "other_cost": e.other_cost,
            "feed_alert_days": e.feed_alert_days, "reference_set_id": e.reference_set_id,
            "grade_labels": GRADE_LABEL, "missing": price_gaps(db, e) if db is not None else None,
            "grades": farm_grades(db, e.farm_id) if db is not None else None}


def _eggs(r: DailyRecord) -> dict[str, float]:
    return {g: getattr(r, f"egg_{g}", None) or 0 for g in GRADES}


def day_money(r: DailyRecord, prices: dict, feed_price: float | None, other_cost: float | None) -> dict | None:
    """하루 매출(계란)·사료비·기타비·이익 (원). 그날 나온 규격의 단가나 사료 단가·기타 비용이 없으면 None (추정하지 않는다)."""
    eggs = _eggs(r)
    total = sum(eggs.values())
    if not total and not r.feed_kg:
        return None
    if feed_price is None or other_cost is None or any(n and prices.get(g) is None for g, n in eggs.items()):
        return None
    rev = sum(n / 30 * prices[g] for g, n in eggs.items() if n)
    feed = (r.feed_kg or 0) * feed_price
    other = (r.bird_count or 0) * other_cost
    return {"revenue": rev, "feed_cost": feed, "other_cost": other, "profit": rev - feed - other, "eggs": total}


def _avg(xs: list[float]) -> float | None:
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def _lin_fit(points: list[tuple[float, float]]) -> tuple[float, float] | None:
    if len(points) < 10:
        return None
    n = len(points)
    mx = sum(p[0] for p in points) / n
    my = sum(p[1] for p in points) / n
    sxx = sum((p[0] - mx) ** 2 for p in points)
    if not sxx:
        return None
    slope = sum((p[0] - mx) * (p[1] - my) for p in points) / sxx
    return slope, my - slope * mx


def feed_stock(db: Session, house: House, recs: list[DailyRecord], alert_days: float) -> dict | None:
    """사료 재고 추정. 실측값이 있으면 거기서부터, 없으면 최근 60일 입고−소비 누계의 최저점을 0으로 본다."""
    rs = sorted([r for r in recs if r.feed_kg is not None or r.feed_in_kg], key=lambda r: r.date)
    if not rs:
        return None
    check = (db.query(FeedStockCheck).filter(FeedStockCheck.house_id == house.id)
             .order_by(FeedStockCheck.date.desc(), FeedStockCheck.id.desc()).first())
    # 입고 기록도 실측도 없으면 재고를 알 수 없다 (소비만 적는 농장): 추정하지 않는다
    if not check and not any(r.feed_in_kg for r in rs):
        return None
    if check and check.date >= rs[0].date - dt.timedelta(days=1):
        stock = check.kg + sum((r.feed_in_kg or 0) - (r.feed_kg or 0) for r in rs if r.date > check.date)
        basis = "measured"
    else:
        run, low = 0.0, 0.0
        for r in rs:
            run += (r.feed_in_kg or 0) - (r.feed_kg or 0)
            low = min(low, run)
        stock = run - low
        basis = "estimated"
    use7 = _avg([r.feed_kg for r in rs[-7:] if r.feed_kg])
    last_in = next((r for r in reversed(rs) if r.feed_in_kg), None)
    days_left = stock / use7 if use7 else None
    return {
        "house_id": house.id, "house": house.name, "stock_kg": round(max(stock, 0)), "daily_use_kg": round(use7 or 0),
        "days_left": round(days_left, 1) if days_left is not None else None, "basis": basis,
        "short_kg": round(-stock) if basis == "measured" and stock < 0 else 0,  # 잰 뒤로 재고보다 더 썼다면 입고 기록이 빠졌다
        "checked_on": check.date.isoformat() if check else None,
        "last_in": {"date": last_in.date.isoformat(), "kg": last_in.feed_in_kg} if last_in else None,
        # 추정치는 '최소' 재고라 입고가 최근(2일 안)에 있었으면 알리지 않는다. 실측값 기준이면 그대로 알린다.
        # 추정치가 0이면 '적어도 0'이라는 뜻일 뿐이라 알리지 않는다
        "alert": days_left is not None and days_left < alert_days
        and (basis == "measured" or (stock > 0 and (not last_in or (rs[-1].date - last_in.date).days >= 2))),
    }


def money_of(e: FarmEconomics, recs: list[DailyRecord], last: DailyRecord) -> tuple[dict | None, dict | None]:
    """최근 7일 하루 평균 손익과, 최근 8주 산란율 추세로 본 손익분기 도달일. 단가가 빠졌으면 (None, None)."""
    wk = [r for r in recs if last.date - dt.timedelta(days=6) <= r.date <= last.date]
    mons = [m for m in (day_money(r, dict(e.egg_prices or {}), e.feed_price, e.other_cost) for r in wk) if m]
    if not mons:
        return None, None
    n, birds = len(mons), last.bird_count or 0
    rev = sum(m["revenue"] for m in mons) / n
    feed_c = sum(m["feed_cost"] for m in mons) / n
    other_c = sum(m["other_cost"] for m in mons) / n
    eggs = sum(m["eggs"] for m in mons) / n
    per_egg = rev / eggs if eggs else None
    # 손익분기 산란율: (사료비 + 기타비) / 수수 = 산란율 × 계란 1개 값
    be = ((feed_c + other_c) / birds) / per_egg * 100 if per_egg and birds else None
    money = {"revenue": round(rev), "feed_cost": round(feed_c), "other_cost": round(other_c),
             "profit": round(rev - feed_c - other_c),
             "feed_cost_per_tray": round(feed_c / (eggs / 30)) if eggs else None,
             "breakeven_lay": round(be, 1) if be else None}
    cull = None
    pts = [((r.date - last.date).days, compute(r).get("lay_rate")) for r in recs if r.date >= last.date - dt.timedelta(days=56)]
    fit = _lin_fit([(x, y) for x, y in pts if y and 0 < y <= 100])
    if be and fit:
        slope, now_v = fit
        if now_v <= be:
            cull = {"days": 0, "date": last.date.isoformat(), "slope_week": round(slope * 7, 2)}
        elif slope < -0.005:
            days = (be - now_v) / slope
            if days < 400:
                cull = {"days": round(days), "date": (last.date + dt.timedelta(days=round(days))).isoformat(), "slope_week": round(slope * 7, 2)}
    return money, cull


def cull_point(db: Session, e: FarmEconomics, house: House, recs: list[DailyRecord]) -> dict | None:
    """아침 조언용: 손익분기까지 남은 날 (산란동만)."""
    if house.kind != "laying" or not recs:
        return None
    money, cull = money_of(e, recs, recs[-1])
    return {**cull, "breakeven": money["breakeven_lay"]} if cull else None


def briefing(db: Session, farm: Farm, today: dt.date, ref: int | None = None) -> dict:
    """동별 현황·기준 비교·손익. 이상 신호와 할 일은 아침 조언(services/advice)이 맡는다. ref: 화면에서 잠깐 고른 비교 기준."""
    e = economics(db, farm.id)
    refs = resolver(db, farm)
    choices = ref_options(db, farm.id)
    if ref not in {c["id"] for c in choices}:
        ref = None
    row_refs = resolver(db, farm, override=ref) if ref else refs
    used_refs: dict[int, dict] = {}
    ed = econ_dict(e, db)
    since = today - dt.timedelta(days=70)
    houses = [h for h in farm.houses if h.active]
    all_recs = (db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= since)
                .order_by(DailyRecord.date).all())
    by_house: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in all_recs:
        by_house[r.house_id].append(r)
    with_data = [r.date for r in all_recs if r.feed_kg is not None or r.egg_xl is not None or r.mortality is not None]
    as_of = max(with_data) if with_data else None

    rows: list[dict] = []
    feeds: list[dict] = []
    money_rows: list[dict] = []

    for h in houses:
        recs = by_house.get(h.id, [])
        loc = flock_location_at(db, h.id, as_of or today)
        flock = db.get(Flock, loc.flock_id) if loc else None
        if flock and flock.status == "closed" and flock.closed_on and flock.closed_on < (as_of or today):
            flock = None
        tail = [r for r in recs if r.date <= (as_of or today)][-2:]
        stopped = bool(flock) and len(tail) == 2 and all(not r.feed_kg and not sum(_eggs(r).values()) for r in tail)
        fs = feed_stock(db, h, recs, e.feed_alert_days) if flock and not stopped else None
        if fs:
            feeds.append(fs)
        if not flock:
            rows.append({"house_id": h.id, "house": h.name, "kind": h.kind, "empty": True})
            continue
        if stopped:
            rows.append({"house_id": h.id, "house": h.name, "kind": h.kind, "empty": False, "stopped": True,
                         "flock_id": flock.id, "flock_code": flock.code, "age_weeks": age_days(flock, as_of or today) // 7,
                         "age_days": age_days(flock, as_of or today)})
            continue
        last = next((r for r in reversed(recs) if r.date <= (as_of or today)), None)
        if not last or (as_of and last.date < as_of):
            rows.append({"house_id": h.id, "house": h.name, "kind": h.kind, "empty": False, "missing": True})
            continue
        prev = [r for r in recs if last.date - dt.timedelta(days=7) <= r.date < last.date]
        m_last = compute(last)
        m_prev = [compute(r) for r in prev]
        week = age_days(flock, last.date) / 7
        laying = h.kind == "laying"

        lay = m_last.get("lay_rate")
        lay_prev = _avg([m.get("lay_rate") for m in m_prev])
        cur = row_refs.of(flock, h.id) if laying else None
        if cur:
            used_refs[cur.id] = cur.meta()
        std_lay = standard(cur, "lay", week)
        lay_lo, _ = band(cur, "lay", week)
        eggw = last.egg_weight
        std_eggw = standard(cur, "egg_weight", week)
        eggw_lo, eggw_hi = band(cur, "egg_weight", week)
        feed_g = m_last.get("feed_per_bird_g")
        std_feed = standard(cur, "feed_g", week)
        feed_lo, feed_hi = band(cur, "feed_g", week)
        water_prev = _avg([r.water_l for r in prev])
        birds = last.bird_count or 0

        # 계란 품질: 파란·오란(깨진 알) 비율
        def _crack(r: DailyRecord) -> float | None:
            tot = sum(_eggs(r).values())
            bad = (r.egg_crack or 0) + (r.egg_broken or 0)
            return bad / tot * 100 if tot and (r.egg_crack is not None or r.egg_broken is not None) else None
        crack = _crack(last) if laying else None

        money = cull = None
        if laying:
            money, cull = money_of(e, recs, last)
            if money:
                money_rows.append({"house_id": h.id, "house": h.name, **money, "cull": cull})

        rows.append({
            "house_id": h.id, "house": h.name, "kind": h.kind, "empty": False,
            "flock_id": flock.id, "flock_code": flock.code, "age_weeks": int(week), "age_days": age_days(flock, last.date), "date": last.date.isoformat(),
            "birds": birds, "lay": lay, "std_lay": std_lay, "lay_prev": lay_prev,
            "egg_weight": eggw, "std_egg_weight": std_eggw, "feed_g": feed_g, "std_feed_g": std_feed,
            "std_lay_low": lay_lo, "std_feed_low": feed_lo, "std_feed_high": feed_hi,
            "std_egg_weight_low": eggw_lo, "std_egg_weight_high": eggw_hi, "reference_id": cur.id if cur else None,
            "mortality": last.mortality, "water_l": last.water_l, "water_prev": water_prev,
            "crack_rate": round(crack, 2) if crack is not None else None,
            "money": money, "cull": cull,
        })

    from .records import active_withdrawals, house_withdrawals
    wds = active_withdrawals(db, farm.id, today)
    hw = house_withdrawals(wds)
    for r in rows:
        if r.get("house_id") in hw:
            r["withdrawal_until"] = hw[r["house_id"]]
    farm_money = None
    if money_rows:
        farm_money = {k: sum(m[k] for m in money_rows) for k in ("revenue", "feed_cost", "other_cost", "profit")}
    return {"as_of": as_of.isoformat() if as_of else None, "houses": rows,
            "withdrawals": wds,
            "feed": feeds, "money": {"farm": farm_money, "houses": money_rows, "missing": ed["missing"]}, "economics": ed,
            "references": list(used_refs.values()), "ref_options": choices, "ref_choice": ref}


def egg_stock(db: Session, farm_id: int, today: dt.date) -> dict:
    """계란 재고 = 생산 − 출고. 출고 기록을 시작한 날부터 센다."""
    first = db.query(EggShipment.date).filter(EggShipment.farm_id == farm_id).order_by(EggShipment.date).first()
    if not first:
        return {"since": None, "grades": []}
    since = first[0]
    prod: dict[str, float] = defaultdict(float)
    for r in db.query(DailyRecord).filter(DailyRecord.farm_id == farm_id, DailyRecord.date >= since,
                                          DailyRecord.date <= today):
        for g, n in _eggs(r).items():
            prod[g] += n / 30
    out: dict[str, float] = defaultdict(float)
    for s in db.query(EggShipment).filter(EggShipment.farm_id == farm_id, EggShipment.date >= since):
        out[s.grade] += s.trays
    grades = []
    for g in GRADES + ["mixed"]:
        if prod.get(g) or out.get(g):
            grades.append({"grade": g, "label": GRADE_LABEL[g], "produced": round(prod.get(g, 0), 1),
                           "shipped": round(out.get(g, 0), 1), "stock": round(prod.get(g, 0) - out.get(g, 0), 1)})
    return {"since": since.isoformat(), "grades": grades}
