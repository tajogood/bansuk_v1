"""계군 현황 대시보드: 지금 돌고 있는 계군을 한 장씩, 표준에서 많이 벗어난 순으로."""
from __future__ import annotations

import datetime as dt

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, Flock
from .farmops import briefing
from .flockcard import flock_card


def _level(reasons: list[tuple[str, str]]) -> str:
    return "bad" if any(l == "bad" for l, _ in reasons) else "watch" if reasons else "ok"


def flock_board(db: Session, farm: Farm) -> dict:
    last = db.query(func.max(DailyRecord.date)).filter(DailyRecord.farm_id == farm.id).scalar()
    if last is None:
        return {"as_of": None, "flocks": [], "summary": None}
    br = briefing(db, farm, last)
    cards = []
    for h in br["houses"]:
        if h.get("empty") or not h.get("flock_id"):
            continue
        flock = db.get(Flock, h["flock_id"])
        c = flock_card(db, flock, compare=False)
        s = c["summary"] or {}
        weeks = c["weeks"][-16:]
        rearing = h.get("kind") == "rearing" or flock.status == "rearing"
        reasons: list[tuple[str, str]] = []
        lay, std = h.get("lay"), h.get("std_lay")
        if not rearing and lay is not None and std is not None:
            if lay < std - 5:
                reasons.append(("bad", f"산란율 표준보다 {std - lay:.1f}%p 낮음"))
            elif lay < std - 2:
                reasons.append(("watch", f"산란율 표준보다 {std - lay:.1f}%p 낮음"))
        if s.get("hh_eggs") and s.get("std_hh_eggs"):
            gap = (s["hh_eggs"] - s["std_hh_eggs"]) / s["std_hh_eggs"] * 100
            if gap < -8:
                reasons.append(("watch", f"누적 산란 표준 대비 {gap:.0f}%"))
        if s.get("mort_cum_pct") is not None and s.get("std_mort_cum") is not None:
            over = s["mort_cum_pct"] - s["std_mort_cum"]
            if over > 3:
                reasons.append(("bad", f"누적 폐사 표준보다 {over:.1f}%p 높음"))
            elif over > 1.5:
                reasons.append(("watch", f"누적 폐사 표준보다 {over:.1f}%p 높음"))
        wk = [w for w in weeks if w.get("birds")][-1:]
        if wk and wk[0]["birds"]:
            weekly = wk[0]["mort_week"] / wk[0]["birds"] * 100 * (7 / max(1, wk[0]["days"]))
            if weekly > 0.3:
                reasons.append(("bad", f"이번 주 폐사율 {weekly:.2f}%"))
            elif weekly > 0.15:
                reasons.append(("watch", f"이번 주 폐사율 {weekly:.2f}%"))
        if h.get("withdrawal_until"):
            reasons.append(("watch", f"휴약 중 ~{h['withdrawal_until'][5:].replace('-', '/')}"))
        if h.get("cull") and h["cull"]["days"] <= 30:
            reasons.append(("watch", "손익분기 아래" if h["cull"]["days"] == 0 else f"약 {h['cull']['days']}일 뒤 손익분기"))
        cards.append({
            "house_id": h["house_id"], "house": h["house"], "flock_id": flock.id, "flock": flock.name or flock.placed_on.isoformat(),
            "placed_on": flock.placed_on.isoformat(), "rearing": rearing, "age_weeks": h.get("age_weeks"), "birds": h.get("birds"),
            "lay": lay, "std_lay": std, "egg_weight": h.get("egg_weight"), "std_egg_weight": h.get("std_egg_weight"),
            "feed_g": h.get("feed_g"), "std_feed_g": h.get("std_feed_g"),
            "hh_eggs": s.get("hh_eggs"), "std_hh_eggs": s.get("std_hh_eggs"), "livability": s.get("livability"),
            "mort_cum_pct": s.get("mort_cum_pct"), "std_mort_cum": s.get("std_mort_cum"), "peak_lay": s.get("peak_lay"),
            "to_transfer": max(0, 18 - (h.get("age_weeks") or 0)) if rearing else None,
            "cull": h.get("cull"), "withdrawal_until": h.get("withdrawal_until"),
            "weeks": [{"week": w["week"], "lay": w["lay"], "std": w["std_lay"]} for w in weeks],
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
        "std_lay": round(sum((c["std_lay"] or 0) * (c["birds"] or 0) for c in laying if c["std_lay"]) / birds, 1) if birds else None,
        "avg_age": round(sum((c["age_weeks"] or 0) * (c["birds"] or 0) for c in laying) / birds) if birds else None,
    }
    return {"as_of": last.isoformat(), "flocks": cards, "summary": summary}
