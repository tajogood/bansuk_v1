"""진료 자료: 누른 시점까지의 기록을 수의사가 바로 볼 수 있게 동(계군)별로 모은다.

판단이나 진단은 적지 않는다. 최근 7일과 그 전 7일의 차이, 이미 돌고 있는 이상 신호, 접종·검사·부검·투약 이력만 정리하고
기록이 비어 있는 항목은 '기록 없음'으로 그대로 알린다. 돈에 관한 것과 농장에 공개하지 않은 부검·검사 결과는 넣지 않는다.
"""
from __future__ import annotations

import datetime as dt
from statistics import mean

from sqlalchemy.orm import Session

from ..lab_catalog import ANTIGENS
from ..models import DailyRecord, Farm, FarmEconomics, Flock, House, LabSubmission, MedicationLog, NecropsyCase, Vaccination, Vaccine
from . import flockcode, lab_history, stats, vaccines
from .flocks import age_days
from .metrics import compute
from .records import withdrawal_until
from .references import band, resolver, standard, used

TABLE_DAYS = 14

# 화면·PDF의 비교표: 코드, 이름, 단위, 자리수, 기준 곡선의 지표
ROWS = [("lay", "산란율", "%", 1, "lay"), ("mort", "하루 폐사", "수", 1, None), ("feed", "수당 사료", "g", 0, "feed_g"),
        ("water", "수당 급수", "mL", 0, None), ("egg_weight", "난중", "g", 1, "egg_weight"), ("bad", "파란·오란율", "%", 2, None),
        ("temp_max", "최고 온도", "℃", 1, None), ("temp_min", "최저 온도", "℃", 1, None), ("humidity", "습도", "%", 0, None)]
BAD = ("crack", "broken", "dirty", "blood")


def _point(r: DailyRecord) -> dict:
    m = compute(r)
    bad = [r.egg(g) for g in BAD]
    eggs = m["total_eggs"]
    return {"date": r.date.isoformat(), "birds": r.bird_count, "mortality": r.mortality, "cull": r.cull, "eggs": eggs, "lay": m["lay_rate"],
            "feed": m["feed_per_bird_g"], "water": m["water_per_bird_ml"], "egg_weight": r.egg_weight,
            "bad": round(sum(b or 0 for b in bad) / eggs * 100, 2) if eggs and any(b is not None for b in bad) else None,
            "temp_min": r.temp_min, "temp_max": r.temp_max, "humidity": r.humidity, "mort": r.mortality, "memo": (r.memo or "").strip() or None}


def _avg(pts: list[dict], key: str, nd: int) -> float | None:
    xs = [p[key] for p in pts if p[key] is not None]
    return round(mean(xs), nd) if len(xs) >= 3 else None


def _lab(db: Session, farm: Farm, flock: Flock) -> dict:
    """농장에 발행된 검사만."""
    codes = flockcode.codes_of(db, flock.id)
    if not codes:
        return {"sero": [], "tests": [], "opinions": []}
    h = lab_history.history(db, farm.id, codes[-1], False)
    sero = []
    for s in h["series"]:
        days: dict[str, list[dict]] = {}
        for p in s["points"]:
            if p["sampled_on"] and p["mean"] is not None and p["n"]:
                days.setdefault(p["sampled_on"], []).append(p)
        pts = [{"date": d, "age_days": ps[0]["age_days"], "n": sum(p["n"] for p in ps),
                "mean": round(sum(p["mean"] * p["n"] for p in ps) / sum(p["n"] for p in ps), 1)} for d, ps in sorted(days.items())]
        if pts:
            sero.append({"antigen": ANTIGENS.get(s["antigen"], (s["antigen"],))[0], "points": pts[-4:]})
    tests = sorted(({"date": p["sampled_on"], "age_days": p["age_days"], "kind": t["kind"], "target": t["target"], "n": p["n"], "positive": p["positive"],
                     "suspect": p["suspect"], "report_no": p["report_no"]} for t in h["tests"] for p in t["points"]),
                   key=lambda x: x["date"] or "", reverse=True)[:12]
    ids = {p["submission_id"] for x in h["series"] + h["tests"] for p in x["points"]}
    ops = [{"date": (s.sampled_on or s.issued_on).isoformat() if (s.sampled_on or s.issued_on) else None, "report_no": s.report_no, "text": s.opinion.strip()}
           for s in db.query(LabSubmission).filter(LabSubmission.id.in_(ids or {0}), LabSubmission.status == "issued") if (s.opinion or "").strip()]
    ops.sort(key=lambda x: x["date"] or "", reverse=True)
    return {"sero": sero, "tests": tests, "opinions": ops[:2]}


def _vaccines(db: Session, flock: Flock, today: dt.date) -> dict:
    names = {v.id: v for v in db.query(Vaccine)}
    done = [{"date": v.date.isoformat(), "age_days": age_days(flock, v.date), "vaccine": names[v.vaccine_id].name if v.vaccine_id in names else "?",
             "route": v.route or (names[v.vaccine_id].route if v.vaccine_id in names else None), "lot": v.lot, "note": v.note}
            for v in db.query(Vaccination).filter(Vaccination.flock_id == flock.id).order_by(Vaccination.date.desc(), Vaccination.id.desc())]
    plan = [{"date": x["planned"], "age_days": x["age_days"], "vaccine": (x["vaccine"] or {}).get("name", "?"), "route": x["route"], "status": x["status"]}
            for x in vaccines.schedule(db, flock, today)
            if x["status"] == "overdue" or (x["status"] in ("due", "upcoming") and x["planned"] <= (today + dt.timedelta(days=30)).isoformat())]
    return {"done": done[:15], "done_total": len(done), "plan": plan[-12:], "program": flock.program_name}


def _cases(db: Session, farm: Farm, house: House, flock: Flock, since: dt.date) -> list[dict]:
    out = []
    q = db.query(NecropsyCase).filter(NecropsyCase.farm_id == farm.id, NecropsyCase.status != "cancelled",
                                      NecropsyCase.reported_at >= dt.datetime.combine(since, dt.time()))
    for c in q.order_by(NecropsyCase.reported_at.desc()):
        if c.flock_id != flock.id and not (c.flock_id is None and c.house_id == house.id):
            continue
        open_ = c.status == "shared"  # 농장에 공유한 결과만
        out.append({"date": c.reported_at.date().isoformat(), "dead_count": c.dead_count, "symptoms": c.symptoms or [], "note": c.report_note,
                    "status": c.status, "suspected": (c.suspected or []) if open_ else [], "final": (c.final_diseases or []) if open_ else [],
                    "summary": c.summary if open_ else None, "diagnosis": c.final_diagnosis if open_ else None, "advice": c.advice if open_ else None})
    return out[:6]


def _feed(recs: list[DailyRecord]) -> list[dict]:
    """사료가 바뀐 날."""
    out, prev = [], None
    for r in recs:
        cur = (r.feed_brand, r.feed_type)
        if any(cur) and cur != prev:
            if prev is not None:
                out.append({"date": r.date.isoformat(), "from": " ".join(x for x in prev if x), "to": " ".join(x for x in cur if x)})
            prev = cur
    return out[-5:]


def build(db: Session, farm: Farm, house_ids: set[int] | None, days: int, now: dt.datetime) -> dict:
    """now: 농장 현지 시각. house_ids 가 없으면 지금 계군이 있는 모든 동."""
    today = now.date()
    refs = resolver(db, farm)
    e = db.get(FarmEconomics, farm.id)
    cfg = stats.settings_of(e.alert_settings if e else None)
    names = {h.id: h.name for h in farm.houses}
    out = []
    for it in stats.current_houses(db, farm, today, lookback=210):
        house, flock, recs = it["house"], it["flock"], it["recs"]
        if house_ids is not None and house.id not in house_ids:
            continue
        last = recs[-1].date if recs else None
        pts = [_point(r) for r in recs]
        for p, r in zip(pts, recs, strict=True):
            p["age_days"] = age_days(flock, r.date)
        cut = (last - dt.timedelta(days=6)).isoformat() if last else ""
        cut0 = (last - dt.timedelta(days=13)).isoformat() if last else ""
        cur, prev = [p for p in pts if p["date"] >= cut], [p for p in pts if cut0 <= p["date"] < cut]
        curve = refs.of(flock, house.id)
        wk = age_days(flock, last) / 7 if last else 0
        rows, missing = [], []
        for code, label, unit, nd, ref in ROWS:
            if house.kind != "laying" and code in ("lay", "egg_weight", "bad"):
                continue
            a, b = _avg(cur, code, nd), _avg(prev, code, nd)
            if a is None:
                missing.append(label)
                if b is None:
                    continue
            lo, hi = band(curve, ref, wk) if ref else (None, None)
            rows.append({"code": code, "label": label, "unit": unit, "digits": nd, "now": a, "before": b,
                         "diff": round(a - b, nd) if a is not None and b is not None else None,
                         "ref": standard(curve, ref, wk) if ref else None, "ref_low": lo, "ref_high": hi})
        alerts = []
        if last:
            res = stats.house_metrics(it, refs, cfg)
            alerts = [{"level": x["level"], "title": x["title"], "detail": x["detail"]} for x in stats.alerts_for(it, res, last, cfg)]
        meds = [{"medicine": m.medicine_name, "from": m.start_date.isoformat(), "to": m.end_date.isoformat(), "route": m.route, "dose": m.dose,
                 "reason": m.reason, "prescriber": m.prescriber, "until": withdrawal_until(m).isoformat(), "active": withdrawal_until(m) >= today}
                for m in db.query(MedicationLog).filter(MedicationLog.farm_id == farm.id, MedicationLog.end_date >= today - dt.timedelta(days=90))
                .order_by(MedicationLog.start_date.desc()) if house.id in (m.house_ids or [])]
        since = max(flock.placed_on, today - dt.timedelta(days=365))
        body = next(((r.date, r.body_weight, r.uniformity) for r in reversed(recs) if r.body_weight), None)
        placed = (flock.placed_count or 0) + (flock.extra_count or 0)
        out.append({
            "house_id": house.id, "house": house.name, "kind": house.kind, "housing": house.housing,
            "flock": {"code": it["loc"].code or flock.code, "breed": flock.breed, "placed_on": flock.placed_on.isoformat(), "placed": placed or None,
                      "hatchery": flock.hatchery, "age_days": age_days(flock, today), "birds": recs[-1].bird_count if recs else None, "source": flock.source},
            "last_record": last.isoformat() if last else None, "stale_days": (today - last).days if last else None,
            "rows": rows, "missing": missing, "alerts": alerts,
            "mort14": sum(p["mortality"] or 0 for p in cur + prev) if last else None,
            "chart": [{k: p[k] for k in ("date", "lay", "mortality", "water", "feed")} for p in pts if last and p["date"] > (last - dt.timedelta(days=days)).isoformat()],
            "daily": [p for p in pts if last and p["date"] > (last - dt.timedelta(days=TABLE_DAYS)).isoformat()],
            "body": {"date": body[0].isoformat(), "weight": body[1], "uniformity": body[2]} if body else None,
            "memos": [{"date": p["date"], "text": p["memo"]} for p in reversed(pts) if p["memo"]][:8],
            "vaccines": _vaccines(db, flock, today), "lab": _lab(db, farm, flock), "cases": _cases(db, farm, house, flock, since),
            "meds": meds, "feed_changes": _feed(recs),
        })
    return {"farm": {"id": farm.id, "name": farm.name, "region": farm.region}, "made_at": now.isoformat(timespec="minutes"), "days": days,
            "houses": out, "all_houses": [{"id": h.id, "name": names[h.id]} for h in farm.houses if h.active], "references": used(refs)}
