"""계군 현황 대시보드: 지금 돌고 있는 계군을 한 장씩, 표준에서 많이 벗어난 순으로."""
from __future__ import annotations

import datetime as dt

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, Flock
from .advice import limit_of
from .farmops import briefing
from .flockcard import flock_card
from .references import judge


def _level(reasons: list[tuple[str, str]]) -> str:
    return "bad" if any(l == "bad" for l, _ in reasons) else "watch" if reasons else "ok"


def flock_board(db: Session, farm: Farm) -> dict:
    last = db.query(func.max(DailyRecord.date)).filter(DailyRecord.farm_id == farm.id).scalar()
    if last is None:
        return {"as_of": None, "flocks": [], "summary": None}
    br = briefing(db, farm, last)
    move_wk = transfer_age(db, farm.id)  # 이 농장 계군들이 실제로 산란사로 옮긴 주령 (기록이 없으면 표시하지 않음)
    cull_days = limit_of(db, farm.consultancy_id, "cull_days")  # 출하 시점을 알리는 날수 (조언 규칙에서 고친다)
    cards = []
    refs: dict[int, dict] = {r["id"]: r for r in br.get("references") or []}
    for h in br["houses"]:
        if h.get("empty") or not h.get("flock_id"):
            continue
        flock = db.get(Flock, h["flock_id"])
        c = flock_card(db, flock, compare=False)
        s = c["summary"] or {}
        if c.get("reference"):
            refs.setdefault(c["reference"]["id"], c["reference"])
        weeks = c["weeks"][-16:]
        rearing = h.get("kind") == "rearing" or flock.status == "rearing"
        reasons: list[tuple[str, str]] = []
        # 판정은 비교 기준의 범위로만 한다 (references.judge). 기준이나 범위가 없으면 판정하지 않는다
        lay, std = h.get("lay"), h.get("std_lay")
        if not rearing and lay is not None and lay <= 100:
            lv = judge(lay, std, h.get("std_lay_low"), None)
            if lv:
                reasons.append((lv, f"산란율 {lay:.1f}% (기준 가운데 {std:.1f}%, 아래쪽 {h['std_lay_low']:.1f}%)"))
        lv = judge(s.get("hh_eggs"), s.get("std_hh_eggs"), s.get("std_hh_eggs_low"), None)
        if lv:
            reasons.append((lv, f"누적 산란 {s['hh_eggs']:.0f}개 (기준 {s['std_hh_eggs']:.0f}개)"))
        lv = judge(s.get("mort_cum_pct"), s.get("std_mort_cum"), None, s.get("std_mort_cum_high"), higher_is_better=False)
        if lv:
            reasons.append((lv, f"누적 폐사 {s['mort_cum_pct']:.1f}% (기준 {s['std_mort_cum']:.1f}%, 위쪽 {s['std_mort_cum_high']:.1f}%)"))
        wk = [w for w in weeks if w.get("birds")][-1:]
        if wk and wk[0]["birds"]:
            weekly = wk[0]["mort_week"] / wk[0]["birds"] * 100 * (7 / max(1, wk[0]["days"]))
            lv = judge(weekly, wk[0].get("std_mort_week"), None, wk[0].get("std_mort_week_high"), higher_is_better=False)
            if lv:
                reasons.append((lv, f"이번 주 폐사율 {weekly:.2f}% (기준 위쪽 {wk[0]['std_mort_week_high']:.2f}%)"))
        if h.get("withdrawal_until"):
            reasons.append(("watch", f"휴약 중 ~{h['withdrawal_until'][5:].replace('-', '/')}"))
        if h.get("cull") and cull_days is not None and h["cull"]["days"] <= cull_days:
            reasons.append(("watch", "손익분기 아래" if h["cull"]["days"] == 0 else f"약 {h['cull']['days']}일 뒤 손익분기"))
        cards.append({
            "house_id": h["house_id"], "house": h["house"], "flock_id": flock.id, "flock": flock.name or flock.placed_on.isoformat(),
            "placed_on": flock.placed_on.isoformat(), "rearing": rearing, "age_weeks": h.get("age_weeks"), "age_days": h.get("age_days"), "flock_code": flock.code, "birds": h.get("birds"),
            "lay": lay, "std_lay": std, "egg_weight": h.get("egg_weight"), "std_egg_weight": h.get("std_egg_weight"),
            "feed_g": h.get("feed_g"), "std_feed_g": h.get("std_feed_g"),
            # 기준 범위 (화면 색칠도 고정 폭이 아니라 이 범위로)
            "std_lay_low": h.get("std_lay_low"), "std_feed_high": h.get("std_feed_high"),
            "std_egg_weight_low": h.get("std_egg_weight_low"), "std_hh_eggs_low": s.get("std_hh_eggs_low"),
            "std_mort_cum_high": s.get("std_mort_cum_high"),
            "hh_eggs": s.get("hh_eggs"), "std_hh_eggs": s.get("std_hh_eggs"), "livability": s.get("livability"),
            "mort_cum_pct": s.get("mort_cum_pct"), "std_mort_cum": s.get("std_mort_cum"), "peak_lay": s.get("peak_lay"),
            "to_transfer": max(0, round(move_wk - (h.get("age_weeks") or 0))) if rearing and move_wk is not None else None,
            "cull": h.get("cull"), "withdrawal_until": h.get("withdrawal_until"),
            "weeks": [{"week": w["week"], "lay": w["lay"], "std": w["std_lay"]} for w in weeks],
            "reference_id": (c.get("reference") or {}).get("id"),
            "level": _level(reasons), "reasons": [r for _, r in sorted(reasons, key=lambda x: x[0] != "bad")],
        })
    order = {"bad": 0, "watch": 1, "ok": 2}
    cards.sort(key=lambda c: (order[c["level"]], c["rearing"], -((c["std_lay"] or 0) - (c["lay"] or 0))))
    laying = [c for c in cards if not c["rearing"]]
    birds = sum(c["birds"] or 0 for c in laying)
    summary = {
        "flocks": len(cards), "laying": len(laying), "rearing": len(cards) - len(laying),
        "bad": sum(1 for c in cards if c["level"] == "bad"), "watch": sum(1 for c in cards if c["level"] == "watch"),
        "birds": sum(c["birds"] or 0 for c in cards),
        "lay": round(sum((c["lay"] or 0) * (c["birds"] or 0) for c in laying) / birds, 1) if birds else None,
        "std_lay": _wavg([(c["std_lay"], c["birds"]) for c in laying]),
        "avg_age_days": round(sum((c["age_days"] or 0) * (c["birds"] or 0) for c in laying) / birds) if birds else None,
        "avg_age": round(sum((c["age_weeks"] or 0) * (c["birds"] or 0) for c in laying) / birds) if birds else None,
    }
    return {"as_of": last.isoformat(), "flocks": cards, "summary": summary, "references": list(refs.values())}


def _wavg(pairs: list[tuple[float | None, float | None]]) -> float | None:
    """수수 가중 평균. 값이 있는 계군만 (기준이 없는 계군을 0으로 세지 않는다)."""
    xs = [(v, w) for v, w in pairs if v is not None and w]
    tot = sum(w for _, w in xs)
    return round(sum(v * w for v, w in xs) / tot, 1) if tot else None



def transfer_age(db: Session, farm_id: int) -> float | None:
    """이 농장 계군이 육성사에서 산란사로 옮긴 주령의 중앙값 (이동 기록에서). 기록이 없으면 None."""
    from statistics import median

    from ..models import FlockLocation, House

    kinds = {h.id: h.kind for h in db.query(House).filter(House.farm_id == farm_id)}
    ages = []
    for fl in db.query(Flock).filter(Flock.farm_id == farm_id):
        locs = sorted(db.query(FlockLocation).filter(FlockLocation.flock_id == fl.id), key=lambda x: x.from_date)
        for a, b in zip(locs, locs[1:]):
            if kinds.get(a.house_id) == "rearing" and kinds.get(b.house_id) != "rearing":
                ages.append(((b.from_date - fl.placed_on).days + (fl.placed_age_days or 0)) / 7)
                break
    return round(median(ages), 1) if ages else None
