"""계사 환기 시뮬레이션 엔진.

계사를 길이 방향으로 ZONES 칸으로 나누고 칸마다 열·수분·이산화탄소 수지를 5분 간격으로 푼다. 팬 풍량은 제조사 정압별 풍량표와
입기창 저항이 만나는 정압에서 정한다. 벽 근처 소용돌이나 단별 차이를 보는 유동해석(CFD)이 아니다.

닭의 열·수분·CO2: CIGR 4th Report (2002) — 케이지 산란계 6.28·m^0.75 + 25·Y, 평사 6.8·m^0.75 + 25·Y (식 17·18), 온도 보정 1000+20(20−t) (식 26),
하루 활동 곡선의 모양 (식 38, hmin=−0.1), CO2 0.185 m³/h·hpu. 현열 비율은 같은 보고서의 가금 계사 식 33(육계 자료)을 쓴다: 산란계 전용 식이
없어서이며, 실제 내부 온도를 알면 heat_adj 로 맞춘다.

ASSUME 는 기준 자료가 아니라 계산에 필요한 가정이고 화면에 그대로 알린다.
"""
from __future__ import annotations

import datetime as dt
import math

ZONES = 12
DT = 300.0  # 초
OUT_EVERY = 3  # 15분마다 내보낸다
RHO, CP, HFG = 1.2, 1006.0, 2.45e6
CD = 0.62  # 입기구 유량계수 (날카로운 개구부)
CO2_OUT = 420.0

# 쾌적 온도 16~24℃, 30℃ 이상 지속 시 고온 스트레스: 농촌진흥청 국립축산과학원 가금 고온기 관리 자료
COMFORT = (16.0, 24.0)
HOT = 30.0

ASSUME = [
    {"key": "act", "label": "밤낮 발열 차이 (낮에 늘고 밤에 줄어드는 폭)", "value": 20, "unit": "%"},
    {"key": "mass", "label": "바닥·설비가 품는 열", "value": 60, "unit": "kJ/㎡·K"},
    {"key": "sun", "label": "지붕이 햇볕을 흡수하는 비율", "value": 0.5, "unit": ""},
    {"key": "pad", "label": "쿨링패드 저항 (풍속 1m/s일 때)", "value": 4, "unit": "Pa"},
]
ACT, MASS, SUN_ABS, PAD_K, H_OUT = 0.2, 60e3, 0.5, 4.0, 20.0
LEAK = {"tight": 0.0002, "normal": 0.0005, "loose": 0.0012}  # 외피 1㎡당 틈새 ㎡ (가정)

# 제조사 자료의 정압(Pa) → 풍량(㎥/h). 전력은 자료의 풍량당 전력에서 셈한 값(W)
FANS = [
    {"id": "munters-em50n-10", "maker": "Munters", "name": "EM50n 1.0마력", "size_mm": 1380, "watts": 1049, "curve": [[0, 36180], [25, 31594], [50, 25139]],
     "source": "Munters EM50n 제품자료", "vfd": False},
    {"id": "munters-em50n-15", "maker": "Munters", "name": "EM50n 1.5마력", "size_mm": 1380, "watts": 1504, "curve": [[0, 42125], [25, 38048], [50, 33293]],
     "source": "Munters EM50n 제품자료", "vfd": False},
    {"id": "munters-em52-20", "maker": "Munters", "name": "EM52 2.0마력", "size_mm": 1425, "watts": 1629, "curve": [[0, 43000], [25, 38800], [50, 33900]],
     "source": "Munters EM52 제품자료", "vfd": False},
    {"id": "bd-vc130-3-15", "maker": "Big Dutchman", "name": "AirMaster VC130 1.5마력 (콘)", "size_mm": 1380, "watts": 1613,
     "curve": [[0, 49000], [10, 47200], [20, 45200], [30, 43100], [40, 40700], [50, 38400], [60, 35900]], "source": "Big Dutchman 60-25-4561 자료 (2014)", "vfd": False},
    {"id": "bd-blue-130-6-dms", "maker": "Big Dutchman", "name": "AirMaster Blue 130 (무단 변속)", "size_mm": 1380, "watts": 1364,
     "curve": [[0, 44000], [30, 37900], [40, 35400], [50, 32800], [60, 30300], [70, 27100], [80, 23700]], "source": "Big Dutchman 60-25-4567 자료", "vfd": True},
]


def fan_of(spec: dict) -> dict:
    f = next((x for x in FANS if x["id"] == spec["fan_id"]), None)
    return f or {"id": "custom", "maker": "", "name": "직접 입력", "size_mm": 1380, "watts": spec["fan_watts"], "curve": spec["fan_curve"], "source": "직접 입력", "vfd": False}


# ---------------------------------------------------------------- 공기

def psat(t: float) -> float:
    return 610.94 * math.exp(17.625 * t / (t + 243.04))


def w_of(t: float, rh: float) -> float:
    p = psat(t) * rh / 100
    return 0.622 * p / (101325 - p)


def rh_of(t: float, w: float) -> float:
    return min(100.0, 100 * (w * 101325 / (0.622 + w)) / psat(t))


def wet_bulb(t: float, rh: float) -> float:
    """Stull (2011)."""
    rh = max(5.0, min(99.0, rh))
    return min(t, t * math.atan(0.151977 * math.sqrt(rh + 8.313659)) + math.atan(t + rh) - math.atan(rh - 1.676331)
               + 0.00391838 * rh ** 1.5 * math.atan(0.023101 * rh) - 4.686035)


# ---------------------------------------------------------------- 닭

def bird_heat(spec: dict, t: float, hour: float) -> tuple[float, float]:
    """(총열, 현열) W — 계사 전체."""
    m = spec["weight_kg"]
    base = ((6.28 if spec["housing"] == "cage" else 6.8) * m ** 0.75 + 25 * spec["egg_kg"]) * spec["birds"] * spec["heat_adj"] / 100
    t = max(0.0, min(40.0, t))
    corr = 1000 + 20 * (20 - t)
    act = 1 - ACT * math.sin(2 * math.pi / 24 * (hour + 6 + 0.1))
    tot = base * corr / 1000
    sens = base * max(0.0, 0.61 * corr - 0.228 * t * t) / 1000
    return tot * act, sens * act


# ---------------------------------------------------------------- 팬과 정압

def fan_flow(curve: list, dp: float, speed: float = 1.0) -> float:
    """팬 한 대 ㎥/s. 회전수를 줄이면 풍량은 비례, 정압은 제곱에 비례해 줄어든다 (상사 법칙)."""
    if speed <= 0:
        return 0.0
    x = dp / speed ** 2
    for (p0, q0), (p1, q1) in zip(curve, curve[1:], strict=False):
        if x <= p1:
            return max(0.0, q0 + (q1 - q0) * (x - p0) / (p1 - p0)) * speed / 3600
    (p0, q0), (p1, q1) = curve[-2], curve[-1]
    return max(0.0, q1 + (q1 - q0) / (p1 - p0) * (x - p1)) * speed / 3600


def envelope(spec: dict) -> dict:
    L, W, H = spec["length"], spec["width"], spec["height"]
    wall = 2 * (L + W) * H
    return {"floor": L * W, "wall": wall, "roof": L * W, "volume": L * W * H, "ua": wall * spec["u_wall"] + L * W * spec["u_roof"], "leak": (wall + L * W) * LEAK[spec["tightness"]]}


def tunnel(spec: dict, t_out: float) -> bool:
    """앞쪽 끝에서 공기를 들이는 때인지. combi 는 바깥이 tunnel_on 이상이면 터널, 아니면 측벽 입기."""
    return spec["inlet"] == "end" or (spec["inlet"] == "combi" and t_out >= spec["tunnel_on"])


def solve_flow(spec: dict, n: float, speed: float, opening: float | None, end: bool) -> dict:
    """팬 n대(1 미만은 타이머 가동 비율)일 때 풍량·정압. opening=None 이면 목표 정압이 되게 입기창을 맞춘다."""
    if n > 1 and n != int(n):  # 2.5대 = 2대는 계속, 한 대는 절반만 (타이머)
        a, b = solve_flow(spec, int(n), speed, opening, end), solve_flow(spec, int(n) + 1, speed, opening, end)
        f = n - int(n)
        return {k: a[k] + (b[k] - a[k]) * f for k in a}
    env = envelope(spec)
    curve = fan_of(spec)["curve"]
    run = max(1.0, n) if n > 0 else 0.0  # 도는 동안의 대수
    duty = min(1.0, n) if n > 0 else 0.0
    cond = spec["fan_condition"] / 100
    pad = spec["pad_area"] if end else 0.0
    full = spec["inlet_area"] if end else spec["side_area"]

    def need(q: float, area: float) -> float:
        dp = RHO / 2 * (q / (CD * (area + env["leak"]))) ** 2
        if pad:
            dp += PAD_K * (q / pad) ** 2
        return dp

    def balance(area: float) -> tuple[float, float]:
        lo, hi = 0.0, 300.0
        for _ in range(40):
            mid = (lo + hi) / 2
            if need(run * cond * fan_flow(curve, mid, speed), area) > mid:
                lo = mid
            else:
                hi = mid
        return run * cond * fan_flow(curve, hi, speed), hi

    if n <= 0:
        q, dp, op = env["leak"] * CD * math.sqrt(2 * 2 / RHO), 0.0, (opening if opening is not None else 0)  # 바람으로 새는 공기만
        return {"q": q, "dp": dp, "opening": op, "leak_share": 1.0}
    if opening is not None:
        q, dp = balance(full * opening / 100)
    else:
        opening = 100.0
        q, dp = balance(full)
        if dp < spec["dp_target"]:
            lo, hi = 0.0, 100.0
            for _ in range(22):
                mid = (lo + hi) / 2
                if balance(full * mid / 100)[1] > spec["dp_target"]:
                    lo = mid
                else:
                    hi = mid
            opening = hi
            q, dp = balance(full * opening / 100)
    area = full * opening / 100
    return {"q": q * duty, "dp": dp, "opening": opening, "leak_share": env["leak"] / (env["leak"] + area) if area + env["leak"] else 1.0}


# ---------------------------------------------------------------- 날씨 (시간별 [{t, rh, sun}])

def hourly_curve(days: list[dict]) -> list[dict]:
    """하루 최저·최고·이슬점만 있을 때 시간대 곡선: 6시에 최저, 15시에 최고로 잇는 코사인. 앞뒤 날과 이어진다."""
    out = []
    for i, d in enumerate(days):
        nxt = days[i + 1] if i + 1 < len(days) else d
        prv = days[i - 1] if i else d
        for h in range(24):
            if h < 6:
                a, b, f = prv["t_max"], d["t_min"], (h + 9) / 15
            elif h <= 15:
                a, b, f = d["t_min"], d["t_max"], (h - 6) / 9
            else:
                a, b, f = d["t_max"], nxt["t_min"], (h - 15) / 15
            t = a + (b - a) * (1 - math.cos(math.pi * f)) / 2
            rh = 100 * psat(min(d["dew"], t)) / psat(t)
            sun = max(0.0, math.sin(math.pi * (h - 6) / 12)) * d.get("sun", 0)
            out.append({"at": f"{d['date']}T{h:02d}:00", "t": round(t, 2), "rh": round(rh, 1), "sun": round(sun)})
    return out


def _at(wx: list[dict], sec: float) -> tuple[float, float, float, float]:
    """(기온, 습도, 일사, 시각)"""
    x = sec / 3600
    i = min(int(x), len(wx) - 1)
    a, b, f = wx[i], wx[min(i + 1, len(wx) - 1)], x - int(x)
    return a["t"] + (b["t"] - a["t"]) * f, a["rh"] + (b["rh"] - a["rh"]) * f, a["sun"] + (b["sun"] - a["sun"]) * f, (int(a["at"][11:13]) + f) % 24


def _supply(spec: dict, t: float, rh: float) -> tuple[float, float, bool]:
    """들어오는 공기 (쿨링패드를 지난 뒤)."""
    w = w_of(t, rh)
    if spec["pad_area"] > 0 and t >= spec["pad_on"] and tunnel(spec, t):
        ts = t - spec["pad_eff"] / 100 * (t - wet_bulb(t, rh))
        return ts, w + CP * (t - ts) / HFG, True
    return t, w, False


# ---------------------------------------------------------------- 자동 제어

def stages(spec: dict, end: bool) -> list[dict]:
    """팬 단계마다 풍량을 미리 셈해 둔다. 1대 미만은 타이머."""
    ns = [0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, *range(5, int(spec["fans"]) + 1)]
    return [{"n": n, **solve_flow(spec, n, 1.0, None, end)} for n in ns if n <= spec["fans"]]


def steady(spec: dict, q: float, ts: float, ws: float, tsa: float, hour: float, ua: float, end: bool) -> tuple[float, float, float]:
    """이 풍량이 이어질 때 (평균 온도, 평균 습도, 가장 높은 CO2). 터널은 뒤로 갈수록 쌓이므로 평균은 앞뒤의 가운데."""
    g = q * RHO * CP
    k = 0.5 if end else 1.0
    lo, hi = min(ts, tsa) - 5, 90.0  # 끝쪽 온도
    for _ in range(18):
        mid = (lo + hi) / 2
        m = ts + k * (mid - ts)
        if bird_heat(spec, m, hour)[1] + ua * (tsa - m) + g * (ts - mid) > 0:
            lo = mid
        else:
            hi = mid
    t = ts + k * (lo - ts)
    tot, sens = bird_heat(spec, t, hour)
    return t, rh_of(t, ws + k * (tot - sens) / HFG / (q * RHO)), CO2_OUT + 0.185 * tot / 1000 / 3600 / q * 1e6


def pick_stage(spec: dict, st: list[dict], ts: float, ws: float, tsa: float, hour: float, ua: float, end: bool) -> int:
    """목표 온도와 CO2 상한을 지키는 가장 적은 대수. 습하면 목표보다 3℃ 넘게 식지 않는 만큼 더 돌린다."""
    lo, hi = 0, len(st) - 1
    while lo < hi:
        mid = (lo + hi) // 2
        t, _, co2 = steady(spec, st[mid]["q"], ts, ws, tsa, hour, ua, end)
        if t <= spec["target"] and co2 <= spec["co2_max"]:
            hi = mid
        else:
            lo = mid + 1
    i = lo
    while i + 1 < len(st) and steady(spec, st[i]["q"], ts, ws, tsa, hour, ua, end)[1] > spec["rh_max"] and steady(spec, st[i + 1]["q"], ts, ws, tsa, hour, ua, end)[0] >= spec["target"] - 3:
        i += 1
    return i


# ---------------------------------------------------------------- 시뮬레이션

def simulate(spec: dict, wx: list[dict], control: dict | None) -> dict:
    """control=None 이면 자동 제어. 아니면 {fans, speed, opening, night_fans, night_from, night_to} 로 고정 운전."""
    env = envelope(spec)
    n_z, vz = ZONES, env["volume"] / ZONES
    ua_z = env["ua"] / n_z
    ua_roof = env["roof"] * spec["u_roof"]
    mass = vz * RHO * CP + env["floor"] / n_z * MASS
    fan = fan_of(spec)
    area = spec["width"] * spec["height"] * spec["free_area"] / 100
    st = {e: stages(spec, e) for e in {tunnel(spec, x["t"]) for x in wx}} if control is None else None
    fixed: dict[tuple, dict] = {}
    if control is not None:
        for n in {control["fans"], control["night_fans"] if control["night_fans"] is not None else control["fans"]}:
            for e in (True, False):
                fixed[n, e] = {"n": n, **solve_flow(spec, min(n, spec["fans"]), control["speed"] / 100, control["opening"], e)}
    speed = 1.0 if control is None else control["speed"] / 100

    def night(h: float) -> bool:
        a, b = control["night_from"], control["night_to"]
        return a <= h or h < b if a > b else a <= h < b

    out, kwh, cur, was = [], 0.0, None, None
    T = W = C = None
    warm = int(12 * 3600 / DT)  # 첫 시각 날씨로 12시간 먼저 돌려 시작값 영향을 없앤다
    steps = int((len(wx) - 1) * 3600 / DT)
    for s in range(-warm, steps + 1):
        sec = max(0, s) * DT
        to, rho_, sun, hour = _at(wx, sec)
        ts, ws, padded = _supply(spec, to, rho_)
        tsa = to + (ua_roof / env["ua"]) * SUN_ABS * sun / H_OUT if env["ua"] else to
        end = tunnel(spec, to)
        if control is None:
            if cur is None or s % 3 == 0 or end != was:
                cur, was = st[end][pick_stage(spec, st[end], ts, ws, tsa, hour, env["ua"], end)], end
        else:
            cur = fixed[control["night_fans"] if control["night_fans"] is not None and night(hour) else control["fans"], end]
        q = cur["q"]
        if T is None:
            t0, r0, c0 = steady(spec, q, ts, ws, tsa, hour, env["ua"], end)
            T, W, C = [t0] * n_z, [w_of(t0, r0)] * n_z, [c0] * n_z
        side = cur["leak_share"] if end else 1.0
        wo = w_of(to, rho_)
        qs = q * side / n_z  # 칸마다 옆에서 드는 공기 (측벽 입기 + 틈새)
        up = q * (1 - side)  # 앞쪽 끝에서 드는 공기
        tu, wu, cu = ts, ws, CO2_OUT
        for i in range(n_z):
            tot, sens = bird_heat(spec, T[i], hour)
            tot, sens = tot / n_z, sens / n_z
            gu, gs = up * RHO * CP, qs * RHO * CP
            T[i] = (mass / DT * T[i] + sens + ua_z * tsa + gu * tu + gs * to) / (mass / DT + ua_z + gu + gs)
            a = vz / DT
            W[i] = min((a * W[i] + (tot - sens) / HFG / RHO + up * wu + qs * wo) / (a + up + qs), w_of(T[i], 100))
            C[i] = (a * C[i] + 0.185 * tot / 1000 / 3600 * 1e6 + up * cu + qs * CO2_OUT) / (a + up + qs)
            up += qs
            tu, wu, cu = T[i], W[i], C[i]
        if s < 0:
            continue
        kw = cur["n"] * fan["watts"] * speed ** 3 / 1000
        kwh += kw * DT / 3600
        if s % OUT_EVERY == 0:
            rh = [rh_of(a, b) for a, b in zip(T, W, strict=True)]
            out.append({"at": (dt.datetime.fromisoformat(wx[0]["at"]) + dt.timedelta(seconds=s * DT)).isoformat(timespec="minutes"), "out": round(to, 1), "out_rh": round(rho_),
                        "zones": [round(x, 1) for x in T], "mean": round(sum(T) / n_z, 1), "rh": round(sum(rh) / n_z), "rh_max": round(max(rh)), "co2": round(max(C)), "fans": cur["n"],
                        "opening": round(cur["opening"]), "dp": round(cur["dp"], 1), "q": round(q * 3600), "v": round(q / area, 2), "kw": round(kw, 2), "pad": padded, "end": end})
    return {"steps": out, "summary": summary(out, kwh, spec)}


def summary(steps: list[dict], kwh: float, spec: dict) -> dict:
    h = OUT_EVERY * DT / 3600
    lo = min(steps, key=lambda x: min(x["zones"]))
    hi = max(steps, key=lambda x: max(x["zones"]))
    days = max(1e-9, (len(steps) - 1) * h / 24)
    return {"min": min(lo["zones"]), "min_at": lo["at"], "min_fans": lo["fans"], "max": max(hi["zones"]), "max_at": hi["at"], "max_fans": hi["fans"],
            "cold_h": round(sum(h for x in steps if x["mean"] < COMFORT[0]), 1), "ok_h": round(sum(h for x in steps if COMFORT[0] <= x["mean"] <= COMFORT[1]), 1),
            "warm_h": round(sum(h for x in steps if x["mean"] > COMFORT[1]), 1), "hot_h": round(sum(h for x in steps if x["mean"] >= HOT), 1),
            "swing": round(max(x["mean"] for x in steps) - min(x["mean"] for x in steps), 1), "co2_max": max(x["co2"] for x in steps), "rh_max": max(x["rh_max"] for x in steps),
            "dp_max": max(x["dp"] for x in steps), "v_max": max(x["v"] for x in steps), "kwh_day": round(kwh / days, 1), "hours": round(len(steps) * h, 1)}


# ---------------------------------------------------------------- 설계 점검

def _year_kwh(spec: dict, year: list[dict]) -> float | None:
    """지난 1년 날씨로 자동 운전했을 때 전력. 5일에 하루씩, 세 시간 간격으로 본다."""
    if len(year) < 300:
        return None
    st, ua, watts = {e: stages(spec, e) for e in (True, False)}, envelope(spec)["ua"], fan_of(spec)["watts"]
    tot = n = 0
    for i in range(0, len(year), 5):
        for x in hourly_curve([year[i]])[::3]:
            ts, ws, _ = _supply(spec, x["t"], x["rh"])
            e = tunnel(spec, x["t"])
            tot += st[e][pick_stage(spec, st[e], ts, ws, x["t"], int(x["at"][11:13]), ua, e)]["n"]
            n += 1
    return round(tot / n * watts / 1000 * 24 * 365)


def check_design(spec: dict, hot: list[dict], cold: list[dict], year: list[dict], sweep: bool) -> dict:
    """가장 더운 때와 추운 때를 자동 운전으로 버티는지. sweep 이면 팬 대수를 바꿔 가며."""
    def one(s: dict, energy: bool) -> dict:
        a, b = simulate(s, hot, None)["summary"], simulate(s, cold, None)["summary"]
        full = solve_flow(s, s["fans"], 1.0, None, tunnel(s, 99))
        return {"fans": s["fans"], "hot_max": a["max"], "hot_h": a["hot_h"], "v_max": a["v_max"], "dp_max": max(a["dp_max"], b["dp_max"]), "cold_min": b["min"], "cold_h": b["cold_h"],
                "cold_co2": b["co2_max"], "q_max": round(full["q"] * 3600), "q_bird": round(full["q"] * 3600 / s["birds"], 1), "kwh_year": _year_kwh(s, year) if energy else None}

    out = {"now": one(spec, True), "sweep": []}
    if sweep:
        n = int(spec["fans"])
        for k in sorted({max(1, round(n * f)) for f in (0.5, 0.65, 0.8, 1.0, 1.2, 1.4, 1.7)}):
            out["sweep"].append(out["now"] if k == n else one({**spec, "fans": k}, False))
    return out



def size_fans(spec: dict, rise: float = 1.5, t: float = 30.0) -> int:
    """바깥 30℃일 때 끝쪽이 rise ℃ 넘게 오르지 않는 가장 적은 팬 대수 (처음 보여 줄 값)."""
    ua = envelope(spec)["ua"]
    for n in range(1, 201):
        q = solve_flow({**spec, "fans": n}, n, 1.0, None, tunnel(spec, t))["q"]
        if steady(spec, q, t, w_of(t, 60), t, 14, ua, False)[0] - t <= rise:
            return n
    return 200
