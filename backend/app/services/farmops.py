"""농장 운영: 아침 브리핑(이상 신호·할 일), 품종 표준 비교, 사료 재고, 수익성·손익분기, 계란 재고.

기준일은 '기록이 있는 마지막 날'이다 (오늘 아직 입력 전이면 어제). 비교는 그 전 7일 평균과 한다.
"""
from __future__ import annotations

import datetime as dt
from bisect import bisect_left
from collections import defaultdict

from sqlalchemy.orm import Session

from ..models import (DailyRecord, EggShipment, Farm, FarmEconomics, FeedStockCheck, Flock, FlockLocation, House,
                      NecropsyCase, PlannedVaccination, Vaccination)
from . import stats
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
        "checked_on": check.date.isoformat() if check else None,
        "last_in": {"date": last_in.date.isoformat(), "kg": last_in.feed_in_kg} if last_in else None,
        # 추정치는 '최소' 재고라 입고가 최근(2일 안)에 있었으면 알리지 않는다. 실측값 기준이면 그대로 알린다.
        # 추정치가 0이면 '적어도 0'이라는 뜻일 뿐이라 알리지 않는다
        "alert": days_left is not None and days_left < alert_days
        and (basis == "measured" or (stock > 0 and (not last_in or (rs[-1].date - last_in.date).days >= 2))),
    }


def briefing(db: Session, farm: Farm, today: dt.date, ref: int | None = None) -> dict:
    """ref: 화면에서 잠깐 고른 비교 기준 (동별 기준 비교에만 쓰고, 경고는 평소 기준 그대로)."""
    e = economics(db, farm.id)
    refs = resolver(db, farm)
    choices = ref_options(db, farm.id)
    if ref not in {c["id"] for c in choices}:
        ref = None
    row_refs = resolver(db, farm, override=ref) if ref else refs
    used_refs: dict[int, dict] = {}
    ed = econ_dict(e, db)
    prices = ed["egg_prices"]
    since = today - dt.timedelta(days=70)
    houses = [h for h in farm.houses if h.active]
    all_recs = (db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= since)
                .order_by(DailyRecord.date).all())
    by_house: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in all_recs:
        by_house[r.house_id].append(r)
    with_data = [r.date for r in all_recs if r.feed_kg is not None or r.egg_xl is not None or r.mortality is not None]
    as_of = max(with_data) if with_data else None

    alerts: list[dict] = []
    rows: list[dict] = []
    feeds: list[dict] = []
    money_rows: list[dict] = []

    def alert(level: str, house: str | None, kind: str, title: str, detail: str = ""):
        alerts.append({"level": level, "house": house, "kind": kind, "title": title, "detail": detail})

    # 기상 위험 엔진: 지금 이어지는·곧 올 날씨 위험 (지역 날씨 + 쌓인 경험 규칙)
    from .weather_engine import alerts as weather_alerts

    alerts.extend(weather_alerts(db, farm, today))

    # 계사별 평소 범위로 본 이상 (산란율 급락·서서히 하락, 폐사, 음수, 사료)
    if as_of:
        cfg = stats.settings_of(e.alert_settings)
        for item in stats.current_houses(db, farm, as_of, lookback=110):
            if item["recs"] and item["recs"][-1].date == as_of:
                alerts.extend(stats.alerts_for(item, stats.house_metrics(item, refs, cfg), as_of, cfg))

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
            if fs["alert"]:
                alert("warn", h.name, "feed", f"사료 약 {fs['days_left']:.1f}일분 남음",
                      f"추정 재고 {fs['stock_kg']:,}kg, 하루 {fs['daily_use_kg']:,}kg 소비. 주문을 확인하세요")
        if not flock:
            rows.append({"house_id": h.id, "house": h.name, "kind": h.kind, "empty": True})
            continue
        if stopped:
            alert("info", h.name, "stopped", "생산·사료 기록이 멈췄습니다",
                  "출하했다면 '출하' 화면에서 노계 출하로 등록해 계군을 종료하세요")
            rows.append({"house_id": h.id, "house": h.name, "kind": h.kind, "empty": False, "stopped": True,
                         "flock_id": flock.id, "flock_code": flock.code, "age_weeks": age_days(flock, as_of or today) // 7,
                         "age_days": age_days(flock, as_of or today)})
            continue
        last = next((r for r in reversed(recs) if r.date <= (as_of or today)), None)
        if not last or (as_of and last.date < as_of):
            alert("info", h.name, "missing", "기록 없음", f"마지막 기록 {last.date.strftime('%m/%d') if last else '없음'}")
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
        feed_prev = _avg([m.get("feed_per_bird_g") for m in m_prev])
        std_feed = standard(cur, "feed_g", week)
        feed_lo, feed_hi = band(cur, "feed_g", week)
        water_prev = _avg([r.water_l for r in prev])
        mort_prev = _avg([r.mortality for r in prev])
        birds = last.bird_count or 0

        # 산란율·폐사·음수·사료의 급변은 계사별 평소 흔들림 폭으로 판정한다 (services.stats, 아래 stat_alerts)
        if laying and lay is not None and lay > 100:
            alert("warn", h.name, "data", f"산란율 {lay:.1f}% (100% 초과)",
                  "산란수가 수수보다 많습니다. 수수(분모)에 빠진 닭이 있거나 산란수 집계 시점이 다른지 확인하세요")
        # 기준 대비 알림은 기준에 범위(자체 데이터: 하위 25%, 품종사: 기준표 범위)가 있을 때만. 고정 폭(예: 5%p)은 쓰지 않는다
        if laying and lay is not None and lay_lo is not None and lay < lay_lo and lay <= 100:
            alert("warn", h.name, "std", f"산란율이 기준 범위보다 낮음 ({lay:.1f}%)",
                  f"{week:.0f}주령 {cur.name}: 아래쪽 {lay_lo:.1f}%, 가운데 {std_lay:.1f}% ({cur.source})")
        # 계란 품질: 파란·오란(깨진 알) 비율
        def _crack(r: DailyRecord) -> float | None:
            tot = sum(_eggs(r).values()) + (r.egg_crack or 0) + (r.egg_broken or 0)
            bad = (r.egg_crack or 0) + (r.egg_broken or 0)
            return bad / tot * 100 if tot and (r.egg_crack is not None or r.egg_broken is not None) else None
        crack = _crack(last) if laying else None
        crack_prev = _avg([_crack(r) for r in prev]) if laying else None
        if crack is not None and crack >= 2 and (crack >= 5 or (crack_prev is not None and crack - crack_prev >= 1.5)):
            alert("danger" if crack >= 5 else "warn", h.name, "quality", f"파란·오란 {crack:.1f}%",
                  f"지난 7일 평균 {crack_prev or 0:.1f}%. 난각 품질(칼슘·주령)과 집란 장비를 확인하세요")
        if last.temp_max is not None and last.temp_max >= 28:
            alert("warn", h.name, "temp", f"계사 최고 {last.temp_max:.1f}℃", "고온 스트레스 주의")
        # 산란계는 10℃ 안팎까지는 사료를 더 먹으며 버틴다. 그 아래로 내려가면 알린다 (육성 초기는 따로 봐야 함)
        if last.temp_min is not None and last.temp_min < (18 if not laying and week < 6 else 8):
            alert("danger" if last.temp_min < 3 else "warn", h.name, "temp", f"계사 최저 {last.temp_min:.1f}℃",
                  "저온: 사료 섭취·급수 상태와 환기량을 확인하세요")

        # 수익성: 최근 7일
        wk = [r for r in recs if last.date - dt.timedelta(days=6) <= r.date <= last.date]
        mons = [m for m in (day_money(r, prices, e.feed_price, e.other_cost) for r in wk) if m]
        money = None
        cull = None
        if mons and laying:
            n = len(mons)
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
            # 최근 8주 산란율 추세로 손익분기 도달일
            pts = [((r.date - last.date).days, compute(r).get("lay_rate")) for r in recs
                   if r.date >= last.date - dt.timedelta(days=56)]
            fit = _lin_fit([(x, y) for x, y in pts if y and 0 < y <= 100])
            if be and fit:
                slope, icpt = fit
                now_v = icpt
                if now_v <= be:
                    cull = {"days": 0, "date": last.date.isoformat(), "slope_week": round(slope * 7, 2)}
                elif slope < -0.005:
                    days = (be - now_v) / slope
                    if days < 400:
                        cull = {"days": round(days), "date": (last.date + dt.timedelta(days=round(days))).isoformat(),
                                "slope_week": round(slope * 7, 2)}
            if cull and cull["days"] <= 21:
                alert("danger" if cull["days"] == 0 else "warn", h.name, "cull",
                      "손익분기 아래" if cull["days"] == 0 else f"약 {cull['days']}일 뒤 손익분기",
                      f"손익분기 산란율 {be:.1f}%, 지금 추세 주당 {cull['slope_week']:+.2f}%p. 출하 시점을 검토하세요")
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

    # 할 일: 접종 예정·지난 접종, 부검 답변, 오늘 입력
    todo: list[dict] = []
    open_flocks = [r["flock_id"] for r in rows if r.get("flock_id")]
    if open_flocks:
        for p in (db.query(PlannedVaccination).filter(PlannedVaccination.flock_id.in_(open_flocks),
                                                      PlannedVaccination.planned_on <= today + dt.timedelta(days=3)).all()):
            done = db.query(Vaccination.id).filter(Vaccination.planned_id == p.id).first()
            if not done:
                todo.append({"kind": "vaccine", "date": p.planned_on.isoformat(), "title": "접종 예정",
                             "detail": next((r["house"] for r in rows if r.get("flock_id") == p.flock_id), "")})
    cases = (db.query(NecropsyCase).filter(NecropsyCase.farm_id == farm.id, NecropsyCase.awaiting == "farm",
                                           NecropsyCase.status != "done").order_by(NecropsyCase.id.desc()).limit(5).all())
    for c in cases:
        todo.append({"kind": "case", "case_id": c.id,
                     "title": "부검 결과 확인" if c.status == "shared" else "부검 건 답변 필요", "detail": f"#{c.id}"})
    # 휴약 중인 동: 계란 출고 금지
    from .records import active_withdrawals, house_withdrawals
    wds = active_withdrawals(db, farm.id, today)
    for w in wds:
        alert("danger", ", ".join(w["houses"]), "withdrawal",
              f"{w['medicine']} {'투약 중' if w['dosing'] else '휴약 중'}",
              f"{w['until'][5:].replace('-', '/')}까지 이 동의 계란은 출고하지 마세요")
    hw = house_withdrawals(wds)
    for r in rows:
        if r.get("house_id") in hw:
            r["withdrawal_until"] = hw[r["house_id"]]
    # 소독 기록이 3일 넘게 없으면 할 일로
    from ..models import BiosecurityLog
    last_dis = (db.query(BiosecurityLog.date).filter(BiosecurityLog.farm_id == farm.id, BiosecurityLog.kind == "disinfect")
                .order_by(BiosecurityLog.date.desc()).first())
    if not last_dis or (today - last_dis[0]).days >= 3:
        todo.append({"kind": "disinfect", "title": "소독 기록",
                     "detail": f"마지막 {last_dis[0].strftime('%m/%d')}" if last_dis else "기록 없음"})
    entered = db.query(DailyRecord.house_id).filter(DailyRecord.farm_id == farm.id, DailyRecord.date == today).count()
    if entered < len([r for r in rows if not r.get("empty")]):
        todo.append({"kind": "input", "title": "오늘 기록 입력", "detail": f"{entered}/{len([r for r in rows if not r.get('empty')])}동 입력"})

    if ed["missing"]:
        todo.append({"kind": "prices", "title": "단가 입력 필요",
                     "detail": "수익·손익분기는 단가를 넣어야 계산합니다: " + ", ".join(ed["missing"][:4])
                     + (" 외" if len(ed["missing"]) > 4 else "")})
    order = {"danger": 0, "warn": 1, "info": 2}
    alerts.sort(key=lambda a: order[a["level"]])
    farm_money = None
    if money_rows:
        farm_money = {k: sum(m[k] for m in money_rows) for k in ("revenue", "feed_cost", "other_cost", "profit")}
    return {"as_of": as_of.isoformat() if as_of else None, "alerts": alerts, "todo": todo, "houses": rows,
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
