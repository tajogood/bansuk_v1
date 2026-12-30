"""생산 전망: 앞으로 8주 동별 산란수(services/stats.forecast)를 규격별·판 단위로 나눈다.

규격 비율은 하나로 정해 두지 않고 농장 기록으로 두 가지를 맞혀 본 뒤 더 잘 맞은 쪽을 쓴다.
  now    지금 비율(최근 28일)이 그대로 간다
  drift  지금 비율 + 이 농장 지난 계군들이 같은 주령을 지나며 바뀐 만큼 (계군마다 차이를 구해 중앙값)
오차는 지난 시점(4주 전, 8주 전 …)으로 돌아가 그때까지의 기록만으로 다음 28일을 예측해 실제와 견준 값이다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from statistics import median

from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, Flock
from ..settings import DEFAULT_EGGS_PER_TRAY, EGG_GRADES
from . import stats
from .flocks import age_days
from .references import Resolver, resolver, used

WEEKS = 8
Shares = dict[str, float]
Curves = dict[int, dict[int, Shares]]  # 계군 → 주령 → 규격 비율


def _curves(db: Session, farm_id: int) -> Curves:
    """이 농장 계군마다 주령별 규격 비율 (앞뒤 한 주씩 묶어 흔들림을 줄인다)."""
    cols = [getattr(DailyRecord, f"egg_{g}") for g in EGG_GRADES]
    placed = {f.id: f for f in db.query(Flock).filter(Flock.farm_id == farm_id)}
    sums: dict[int, dict[int, list[float]]] = defaultdict(lambda: defaultdict(lambda: [0.0] * len(cols)))
    for row in db.query(DailyRecord.flock_id, DailyRecord.date, *cols).filter(DailyRecord.farm_id == farm_id, DailyRecord.flock_id.isnot(None)):
        fl = placed.get(row[0])
        if fl is None or not any(row[2:]):
            continue
        s = sums[fl.id][age_days(fl, row[1]) // 7]
        for i, v in enumerate(row[2:]):
            s[i] += v or 0
    out: Curves = {}
    for fid, weeks in sums.items():
        out[fid] = {}
        for w in weeks:
            tot = [sum(weeks[x][i] for x in (w - 1, w, w + 1) if x in weeks) for i in range(len(cols))]
            n = sum(tot)
            if n:
                out[fid][w] = {g: tot[i] / n for i, g in enumerate(EGG_GRADES)}
    return out


def _share(recs: list[DailyRecord], origin: dt.date, days: int = 28) -> Shares | None:
    """origin 까지 최근 days 일의 규격 비율."""
    tot: dict[str, float] = defaultdict(float)
    for r in recs:
        if origin - dt.timedelta(days=days) < r.date <= origin:
            for g in EGG_GRADES:
                tot[g] += r.egg(g) or 0
    n = sum(tot.values())
    return {g: v / n for g, v in tot.items()} if n else None


def _drift(curves: Curves, skip: int, w0: int, w1: int) -> Shares:
    """다른 계군들이 w0 → w1 주령을 지나며 바뀐 비율의 중앙값. 견줄 계군이 둘 미만이면 0."""
    pairs = [(c[w0], c[w1]) for fid, c in curves.items() if fid != skip and w0 in c and w1 in c]
    if len(pairs) < 2:
        return {}
    return {g: median(b[g] - a[g] for a, b in pairs) for g in EGG_GRADES}


def _at(now: Shares, d: Shares) -> Shares:
    s = {g: max(0.0, v + d.get(g, 0.0)) if v else 0.0 for g, v in now.items()}  # 지금 안 나오는 규격은 만들지 않는다
    n = sum(s.values())
    return {g: v / n for g, v in s.items()} if n else now


def _split(it: dict, refs: Resolver, curves: Curves, origin: dt.date, weeks: int, mode: str) -> list[dict[str, float]] | None:
    """한 동의 주별 규격별 개수."""
    f = stats._forecast_house(it, refs, origin, weeks * 7)
    now = _share(it["recs"], origin)
    if not f or not now:
        return None
    w0 = age_days(it["flock"], origin - dt.timedelta(days=14)) // 7  # 최근 28일 비율의 가운데
    out = []
    for i in range(weeks):
        w1 = age_days(it["flock"], origin + dt.timedelta(days=7 * i + 4)) // 7
        s = _at(now, _drift(curves, it["flock"].id, w0, w1) if mode == "drift" else {})
        t = sum(f[i * 7:(i + 1) * 7])
        out.append({g: t * v for g, v in s.items()})
    return out


def _check(items: list[dict], refs: Resolver, curves: Curves, as_of: dt.date, mode: str) -> dict[str, float]:
    """지난 여섯 시점에서 다음 28일 규격별 합계를 맞혀 본 오차 (%): 규격마다 |예측−실제| 합 ÷ 실제 합."""
    miss: dict[str, float] = defaultdict(float)
    real: dict[str, float] = defaultdict(float)
    for m in range(1, 7):
        origin = as_of - dt.timedelta(days=28 * m)
        pred: dict[str, float] = defaultdict(float)
        act: dict[str, float] = defaultdict(float)
        for it in items:
            days = [r for r in it["recs"] if origin < r.date <= origin + dt.timedelta(days=28) and any(r.egg(g) for g in EGG_GRADES)]
            if len(days) < 26:
                continue
            sp = _split(it, refs, curves, origin, 4, mode)
            if not sp:
                continue
            for wk in sp:
                for g, v in wk.items():
                    pred[g] += v * len(days) / 28
            for r in days:
                for g in EGG_GRADES:
                    act[g] += r.egg(g) or 0
        for g in set(pred) | set(act):
            miss[g] += abs(pred[g] - act[g])
            real[g] += act[g]
    return {g: round(miss[g] / real[g] * 100, 1) for g in real if real[g]}


def _closing(db: Session, farm_id: int) -> dict | None:
    """이 농장 계군이 보통 몇 주령에 나갔는지 (출하 끝난 계군 셋 이상일 때)."""
    ws = [age_days(f, f.closed_on) // 7 for f in db.query(Flock).filter(Flock.farm_id == farm_id, Flock.status == "closed", Flock.closed_on.isnot(None))]
    ws = [w for w in ws if w >= 40]  # 산란 전·초기에 정리한 계군은 뺀다
    return {"week": round(median(ws)), "flocks": len(ws)} if len(ws) >= 3 else None


def outlook(db: Session, farm: Farm, today: dt.date) -> dict:
    tray = (farm.config.eggs_per_tray if farm.config else None) or DEFAULT_EGGS_PER_TRAY
    as_of = stats.as_of_date(db, farm, today)
    base = {"farm": {"id": farm.id, "name": farm.name}, "eggs_per_tray": tray, "today": today.isoformat()}
    if not as_of:
        return {**base, "as_of": None}
    refs = resolver(db, farm)
    items = [it for it in stats.current_houses(db, farm, as_of, lookback=210) if it["house"].kind == "laying"]
    fc = stats.forecast(items, refs, as_of, WEEKS)
    curves = _curves(db, farm.id)
    errs = {m: _check(items, refs, curves, as_of, m) for m in ("now", "drift")}
    last: dict[str, float] = defaultdict(float)
    for it in items:
        for r in it["recs"]:
            if (as_of - r.date).days < 7:
                for g in EGG_GRADES:
                    last[g] += r.egg(g) or 0

    def score(m: str) -> float:  # 많이 나오는 규격일수록 크게 친다
        return sum(v * last.get(g, 0) for g, v in errs[m].items())

    mode = "drift" if errs["drift"] and score("drift") < score("now") else "now"
    houses, total = [], [defaultdict(float) for _ in range(WEEKS)]
    left_out = []
    done = {r["house_id"]: r for r in fc["houses"]}
    closing = _closing(db, farm.id)
    for it in items:
        sp = _split(it, refs, curves, as_of, WEEKS, mode)
        row = done.get(it["house"].id)
        if not sp or not row:
            n = sum(1 for r in it["recs"] if (as_of - r.date).days < 28 and any(r.egg(g) for g in EGG_GRADES))
            why = "비교 기준이 없음" if refs.of(it["flock"]) is None else "최근 28일 산란 기록이 모자람" if n < 10 else "이 주령의 기준값이 없음"
            left_out.append({"house": it["house"].name, "why": why})
            continue
        for i, wk in enumerate(sp):
            for g, v in wk.items():
                total[i][g] += v
        left = closing["week"] - row["age_weeks"] if closing else None
        houses.append({**row, "grades": {g: [round(w[g]) for w in sp] for g in sp[0] if any(w[g] >= 0.5 for w in sp)},
                       "beyond": round(end) if (end := stats.curve_end(refs.of(it["flock"]))) and row["age_weeks"] + WEEKS > end else None,
                       "closing_in": left if left is not None and left <= WEEKS else None})
    grades = [g for g in EGG_GRADES if last.get(g) or any(t[g] >= 0.5 for t in total)]
    return {**base, "as_of": as_of.isoformat(), "stale_days": (today - as_of).days, "week_starts": fc["week_starts"], "total": fc["total"],
            "history_starts": fc["history_starts"], "history": fc["history"], "last_week_total": fc["last_week_total"],
            "grades": [{"code": g, "label": EGG_GRADES[g], "last_week": round(last.get(g, 0)), "weeks": [round(t[g]) for t in total],
                        "error_pct": errs[mode].get(g)} for g in grades],
            "houses": houses, "left_out": left_out, "mape": fc["mape"], "checks": fc["checks"], "grade_mode": mode, "closing": closing,
            "references": used(refs)}
