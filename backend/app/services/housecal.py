"""계사 일정표: 동마다 어느 계군이 언제 들어오고 나갔는지, 그 사이 며칠을 비웠는지, 앞으로의 예정.

- 지난 일은 계군 기록(FlockLocation)과 소독 기록에서 읽는다. 따로 적을 것이 없다.
- 앞으로의 일은 HousePlan. 입추·출하 예정은 적은 뒤에 실제 기록이 생기면 끝난 것으로 본다 (순서대로 하나씩).
- '보통'(비우는 날수, 나가는 주령)은 모두 이 농장의 지난 기록 중앙값이고 몇 번의 기록인지 같이 준다. 정해 둔 숫자는 없다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from statistics import median

from sqlalchemy.orm import Session

from ..models import BiosecurityLog, Farm, Flock, FlockLocation, HousePlan
from .flocks import age_days

DAY = dt.timedelta(days=1)


def _usual(xs: list[int]) -> dict | None:
    return {"value": round(median(xs)), "low": min(xs), "high": max(xs), "n": len(xs)} if len(xs) >= 2 else None


def _match(plans: list[HousePlan], moved_in: list[dt.date], moved_out: list[dt.date]) -> set[int]:
    """실제로 일어난 입추·출하 예정의 번호. 예정을 적은 날 뒤에 생긴 일을 날짜 순서대로 하나씩 맞춘다."""
    done = {p.id for p in plans if p.done}
    for kind, days in (("in", sorted(moved_in)), ("out", sorted(moved_out))):
        rest = list(days)
        for p in sorted((p for p in plans if p.kind == kind and p.id not in done), key=lambda p: p.start):
            made = p.created_at.date()  # 예정을 적은 날 이미 있던 일은 그날 예정이었을 때만 맞춘다
            hit = next((d for d in rest if d > made or d == made >= p.start), None)
            if hit is None:
                break
            rest = [d for d in rest if d > hit]
            done.add(p.id)
    return done


def schedule(db: Session, farm: Farm, today: dt.date, only: set[int] | None = None) -> dict:
    houses = sorted([h for h in farm.houses if h.active], key=lambda h: (h.sort_order or 0, h.id))
    locs: dict[int, list[FlockLocation]] = defaultdict(list)
    flocks = {f.id: f for f in db.query(Flock).filter(Flock.farm_id == farm.id)}
    for x in db.query(FlockLocation).filter(FlockLocation.flock_id.in_(flocks or [0])).order_by(FlockLocation.from_date, FlockLocation.id):
        locs[x.house_id].append(x)
    plans: dict[int, list[HousePlan]] = defaultdict(list)
    for p in db.query(HousePlan).filter(HousePlan.farm_id == farm.id).order_by(HousePlan.start, HousePlan.id):
        plans[p.house_id].append(p)
    cleans: dict[int, set[dt.date]] = defaultdict(set)
    for b in db.query(BiosecurityLog).filter(BiosecurityLog.farm_id == farm.id, BiosecurityLog.kind == "disinfect"):
        for h in b.house_ids or []:
            cleans[h].add(b.date)

    gaps_by: dict[str, list[int]] = defaultdict(list)
    out_by: dict[str, list[int]] = defaultdict(list)
    rows = []
    for h in houses:
        stays, gaps, last_end = [], [], None
        for x in locs.get(h.id, []):
            f = flocks[x.flock_id]
            end = x.to_date or (f.closed_on if f.status == "closed" else None)
            if last_end and x.from_date > last_end + DAY:
                a, b = last_end + DAY, x.from_date - DAY
                n = (b - a).days + 1
                gaps.append({"from": a.isoformat(), "to": b.isoformat(), "days": n, "cleans": sum(a <= d <= b for d in cleans[h.id])})
                gaps_by[h.kind].append(n)
            moved = end is not None and any(y.flock_id == f.id and y.from_date > x.from_date for ys in locs.values() for y in ys)
            if end is not None:
                out_by[h.kind].append(age_days(f, end))
            stays.append({"flock_id": f.id, "code": x.code, "breed": f.breed, "from": x.from_date.isoformat(), "to": end.isoformat() if end else None,
                          "age_in": age_days(f, x.from_date), "age_out": age_days(f, end) if end else None, "count": x.start_count or f.placed_count,
                          "placed_on": f.placed_on.isoformat(), "how": None if end is None else "move" if moved else (f.close_reason or "shipped")})
            last_end = max(last_end, end) if last_end and end else (end or last_end)
        open_stay = next((s for s in reversed(stays) if s["to"] is None and s["from"] <= today.isoformat()), None)
        rows.append({"house": h, "stays": stays, "gaps": gaps, "open": open_stay,
                     "since": (last_end + DAY) if not open_stay and last_end and last_end < today else None})

    usual = {k: {"gap": _usual(gaps_by[k]), "out_age": _usual(out_by[k])} for k in {h.kind for h in houses}}
    out, warn = [], []
    for r in rows:
        h, u = r["house"], usual[r["house"].kind]
        if only is not None and h.id not in only:
            continue
        ps = plans.get(h.id, [])
        ins = [dt.date.fromisoformat(s["from"]) for s in r["stays"]]
        outs = [dt.date.fromisoformat(s["to"]) for s in r["stays"] if s["to"]]
        done = _match(ps, ins, outs)
        todo = [p for p in ps if p.id not in done]
        guess = None
        if r["open"] and u["out_age"] and not any(p.kind == "out" for p in todo):
            d = dt.date.fromisoformat(r["open"]["placed_on"]) + dt.timedelta(days=u["out_age"]["value"] - age_days(flocks[r["open"]["flock_id"]], dt.date.fromisoformat(r["open"]["placed_on"])))
            if d > today:
                guess = {"date": d.isoformat(), "age_days": u["out_age"]["value"], "n": u["out_age"]["n"]}
        warn += _warnings(h.name, todo, r["open"] is not None, r["since"], u["gap"], today)
        out.append({
            "house_id": h.id, "house": h.name, "kind": h.kind, "capacity": h.capacity, "stays": r["stays"], "gaps": r["gaps"],
            "empty_since": r["since"].isoformat() if r["since"] else None, "cleans": sorted(d.isoformat() for d in cleans[h.id]), "guess": guess,
            "plans": [{"id": p.id, "kind": p.kind, "start": p.start.isoformat(), "end": p.end.isoformat(), "count": p.count, "note": p.note,
                       "done": p.id in done, "late": p.id not in done and p.end < today} for p in ps],
        })
    firsts = [s["from"] for r in out for s in r["stays"]]
    return {"today": today.isoformat(), "houses": out, "usual": usual, "warnings": warn, "first": min(firsts) if firsts else None}


def _warnings(name: str, todo: list[HousePlan], occupied: bool, since: dt.date | None, gap: dict | None, today: dt.date) -> list[dict]:
    """예정끼리 어긋나는 곳. 날짜 순서로 계사를 채우고 비워 보며 찾는다."""
    w = []
    full, free_from, cleaned = occupied, since, False
    for p in sorted(todo, key=lambda p: (p.start, {"out": 0, "clean": 1, "work": 1, "in": 2}[p.kind])):
        day = f"{p.start.month}/{p.start.day}"
        if p.end < today:
            w.append({"level": "info", "house": name, "code": "late", "date": day, "kind": p.kind})
        if p.kind == "out":
            if not full:
                w.append({"level": "warn", "house": name, "code": "out_empty", "date": day})
            full, free_from, cleaned = False, p.end + DAY, False
        elif p.kind == "in":
            if full:
                w.append({"level": "danger", "house": name, "code": "in_full", "date": day})
            elif free_from:
                n = (p.start - free_from).days
                if gap and n < gap["low"]:
                    w.append({"level": "warn", "house": name, "code": "short_gap", "date": day, "days": max(0, n), "low": gap["low"], "n": gap["n"]})
                if not cleaned:
                    w.append({"level": "info", "house": name, "code": "no_clean", "date": day})
            full = True
        else:
            if full:
                w.append({"level": "warn", "house": name, "code": "work_full", "date": day, "kind": p.kind})
            cleaned = cleaned or p.kind == "clean"
    return w
