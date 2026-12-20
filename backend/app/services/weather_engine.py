"""기상 위험 엔진 — 날씨 구간을 규칙으로 찾아 농장에 주의사항을 주고, 지난 구간과 폐사를 맞춰 경험을 쌓는다.

- 규칙 = 조건 몇 개(모두 맞는 날) + 며칠 이어지면 + 어느 달에. 규칙은 데이터(WeatherRule)라 화면에서 고치고 새로 만든다.
- 하루 값: 기상청 대신 Open-Meteo 하루 값(services/weather.py)에 이슬점 차(기온−이슬점)·일교차를 더해 본다.
- 농장 보기(outlook): 지난 3주 + 앞 7일 예보에서 규칙 구간을 찾아 '지금 이어지는 중 / 곧(예보) / 끝난 지 1주 안'으로 알린다.
- 경험 쌓기(learn): 지난 구간마다 그 농장 폐사가 평소보다 늘었는지 보고 후보 사례(review)를 만든다.
  사람이 맞다고 확인한 사례(confirmed)가 규칙의 근거로 쌓이고, 농장 주의사항에 '지난 사례'로 붙는다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, WeatherCase, WeatherDay, WeatherRule

ENGINE_NAME = "기상 위험 엔진"

# 규칙 조건에 쓸 수 있는 값 (이름, 단위)
METRICS: dict[str, tuple[str, str]] = {
    "t_min": ("최저기온", "℃"), "t_max": ("최고기온", "℃"), "t_mean": ("평균기온", "℃"),
    "rh_mean": ("평균 습도", "%"), "rh_max": ("최고 습도", "%"), "dew_mean": ("평균 이슬점", "℃"),
    "spread": ("기온−이슬점 차", "℃"), "diurnal": ("일교차", "℃"),
    "precip_mm": ("강수량", "mm"), "precip_hours": ("비 온 시간", "시간"), "wind_max": ("최대 풍속", "km/h"),
}
OPS = {">=": lambda a, b: a >= b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, "<": lambda a, b: a < b}
WINTER, SUMMER = [11, 12, 1, 2, 3], [6, 7, 8, 9]

DEFAULT_RULES: list[dict] = [
    {"code": "winter_damp", "title": "겨울 장기 강우·고습 (계사 결로)", "level": "warn", "months": WINTER, "min_days": 3,
     "source": "experience",
     "conditions": [{"m": "t_mean", "op": "<=", "v": 10}, {"m": "rh_mean", "op": ">=", "v": 85}, {"m": "spread", "op": "<=", "v": 2}],
     "reason": "겨울에 비가 며칠 이어지면 바깥 습도가 높게 머물고 기온과 이슬점이 가까워집니다(차이 2℃ 이하). "
               "보온 때문에 환기를 줄이는 겨울에는 계사 안 습기가 빠지지 않아 결로·깔짚 젖음이 생기고, "
               "약한 닭부터 호흡기·대장균 감염으로 폐사가 늘어난 현장 경험이 있습니다 (2026년 12월).",
     "guidance": "최소환기량은 줄이지 말고 유지하기 — 보온보다 습기 배출이 먼저\n"
                 "계사 안 습도를 하루 두 번 확인하고 70%를 넘으면 환기를 조금 늘리기\n"
                 "천장·벽 결로, 젖은 계분·깔짚은 바로 치우고 급수라인 누수 점검\n"
                 "약한 개체와 폐사를 매일 기록하고, 늘면 바로 부검 의뢰\n"
                 "비가 그친 뒤 1주일은 호흡기 증상과 폐사를 계속 지켜보기"},
    {"code": "heat", "title": "폭염", "level": "danger", "months": SUMMER, "min_days": 2,
     "conditions": [{"m": "t_max", "op": ">=", "v": 33}],
     "reason": "낮 최고기온이 33℃를 넘는 날이 이어지면 열사병 폐사와 산란·난각 질 저하가 생깁니다.",
     "guidance": "한낮 전에 환기·쿨링패드를 최대로, 휀·패드 고장 미리 점검\n시원한 물을 끊기지 않게 (급수량 평소보다 늘어나는지 확인)\n"
                 "비타민·전해질 음수, 가장 더운 시간에는 사료 급여 피하기\n밀사 계사부터 입을 벌리고 숨 쉬는 닭이 있는지 수시로 확인"},
    {"code": "humid_heat", "title": "고온다습 (열 스트레스)", "level": "warn", "months": SUMMER, "min_days": 2,
     "conditions": [{"m": "t_mean", "op": ">=", "v": 26}, {"m": "rh_mean", "op": ">=", "v": 80}],
     "reason": "덥고 습하면 닭이 숨으로 열을 빼기 어려워 기온이 아주 높지 않아도 열 스트레스가 커집니다.",
     "guidance": "쿨링패드는 습도가 높을 때 효과가 떨어지므로 풍속(터널 환기)을 늘리기\n사료 곰팡이·깔짚 습기 점검\n음수량과 폐사를 매일 확인"},
    {"code": "cold", "title": "한파", "level": "warn", "months": WINTER, "min_days": 1,
     "conditions": [{"m": "t_min", "op": "<=", "v": -10}],
     "reason": "영하 10℃ 아래로 떨어지면 급수라인 동결, 입기구 주변 찬바람으로 호흡기 문제가 생기기 쉽습니다.",
     "guidance": "급수라인·니플 동결 점검, 보온등·열선 확인\n입기구 개도를 줄이되 최소환기는 유지 (습도·암모니아 확인)\n입기구 바로 아래 닭이 몰리거나 떨고 있지 않은지 확인"},
    {"code": "swing", "title": "큰 일교차 (호흡기 질병)", "level": "info", "months": [3, 4, 5, 9, 10, 11], "min_days": 2,
     "conditions": [{"m": "diurnal", "op": ">=", "v": 15}],
     "reason": "낮과 밤의 기온 차가 15℃ 넘게 이어지면 계사 온도가 흔들려 호흡기 질병이 늘기 쉽습니다.",
     "guidance": "밤 사이 계사 온도가 떨어지지 않게 환기 설정을 낮·밤 나눠 맞추기\n기침·콧물 같은 호흡기 증상 관찰, 늘면 검사 의뢰"},
    {"code": "rainy", "title": "장마·연속 강우 (사료·깔짚 습기)", "level": "info", "months": SUMMER, "min_days": 3,
     "conditions": [{"m": "precip_mm", "op": ">=", "v": 5}],
     "reason": "비가 며칠 이어지면 사료 저장통에 습기가 차 곰팡이가 생기고, 깔짚·계분이 젖어 암모니아가 늘어납니다.",
     "guidance": "사료통·사료빈 뚜껑·누수 점검, 오래된 사료 먼저 쓰기\n계사 주변 배수로 정비, 젖은 깔짚 교체\n곰팡이독소 흡착제 사용을 검토"},
]


def ensure_rules(db: Session, cid: int | None) -> None:
    """이 컨설팅사에 빠진 기본 규칙을 넣는다 (이미 있으면 사람이 고친 값을 그대로 둔다)."""
    have = set(db.scalars(select(WeatherRule.code).where(WeatherRule.consultancy_id == cid)))
    added = False
    for i, r in enumerate(DEFAULT_RULES):
        if r["code"] in have:
            continue
        db.add(WeatherRule(consultancy_id=cid, builtin=True, sort_order=i, source=r.get("source", "general"),
                           **{k: v for k, v in r.items() if k != "source"}))
        added = True
    if added:
        db.commit()


def rules_of(db: Session, cid: int | None, only_enabled: bool = True) -> list[WeatherRule]:
    ensure_rules(db, cid)
    q = select(WeatherRule).where(WeatherRule.consultancy_id == cid)
    if only_enabled:
        q = q.where(WeatherRule.enabled.is_(True))
    return list(db.scalars(q.order_by(WeatherRule.sort_order, WeatherRule.id)))


def values(w: WeatherDay) -> dict:
    v = {k: getattr(w, k) for k in ("t_min", "t_max", "t_mean", "rh_mean", "rh_max", "dew_mean", "precip_mm", "precip_hours", "wind_max")}
    v["spread"] = round(w.t_mean - w.dew_mean, 1) if w.t_mean is not None and w.dew_mean is not None else None
    v["diurnal"] = round(w.t_max - w.t_min, 1) if w.t_max is not None and w.t_min is not None else None
    return v


def day_ok(rule: WeatherRule, d: dt.date, v: dict) -> bool:
    if rule.months and d.month not in rule.months:
        return False
    if not rule.conditions:
        return False
    for c in rule.conditions:
        x = v.get(c.get("m"))
        op = OPS.get(c.get("op"))
        if x is None or op is None or not op(x, float(c.get("v"))):
            return False
    return True


def runs(rule: WeatherRule, days: list[WeatherDay]) -> list[list[WeatherDay]]:
    """규칙이 맞는 날이 min_days 이상 이어진 구간들 (날짜가 비면 끊김)."""
    out, cur = [], []
    for w in days:
        if day_ok(rule, w.date, values(w)) and (not cur or (w.date - cur[-1].date).days == 1):
            cur.append(w)
            continue
        if len(cur) >= max(1, rule.min_days):
            out.append(cur)
        cur = [w] if day_ok(rule, w.date, values(w)) else []
    if len(cur) >= max(1, rule.min_days):
        out.append(cur)
    return out


def summarize(run: list[WeatherDay]) -> dict:
    vs = [values(w) for w in run]

    def avg(k):
        xs = [v[k] for v in vs if v[k] is not None]
        return round(sum(xs) / len(xs), 1) if xs else None

    def total(k):
        xs = [v[k] for v in vs if v[k] is not None]
        return round(sum(xs), 1) if xs else None
    return {"days": len(run), "t_min": min((v["t_min"] for v in vs if v["t_min"] is not None), default=None),
            "t_max": max((v["t_max"] for v in vs if v["t_max"] is not None), default=None), "t_mean": avg("t_mean"),
            "rh_mean": avg("rh_mean"), "spread": avg("spread"), "diurnal": avg("diurnal"), "precip_mm": total("precip_mm"),
            "forecast_days": sum(1 for w in run if w.forecast)}


def rule_dict(r: WeatherRule) -> dict:
    return {"id": r.id, "code": r.code, "title": r.title, "level": r.level, "months": r.months, "min_days": r.min_days,
            "conditions": r.conditions, "reason": r.reason, "guidance": [g for g in (r.guidance or "").splitlines() if g.strip()],
            "source": r.source, "builtin": r.builtin, "enabled": r.enabled}


def evidence(db: Session, cid: int | None) -> dict[int, dict]:
    """규칙별 확인된 사례 수와 농장 수 (근거로 보여 줌)."""
    out = defaultdict(lambda: {"confirmed": 0, "review": 0, "farms": set()})
    for c in db.scalars(select(WeatherCase).where(WeatherCase.consultancy_id == cid, WeatherCase.rule_id.is_not(None))):
        e = out[c.rule_id]
        if c.status in ("confirmed", "review"):
            e[c.status] += 1
        if c.status == "confirmed":
            e["farms"].add(c.farm_id)
    return {k: {"confirmed": v["confirmed"], "review": v["review"], "farms": len(v["farms"])} for k, v in out.items()}


def outlook(db: Session, farm: Farm, today: dt.date | None = None, past: int = 20) -> dict:
    """농장 하나의 지난 3주·앞 7일 날씨와 지금 알릴 주의사항."""
    from .weather import point_of, series

    today = today or dt.date.today()
    p = point_of(farm)
    if not p:
        return {"engine": ENGINE_NAME, "point": None, "days": [], "warnings": [], "reason": "농장 위치나 지역이 없어 날씨를 볼 수 없습니다"}
    key, lat, lng, rough = p
    days = series(db, key, today - dt.timedelta(days=past), today + dt.timedelta(days=7))
    rules = rules_of(db, farm.consultancy_id)
    ev = evidence(db, farm.consultancy_id)
    mine = defaultdict(list)
    for c in db.scalars(select(WeatherCase).where(WeatherCase.farm_id == farm.id, WeatherCase.status == "confirmed")
                        .order_by(WeatherCase.start.desc())):
        mine[c.rule_id].append(c)
    warnings, flagged = [], defaultdict(list)
    for r in rules:
        for run in runs(r, days):
            start, end = run[0].date, run[-1].date
            if end < today - dt.timedelta(days=7):
                continue
            if start <= today <= end:
                phase = "now"
            elif start > today:
                phase = "soon"
            elif end < today:
                phase = "after"
            else:
                continue
            for w in run:
                flagged[w.date.isoformat()].append(r.code)
            last = mine.get(r.id, [])
            warnings.append({
                "rule": rule_dict(r), "phase": phase, "start": start.isoformat(), "end": end.isoformat(),
                "level": "info" if phase == "after" else r.level, "summary": summarize(run),
                "evidence": ev.get(r.id, {"confirmed": 0, "review": 0, "farms": 0}),
                "farm_cases": [{"start": c.start.isoformat(), "end": c.end.isoformat(), "note": c.note,
                                "summary": c.summary} for c in last[:2]],
            })
    order = {"now": 0, "soon": 1, "after": 2}
    lv = {"danger": 0, "warn": 1, "info": 2}
    warnings.sort(key=lambda w: (order[w["phase"]], lv.get(w["level"], 3), w["start"]))
    return {"engine": ENGINE_NAME, "point": key, "lat": lat, "lng": lng, "rough": rough, "today": today.isoformat(),
            "days": [{"date": w.date.isoformat(), "forecast": w.forecast, **values(w), "rules": flagged.get(w.date.isoformat(), [])}
                     for w in days],
            "warnings": warnings}


def alerts(db: Session, farm: Farm, today: dt.date | None = None) -> list[dict]:
    """대시보드 '오늘 확인할 것'에 넣을 날씨 주의 (지금·곧만)."""
    try:
        o = outlook(db, farm, today)
    except Exception:  # noqa: BLE001 — 날씨 문제로 대시보드가 깨지면 안 된다
        return []
    out = []
    for w in o["warnings"]:
        if w["phase"] == "after":
            continue
        s = w["summary"]
        md = lambda iso: iso[5:].replace("-", "/")  # noqa: E731
        when = (f"{md(w['start'])}부터 이어지는 중" + (f", {md(w['end'])}까지 예보" if w["end"] > o["today"] else "")) \
            if w["phase"] == "now" else f"{md(w['start'])}부터 예보"
        nums = " · ".join(x for x in [
            f"평균 습도 {s['rh_mean']:.0f}%" if s.get("rh_mean") is not None else "",
            f"기온−이슬점 {s['spread']:.1f}℃" if s.get("spread") is not None and w["rule"]["code"] == "winter_damp" else "",
            f"최고 {s['t_max']:.0f}℃" if s.get("t_max") is not None and w["rule"]["code"] in ("heat", "humid_heat") else "",
            f"최저 {s['t_min']:.0f}℃" if s.get("t_min") is not None and w["rule"]["code"] == "cold" else "",
        ] if x)
        tip = w["rule"]["guidance"][0] if w["rule"]["guidance"] else ""
        out.append({"level": w["level"], "house": None, "kind": "weather", "title": f"날씨: {w['rule']['title']}",
                    "detail": " · ".join(x for x in [when, nums, tip] if x)})
    return out


# ---------- 경험 쌓기 ----------

def farm_mortality(db: Session, farm_id: int, start: dt.date, end: dt.date) -> dict[dt.date, tuple[int, int]]:
    """날짜 → (폐사, 수수) 농장 합계 (수수가 있는 계사만)."""
    rows = db.execute(select(DailyRecord.date, func.sum(DailyRecord.mortality), func.sum(DailyRecord.bird_count))
                      .where(DailyRecord.farm_id == farm_id, DailyRecord.date >= start, DailyRecord.date <= end,
                             DailyRecord.bird_count.is_not(None), DailyRecord.bird_count > 0)
                      .group_by(DailyRecord.date)).all()
    return {d: (int(m or 0), int(b or 0)) for d, m, b in rows}


def effect(db: Session, farm_id: int, start: dt.date, end: dt.date) -> dict | None:
    """구간 동안·끝난 뒤 1주 폐사가 그 전 3주 평소보다 얼마나 늘었나 (만 수당 하루 폐사)."""
    m = farm_mortality(db, farm_id, start - dt.timedelta(days=21), end + dt.timedelta(days=7))
    base = [(d, x) for d, x in m.items() if d < start]
    win = sorted((d, x) for d, x in m.items() if start <= d <= end + dt.timedelta(days=7))
    if len(base) < 10 or len(win) < 5:
        return None
    b_rate = sum(x[0] for _, x in base) / max(1, sum(x[1] for _, x in base)) * 1e4
    w_rate = sum(x[0] for _, x in win) / max(1, sum(x[1] for _, x in win)) * 1e4
    peak, peak_d = 0.0, None
    for i in range(len(win) - 2):
        part = win[i:i + 3]
        r = sum(x[0] for _, x in part) / max(1, sum(x[1] for _, x in part)) * 1e4
        if r > peak:
            peak, peak_d = r, part[1][0]
    excess = sum(x[0] for _, x in win) - b_rate / 1e4 * sum(x[1] for _, x in win)
    return {"baseline_per10k": round(b_rate, 2), "window_per10k": round(w_rate, 2), "peak_per10k": round(peak, 2),
            "peak_date": peak_d.isoformat() if peak_d else None, "excess_deaths": round(excess),
            "ratio": round(peak / b_rate, 2) if b_rate else None}


def is_spike(e: dict | None) -> bool:
    return bool(e and e["baseline_per10k"] > 0 and e["peak_per10k"] >= 1.5 * e["baseline_per10k"]
                and e["window_per10k"] >= 1.2 * e["baseline_per10k"] and e["excess_deaths"] >= 50)


def learn(db: Session, today: dt.date | None = None) -> int:
    """지난 날씨 구간마다 농장 폐사가 늘었으면 확인할 후보 사례를 만든다 (이미 있는 구간은 건너뜀)."""
    from .weather import point_of, series, weather_farms

    today = today or dt.date.today()
    made = 0
    for farm in weather_farms(db):
        p = point_of(farm)
        first = db.scalar(select(func.min(DailyRecord.date)).where(DailyRecord.farm_id == farm.id))
        if not p or not first:
            continue
        # 오늘까지 본 뒤, 끝난 지 8일이 안 된 구간은 건너뛴다 (아직 이어지거나 폐사 영향이 다 안 나온 구간)
        days = [w for w in series(db, p[0], max(first, today - dt.timedelta(days=730)), today) if not w.forecast]
        if not days:
            continue
        have = {(c.rule_id, c.start) for c in db.scalars(select(WeatherCase).where(WeatherCase.farm_id == farm.id))}
        for r in rules_of(db, farm.consultancy_id):
            for run in runs(r, days):
                start, end = run[0].date, run[-1].date
                if (r.id, start) in have or end > today - dt.timedelta(days=8):
                    continue
                e = effect(db, farm.id, start, end)
                if not is_spike(e):
                    continue
                db.add(WeatherCase(consultancy_id=farm.consultancy_id, rule_id=r.id, farm_id=farm.id, start=start, end=end,
                                   status="review", effect="mortality", summary={"weather": summarize(run), "farm": e}))
                made += 1
    if made:
        db.commit()
    return made
