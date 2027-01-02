"""계군 성적표: 주령별 누적 성적(입추수 기준)을 비교 기준(출처 있는 DB 기준 곡선)과 나란히."""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy.orm import Session

from ..models import DailyRecord, Flock
from .farmops import GRADES
from .references import band, resolver, standard
from .flocks import age_days


# 누적은 18주령(산란사 입식) 수수를 기준으로 쌓는다. 20주령이 지나 적기 시작한 계군은 앞부분이 빠져 같은 주령의 다른 계군·기준과
# 견줄 수 없으므로 누적을 내지 않는다 (자체 데이터 기준에도 섞이지 않게).
START, LATE = 18, 20


def _age_now(f: Flock) -> int:
    end = min(dt.date.today(), f.closed_on) if f.closed_on else dt.date.today()
    return age_days(f, end)


def _eggs(r: DailyRecord) -> int:
    return sum(getattr(r, f"egg_{g}", None) or 0 for g in GRADES)


def flock_card(db: Session, flock: Flock, compare: bool = True) -> dict:
    breed = resolver(db, flock.farm_id).of(flock)  # 기준 곡선 (없으면 비교하지 않는다)
    recs = (db.query(DailyRecord).filter(DailyRecord.flock_id == flock.id).order_by(DailyRecord.date).all())
    placed = (flock.placed_count or 0) + (flock.extra_count or 0)
    by_week: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in recs:
        by_week[age_days(flock, r.date) // 7].append(r)

    base_week = next((w for w in sorted(by_week) if w >= START), None)
    base = None
    if base_week is not None:
        first = by_week[base_week][0]
        base = (first.bird_count or 0) + (first.mortality or 0) + (first.cull or 0) or None
    base = (base or placed) if base_week is None or base_week <= LATE else None

    weeks = []
    cum_eggs = cum_mass = cum_loss = cum_feed = 0.0
    std_cum = 0.0
    std_from = None
    for w in sorted(by_week):
        rs = by_week[w]
        eggs = sum(_eggs(r) for r in rs)
        loss = sum((r.mortality or 0) + (r.cull or 0) for r in rs)
        feed = sum(r.feed_kg or 0 for r in rs)
        birds = [r.bird_count for r in rs if r.bird_count]
        avg_birds = sum(birds) / len(birds) if birds else None
        ew = [r.egg_weight for r in rs if r.egg_weight]
        eggw = sum(ew) / len(ew) if ew else None
        n = len(rs)
        counting = base_week is not None and w >= base_week
        if not counting:
            weeks.append({"week": w, "days": n, "birds": round(avg_birds) if avg_birds else None,
                          "lay": None, "std_lay": None, "egg_weight": None, "std_egg_weight": None,
                          "feed_g": round(feed * 1000 / (avg_birds * n), 1) if avg_birds and n and feed else None, "std_feed_g": None,
                          "mort_week": loss, "mort_cum_pct": None, "std_mort_cum": None, "hh_eggs": None, "std_hh_eggs": None,
                          "hh_mass_kg": None, "rearing": True})
            continue
        cum_eggs += eggs
        cum_loss += loss
        cum_feed += feed
        if eggw:
            cum_mass += eggs * eggw / 1000
        lay = eggs / (avg_birds * n) * 100 if avg_birds and n and eggs else None
        feed_g = feed * 1000 / (avg_birds * n) if avg_birds and n and feed else None
        s_lay = standard(breed, "lay", w + 0.5)
        s_hh = standard(breed, "hh_eggs_cum", w + 0.5)  # 기준표에 누적 산란이 있으면 그대로
        if s_hh is None and s_lay is not None and standard(breed, "mort_cum", w + 0.5) is not None:
            # 없으면 같은 기준의 산란율·누적 폐사로 쌓는다 (기준 곡선에서 나온 값만 쓴다)
            std_from = w if std_from is None else std_from
            std_cum += 7 * s_lay / 100 * (1 - standard(breed, "mort_cum", w + 0.5) / 100)
        weeks.append({
            "week": w, "days": n, "birds": round(avg_birds) if avg_birds else None,
            "lay": round(lay, 1) if lay else None, "std_lay": s_lay,
            "egg_weight": round(eggw, 1) if eggw else None, "std_egg_weight": standard(breed, "egg_weight", w + 0.5),
            "feed_g": round(feed_g, 1) if feed_g else None, "std_feed_g": standard(breed, "feed_g", w + 0.5),
            "std_lay_low": band(breed, "lay", w + 0.5)[0], "std_mort_cum_high": band(breed, "mort_cum", w + 0.5)[1],
            "std_hh_eggs_low": band(breed, "hh_eggs_cum", w + 0.5)[0] if s_hh is not None else None,
            "std_mort_week": standard(breed, "mort_week", w + 0.5), "std_mort_week_high": band(breed, "mort_week", w + 0.5)[1],
            "mort_week": loss, "mort_cum_pct": round(cum_loss / base * 100, 2) if base else None,
            "std_mort_cum": standard(breed, "mort_cum", w + 0.5),
            "hh_eggs": round(cum_eggs / base, 1) if base else None, "std_hh_eggs": s_hh if s_hh is not None else (round(std_cum, 1) if std_from is not None else None),
            "hh_mass_kg": round(cum_mass / base, 2) if base and cum_mass else None,
        })
    laying = [x for x in weeks if x["lay"]]
    peak = max(laying, key=lambda x: x["lay"], default=None)
    last = weeks[-1] if weeks and base_week is not None else None
    fcr = (cum_feed / cum_mass) if cum_mass else None
    summary = None
    if last:
        summary = {
            "age_weeks": last["week"], "age_days": age_days(flock, recs[-1].date), "from_week": base_week, "placed": placed, "base_birds": base, "birds": last["birds"],
            "hh_eggs": last["hh_eggs"], "std_hh_eggs": last["std_hh_eggs"], "std_hh_eggs_low": last["std_hh_eggs_low"],
            "mort_cum_pct": last["mort_cum_pct"], "std_mort_cum": last["std_mort_cum"], "std_mort_cum_high": last["std_mort_cum_high"],
            "livability": round(100 - last["mort_cum_pct"], 2) if last["mort_cum_pct"] is not None else None,
            "peak_lay": peak["lay"] if peak else None, "peak_week": peak["week"] if peak else None,
            "weeks_over_90": sum(1 for x in laying if x["lay"] >= 90),
            "late_start": base is None, "hh_mass_kg": last["hh_mass_kg"], "fcr": round(fcr, 2) if fcr else None,
        }
    # 같은 농장의 다른 계군: 같은 주령끼리 비교 (최근 입추 5개)
    peers = []
    if compare:
        others = (db.query(Flock).filter(Flock.farm_id == flock.farm_id, Flock.id != flock.id)
                  .order_by(Flock.placed_on.desc()).limit(12).all())
        for f in others:
            c = flock_card(db, f, compare=False)
            if len([x for x in c["weeks"] if x["lay"]]) < 4:
                continue
            same = next((x for x in c["weeks"] if last and x["week"] == last["week"]), None)
            peers.append({"id": f.id, "name": f.name or f.placed_on.isoformat(), "code": f.code, "placed_on": f.placed_on.isoformat(),
                          "weeks": {x["week"]: {"lay": x["lay"], "hh_eggs": x["hh_eggs"], "mort_cum_pct": x["mort_cum_pct"]}
                                    for x in c["weeks"]},
                          "at_same_week": same and {"hh_eggs": same["hh_eggs"], "mort_cum_pct": same["mort_cum_pct"], "lay": same["lay"]}})
    # 같은 주령까지 간 계군을 먼저, 그다음 최근 입추 순으로 5개
    peers.sort(key=lambda p: (p["at_same_week"] is None, p["placed_on"] and -int(p["placed_on"].replace("-", ""))))
    peers = peers[:5]
    return {"peers": peers, "flock": {"id": flock.id, "name": flock.name, "code": flock.code, "age_days": _age_now(flock), "placed_on": flock.placed_on.isoformat(), "status": flock.status,
                      "closed_on": flock.closed_on.isoformat() if flock.closed_on else None},
            "reference": breed.meta() if breed else None,
            "summary": summary, "weeks": weeks}
