"""반석 수의 책임자용 방역 현황: 질병 발생 추이, 부검·검사 처리, 접종 지연, 폐사 급증, 휴약·소독."""
from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict

from sqlalchemy.orm import Session

from ..lab_catalog import DISEASE_LABELS
from ..models import BiosecurityLog, DailyRecord, Farm, LabSample, LabSubmission, NecropsyCase
from .records import active_withdrawals
from .vaccines import due_board


def _m(d: dt.date) -> str:
    return f"{d.year}-{d.month:02d}"


def biosec_dashboard(db: Session, today: dt.date, farm_ids: set[int]) -> dict:
    from ..routers.epidemic import collect

    fids = list(farm_ids) or [0]
    farms = {f.id: f for f in db.query(Farm).filter(Farm.active.is_(True), Farm.id.in_(fids))}
    m0 = today.replace(day=1)
    months = []
    d = m0
    for _ in range(6):
        months.insert(0, _m(d))
        d = (d - dt.timedelta(days=1)).replace(day=1)
    start = dt.date(int(months[0][:4]), int(months[0][5:]), 1)

    # 1) 질병 발생 (부검 진단 + 검사 양성, 7일 안 중복은 한 번)
    events = collect(db, start, today)
    by_month_dis: dict[str, Counter] = defaultdict(Counter)
    for e in events:
        by_month_dis[_m(e["date"])][e["disease"]] += 1
    recent = [e for e in events if e["date"] > today - dt.timedelta(days=90)]
    prev = [e for e in events if today - dt.timedelta(days=180) < e["date"] <= today - dt.timedelta(days=90)]
    rc, pc = Counter(e["disease"] for e in recent), Counter(e["disease"] for e in prev)
    diseases = [{"code": k, "label": DISEASE_LABELS.get(k, k), "count": v, "prev": pc.get(k, 0),
                 "farms": len({e["farm_id"] for e in recent if e["disease"] == k}),
                 "confirmed": sum(1 for e in recent if e["disease"] == k and e["confirmed"])}
                for k, v in rc.most_common(8)]
    top = [x["code"] for x in diseases[:5]]
    trend = [{"month": mo, **{c: by_month_dis[mo].get(c, 0) for c in top},
              "other": sum(v for c, v in by_month_dis[mo].items() if c not in top)} for mo in months]
    notifiable = [e for e in recent if e["disease"] in ("hpai", "lpai", "nd", "fowl_typhoid", "aiv")]

    # 2) 부검·검사 처리
    cases = db.query(NecropsyCase).filter(NecropsyCase.reported_at >= dt.datetime.combine(start, dt.time()), NecropsyCase.farm_id.in_(fids)).all()
    open_cases = db.query(NecropsyCase).filter(NecropsyCase.status.in_(("reported", "scheduling", "scheduled", "done")), NecropsyCase.farm_id.in_(fids)).all()
    waiting = [c for c in open_cases if c.awaiting == "bansuk"]
    resp = [(c.performed_at - c.reported_at).total_seconds() / 3600 for c in cases
            if c.performed_at and c.reported_at and c.reported_at.date() > today - dt.timedelta(days=90)]
    subs = db.query(LabSubmission).filter(LabSubmission.status == "issued", LabSubmission.sampled_on >= start, LabSubmission.farm_id.in_(fids)).all()
    pos_ids = {sid for (sid,) in db.query(LabSample.submission_id).filter(
        LabSample.submission_id.in_([s.id for s in subs] or [0]), LabSample.control.is_(False), LabSample.result == "positive")}
    work = []
    for mo in months:
        cm = [c for c in cases if _m(c.reported_at.date()) == mo]
        sm = [s for s in subs if s.sampled_on and _m(s.sampled_on) == mo and s.kind in ("pcr", "culture", "other")]
        work.append({"month": mo, "reported": len(cm), "necropsies": sum(1 for c in cm if c.performed_at),
                     "tests": len(sm), "positive": sum(1 for s in sm if s.id in pos_ids)})
    tests90 = [s for s in subs if s.sampled_on and s.sampled_on > today - dt.timedelta(days=90) and s.kind in ("pcr", "culture", "other")]

    # 3) 접종 지연
    board = due_board(db, set(farms), days=7)
    overdue = [b for b in board if b["status"] == "overdue"]
    od_by_farm: dict[int, dict] = {}
    for b in overdue:
        x = od_by_farm.setdefault(b["farm"]["id"], {"farm_id": b["farm"]["id"], "farm": b["farm"]["name"], "count": 0, "oldest": b["planned"], "items": []})
        x["count"] += 1
        x["oldest"] = min(x["oldest"], b["planned"])
        if len(x["items"]) < 3:
            v = b.get("vaccine")
            vname = v.get("name") if isinstance(v, dict) else (v or b.get("name") or "")
            x["items"].append(f"{b.get('house') or ''} {vname}".strip())

    # 4) 폐사 급증: 최근 7일 폐사율이 그 전 28일 평균의 1.5배 이상
    since = today - dt.timedelta(days=50)
    recs: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in db.query(DailyRecord).filter(DailyRecord.date > since, DailyRecord.farm_id.in_(list(farms) or [0])):
        recs[r.farm_id].append(r)
    spikes = []
    for fid, rs in recs.items():
        last = max(r.date for r in rs)
        def rate(a: dt.date, z: dt.date) -> float | None:
            xs = [r for r in rs if a < r.date <= z and r.bird_count]
            b = sum(r.bird_count for r in xs)
            return sum((r.mortality or 0) for r in xs) / b * 100 * 7 if b else None  # 주간 환산 %
        now = rate(last - dt.timedelta(days=7), last)
        base = rate(last - dt.timedelta(days=35), last - dt.timedelta(days=7))
        if now is not None and base and now >= base * 1.5 and now >= 0.1:
            spikes.append({"farm_id": fid, "farm": farms[fid].name, "now": round(now, 3), "base": round(base, 3),
                           "ratio": round(now / base, 1), "last_date": last.isoformat()})
    spikes.sort(key=lambda s: -s["ratio"])

    # 5) 휴약·소독
    withdrawals = []
    for fid, f in farms.items():
        for w in active_withdrawals(db, fid, today):
            withdrawals.append({"farm_id": fid, "farm": f.name, **{k: w[k] for k in ("medicine", "houses", "until", "dosing")}})
    last_dis = dict(db.query(BiosecurityLog.farm_id, BiosecurityLog.date).filter(BiosecurityLog.kind == "disinfect")
                    .order_by(BiosecurityLog.date))
    no_disinfect = [{"farm_id": fid, "farm": f.name, "last": last_dis[fid].isoformat() if fid in last_dis else None}
                    for fid, f in farms.items() if fid not in last_dis or (today - last_dis[fid]).days >= 3]

    return {
        "as_of": today.isoformat(), "months": months,
        "kpi": {
            "events_90": len(recent), "events_prev": len(prev), "farms_affected": len({e["farm_id"] for e in recent}),
            "notifiable": len(notifiable), "waiting": len(waiting), "open_cases": len(open_cases),
            "resp_hours": round(sorted(resp)[len(resp) // 2]) if resp else None,
            "tests_90": len(tests90), "positive_90": sum(1 for s in tests90 if s.id in pos_ids),
            "overdue": len(overdue), "overdue_farms": len(od_by_farm), "spikes": len(spikes), "farms": len(farms),
        },
        "diseases": diseases, "trend": trend, "trend_keys": [{"code": c, "label": DISEASE_LABELS.get(c, c)} for c in top],
        "notifiable": [{"farm": e["farm"], "disease": DISEASE_LABELS.get(e["disease"], e["disease"]), "date": e["date"].isoformat(),
                        "confirmed": e["confirmed"]} for e in notifiable],
        "work": work, "overdue": sorted(od_by_farm.values(), key=lambda x: x["oldest"]),
        "spikes": spikes, "withdrawals": withdrawals, "no_disinfect": no_disinfect,
    }
