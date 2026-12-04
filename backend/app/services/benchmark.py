"""반석 경영진용 농장 성적 비교. 주령이 다른 농장을 공정하게 비교하려고 '표준 대비 차이'로 줄 세운다.
단가·수익은 넣지 않는다 (반석은 농장의 돈을 보지 않는다)."""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from statistics import median

from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, Flock, House
from .farmops import economics, standard
from .flocks import age_days
from .metrics import total_eggs


def _stats(recs: list[DailyRecord], flocks: dict[int, Flock], breed: str) -> dict | None:
    eggs = birds = lay_birds = 0.0
    dev_w = dev_sum = 0.0
    feed = mass = deaths = 0.0
    eggw_w = eggw_dev = 0.0
    crack = crack_tot = 0.0
    age_w = 0.0
    for r in recs:
        if not r.bird_count:
            continue
        birds += r.bird_count
        deaths += (r.mortality or 0) + (r.cull or 0)
        fl = flocks.get(r.flock_id) if r.flock_id else None
        e = total_eggs(r)
        if not e or not fl:
            continue
        wk = age_days(fl, r.date) / 7
        lay = e / r.bird_count * 100
        eggs += e
        lay_birds += r.bird_count
        age_w += wk * r.bird_count
        s = standard(breed, "lay", wk)
        if s is not None:
            dev_sum += (lay - s) * r.bird_count
            dev_w += r.bird_count
        if r.feed_kg:
            feed += r.feed_kg
            if r.egg_weight:
                mass += e * r.egg_weight / 1000
        if r.egg_weight:
            se = standard(breed, "egg_weight", wk)
            if se is not None:
                eggw_dev += (r.egg_weight - se) * r.bird_count
                eggw_w += r.bird_count
        bad = (r.egg_crack or 0) + (r.egg_broken or 0)
        crack += bad
        crack_tot += e + bad
    if not birds:
        return None
    days = len({r.date for r in recs}) or 1
    return {
        "lay": round(eggs / lay_birds * 100, 1) if lay_birds else None,
        "lay_dev": round(dev_sum / dev_w, 1) if dev_w else None,
        "mort_week": round(deaths / (birds / days) / days * 7 * 100, 3) if birds else None,
        "feed_g": round(feed * 1000 / lay_birds, 1) if lay_birds and feed else None,
        "fcr": round(feed / mass, 2) if mass else None,
        "eggw_dev": round(eggw_dev / eggw_w, 1) if eggw_w else None,
        "crack": round(crack / crack_tot * 100, 2) if crack_tot else None,
        "age_weeks": round(age_w / lay_birds) if lay_birds else None,
        "birds": round(birds / days),
    }


def benchmark(db: Session, today: dt.date, window: int = 28, farm_ids: list[int] | None = None) -> dict:
    q = db.query(Farm).filter(Farm.active.is_(True))
    if farm_ids is not None:
        q = q.filter(Farm.id.in_(farm_ids or [0]))
    farms = q.order_by(Farm.name).all()
    since = today - dt.timedelta(days=window * 2 + 14)
    by_farm: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in db.query(DailyRecord).filter(DailyRecord.date > since, DailyRecord.date <= today):
        by_farm[r.farm_id].append(r)
    flocks = {f.id: f for f in db.query(Flock).filter(Flock.farm_id.in_([f.id for f in farms]))}
    houses: dict[int, int] = defaultdict(int)
    for h in db.query(House).filter(House.active.is_(True)):
        houses[h.farm_id] += 1

    rows = []
    for f in farms:
        recs = by_farm.get(f.id, [])
        if not recs:
            rows.append({"farm_id": f.id, "farm": f.name, "region": f.region, "group_id": f.group_id, "no_data": True})
            continue
        last = max(r.date for r in recs)
        cur = [r for r in recs if r.date > last - dt.timedelta(days=window)]
        prev = [r for r in recs if last - dt.timedelta(days=window * 2) < r.date <= last - dt.timedelta(days=window)]
        breed = economics(db, f.id).breed
        s = _stats(cur, flocks, breed)
        p = _stats(prev, flocks, breed) if prev else None
        # 입력 성실도: 최근 14일 동안 '입력해야 할 동×날' 중 들어온 비율
        expect_days = 14
        recent = {(r.house_id, r.date) for r in recs if r.date > last - dt.timedelta(days=expect_days)}
        active_houses = len({r.house_id for r in cur}) or houses[f.id] or 1
        completeness = round(min(100, len(recent) / (active_houses * expect_days) * 100))
        rows.append({
            "farm_id": f.id, "farm": f.name, "region": f.region, "group_id": f.group_id, "houses": active_houses, "last_date": last.isoformat(),
            "lag_days": (today - last).days, "completeness": completeness, **(s or {}),
            "lay_dev_trend": round(s["lay_dev"] - p["lay_dev"], 1) if s and p and s.get("lay_dev") is not None and p.get("lay_dev") is not None else None,
            "mort_trend": round(s["mort_week"] - p["mort_week"], 3) if s and p and s.get("mort_week") is not None and p.get("mort_week") is not None else None,
        })

    ranked = [r for r in rows if r.get("lay_dev") is not None]
    ranked.sort(key=lambda r: -r["lay_dev"])
    n = len(ranked)
    for i, r in enumerate(ranked):
        r["rank"] = i + 1
        r["quartile"] = min(4, int(i / max(1, n) * 4) + 1)

    def dist(key: str) -> dict | None:
        xs = sorted(r[key] for r in rows if r.get(key) is not None)
        if not xs:
            return None
        q = lambda p: xs[min(len(xs) - 1, int(p * (len(xs) - 1) + 0.5))]  # noqa: E731
        return {"min": xs[0], "q1": q(0.25), "median": round(median(xs), 3), "q3": q(0.75), "max": xs[-1]}

    # 방문이 필요한 농장(성적)과 입력이 밀린 농장(데이터)을 나눠서
    attention, data_issues = [], []
    for r in rows:
        why = []
        if r.get("quartile") == 4 and n >= 4:
            why.append(f"산란율 표준 대비 {r['lay_dev']:+.1f}%p (하위 25%)")
        if r.get("mort_trend") is not None and r["mort_trend"] > 0.1:
            why.append(f"주간 폐사율 {r['mort_trend']:+.2f}%p 증가")
        if r.get("lay_dev_trend") is not None and r["lay_dev_trend"] < -2:
            why.append(f"표준 대비 산란 {r['lay_dev_trend']:+.1f}%p 악화")
        if r.get("mort_week") is not None and r["mort_week"] > 0.25:
            why.append(f"주간 폐사율 {r['mort_week']:.2f}%")
        if why:
            attention.append({"farm_id": r["farm_id"], "farm": r["farm"], "reasons": why, "lay_dev": r.get("lay_dev")})
        if r.get("no_data") or r.get("lag_days", 0) >= 3 or (r.get("completeness") is not None and r["completeness"] < 70):
            data_issues.append({"farm_id": r["farm_id"], "farm": r["farm"], "lag_days": r.get("lag_days"),
                                "completeness": r.get("completeness"), "last_date": r.get("last_date")})
    attention.sort(key=lambda a: (-len(a["reasons"]), a["lay_dev"] if a["lay_dev"] is not None else 0))
    data_issues.sort(key=lambda d: -(d["lag_days"] or 999))
    rows.sort(key=lambda r: (r.get("rank") is None, r.get("rank") or 0))
    return {"as_of": today.isoformat(), "window": window, "farms": rows, "attention": attention, "data_issues": data_issues,
            "dist": {k: dist(k) for k in ("lay_dev", "mort_week", "feed_g", "fcr", "crack", "completeness")},
            "total": {"farms": len(rows), "birds": sum(r.get("birds") or 0 for r in rows),
                      "lay_dev": round(sum((r.get("lay_dev") or 0) * (r.get("birds") or 0) for r in ranked) / (sum(r.get("birds") or 0 for r in ranked) or 1), 1) if ranked else None}}
