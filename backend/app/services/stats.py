"""계사별 '평소 범위' 통계: 기대값, 흔들림 폭, 이상 판정, 생산 예측, 형제 계사 비교.

경보는 고정 기준(예: 급수 −10%) 대신 그 계사의 평소 흔들림 폭에 맞춘다. 흔들림이 큰 계사에서
매일 울리고, 흔들림이 작은 계사에서 큰 변화를 놓치는 것을 막기 위해서다.

지표별 기대값
- 산란율: 품종 표준(주령) × 이 계군의 평소 수준(최근 7~14일, 실제÷표준의 중앙값).
  표준이 없는 주령이면 최근 7일 중앙값.
- 수당 음수·사료: 최근 7일 중앙값. 차이는 % 로 본다.
- 폐사: 최근 28일 폐사율(위쪽 10% 제외 평균)과 품종 표준 폐사율의 절반 중 큰 값 × 오늘 수수.
  하루 폐사는 수가 작고 들쭉날쭉해서 음이항 분포로 '이만큼 나올 확률'을 계산한다.

흔들림 폭 = 최근 56일 잔차의 MAD × 1.4826 (튀는 날에 덜 휘둘리는 표준편차). 14일이 안 쌓이면 기본값.
점수 z = 잔차 ÷ 흔들림 폭. 민감도에 따라 z 가 기준을 넘으면 주의·위험.

점등(산란동): 그 동이 전에 적던 점등 시간의 중앙값과 견준다. 평소 적는 값이 흔들리는 폭을 넘게 줄고 사흘 넘게 이어지면 알린다.
산란율이 서서히 떨어질 때는 그 무렵 점등이 바뀌었는지도 함께 알려 준다.

서서히 나빠짐(산란율): 2~6주 전 수준으로 본 기대값과의 차이를 CUSUM 으로 누적한다. 하루로는
기준을 넘지 않지만 2주 내내 조금씩 낮은 흐름을 잡는다.
"""
from __future__ import annotations

import datetime as dt
import math
from collections import defaultdict
from statistics import NormalDist, median

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, Flock, FlockLocation, House
from .flocks import age_days, flock_location_at, starting_count
from .metrics import compute
from .references import Resolver, used

ND = NormalDist()
METRICS = ("lay", "water", "feed", "mort")
LABEL = {"lay": "산란율", "water": "수당 음수", "feed": "수당 사료", "mort": "폐사"}
UNIT = {"lay": "%", "water": "mL", "feed": "g", "mort": "수"}
# 민감도 → (주의 z, 위험 z, CUSUM 경계)
SENS = {"low": (4.0, 5.5, 7.0), "normal": (3.0, 4.5, 5.0), "high": (2.5, 3.5, 4.0)}
# 서서히 나빠짐: 2~6주 전 수준보다 이만큼(%p) 넘게 낮은 날만 누적한다. 이보다 작은 차이는 실무상 의미가 적다
DRIFT_MIN = {"low": 2.0, "normal": 1.5, "high": 1.0}
DEFAULTS: dict = {
    "sensitivity": "normal",
    "metrics": {
        # fixed: 고정 기준 모드에서 쓰는 값. 산란율 %p 하락, 음수·사료 % 감소, 폐사 % (수수 대비 하루)
        "lay": {"mode": "auto", "fixed": 3.0},
        "water": {"mode": "auto", "fixed": 10.0},
        "feed": {"mode": "auto", "fixed": 8.0},
        "mort": {"mode": "auto", "fixed": 0.05},
    },
}
# 흔들림 폭 하한 (%p, %, %). 아주 고른 계사에서 작은 변화까지 경보하지 않도록.
# 보통 민감도(×3)에서 산란율 3%p, 음수 9%, 사료 7.5% 아래의 변화는 경보하지 않는다
FLOOR = {"lay": 1.0, "water": 3.0, "feed": 2.5}
DEFAULT_SIGMA = {"lay": 1.5, "water": 6.0, "feed": 4.0}  # 기록이 짧을 때
MIN_HIST = 14
MIN_MORT = 5  # 이보다 적은 폐사는 경보하지 않는다
OBSERVE_Z = 2.0  # 관찰: 경보는 아니지만 평소 흔들림의 2배를 넘는 날 (화면 표시용)


def settings_of(raw: dict | None) -> dict:
    """저장된 설정을 기본값과 합친다. 모르는 값은 버린다."""
    raw = raw or {}
    out = {"sensitivity": raw.get("sensitivity") if raw.get("sensitivity") in SENS else "normal", "metrics": {}}
    for m in METRICS:
        d = dict(DEFAULTS["metrics"][m])
        r = (raw.get("metrics") or {}).get(m) or {}
        if r.get("mode") in ("auto", "fixed", "off"):
            d["mode"] = r["mode"]
        try:
            f = float(r.get("fixed", d["fixed"]))
            if 0 < f < 100:
                d["fixed"] = f
        except (TypeError, ValueError):
            pass
        out["metrics"][m] = d
    out["light"] = "off" if raw.get("light") == "off" else "auto"
    return out


def _mad_sigma(xs: list[float]) -> float:
    m = median(xs)
    return 1.4826 * median([abs(x - m) for x in xs])


def _nb_sf(x: int, mu: float, phi: float) -> float:
    """P(X ≥ x), 평균 mu, 분산 phi·mu 인 음이항 (phi≈1 이면 포아송)."""
    if x <= 0:
        return 1.0
    if mu <= 0:
        return 0.0
    cdf = 0.0
    if phi <= 1.02:
        lp = -mu
        for k in range(x):
            cdf += math.exp(lp)
            lp += math.log(mu) - math.log(k + 1)
    else:
        r = mu / (phi - 1)
        lq, lp1 = math.log(1 / phi), math.log(1 - 1 / phi)
        base = r * lq - math.lgamma(r)
        for k in range(x):
            cdf += math.exp(base + math.lgamma(k + r) - math.lgamma(k + 1) + k * lp1)
    return max(1e-15, 1.0 - cdf)


def _nb_quantile(p_tail: float, mu: float, phi: float) -> int:
    """P(X ≥ k) ≤ p_tail 인 가장 작은 k."""
    k = max(0, int(mu))
    while _nb_sf(k, mu, phi) > p_tail and k < 100000:
        k += 1
    return k


def _std_daily_mort(curve, week: float) -> float | None:
    from .references import standard

    a, b = standard(curve, "mort_cum", week), standard(curve, "mort_cum", week + 1)
    if a is None or b is None:
        return None
    return max(0.0, (b - a) / 7 / 100)


def _values(recs: list[DailyRecord], metric: str) -> list[tuple[dt.date, float, DailyRecord]]:
    out = []
    for r in recs:
        if metric == "mort":
            if r.mortality is not None and r.bird_count:
                out.append((r.date, float(r.mortality), r))
            continue
        m = compute(r)
        v = {"lay": m.get("lay_rate"), "water": m.get("water_per_bird_ml"), "feed": m.get("feed_per_bird_g")}[metric]
        if v is not None and v > 0:
            out.append((r.date, float(v), r))
    return out


def _fixed_series(vals: list[tuple[dt.date, float, DailyRecord]], metric: str) -> bool:
    """사료·음수를 매일 같은 값으로 적는 계사 (측정이 아니라 정량 기록). 이런 값으로는 이상을 볼 수 없다."""
    raw = [getattr(r, "feed_kg" if metric == "feed" else "water_l") for _, _, r in vals[-28:]]
    raw = [x for x in raw if x]
    if len(raw) < 14:
        return False
    same = sum(1 for a, b in zip(raw, raw[1:]) if abs(a - b) < 1e-9)
    return same / (len(raw) - 1) >= 0.7


def analyze(recs: list[DailyRecord], flock: Flock, refs, metric: str, cfg: dict) -> dict:
    """한 계사·한 지표의 날짜별 기대값·범위·판정. recs 는 현재 계군 기간의 기록(날짜 오름차순).

    refs: references.Resolver (또는 None). 주령에 따른 자연스러운 변화는 그 계군의 기준 곡선 모양으로 보정하고,
    기준이 없으면 최근 실제 값만으로 본다."""
    from .references import standard

    breed = refs.of(flock) if refs is not None else None  # 이 계군의 기준 곡선 (출처 있는 DB 값)

    mc = cfg["metrics"][metric]
    kw, kd, h = SENS[cfg["sensitivity"]]
    vals = _values(recs, metric)
    out: dict = {"metric": metric, "label": LABEL[metric], "unit": UNIT[metric], "mode": mc["mode"], "points": [],
                 "status": "none", "sigma": None}
    if len(vals) < 5:
        return out
    # 매일 같은 값으로 적는 계사: 흔들림 폭이 없으니 고정 기준으로만 본다 (큰 변화는 알린다)
    flat = metric in ("water", "feed") and _fixed_series(vals, metric)
    if flat and mc["mode"] == "auto":
        mc = {**mc, "mode": "fixed"}
    out["flat"] = flat

    resid: list[tuple[dt.date, float]] = []  # (날짜, 잔차) — 흔들림 폭 계산용
    cusum, run_start = 0.0, None
    pts = []
    for i, (d, v, r) in enumerate(vals):
        prior = [(dd, vv, rr) for dd, vv, rr in vals[max(0, i - 40):i] if (d - dd).days <= 28]
        p: dict = {"date": d.isoformat(), "value": round(v, 2)}
        week = age_days(flock, d) / 7
        if metric == "mort":
            p.update(_mort_point(prior, v, r, breed, week, mc, kw, kd))
            pts.append(p)
            continue
        if metric == "lay":
            win = 7 if week < 26 else 14
            near = [(dd, vv) for dd, vv, _ in prior if (d - dd).days <= win]
            if len(near) < 4:
                pts.append(p)
                continue
            s = standard(breed, "lay", week)
            stds = [standard(breed, "lay", age_days(flock, dd) / 7) for dd, _ in near]
            if s and all(stds):
                lvl = median([vv / ss for (_, vv), ss in zip(near, stds)])
                exp = s * lvl
            else:
                exp = median([vv for _, vv in near])
            e = v - exp
        else:
            near = [vv for dd, vv, _ in prior if (d - dd).days <= 7]
            if len(near) < 4:
                pts.append(p)
                continue
            exp = median(near)
            e = (v / exp - 1) * 100
        hist = [x for dd, x in resid if (d - dd).days <= 56]
        learning = len(hist) < MIN_HIST
        sig = DEFAULT_SIGMA[metric] if learning else max(FLOOR[metric], _mad_sigma(hist))
        resid.append((d, e))
        z = e / sig
        # 평소 범위를 아직 못 배운 동안(14일 미만)은 고정 기준으로 본다. 새 계군도 큰 변화는 바로 알린다
        if mc["mode"] == "fixed" or (mc["mode"] == "auto" and learning):
            if metric == "lay":
                base = sum(vv for _, vv in near) / len(near)
                e_fixed, lo = v - base, base - mc["fixed"]
                flag = "danger" if e_fixed <= -2 * mc["fixed"] else "warn" if e_fixed <= -mc["fixed"] else None
                exp_show, hi = base, base + mc["fixed"]
            else:
                base = sum(near) / len(near)
                e_fixed = (v / base - 1) * 100
                flag = "danger" if e_fixed <= -2 * mc["fixed"] else "warn" if e_fixed <= -mc["fixed"] else None
                exp_show, lo, hi = base, base * (1 - mc["fixed"] / 100), base * (1 + mc["fixed"] / 100)
        else:
            flag = None
            if mc["mode"] == "auto" and not learning:
                flag = "danger" if z <= -kd else "warn" if z <= -kw else None
            exp_show = exp
            if metric == "lay":
                lo, hi = exp - kw * sig, exp + kw * sig
            else:
                lo, hi = exp * (1 - kw * sig / 100), exp * (1 + kw * sig / 100)
        p.update({"expected": round(exp_show, 2), "lo": round(lo, 2), "hi": round(hi, 2), "z": round(z, 2),
                  "sigma": round(sig, 2), "learning": learning})
        # 서서히 나빠짐: 2~6주 전 수준 기준
        if metric == "lay" and mc["mode"] == "auto" and not learning:
            s = standard(breed, "lay", week)
            old = [(dd, vv) for dd, vv, _ in vals[max(0, i - 60):i] if 15 <= (d - dd).days <= 42
                   and age_days(flock, dd) >= 28 * 7]  # 산란이 오르는 때는 기준 대비 비율이 크게 출렁여 평소 수준이 못 된다
            olds = [standard(breed, "lay", age_days(flock, dd) / 7) for dd, _ in old]
            if s and len(old) >= 10 and all(olds):
                lvl_old = median([vv / ss for (_, vv), ss in zip(old, olds)])
                gap = v - s * lvl_old
                cusum = max(0.0, cusum + (-gap - DRIFT_MIN[cfg["sensitivity"]]) / sig)
                if cusum == 0:
                    run_start = None
                elif run_start is None:
                    run_start = d
                p["drift_gap"] = round(v - s * lvl_old, 2)
                if cusum > h and flag is None and gap < 0:
                    flag = "drift"
                    p["drift_since"] = run_start.isoformat() if run_start else None
            else:
                cusum, run_start = 0.0, None
        if flag:
            p["flag"] = flag
        elif mc["mode"] == "auto" and not learning and z <= -OBSERVE_Z:
            p["observe"] = True  # 경보는 아니고 지켜볼 정도 (평소 흔들림의 2배 넘게 낮음)
        pts.append(p)
    out["points"] = pts
    last = pts[-1]
    if mc["mode"] == "off":
        out["status"] = "off"
    elif flat and not last.get("flag"):
        out["status"] = "fixed"
    elif "expected" not in last and metric != "mort":
        out["status"] = "learning"
    elif last.get("learning") and not last.get("flag"):
        out["status"] = "learning"
    else:
        out["status"] = last.get("flag") or "ok"
    out["sigma"] = last.get("sigma")
    return out


def _mort_point(prior, x: float, r: DailyRecord, breed, week: float, mc: dict, kw: float, kd: float) -> dict:
    birds = r.bird_count or 0
    if mc["mode"] == "fixed":
        pct = x / birds * 100 if birds else 0
        flag = None
        if x >= MIN_MORT:
            flag = "danger" if pct >= 2 * mc["fixed"] else "warn" if pct >= mc["fixed"] else None
        out = {"expected": None, "lo": 0, "hi": round(birds * mc["fixed"] / 100, 1)}
        if flag:
            out["flag"] = flag
        return out
    counts = [(vv, rr.bird_count) for _, vv, rr in prior if rr.bird_count]
    if not birds:
        return {"learning": True}
    if len(counts) < 10:
        # 기록이 짧은 동안은 고정 기준(수수 대비 하루 %)으로
        out = _mort_point(prior, x, r, breed, week, {**mc, "mode": "fixed"}, kw, kd) if mc["mode"] == "auto" else {}
        out["learning"] = True
        return out
    rates = sorted(c / b for c, b in counts)
    keep = rates[: max(1, len(rates) - math.ceil(len(rates) * 0.1))]
    rate = sum(keep) / len(keep)
    floor = _std_daily_mort(breed, week)
    rate = max(rate, (floor or 0.00002) * 0.5)
    mu = rate * birds
    cs = [c for c, _ in counts]
    mean = sum(cs) / len(cs)
    var = sum((c - mean) ** 2 for c in cs) / max(1, len(cs) - 1)
    phi = min(10.0, max(1.0, var / mean)) if mean > 0 else 1.0
    xi = int(round(x))
    p_tail = _nb_sf(xi, mu, phi) if xi > mu else 1.0
    z = min(8.0, ND.inv_cdf(1 - p_tail)) if p_tail < 0.5 else 0.0
    flag = None
    if mc["mode"] == "auto" and xi >= MIN_MORT:
        flag = "danger" if z >= kd else "warn" if z >= kw else None
    out = {"expected": round(mu, 1), "lo": 0, "hi": _nb_quantile(1 - ND.cdf(kw), mu, phi), "z": round(z, 2),
           "p": p_tail, "learning": False}
    if flag:
        out["flag"] = flag
    elif mc["mode"] == "auto" and xi >= 3 and z >= OBSERVE_Z:
        out["observe"] = True
    return out


# ---------------------------------------------------------------- 계사 데이터 모으기

def current_houses(db: Session, farm: Farm, as_of: dt.date, lookback: int = 150) -> list[dict]:
    """활성 계사마다 지금 계군과 그 계군 기간의 기록."""
    since = as_of - dt.timedelta(days=lookback)
    recs = (db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= since,
                                         DailyRecord.date <= as_of).order_by(DailyRecord.date).all())
    by_house: dict[int, list[DailyRecord]] = defaultdict(list)
    for r in recs:
        by_house[r.house_id].append(r)
    out = []
    for h in sorted([h for h in farm.houses if h.active], key=lambda h: (h.sort_order or 0, h.id)):
        loc = flock_location_at(db, h.id, as_of)
        if not loc:
            continue
        flock = db.get(Flock, loc.flock_id)
        if not flock or (flock.status == "closed" and flock.closed_on and flock.closed_on < as_of):
            continue
        hr = [r for r in by_house.get(h.id, []) if r.date >= loc.from_date]
        out.append({"house": h, "loc": loc, "flock": flock, "recs": hr})
    return out


def as_of_date(db: Session, farm: Farm, today: dt.date) -> dt.date | None:
    r = (db.query(DailyRecord.date).filter(DailyRecord.farm_id == farm.id, DailyRecord.date <= today)
         .order_by(DailyRecord.date.desc()).first())
    return r[0] if r else None


def house_metrics(item: dict, breed, cfg: dict) -> dict[str, dict]:
    laying = item["house"].kind == "laying"
    return {m: analyze(item["recs"], item["flock"], breed, m, cfg) for m in METRICS if laying or m != "lay"}


# ---------------------------------------------------------------- 점등

def light_shift(recs: list[DailyRecord], pivot: dt.date, kw: float = 3.0) -> dict | None:
    """pivot 앞 3주와 pivot 부터의 점등 시간(중앙값)을 견준다. 기록이 모자라면 None.

    change: 바뀐 시간 수. 평소 흔들림(MAD) 의 kw 배 안이면 0 으로 본다. since: 줄거나 는 값이 이어지기 시작한 날."""
    vals = [(r.date, float(r.light_hours)) for r in recs if r.light_hours]
    old = [v for d, v in vals if pivot - dt.timedelta(days=21) <= d < pivot]
    new = [(d, v) for d, v in vals if d >= pivot]
    if len(old) < 5 or len(new) < 3:
        return None
    a, b, wobble = median(old), median([v for _, v in new]), kw * _mad_sigma(old)
    out = {"before": round(a, 2), "after": round(b, 2), "change": 0.0, "since": None}
    if round(abs(b - a) * 60) == 0 or abs(b - a) <= wobble:
        return out
    out["change"] = round(b - a, 2)
    for d, v in reversed([x for x in vals if x[0] >= pivot - dt.timedelta(days=21)]):
        if (v - a) * (b - a) <= 0 or abs(v - a) <= wobble:
            break
        out["since"] = d.isoformat()
    return out


def _light_now(recs: list[DailyRecord], as_of: dt.date, kw: float) -> dict | None:
    """최근 사흘의 점등이 그 앞 3주보다 줄었는지."""
    days = [r.date for r in recs if r.light_hours and r.date <= as_of][-3:]
    if len(days) < 3 or (as_of - days[0]).days > 7:
        return None
    s = light_shift([r for r in recs if r.date <= as_of], days[0], kw)
    return s if s and s["change"] < 0 and s["since"] and s["since"] <= days[0].isoformat() else None  # 사흘 내내


def hours_text(h: float) -> str:
    m = round(h * 60)
    return f"{m // 60}시간" + (f" {m % 60}분" if m % 60 else "")


# ---------------------------------------------------------------- 경보 (아침 브리핑에서 씀)

def alerts_for(item: dict, res: dict[str, dict], as_of: dt.date, cfg: dict | None = None) -> list[dict]:
    """마지막 날 판정을 경보 문장으로. 브리핑의 alert 형식(level, house, kind, title, detail)."""
    out = []
    hname = item["house"].name
    day = as_of.isoformat()
    cfg = cfg or settings_of(None)
    kw = SENS[cfg["sensitivity"]][0]
    dark = _light_now(item["recs"], as_of, kw) if item["house"].kind == "laying" and cfg["light"] != "off" else None
    if dark:
        out.append({"level": "warn", "house": hname, "kind": "light",
                    "title": f"점등 시간이 {hours_text(dark['before'])}에서 {hours_text(dark['after'])}으로 줄었습니다",
                    "detail": f"{dark['since'][5:].replace('-', '/')}부터입니다. 일부러 줄인 것이 아니면 점등 타이머를 확인하세요"})
    for m, a in res.items():
        if not a["points"]:
            continue
        p = a["points"][-1]
        if p["date"] != day or not p.get("flag"):
            continue
        f = p["flag"]
        level = "danger" if f == "danger" else "warn"
        v, exp, sig = p["value"], p.get("expected"), p.get("sigma")
        fixed = a["mode"] == "fixed" or a.get("flat") or bool(p.get("learning"))  # 배우는 중에는 고정 기준으로 판정했다
        if m == "lay":
            if f == "drift":
                since = p.get("drift_since")
                gap = p.get("drift_gap")
                light = light_shift(item["recs"], dt.date.fromisoformat(since), kw) if since else None
                if light is None:
                    lit = ""
                elif light["change"]:
                    lit = f". 그 무렵 점등이 {hours_text(light['before'])}에서 {hours_text(light['after'])}으로 {'줄었습니다' if light['change'] < 0 else '늘었습니다'}"
                else:
                    lit = ". 그동안 점등 시간은 그대로였습니다"
                out.append({"level": "warn", "house": hname, "kind": "lay_drift", "title": "산란율이 서서히 떨어지고 있습니다",
                            "detail": f"{since[5:].replace('-', '/') if since else '최근'}부터 2~6주 전 성적(주령 보정)보다 낮게 이어집니다"
                                      + (f". 오늘은 {-gap:.1f}%p 낮음" if gap is not None and gap < 0 else "") + lit})
                continue
            out.append({"level": level, "house": hname, "kind": "lay",
                        "title": f"산란율 {v:.1f}% · 예상보다 {exp - v:.1f}%p 낮음",
                        "detail": (f"지난 7일 평균 {exp:.1f}%, 설정 기준 {exp - p['lo']:.1f}%p"
                                   if fixed else f"예상 {exp:.1f}%. 이 동의 평소 흔들림은 ±{sig:.1f}%p 입니다")})
        elif m in ("water", "feed"):
            d = (v / exp - 1) * 100
            what = "수당 음수" if m == "water" else "수당 사료"
            tail = " 급수 감소는 질병의 첫 신호일 수 있습니다." if m == "water" else ""
            out.append({"level": level, "house": hname, "kind": "water" if m == "water" else "feed_intake",
                        "title": f"{what} {v:.0f}{UNIT[m]} · 예상보다 {abs(d):.0f}% 적음",
                        "detail": (f"지난 7일 평균 {exp:.0f}{UNIT[m]}." if fixed else
                                   f"예상 {exp:.0f}{UNIT[m]}, 이 동의 평소 흔들림 ±{sig:.1f}%.") + tail})
        elif m == "mort":
            birds = item["recs"][-1].bird_count if item["recs"] else None
            pct = v / birds * 100 if birds else None
            if fixed:
                detail = f"수수 대비 {pct:.2f}%" if pct is not None else ""
            else:
                odds = p.get("p")
                detail = f"평소라면 하루 {exp:.0f}수 안팎" + (f", 이만큼 나올 확률은 {_odds(odds)}" if odds else "")
            out.append({"level": level, "house": hname, "kind": "mort", "title": f"폐사 {v:.0f}수", "detail": detail})
    return out


def _odds(p: float) -> str:
    if p <= 0:
        return "매우 낮음"
    n = 1 / p
    if n >= 1_000_000:
        return "100만 분의 1 미만"
    for step in (100000, 10000, 1000, 100, 10):
        if n >= step:
            return f"약 {round(n / step) * step:,.0f}분의 1"
    return f"약 {n:.0f}분의 1"


def preview(db: Session, farm: Farm, breed, cfg: dict, as_of: dt.date, days: int = 90) -> dict:
    """이 설정이면 지난 days 일 동안 경보가 몇 번 났을지 (지표별, 계사 합계)."""
    cut = (as_of - dt.timedelta(days=days)).isoformat()
    counts = {m: 0 for m in METRICS}
    house_days = {m: 0 for m in METRICS}
    for item in current_houses(db, farm, as_of, lookback=days + 120):
        for m, a in house_metrics(item, breed, cfg).items():
            prev_drift = False
            for p in a["points"]:
                if p["date"] < cut:
                    prev_drift = p.get("flag") == "drift"
                    continue
                house_days[m] += 1
                f = p.get("flag")
                if f == "drift":
                    if not prev_drift:
                        counts[m] += 1
                    prev_drift = True
                    continue
                prev_drift = False
                if f:
                    counts[m] += 1
    return {m: {"alerts": counts[m], "house_days": house_days[m],
                "per_house_month": round(counts[m] / house_days[m] * 30, 1) if house_days[m] else None}
            for m in METRICS}


# ---------------------------------------------------------------- 생산 예측

def lay_beyond(curve, week: float) -> float | None:
    """기준 산란율. 기준표가 끝난 뒤(노계)는 0으로 떨어뜨리지 않고 표 끝 8주의 기울기를 이어 간다."""
    from .references import standard

    v = standard(curve, "lay", week)
    if v is not None or curve is None or not curve.points.get("lay"):
        return v
    end = max(p[0] for p in curve.points["lay"])
    if week < end:
        return None
    z, a = standard(curve, "lay", end), standard(curve, "lay", end - 8)
    if z is None:
        return None
    return max(0.0, z + (min(0.0, (z - a) / 8) if a is not None else 0.0) * (week - end))


def curve_end(curve) -> float | None:
    """기준 산란율이 몇 주령까지 있는지."""
    pts = curve.points.get("lay") if curve else None
    return max(p[0] for p in pts) if pts else None


def _forecast_house(item: dict, refs, origin: dt.date, days: int) -> list[float] | None:
    """origin 까지의 기록으로 다음 days 일 산란수를 예측. 표준 곡선 × 계군 수준 × 남은 수수."""
    flock = item["flock"]
    breed = refs.of(flock) if refs is not None else None  # 기준 곡선이 없으면 예측하지 않는다
    if breed is None:
        return None
    recs = [r for r in item["recs"] if r.date <= origin]
    lays = [(r.date, compute(r).get("lay_rate"), r.bird_count) for r in recs[-28:]]
    lays = [(d, v, b) for d, v, b in lays if v and b]
    if len(lays) < 10:
        return None
    # 산란 초기(28주 전)는 표준 곡선을 따라잡는 중이라 최근 7일 수준만 쓴다. 그 뒤는 28일 중앙값
    young = age_days(flock, origin) / 7 < 28
    use = lays[-7:] if young else lays
    ratios = [v / s for d, v, _ in use if (s := lay_beyond(breed, age_days(flock, d) / 7))]
    if len(ratios) < (5 if young else 10):
        return None
    lvl = median(ratios)
    if age_days(flock, origin) / 7 < 24:
        lvl = max(lvl, 1.0)  # 산란이 막 올라오는 중: 표준 곡선을 따라잡는다고 본다
    birds = float(lays[-1][2])
    morts = [(r.mortality or 0) / r.bird_count for r in recs[-28:] if r.bird_count]
    dr = min(0.003, sum(morts) / len(morts)) if morts else 0.0
    out = []
    for k in range(1, days + 1):
        d = origin + dt.timedelta(days=k)
        birds *= 1 - dr
        s = lay_beyond(breed, age_days(flock, d) / 7) or 0
        out.append(birds * s * lvl / 100)
    return out


def forecast(items: list[dict], breed, as_of: dt.date, weeks: int = 8) -> dict:
    from .references import standard

    rows = []
    total = [0.0] * weeks
    for it in items:
        if it["house"].kind != "laying":
            continue
        f = _forecast_house(it, breed, as_of, weeks * 7)
        if not f:
            continue
        wk = [round(sum(f[i * 7:(i + 1) * 7])) for i in range(weeks)]
        for i, v in enumerate(wk):
            total[i] += v
        last7 = [compute(r).get("total_eggs") or 0 for r in it["recs"] if (as_of - r.date).days < 7]
        rows.append({"house": it["house"].name, "house_id": it["house"].id, "weeks": wk,
                     "last_week": sum(last7), "age_weeks": age_days(it["flock"], as_of) // 7, "age_days": age_days(it["flock"], as_of), "flock_code": it["flock"].code,
                     "onset": age_days(it["flock"], as_of) / 7 < 24})
    starts = [(as_of + dt.timedelta(days=1 + 7 * i)).isoformat() for i in range(weeks)]
    # 지난 8주 실제 (산란 계사 합계, 7일 단위로 as_of 에서 거꾸로)
    hist_starts, hist = [], []
    for i in range(weeks, 0, -1):
        a, b = as_of - dt.timedelta(days=7 * i - 1), as_of - dt.timedelta(days=7 * (i - 1))
        tot = 0
        for it in items:
            if it["house"].kind == "laying":
                tot += sum(compute(r).get("total_eggs") or 0 for r in it["recs"] if a <= r.date <= b)
        hist_starts.append(a.isoformat())
        hist.append(tot)
    # 지난 기록으로 맞혀 보기: 4주 전·8주 전 … 시점에서 다음 28일 합계를 예측해 실제와 비교
    checks = []
    for m in range(1, 7):
        origin = as_of - dt.timedelta(days=28 * m)
        pred = act = 0.0
        n = 0
        for it in items:
            if it["house"].kind != "laying":
                continue
            f = _forecast_house(it, breed, origin, 28)
            actual = [compute(r).get("total_eggs") for r in it["recs"] if origin < r.date <= origin + dt.timedelta(days=28)]
            actual = [a for a in actual if a]
            if not f or len(actual) < 26:
                continue
            pred += sum(f[:len(actual)])
            act += sum(actual)
            n += 1
        if n and act:
            checks.append({"origin": origin.isoformat(), "predicted": round(pred), "actual": round(act),
                           "error_pct": round((pred - act) / act * 100, 1), "houses": n})
    mape = round(sum(abs(c["error_pct"]) for c in checks) / len(checks), 1) if checks else None
    return {"week_starts": starts, "total": [round(v) for v in total], "houses": rows, "checks": checks, "mape": mape,
            "history_starts": hist_starts, "history": hist,
            "last_week_total": sum(r["last_week"] for r in rows)}


# ---------------------------------------------------------------- 형제 계사 비교

def siblings(db: Session, items: list[dict], breed, as_of: dt.date) -> list[dict]:
    """같은 날(±3일) 들어온 계군을 가진 계사끼리 최근 28일 성적을 나란히."""
    from .references import standard

    groups: list[list[dict]] = []
    for it in sorted(items, key=lambda x: x["flock"].placed_on):
        if groups and abs((it["flock"].placed_on - groups[-1][0]["flock"].placed_on).days) <= 3:
            groups[-1].append(it)
        else:
            groups.append([it])
    out = []
    for g in groups:
        if len(g) < 2:
            continue
        rows = []
        for it in g:
            recent = [r for r in it["recs"] if (as_of - r.date).days < 28]
            ms = [compute(r) for r in recent]

            def avg(key):
                xs = [m.get(key) for m in ms if m.get(key)]
                return round(sum(xs) / len(xs), 1) if xs else None

            lay = avg("lay_rate")
            s = standard(breed.of(it["flock"], it["house"].id) if breed is not None else None, "lay", age_days(it["flock"], as_of) / 7) if it["house"].kind == "laying" else None
            start = starting_count(db, it["loc"]) or 0
            # 전입 후 손실은 계군 기간 전체로 (it["recs"] 는 최근 몇 달만 담고 있다)
            dead = (db.query(func.coalesce(func.sum(DailyRecord.mortality), 0))
                    .filter(DailyRecord.house_id == it["house"].id, DailyRecord.date >= it["loc"].from_date,
                            DailyRecord.date <= as_of).scalar()) or 0
            dead28 = sum((r.mortality or 0) for r in recent)
            birds = recent[-1].bird_count if recent and recent[-1].bird_count else None
            rows.append({"house": it["house"].name, "house_id": it["house"].id, "lay": lay,
                         "lay_vs_std": round(lay - s, 1) if lay is not None and s else None,
                         "feed_g": avg("feed_per_bird_g"), "water_ml": avg("water_per_bird_ml"),
                         "mort28_pct": round(dead28 / birds * 100, 2) if birds else None,
                         "loss_pct": round(dead / start * 100, 1) if start else None, "birds": birds})
        flags = []
        names = {"feed_g": "수당 사료", "water_ml": "수당 음수"}
        for key, kind, th in (("lay", "abs", 3.0), ("feed_g", "rel", 8.0), ("water_ml", "rel", 10.0),
                              ("mort28_pct", "mult", 2.0)):
            have = [r for r in rows if r[key] is not None]
            if len(have) < 2:
                continue
            for r in have:
                # 비교 기준: 3동 이상이면 나머지의 중앙값, 2동이면 상대 동
                others = [o[key] for o in have if o is not r]
                ref = median(others)
                who = "다른 동 중앙값" if len(others) > 1 else next(o["house"] for o in have if o is not r)
                v = r[key]
                if kind == "abs" and v - ref <= -th:
                    flags.append({"house": r["house"], "key": key, "text": f"산란율이 {who}보다 {ref - v:.1f}%p 낮음"})
                elif kind == "rel" and ref and (v / ref - 1) * 100 >= th * (1 if len(others) > 1 else 1.5):
                    flags.append({"house": r["house"], "key": key,
                                  "text": f"{names[key]}가 {who}보다 {(v / ref - 1) * 100:.0f}% 많음"})
                elif kind == "rel" and ref and len(others) > 1 and (1 - v / ref) * 100 >= th:
                    flags.append({"house": r["house"], "key": key,
                                  "text": f"{names[key]}가 {who}보다 {(1 - v / ref) * 100:.0f}% 적음"})
                elif kind == "mult" and ref and v >= th * ref and v - ref >= 0.3:
                    flags.append({"house": r["house"], "key": key, "text": f"최근 28일 폐사가 {who}의 {v / ref:.1f}배"})
        f0 = g[0]["flock"]
        out.append({"placed_on": f0.placed_on.isoformat(), "age_weeks": age_days(f0, as_of) // 7, "age_days": age_days(f0, as_of),
                    "houses": rows, "flags": flags})
    return out


# ---------------------------------------------------------------- 대시보드

def _events(db: Session, it: dict, cut: str, as_of: dt.date) -> list[dict]:
    """차트에 표시할 일: 접종, 투약(시작~끝), 전입. 범위 밖 변동의 원인을 함께 보려고."""
    from ..models import MedicationLog, Vaccination, Vaccine

    start = dt.date.fromisoformat(cut)
    out = []
    hid, fid = it["house"].id, it["flock"].id
    vs = (db.query(Vaccination, Vaccine.name).join(Vaccine, Vaccine.id == Vaccination.vaccine_id)
          .filter(Vaccination.flock_id == fid, Vaccination.date >= start, Vaccination.date <= as_of).all())
    for v, name in vs:
        if v.house_id in (None, hid):
            out.append({"date": v.date.isoformat(), "kind": "vacc", "label": name})
    for m in db.query(MedicationLog).filter(MedicationLog.farm_id == it["house"].farm_id,
                                            MedicationLog.end_date >= start, MedicationLog.start_date <= as_of).all():
        if hid in (m.house_ids or []):
            out.append({"date": max(m.start_date, start).isoformat(), "end": m.end_date.isoformat(), "kind": "med",
                        "label": m.medicine_name})
    if it["loc"].from_date >= start:
        out.append({"date": it["loc"].from_date.isoformat(), "kind": "move", "label": "전입"})
    return sorted(out, key=lambda e: e["date"])


def dashboard(db: Session, farm: Farm, breed, cfg: dict, today: dt.date, days: int = 90) -> dict:
    as_of = as_of_date(db, farm, today)
    if not as_of:
        return {"as_of": None, "houses": [], "forecast": None, "siblings": [], "settings": cfg}
    items = current_houses(db, farm, as_of, lookback=days + 120)
    cut = (as_of - dt.timedelta(days=days)).isoformat()
    houses = []
    for it in items:
        res = house_metrics(it, breed, cfg)
        alerts = alerts_for(it, res, as_of, cfg)  # 점의 보조 값(흔들림 폭 등)을 지우기 전에
        metrics = {}
        for m, a in res.items():
            pts = [p for p in a["points"] if p["date"] >= cut]
            for p in pts:
                for k in ("learning", "sigma", "p", "observe"):
                    p.pop(k, None)
            metrics[m] = {"label": a["label"], "unit": a["unit"], "status": a["status"], "sigma": a["sigma"],
                          "mode": a["mode"], "points": pts,
                          "flags": sum(1 for p in pts if p.get("flag"))}
        houses.append({"house_id": it["house"].id, "house": it["house"].name, "kind": it["house"].kind,
                       "events": _events(db, it, cut, as_of),
                       "flock": it["flock"].name, "flock_code": it["flock"].code, "age_weeks": age_days(it["flock"], as_of) // 7,
                       "age_days": age_days(it["flock"], as_of),
                       "birds": it["recs"][-1].bird_count if it["recs"] else None, "metrics": metrics,
                       "alerts": alerts})
    fc = forecast(items, breed, as_of)
    sib = siblings(db, items, breed, as_of)
    return {"as_of": as_of.isoformat(), "days": days, "houses": houses, "forecast": fc, "siblings": sib, "settings": cfg,
            "references": used(breed) if isinstance(breed, Resolver) else []}


# ---------------------------------------------------------------- 이상 신호 요약 (농장 홈 히트맵, 반석 홈 우선순위)
# 상태 단계: 정상 → 관찰 → 주의 → 긴급. 미입력은 정상이 아니라 '판정 보류'다.
LEVELS = ("ok", "observe", "warn", "danger")
RANK = {"missing": -1, "ok": 0, "observe": 1, "warn": 2, "danger": 3}
NEXT_ACTION = {
    "mort": "폐사 원인 확인, 부검 의뢰 검토",
    "water": "급수 라인·음수기 점검",
    "feed_intake": "급이기·사료 상태 점검",
    "lay": "산란 추이·사료·환기 확인",
    "lay_drift": "최근 2~6주 추세 검토",
    "light": "점등 타이머 확인",
    "data": "수수(분모) 기록 확인",
    "missing": "기록 입력 요청",
}


def _point_level(p: dict) -> str:
    f = p.get("flag")
    if f == "danger":
        return "danger"
    if f in ("warn", "drift"):
        return "warn"
    if p.get("observe"):
        return "observe"
    return "ok"


_cache: dict = {}


def farm_signals(db: Session, farm: Farm, breed, cfg: dict, today: dt.date, days: int = 14) -> dict:
    """농장의 계사별 최근 days 일 상태와 농장 등급·근거·다음 조치.

    같은 농장·같은 마지막 기록·같은 설정이면 1분 동안 다시 계산하지 않는다 (반석 홈이 농장 수만큼 부른다)."""
    import json
    import time

    last = db.query(func.max(DailyRecord.updated_at), func.count(DailyRecord.id)).filter(DailyRecord.farm_id == farm.id).one()
    from ..demo_mode import is_demo

    key = (is_demo(), farm.id, today, days, json.dumps(cfg, sort_keys=True), str(last))
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    out = _farm_signals(db, farm, breed, cfg, today, days)
    if len(_cache) > 200:
        _cache.clear()
    _cache[key] = (time.time(), out)
    return out


def _farm_signals(db: Session, farm: Farm, breed, cfg: dict, today: dt.date, days: int) -> dict:
    as_of = as_of_date(db, farm, today)
    dates = [(today - dt.timedelta(days=days - 1 - i)).isoformat() for i in range(days)]
    if not as_of:
        return {"as_of": None, "stale_days": None, "dates": dates, "houses": [], "level": "missing",
                "evidence": [], "action": NEXT_ACTION["missing"], "counts": {}}
    items = current_houses(db, farm, as_of, lookback=days + 110)
    houses = []
    evidence: list[dict] = []
    for it in items:
        res = house_metrics(it, breed, cfg)
        by_date: dict[str, str] = {}
        why: dict[str, list[str]] = defaultdict(list)
        reasons: dict[str, list[dict]] = defaultdict(list)
        recorded = {r.date.isoformat() for r in it["recs"]}
        for m, a in res.items():
            for p in a["points"]:
                if p["date"] < dates[0]:
                    continue
                lv = _point_level(p)
                if RANK[lv] > RANK[by_date.get(p["date"], "ok")]:
                    by_date[p["date"]] = lv
                if lv != "ok":
                    why[p["date"]].append(f"{LABEL[m]} {_short(m, p)}")
                    reasons[p["date"]].append(_reason(m, p, lv))
        alerts = alerts_for(it, res, as_of, cfg)
        for a in alerts:  # 점등은 지표 선이 없으므로 칸 색과 이유를 여기서 맞춘다
            if a["kind"] == "light":
                by_date[as_of.isoformat()] = max(by_date.get(as_of.isoformat(), "ok"), "warn", key=RANK.get)
                why[as_of.isoformat()].append(a["title"])
        cells = []
        for d in dates:
            if d not in recorded:
                cells.append({"date": d, "level": "missing"})
            else:
                rs = sorted(reasons.get(d, []), key=lambda r: -RANK[r["level"]])
                cells.append({"date": d, "level": by_date.get(d, "ok"), "why": why.get(d) or None, "reasons": rs or None})
        for a in alerts:
            evidence.append({**a, "house_id": it["house"].id})
        last_rec = it["recs"][-1].date if it["recs"] else None
        today_cell = next((c for c in cells if c["date"] == as_of.isoformat()), None)
        h_level = today_cell["level"] if today_cell else "missing"
        # 이 동의 기록이 이틀 넘게 없으면 '판정 보류' (마지막 기록이 긴급이면 그대로)
        if (not last_rec or (today - last_rec).days >= 2) and h_level != "danger":
            h_level = "missing"
        houses.append({"house_id": it["house"].id, "house": it["house"].name, "kind": it["house"].kind,
                       "age_weeks": age_days(it["flock"], as_of) // 7, "age_days": age_days(it["flock"], as_of), "flock_code": it["flock"].code,
                       "birds": it["recs"][-1].bird_count if it["recs"] else None,
                       "last_record": last_rec.isoformat() if last_rec else None,
                       "entered_today": bool(last_rec and last_rec == today),
                       "level": h_level, "last_level": today_cell["level"] if today_cell else None,
                       "cells": cells})
    stale = (today - as_of).days
    order = {"danger": 0, "warn": 1}
    evidence.sort(key=lambda a: (order.get(a["level"], 2), a["house"]))
    worst = max((RANK[h["level"]] for h in houses), default=-1)
    level = {v: k for k, v in RANK.items()}[worst] if houses else "missing"
    # 기록이 이틀 넘게 없으면 '판정 보류'. 마지막 기록에 긴급 신호가 있으면 그대로 둔다
    if stale >= 2 and level != "danger":
        level = "missing"
    if level == "missing":
        action = NEXT_ACTION["missing"]
    elif evidence:
        action = NEXT_ACTION.get(evidence[0]["kind"], "추세 확인")
    else:
        action = None
    counts = {lv: sum(1 for h in houses if h["level"] == lv) for lv in ("danger", "warn", "observe", "ok", "missing")}
    return {"as_of": as_of.isoformat(), "stale_days": stale, "dates": dates, "houses": houses, "level": level,
            "evidence": evidence[:6], "action": action, "counts": counts}


def _reason(m: str, p: dict, lv: str) -> dict:
    """계사별 상태 칸에 마우스를 올렸을 때 보여 줄 근거 한 줄 (글은 화면에서 만든다)."""
    f = p.get("flag")
    kind = "drift" if f == "drift" else "spike" if m == "mort" else "observe" if lv == "observe" else "drop"
    out = {"m": m, "level": lv, "kind": kind, "v": p.get("value"), "exp": p.get("expected"),
           "lo": p.get("lo"), "hi": p.get("hi"), "z": p.get("z"), "learning": bool(p.get("learning"))}
    if kind == "drift":
        out["drift_gap"] = p.get("drift_gap")
        out["since"] = p.get("drift_since")
    out["action"] = NEXT_ACTION["lay_drift" if kind == "drift" else {"feed": "feed_intake"}.get(m, m)]
    return out


def _short(m: str, p: dict) -> str:
    v, exp = p.get("value"), p.get("expected")
    if m == "mort":
        return f"{v:.0f}수" + (f" (평소 {exp:.0f})" if exp is not None else "")
    if exp:
        if m == "lay":
            return f"{v:.1f}% ({v - exp:+.1f}%p)"
        return f"{(v / exp - 1) * 100:+.0f}%"
    return f"{v:.0f}"
