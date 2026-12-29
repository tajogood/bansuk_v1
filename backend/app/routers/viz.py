"""시각화용 데이터: 흐름(생키)과 계사 한눈에(트리맵).

GET /api/farms/{id}/flows?days=30
  - eggs:   동 → 규격, 마지막 기록일까지 7일 합계 (생산이 어디로 갔나)
  - birds:  동마다 지금 계군이 이 동에 들어올 때 수수 → 현재 · 폐사 · 도태 · 출하·전출 · 기록 차이
  - causes: 최근 days일 계사별 상태의 근거 → 동 → 원인 지표 → 판정 → 확인할 것 (동·일 수)
GET /api/viz/houses?scope=all|group:N|farm:N
  - 그룹 → 농장 → 계사: 수수, 7일 산란율·그 전 7일, 7일 폐사·폐사율, 상태 (트리맵)
  - stage(산란·산란 전·육성)와 육성 화면용 7일 수당 사료·최근 체중·균일도
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import DailyRecord, Farm, FarmGroup, User
from ..services.references import resolver, standard
from ..services.flocks import age_days, flock_location_at
from ..security import BANSUK_ROLES, current_user, require_farm, managed_farm_ids
from ..services import farmops as fo, stats
from ..services.metrics import total_eggs
from ..services.vaccines import local_today
from ..settings import EGG_GRADES

router = APIRouter(prefix="/api", tags=["viz"])

# 위치 분류(방란)는 산란수에 더하지 않으므로 흐름에서도 뺀다
GRADE_SKIP = {"floor"}
LEVEL_KO = {"danger": "긴급", "warn": "주의", "observe": "관찰"}
METRIC_KO = {"lay": "산란율 하락", "water": "음수 감소", "feed": "사료 감소", "mort": "폐사 증가"}


def _signals(db: Session, farm: Farm, days: int) -> dict:
    e = fo.economics(db, farm.id)
    return stats.farm_signals(db, farm, resolver(db, farm), stats.settings_of(e.alert_settings), local_today(), days)


@router.get("/farms/{farm_id}/flows")
def flows(farm_id: int, days: int = Query(30, ge=7, le=90), user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    farm = db.get(Farm, farm_id)
    if not farm:
        raise HTTPException(404, "농장을 찾을 수 없습니다")
    today = local_today()
    as_of = stats.as_of_date(db, farm, today)
    if not as_of:
        return {"as_of": None, "eggs": None, "birds": [], "causes": None}
    items = stats.current_houses(db, farm, as_of, lookback=3)
    names = {h.id: h.name for h in farm.houses}

    # 계란: 7일 합계 동 → 규격
    since7 = as_of - dt.timedelta(days=6)
    recs7 = db.query(DailyRecord).filter(DailyRecord.farm_id == farm_id, DailyRecord.date >= since7,
                                         DailyRecord.date <= as_of).all()
    grade_sum: dict[tuple[int, str], float] = defaultdict(float)
    eggs_total: dict[int, float] = defaultdict(float)
    for r in recs7:
        any_grade = False
        for code, name in EGG_GRADES.items():
            if code in GRADE_SKIP:
                continue
            v = getattr(r, f"egg_{code}", None)
            if v:
                grade_sum[(r.house_id, name)] += v
                any_grade = True
        t = total_eggs(r)
        if t:
            eggs_total[r.house_id] += t
            if not any_grade:
                grade_sum[(r.house_id, "등급 기록 없음")] += t
    egg_links = [{"source": names.get(h, str(h)), "target": g, "value": round(v)} for (h, g), v in grade_sum.items() if v > 0]

    # 수수: 이 동 구간의 시작 수수 → 현재 · 폐사 · 도태 · 출하
    birds = []
    for it in items:
        h, loc, flock = it["house"], it["loc"], it["flock"]
        rs = (db.query(DailyRecord).filter(DailyRecord.house_id == h.id, DailyRecord.date >= loc.from_date,
                                           DailyRecord.date <= as_of).order_by(DailyRecord.date).all())
        if not rs:
            continue
        died = sum(r.mortality or 0 for r in rs)
        culled = sum(r.cull or 0 for r in rs)
        shipped = sum(r.shipped or 0 for r in rs)
        alive = next((r.bird_count for r in reversed(rs) if r.bird_count), None)
        if flock.placed_on and abs((loc.from_date - flock.placed_on).days) <= 3 and flock.placed_count:
            start, basis = flock.placed_count, "입추"
        else:
            f0 = next((r for r in rs if r.bird_count), None)
            start = (f0.bird_count + (f0.mortality or 0) + (f0.cull or 0)) if f0 else None
            basis = "이 동에 들어온 날"
        if not start or alive is None:
            continue
        gap = start - alive - died - culled - shipped
        birds.append({"house_id": h.id, "house": h.name, "kind": h.kind, "since": loc.from_date.isoformat(), "basis": basis,
                      "start": start, "alive": alive, "died": died, "culled": culled, "shipped": shipped, "gap": gap})

    # 원인: 계사별 상태 근거 (동·일 수)
    sig = _signals(db, farm, days)
    hm: dict[tuple[str, str], int] = defaultdict(int)
    ml: dict[tuple[str, str], int] = defaultdict(int)
    la: dict[tuple[str, str], int] = defaultdict(int)
    days_flagged = 0
    for hh in sig.get("houses", []):
        for c in hh["cells"]:
            rs = c.get("reasons") or []
            if rs:
                days_flagged += 1
            for r in rs:
                m = METRIC_KO["lay"] if r["m"] == "lay" and r["kind"] != "drift" else ("산란율 서서히 하락" if r["kind"] == "drift" else METRIC_KO[r["m"]])
                lv = LEVEL_KO.get(r["level"], r["level"])
                hm[(hh["house"], m)] += 1
                ml[(m, lv)] += 1
                la[(lv, r["action"])] += 1
    cause_links = ([{"source": a, "target": b, "value": v, "layer": 0} for (a, b), v in hm.items()]
                   + [{"source": a, "target": b, "value": v, "layer": 1} for (a, b), v in ml.items()]
                   + [{"source": a, "target": b, "value": v, "layer": 2} for (a, b), v in la.items()])
    return {
        "as_of": as_of.isoformat(),
        "eggs": {"since": since7.isoformat(), "links": egg_links,
                 "totals": {names.get(h, str(h)): round(v) for h, v in eggs_total.items()}},
        "birds": birds,
        "causes": {"days": days, "links": cause_links, "house_days": days_flagged},
    }


def _visible(db: Session, user: User, scope: str) -> list[Farm]:
    allowed = managed_farm_ids(db, user)
    q = db.query(Farm).filter(Farm.active.is_(True))
    if scope == "all":
        if user.role not in BANSUK_ROLES:
            raise HTTPException(403, "컨설팅사 계정만 볼 수 있습니다")
    else:
        kind, _, sid = scope.partition(":")
        if not sid.lstrip("-").isdigit() or kind not in ("group", "farm"):
            raise HTTPException(400, "잘못된 범위입니다")
        n = int(sid)
        if kind == "group" and n < 0:  # 그룹이 없는 농장 하나 = 그 농장만의 그룹
            q = q.filter(Farm.id == -n, Farm.group_id.is_(None))
        else:
            q = q.filter(Farm.group_id == n) if kind == "group" else q.filter(Farm.id == n)
    farms = [f for f in q.order_by(Farm.name).all() if allowed is None or f.id in allowed]
    if scope != "all" and not farms:
        raise HTTPException(403, "볼 수 있는 농장이 없습니다")
    return farms


@router.get("/viz/houses")
def houses(scope: str = "all", user: User = Depends(current_user), db: Session = Depends(get_db)):
    farms = _visible(db, user, scope)
    groups = {g.id: g.name for g in db.query(FarmGroup)}
    today = local_today()
    out = []
    for f in farms:
        sig = _signals(db, f, 14)
        as_of = dt.date.fromisoformat(sig["as_of"]) if sig.get("as_of") else None
        lay7: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0])
        layp: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0])
        mort7: dict[int, int] = defaultdict(int)
        feed7: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0])  # 사료 kg 합, 수수 합 (육성 화면)
        bw: dict[int, tuple] = {}  # 동 → 가장 최근 체중 (날짜, g, 균일도)
        if as_of:
            for r in (db.query(DailyRecord).filter(DailyRecord.farm_id == f.id, DailyRecord.body_weight.isnot(None),
                                                   DailyRecord.date > as_of - dt.timedelta(days=28), DailyRecord.date <= as_of)
                      .order_by(DailyRecord.date)):
                bw[r.house_id] = (r.date.isoformat(), r.body_weight, r.uniformity)
            for r in db.query(DailyRecord).filter(DailyRecord.farm_id == f.id, DailyRecord.date > as_of - dt.timedelta(days=14),
                                                  DailyRecord.date <= as_of):
                cur = r.date > as_of - dt.timedelta(days=7)
                e = total_eggs(r)
                if e is not None and r.bird_count:
                    acc = lay7 if cur else layp
                    acc[r.house_id][0] += e
                    acc[r.house_id][1] += r.bird_count
                if cur:
                    mort7[r.house_id] += r.mortality or 0
                    if r.feed_kg and r.bird_count:
                        feed7[r.house_id][0] += r.feed_kg
                        feed7[r.house_id][1] += r.bird_count
        rate = lambda a: round(a[0] / a[1] * 100, 1) if a[1] else None  # noqa: E731
        res = resolver(db, f)

        def bw_vs_std(hid: int, b: tuple | None):
            """육성 체중을 그 계군 기준(품종사·자체 데이터 등)과 비교: (기준 g, 차이 %, 기준 이름). 기준이 없으면 None."""
            if not b:
                return None
            d = dt.date.fromisoformat(b[0])
            loc = flock_location_at(db, hid, d)
            if not loc:
                return None
            cv = res.of(loc.flock, hid)
            std = standard(cv, "body_weight", age_days(loc.flock, d) / 7)
            return (std, round((b[1] - std) / std * 100, 1), cv.name) if std else None
        for h in sig.get("houses", []):
            hid = h["house_id"]
            birds = h.get("birds")
            l7, lp = rate(lay7[hid]) if hid in lay7 else None, rate(layp[hid]) if hid in layp else None
            # 화면 구분: 육성사 / 산란동이지만 아직 산란 전 / 산란 중
            stage = "rearing" if h["kind"] != "laying" else ("prelay" if not l7 else "laying")
            fd = feed7.get(hid)
            b = bw.get(hid)
            bs = bw_vs_std(hid, b) if stage != "laying" else None
            out.append({
                "group_id": f.group_id or -f.id, "group": groups.get(f.group_id) or f.name, "farm_id": f.id, "farm": f.name,
                "house_id": hid, "house": h["house"], "kind": h["kind"], "age_weeks": h.get("age_weeks"), "age_days": h.get("age_days"), "flock_code": h.get("flock_code"), "birds": birds,
                "lay7": l7 if h["kind"] == "laying" else None, "lay_prev": lp if h["kind"] == "laying" else None,
                "lay_change": round(l7 - lp, 1) if l7 is not None and lp is not None and h["kind"] == "laying" else None,
                "mort7": mort7.get(hid, 0), "mort_rate7": round(mort7.get(hid, 0) / birds * 100, 2) if birds else None,
                # 오늘이 판정 보류(기록이 밀림)면 마지막 기록일의 판정으로 칠한다
                "level": h["level"] if h["level"] != "missing" or not h.get("last_level") else h["last_level"],
                "stale": h["level"] == "missing", "last_record": h.get("last_record"), "as_of": sig.get("as_of"),
                "stage": stage,
                "feed_g7": round(fd[0] * 1000 / fd[1], 1) if fd and fd[1] else None,  # 7일 평균 수당 사료 g
                "bw": b[1] if b else None, "bw_date": b[0] if b else None, "uniformity": b[2] if b else None,
                "bw_std": bs[0] if bs else None, "bw_vs_std": bs[1] if bs else None, "bw_std_name": bs[2] if bs else None,
            })
    return {"as_of": today.isoformat(), "houses": out}
