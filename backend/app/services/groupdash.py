"""그룹(회사) 대시보드: 그룹에 속한 농장들을 한 화면에서 나란히."""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, FarmGroup, Flock, House
from .benchmark import benchmark
from .farmops import economics  # noqa: F401
from .references import resolver, standard, used
from .flocks import age_days
from .metrics import total_eggs


def group_dashboard(db: Session, group: FarmGroup, farm_ids: list[int], today: dt.date) -> dict:
    farms = db.query(Farm).filter(Farm.id.in_(farm_ids or [0]), Farm.active.is_(True)).order_by(Farm.name).all()
    ids = [f.id for f in farms]
    last = db.query(func.max(DailyRecord.date)).filter(DailyRecord.farm_id.in_(ids or [0])).scalar()
    bench = benchmark(db, today, 28, ids)
    if last is None:
        return {"group": {"id": group.id, "name": group.name}, "as_of": None, "farms": [], "bench": bench, "trend": [], "kpi": None}
    start = last - dt.timedelta(days=89)
    flocks = {f.id: f for f in db.query(Flock).filter(Flock.farm_id.in_(ids))}
    houses = db.query(House).filter(House.farm_id.in_(ids), House.active.is_(True)).all()
    # 날짜 × 농장: 계란, 산란 수수, 표준 산란율(수수 가중), 폐사
    refs: dict = {}  # 농장별 기준 고르기 (출처 있는 DB 기준만)
    day: dict[tuple[int, dt.date], dict] = defaultdict(lambda: {"eggs": 0, "hens": 0, "std_w": 0.0, "std_n": 0, "ref_eggs": 0, "deaths": 0, "birds": 0, "feed": 0.0})
    for r in db.query(DailyRecord).filter(DailyRecord.farm_id.in_(ids), DailyRecord.date >= start, DailyRecord.date <= last):
        x = day[(r.farm_id, r.date)]
        e = total_eggs(r)
        x["birds"] += r.bird_count or 0
        x["deaths"] += (r.mortality or 0) + (r.cull or 0)
        x["feed"] += r.feed_kg or 0
        if e and r.bird_count:
            x["eggs"] += e
            x["hens"] += r.bird_count
            fl = flocks.get(r.flock_id)
            if fl:
                rv = refs.get(r.farm_id) or refs.setdefault(r.farm_id, resolver(db, r.farm_id, farm_model=False))
                s = standard(rv.of(fl), "lay", age_days(fl, r.date) / 7)
                if s is not None:
                    x["std_w"] += s * r.bird_count
                    x["std_n"] += r.bird_count
                    x["ref_eggs"] += e  # 기준이 있는 계군끼리만 비교 (기준 없는 계군이 차이를 흐리지 않게)
    dates = [start + dt.timedelta(days=i) for i in range((last - start).days + 1)]
    trend = []
    for d in dates:
        row = {"date": d.isoformat()}
        tot_e = tot_h = 0
        for f in farms:
            x = day.get((f.id, d))
            row[f"lay_{f.id}"] = round(x["eggs"] / x["hens"] * 100, 1) if x and x["hens"] else None
            row[f"eggs_{f.id}"] = x["eggs"] if x else None
            if x:
                tot_e += x["eggs"]
                tot_h += x["hens"]
        row["eggs"] = tot_e or None
        row["lay"] = round(tot_e / tot_h * 100, 1) if tot_h else None
        trend.append(row)

    def window(fid: int | None, a: dt.date, z: dt.date) -> dict:
        xs = [v for (f, d), v in day.items() if (fid is None or f == fid) and a <= d <= z]
        eggs = sum(v["eggs"] for v in xs)
        hens = sum(v["hens"] for v in xs)
        stdn = sum(v["std_n"] for v in xs)
        n_days = len({d for (f, d) in day if (fid is None or f == fid) and a <= d <= z}) or 1
        return {"eggs": eggs, "eggs_day": round(eggs / n_days), "lay": round(eggs / hens * 100, 1) if hens else None,
                "std_lay": round(sum(v["std_w"] for v in xs) / stdn, 1) if stdn else None,
                "std_gap": round((sum(v["ref_eggs"] for v in xs) - sum(v["std_w"] for v in xs) / 100) / stdn * 100, 1) if stdn else None,
                "deaths": sum(v["deaths"] for v in xs), "feed": round(sum(v["feed"] for v in xs)),
                "mort_week": round(sum(v["deaths"] for v in xs) / (sum(v["birds"] for v in xs) / n_days) / n_days * 700, 3) if sum(v["birds"] for v in xs) else None}

    w0, p0 = last - dt.timedelta(days=6), last - dt.timedelta(days=13)
    farm_rows = []
    bench_by = {b["farm_id"]: b for b in bench["farms"]}
    for f in farms:
        hs = [h for h in houses if h.farm_id == f.id]
        cur, prev = window(f.id, w0, last), window(f.id, p0, w0 - dt.timedelta(days=1))
        lastd = max((d for (fid, d) in day if fid == f.id), default=None)
        birds = sum(v["birds"] for (fid, d), v in day.items() if fid == f.id and d == lastd)
        active = [fl for fl in flocks.values() if fl.farm_id == f.id and fl.status != "closed"]
        farm_rows.append({
            "farm_id": f.id, "farm": f.name, "region": f.region, "houses": len(hs),
            "laying_houses": sum(1 for h in hs if h.kind != "rearing"), "birds": birds, "last_date": lastd.isoformat() if lastd else None,
            "flocks": len(active), "rearing": sum(1 for fl in active if fl.status == "rearing"),
            "week": cur, "prev": prev, "bench": bench_by.get(f.id),
        })
    cur, prev = window(None, w0, last), window(None, p0, w0 - dt.timedelta(days=1))
    kpi = {"birds": sum(r["birds"] for r in farm_rows), "houses": sum(r["houses"] for r in farm_rows), "farms": len(farm_rows),
           "week": cur, "prev": prev, "label": f"{w0:%m/%d} ~ {last:%m/%d}"}
    return {"group": {"id": group.id, "name": group.name}, "as_of": last.isoformat(), "farms": farm_rows, "bench": bench,
            "trend": trend, "kpi": kpi, "farm_names": {str(f.id): f.name for f in farms},
            "references": used(*refs.values())}
