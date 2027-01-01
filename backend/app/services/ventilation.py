"""계사 환기 시뮬레이션 엔진 (v2).

공간: 길이 NX=12칸 × 높이 3층(아래·가운데·위) × 가로 2(벽 쪽·가운데) = 72칸. 공기는 몇 분이면 갈리므로 15분마다 그때의 평형을 풀고(열은 뉴턴법),
느린 것(바닥 콘크리트, 케이지·급이 설비)은 열용량을 가진 덩어리로 시간에 따라 이어 푼다. 공기는 앞에서 뒤로만 흐르므로 길이 칸을 차례로 6×6 연립으로 푼다.
며칠을 빠르게 훑는 계산이다. 한 시각의 공기 흐름은 화면의 CFD 풀이기(frontend/components/vent/cfd.ts)가 여기서 낸 경계조건(bc)으로 푼다.
여러 층(building) 가운데 바닥이 막힌 구조(sealed): 층마다 이 계산을 하고, 층 사이 구멍(계단·계란·계분 벨트 자리)으로 굴뚝효과가 밀어 올리는 공기와 콘크리트 바닥을 지나는 열로 잇는다.
  구멍 압력차 = g·층높이·(바깥 밀도 − 안 밀도). 안이 바깥보다 따뜻하면 위로, 차가우면 아래로 흐른다.

출처
  닭 총열        CIGR 4th Report 2002, 식 17(케이지)·18(평사)·26(온도 보정)
  닭 현열        같은 보고서 식 34(케이지 산란계)·35(평사·다단 산란계). 계분에서 마르는 물까지 든 계사 단위 값
  CO2            같은 보고서 0.185 m³/h·hpu
  암모니아       Liang 외 2005: 계분벨트 계사 0.054(날마다 치움)·0.094(주 2회) g/수·일, Zhao 외 2013: 다단 0.14. 온도 1℃마다 +17%는 Koerkamp 외 1995
  체감온도       Bjerg 외 2018, 산란계 계수 c=0.15 d=44 e=0.5
  쿨링패드       Franco 외 2010: 1~1.5 m/s 에서 저항 3.9~11.25 Pa (≈4.5·v²), 효율은 v^-0.076 에 비례
  찬 공기 낙하   보정 아르키메데스 수 (Randall & Battams 1979; 식은 Leonard & McQuitty 1986): 30 아래면 천장을 따라가고 75 위면 떨어진다
검증           tests/test_ventilation.py::test_against_field_data — Zhao 외 2015 (20만 수 케이지 계사 27개월)의 바깥 기온별 CO2·환기량

ASSUME 는 자료를 찾지 못한 가정값이다. 화면에 그대로 알리고, 결과의 범위(band)를 낼 때 넓게 흔든다.
"""
from __future__ import annotations

import datetime as dt
import math

import numpy as np

NX, NL, NW = 12, 3, 2
NJ = NL * NW
DT = 900.0  # 초
WARM = 5  # 첫 시각의 평형에서 시작한다 (축열체도 그 온도)
RHO, CP, HFG, G = 1.2, 1006.0, 2.45e6, 9.81
CD = 0.62  # 입기구 유량계수 (날카로운 개구부)
CO2_OUT = 420.0
NH3_PPM = 24.45 / 17.03 * 1000  # g/㎥ → ppm (25℃)
NH3_RATE = {"daily": 0.054, "semiweekly": 0.094}  # g/수·일, 24℃ 안팎의 연평균
NH3_AVIARY = 0.14
JET_BAY = 3.0  # 측벽 입기창 간격 m

COMFORT = (16.0, 24.0)
HOT = 30.0

ASSUME = [
    {"key": "act", "label": "밤낮 발열 차이 (낮에 늘고 밤에 줄어드는 폭)", "value": 20, "unit": "%"},
    {"key": "mix", "label": "칸 사이 공기가 섞이는 빠르기", "value": 0.05, "unit": "m/s + 풍속의 5%"},
    {"key": "plume", "label": "닭 체온으로 데워져 위층으로 오르는 열", "value": 25, "unit": "%"},
    {"key": "steel", "label": "한 마리당 케이지·급이 설비 무게", "value": 3, "unit": "kg"},
    {"key": "sun", "label": "지붕이 햇볕을 흡수하는 비율", "value": 0.5, "unit": ""},
    {"key": "slab", "label": "층 사이 바닥으로 지나는 열 (콘크리트 15cm)", "value": 2.6, "unit": "W/㎡K"},
    {"key": "leak", "label": "외피 1㎡당 틈새 (보통)", "value": 5, "unit": "㎠"},
]
ACT, MIX0, MIXV, PLUME, SUN_ABS, H_OUT = 0.2, 0.05, 0.05, 0.25, 0.5, 20.0
FLOOR_C, FLOOR_H = 2300 * 880 * 0.10, 6.0  # 콘크리트 10cm (밀도·비열은 물성값), 바닥 열전달 W/㎡K
STEEL_KG, STEEL_C, STEEL_HA = 3.0, 480.0, 0.8  # 마리당 kg, J/kgK, W/K
U_SLAB = 2.6  # 1/(1/6 + 0.15/1.6 + 1/8)
PAD_K, PAD_EXP = 4.5, -0.076
LEAK = {"tight": 0.0002, "normal": 0.0005, "loose": 0.0012}  # 외피 1㎡당 틈새 ㎡ (가정)
COL = np.array([0.15, 0.15, 0.15, 0.15, 0.2, 0.2])  # 길이 방향 풍량이 여섯 줄로 나뉘는 비율 (위는 천장 빈 곳까지)
JET_UP = np.array([0.21, 0.13, 0.20, 0.13, 0.19, 0.14])  # 천장을 따라가는 입기: 계사 공기를 끌어들여 데워진 뒤 고루 내려온다. 벽 쪽이 조금 더 차다
JET_DOWN = np.array([0.6, 0, 0.3, 0, 0.1, 0])  # 떨어지는 입기: 벽 쪽 아래
WALLS = np.array([1, 0, 1, 0, 1, 0]) / 3
LOW, HIGH = np.array([1.0, 1, 0, 0, 0, 0]), np.array([0, 0, 0, 0, 1.0, 1])
LAYER = ["아래", "가운데", "위"]

# 제조사 자료의 정압(Pa) → 풍량(㎥/h). 전력은 자료의 풍량당 전력에서 셈한 값(W)
FANS = [
    {"id": "munters-em50n-10", "maker": "Munters", "name": "EM50n 1.0마력", "size_mm": 1380, "watts": 1049, "curve": [[0, 36180], [25, 31594], [50, 25139]],
     "source": "Munters EM50n 제품자료", "vfd": False},
    {"id": "munters-em50n-15", "maker": "Munters", "name": "EM50n 1.5마력", "size_mm": 1380, "watts": 1504, "curve": [[0, 42125], [25, 38048], [50, 33293]],
     "source": "Munters EM50n 제품자료", "vfd": False},
    {"id": "munters-em52-20", "maker": "Munters", "name": "EM52 2.0마력", "size_mm": 1425, "watts": 1629, "curve": [[0, 43000], [25, 38800], [50, 33900]],
     "source": "Munters EM52 제품자료", "vfd": False},
    {"id": "bd-vc130-3-15", "maker": "Big Dutchman", "name": "AirMaster VC130 1.5마력 (콘)", "size_mm": 1380, "watts": 1613,
     "sp": [[0, 29.9], [10, 31.7], [20, 33.9], [30, 36.4], [40, 39.1], [50, 42.0], [60, 45.7]], "curve": [[0, 49000], [10, 47200], [20, 45200], [30, 43100], [40, 40700], [50, 38400], [60, 35900]], "source": "Big Dutchman 60-25-4561 자료 (2014)", "vfd": False},
    {"id": "bd-blue-130-6-dms", "maker": "Big Dutchman", "name": "AirMaster Blue 130 (무단 변속)", "size_mm": 1380, "watts": 1364,
     "sp": [[0, 31], [10, 33], [20, 35], [30, 37], [40, 40], [50, 42], [60, 45], [70, 49], [80, 55]], "curve": [[0, 44000], [30, 37900], [40, 35400], [50, 32800], [60, 30300], [70, 27100], [80, 23700]], "source": "Big Dutchman 60-25-4567 자료", "vfd": True},
]


def fan_of(spec: dict) -> dict:
    f = next((x for x in FANS if x["id"] == spec["fan_id"]), None)
    return f or {"id": "custom", "maker": "", "name": "직접 입력", "size_mm": 1380, "watts": spec["fan_watts"], "curve": spec["fan_curve"], "source": "직접 입력", "vfd": False}


# ---------------------------------------------------------------- 공기

def psat(t):
    return 610.94 * np.exp(17.625 * t / (t + 243.04))


def w_of(t, rh):
    p = psat(t) * rh / 100
    return 0.622 * p / (101325 - p)


def rh_of(t, w):
    return np.minimum(100.0, 100 * (w * 101325 / (0.622 + w)) / psat(t))


def wet_bulb(t, rh):
    """Stull (2011)."""
    rh = np.clip(rh, 5.0, 99.0)
    return np.minimum(t, t * np.arctan(0.151977 * np.sqrt(rh + 8.313659)) + np.arctan(t + rh) - np.arctan(rh - 1.676331)
                      + 0.00391838 * rh ** 1.5 * np.arctan(0.023101 * rh) - 4.686035)


# ---------------------------------------------------------------- 닭

def base_heat(spec: dict) -> float:
    """20℃ 총열 W — 계사 전체."""
    return ((6.28 if spec["housing"] == "cage" else 6.8) * spec["weight_kg"] ** 0.75 + 25 * spec["egg_kg"]) * spec["birds"] * spec["heat_adj"] / 100


def activity(hour, amp=ACT):
    return 1 - amp * np.sin(2 * math.pi / 24 * (hour + 6 + 0.1))


def shares(cage, t):
    """20℃ 총열 1에 견준 (총열, 현열)."""
    t = np.clip(t, 0.0, 40.0)
    corr = 1000 + 20 * (20 - t)
    sens = np.where(cage, 0.67 * corr - 9.8e-8 * t ** 6, 0.64 * corr - 0.24 * t * t)
    return corr / 1000, np.maximum(0.0, sens) / 1000


def bird_heat(spec: dict, t: float, hour: float) -> tuple[float, float]:
    """(총열, 현열) W — 계사 전체."""
    a, b = shares(spec["housing"] == "cage", t)
    k = base_heat(spec) * float(activity(hour))
    return float(a) * k, float(b) * k


def nh3_rate(spec: dict) -> float:
    """g/s — 계사 전체, 24℃."""
    return (NH3_RATE[spec.get("manure", "semiweekly")] if spec["housing"] == "cage" else NH3_AVIARY) * spec["birds"] / 86400


def effective_temp(t, rh, v):
    """산란계 체감온도 (습도 50%·풍속 0.2m/s 이면 기온과 같다). 더울 때 바람의 효과를 보려고 만든 식이다."""
    return 0.794 * t + 0.25 * wet_bulb(t, rh) + 0.70 - 0.15 * (44 - t) * (np.sqrt(np.maximum(v, 0.2)) - math.sqrt(0.2))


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


def fan_watts(fan: dict, dp: float, speed: float = 1.0) -> float:
    """팬 한 대가 쓰는 W. 정압별 소비전력 자료가 있으면 그것으로."""
    if speed <= 0:
        return 0.0
    if not fan.get("sp"):
        return fan["watts"] * speed ** 3
    x = min(dp / speed ** 2, fan["sp"][-1][0])
    return fan_flow(fan["curve"], x) * 3.6 * float(np.interp(x, [a for a, _ in fan["sp"]], [b for _, b in fan["sp"]])) * speed ** 3


def envelope(spec: dict) -> dict:
    L, W, H = spec["length"], spec["width"], spec["height"]
    wall = 2 * (L + W) * H
    return {"floor": L * W, "wall": wall, "roof": L * W, "volume": L * W * H, "ua": wall * spec["u_wall"] + L * W * spec["u_roof"], "leak": (wall + L * W) * LEAK[spec["tightness"]] * spec.get("leak_k", 1.0)}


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
        return {"q": 0.0, "dp": 0.0, "opening": opening if opening is not None else 0, "leak_share": 1.0}  # 바람과 온도 차로 새는 공기는 schedule 에서 더한다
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
            out.append({"at": f"{d['date']}T{h:02d}:00", "t": round(t, 2), "rh": round(rh, 1), "sun": round(sun), "wind": d.get("wind", 2.0)})
    return out


def _at(wx: list[dict], sec: float) -> tuple[float, float, float, float, float]:
    """(기온, 습도, 일사, 바람 m/s, 시각)"""
    x = sec / 3600
    i = min(int(x), len(wx) - 1)
    a, b, f = wx[i], wx[min(i + 1, len(wx) - 1)], x - int(x)
    return (*[a.get(k, 2.0) + (b.get(k, 2.0) - a.get(k, 2.0)) * f for k in ("t", "rh", "sun", "wind")], (int(a["at"][11:13]) + f) % 24)


def _supply(spec: dict, t: float, rh: float, q: float | None = None) -> tuple[float, float, bool]:
    """들어오는 공기 (쿨링패드를 지난 뒤). q 를 알면 패드 풍속에 따른 효율로."""
    w = float(w_of(t, rh))
    if spec["pad_area"] > 0 and t >= spec["pad_on"] and tunnel(spec, t):
        v = max(0.3, q / spec["pad_area"]) if q else 1.0
        ts = t - min(0.95, spec["pad_eff"] / 100 * v ** PAD_EXP) * (t - float(wet_bulb(t, rh)))
        return ts, w + CP * (t - ts) / HFG, True
    return t, w, False


def drift(spec: dict, env: dict, dp: float, t_in: float, t_out: float, wind: float) -> float:
    """바람과 굴뚝효과로 틈새를 더 드나드는 공기 ㎥/s. 팬이 만든 부압보다 셀 때만."""
    push = 0.3 * RHO / 2 * (0.6 * wind) ** 2 + RHO * G * spec["height"] / 2 * abs(t_in - t_out) / 293
    return env["leak"] / 2 * CD * math.sqrt(2 * max(0.0, push - dp) / RHO)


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
    return t, float(rh_of(t, ws + k * (tot - sens) / HFG / (q * RHO))), CO2_OUT + 0.185 * tot / 1000 / 3600 / q * 1e6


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

def schedule(spec: dict, wx: list[dict], control: dict | None) -> dict:
    """15분마다 팬·입기·들어오는 공기. control=None 이면 자동. 자동은 바깥 날씨로만 대수를 정한다 (센서 오차·늑장은 없다고 본다)."""
    env, fan = envelope(spec), fan_of(spec)
    speed = 1.0 if control is None else control["speed"] / 100
    st = {e: stages(spec, e) for e in {tunnel(spec, x["t"]) for x in wx}}
    fixed: dict[tuple, dict] = {}

    def night(h: float) -> bool:
        a, b = control["night_from"], control["night_to"]
        return a <= h or h < b if a > b else a <= h < b

    rows = []
    n = int((len(wx) - 1) * 3600 / DT) + 1
    for s in range(n):
        to, rh, sun, wind, hour = _at(wx, s * DT)
        end = tunnel(spec, to)
        tsa = to + env["roof"] * spec["u_roof"] / env["ua"] * SUN_ABS * sun / H_OUT
        if control is None:
            ts, ws, _ = _supply(spec, to, rh)
            cur = st[end][pick_stage(spec, st[end], ts, ws, tsa, hour, env["ua"], end)]
        else:
            k = control["night_fans"] if control["night_fans"] is not None and night(hour) else control["fans"]
            if (k, end) not in fixed:
                fixed[k, end] = {"n": min(k, spec["fans"]), **solve_flow(spec, min(k, spec["fans"]), speed, control["opening"], end)}
            cur = fixed[k, end]
        ts, ws, padded = _supply(spec, to, rh, cur["q"])
        extra = drift(spec, env, cur["dp"] * min(1.0, cur["n"]), max(spec["target"], to), to, wind)
        q = max(cur["q"] + extra, 0.02 * env["leak"] + 1e-3)
        leak = cur["q"] * cur["leak_share"] + extra
        area = (spec["inlet_area"] if end else spec["side_area"]) * cur["opening"] / 100
        jet = 0.0
        if not end and cur["n"] > 0:  # 보정 아르키메데스 수에서 (Ts−T0) 를 뺀 앞부분: 입기창 하나 몫
            bays = 2 * spec["length"] / JET_BAY * spec.get("levels", 1)
            qb = max(1e-4, (cur["q"] / min(1.0, cur["n"])) * (1 - cur["leak_share"]) / bays)
            B, H = JET_BAY, spec["height"] / spec.get("levels", 1)
            jet = G * CD * area / bays * (B + H) * B * H / qb ** 2
        rows.append((to, rh, tsa, hour, ts, ws, float(w_of(to, rh)), q, leak, 1.0 if end else 0.0, jet, sun, cur["n"], cur["opening"], cur["dp"], float(cur["n"] * fan_watts(fan, cur["dp"], speed) / 1000),
                     1.0 if padded else 0.0) + (0.0,) * 12)
    return {"a": np.array(rows), "at": [(dt.datetime.fromisoformat(wx[0]["at"]) + dt.timedelta(seconds=s * DT)).isoformat(timespec="minutes") for s in range(n)]}


# 불확실한 값을 얼마나 흔드나: (이름, 아래, 위). 발열은 평사 실측이 지침보다 22% 높았던 것(von Wachenfelt 외 2001)까지 덮는다
SHAKE = [("heat", 0.90, 1.20), ("flow", 0.92, 1.05), ("leak", 0.5, 2.0), ("mix", 0.4, 2.5), ("plume", 0.0, 2.0), ("act", 0.5, 1.5), ("ua", 0.85, 1.3), ("mass", 0.6, 1.5), ("sens", 0.93, 1.07),
         ("nh3", 0.4, 1.6), ("jet", 0.5, 2.0)]
MEMBERS = 13


def shakes(n: int = MEMBERS) -> list[dict]:
    """첫째는 기본값, 나머지는 범위를 고르게 훑는 조합 (할톤 수열: 늘 같은 결과)."""
    out = [dict.fromkeys([k for k, _, _ in SHAKE], 1.0)]
    primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31]
    for i in range(1, n):
        m = {}
        for (k, a, b), p in zip(SHAKE, primes, strict=True):
            f, x, j = 1.0, 0.0, i + 20
            while j:
                f /= p
                x += f * (j % p)
                j //= p
            m[k] = a + (b - a) * x if a <= 0 else a * (b / a) ** x
        out.append(m)
    return out


def march(specs: list[dict], plans: list[dict], shake: list[dict]) -> dict:
    """여러 경우를 한꺼번에 푼다. 돌려주는 배열: (시각, 경우, 길이, 6)"""
    E = len(specs)
    arr = lambda f: np.array([f(x) for x in specs], float)  # noqa: E731
    sk = {k: np.array([m[k] for m in shake]) for k, _, _ in SHAKE}
    env = [envelope(x) for x in specs]
    L, W, H = arr(lambda x: x["length"]), arr(lambda x: x["width"]), arr(lambda x: x["height"])
    cage = np.array([x["housing"] == "cage" for x in specs])[:, None]
    base = arr(base_heat) * sk["heat"] / NX
    layer = np.array([x.get("layer_w") or ([1, 1, 0.58] if x["housing"] == "cage" else [1, 0, 0]) for x in specs])
    birds = np.repeat(layer / layer.sum(1, keepdims=True) / NW, NW, axis=1)  # 칸마다 닭의 몫 (E,6)
    nh3 = arr(nh3_rate) * sk["nh3"] / NX
    wall = np.array([e["wall"] for e in env]) * arr(lambda x: x["u_wall"]) / NX * sk["ua"]
    roof = np.array([e["roof"] for e in env]) * arr(lambda x: x["u_roof"]) / NX * sk["ua"]
    uaw, uar = wall[:, None] * WALLS, roof[:, None] * np.array([0, 0, 0, 0, 0.5, 0.5])
    slab = (arr(lambda x: x.get("slab_lo", 0)) / NX / 2)[:, None] * LOW + (arr(lambda x: x.get("slab_hi", 0)) / NX / 2)[:, None] * HIGH  # 위아래 층과 맞닿은 콘크리트 W/K
    # 축열체: 바닥은 아래층, 설비는 닭 자리에
    hf = (L * W * FLOOR_H / NX)[:, None] * np.array([0.5, 0.5, 0, 0, 0, 0])
    cf = (L * W * FLOOR_C / NX * sk["mass"])[:, None] * np.array([0.5, 0.5, 0, 0, 0, 0])
    nb = (arr(lambda x: x.get("places", x["birds"])) / NX)[:, None] * birds
    hs, cs = nb * STEEL_HA, nb * STEEL_KG * STEEL_C * sk["mass"][:, None]
    keep = lambda h, c: np.where(h > 0, h * (c / DT) / np.maximum(1e-9, c / DT + h), 0.0)  # noqa: E731
    kf, ks = keep(hf, cf), keep(hs, cs)
    open_ = W * H * arr(lambda x: x["free_area"]) / 100
    dx = L / NX
    A = np.stack([p["a"] for p in plans], 1)  # (시각, 경우, 항목)
    n = A.shape[0]
    T = Tf = Ts_ = None
    out = {k: np.zeros((n, E, NX, NJ), np.float32) for k in ("T", "W", "C", "N", "V")}
    out["arc"] = np.zeros((n, E))
    out["store"] = np.zeros((n, E, 2))  # 바닥·설비가 공기에 주는 열 W
    eye = np.eye(NJ)
    pairs = [(j, j + NW, 0) for j in range(NJ - NW)] + [(j * NW, j * NW + 1, 1) for j in range(NL)]  # 위아래, 벽-가운데
    gate = np.array([(x.get("rise") or [1.0, 1.0]) * NL for x in specs])  # 위아래로 통하는 몫: 층 바닥이 가리는 만큼 줄어든다 (벽 쪽, 가운데)
    pl = PLUME * sk["plume"][:, None] * gate
    for s in range(-WARM, n):
        kf_, ks_ = (kf, ks) if s >= 0 else (kf * 0, ks * 0)
        to, _rh, tsa, hour, ts, ws, wo, q0, leak, end, jet = A[max(0, s)].T[:11]
        fb, tb, wb, cb, nb_, ft, ta, wa, ca, na_, t_lo, t_hi = A[max(0, s)].T[17:29]  # 바닥·천장 구멍 (위로 흐르면 +)과 그쪽 공기, 아래층 천장·위층 바닥 온도
        in_j = ((np.maximum(fb, 0) / NX / 2)[:, None] * LOW + (np.maximum(-ft, 0) / NX / 2)[:, None] * HIGH)
        out_j = ((np.maximum(-fb, 0) / NX / 2)[:, None] * LOW + (np.maximum(ft, 0) / NX / 2)[:, None] * HIGH)
        mix_in = lambda lo, hi: lo[:, None] * LOW + hi[:, None] * HIGH  # noqa: E731, B023
        q = (q0 - leak) * sk["flow"] + leak * sk["leak"]
        lk = leak * sk["leak"]
        bal = (out_j - in_j).sum(1) * NX  # 구멍으로 나간 만큼 바깥에서 더 들어온다
        act = activity(hour, ACT * sk["act"])
        if T is None:
            T = np.repeat((np.maximum(to, 18.0))[:, None, None], NX, 1) * np.ones((1, 1, NJ))
            Tf, Ts_ = T.copy(), T.copy()
        arc = jet * sk["jet"] * np.maximum(0.0, T.mean((1, 2)) - to) / (546 + T.mean((1, 2)) + to) / np.maximum(0.3, sk["flow"]) ** 2
        fall = np.clip((arc - 30) / 45, 0, 1)[:, None]
        fresh_e = (np.maximum(q - lk + bal, 0) * end)[:, None] * COL  # 앞쪽 끝에서 (한 번)
        fresh_s = (np.maximum(q - lk + bal, 0) * (1 - end) / NX)[:, None] * (JET_UP * (1 - fall) + JET_DOWN * fall) + (lk / NX)[:, None] * WALLS  # 칸마다 옆에서
        add = fresh_s + in_j - out_j
        inj = add.sum(1, keepdims=True)
        gap = add - inj * COL  # 옆에서 든 공기가 줄마다 고르게 흘러가려면 옮겨야 하는 양
        give, take = np.maximum(gap, 0), np.maximum(-gap, 0)
        move = np.where(give.sum(1)[:, None, None] > 0, take[:, :, None] * give[:, None, :] / np.maximum(1e-9, give.sum(1))[:, None, None], 0.0)  # move[받는 칸, 주는 칸]
        up_q = fresh_e.sum(1, keepdims=True)
        x_t, x_w, x_c, x_n = ts[:, None] * np.ones((1, NJ)), ws[:, None] * np.ones((1, NJ)), np.full((E, NJ), CO2_OUT), np.zeros((E, NJ))
        for i in range(NX):
            thru = up_q + inj  # 이 칸을 지나 뒤로 가는 전체 풍량
            vel = (thru[:, 0] - inj[:, 0] / 2) / open_
            mv = (MIX0 + MIXV * vel) * sk["mix"]
            M = (thru * COL + give + out_j)[:, :, None] * eye - move
            for a, b, side in pairs:
                m = mv * (dx * H / NL if side else dx * W / NW * gate[:, a])
                M[:, a, a] += m; M[:, b, b] += m; M[:, a, b] -= m; M[:, b, a] -= m  # noqa: E702
            qu = up_q * COL
            # 열: 닭의 현열이 온도에 따라 바뀌므로 두 번 고쳐 푼다
            K = RHO * CP * M + (uaw + uar + kf_ + ks_ + slab)[:, :, None] * eye
            rhs = RHO * CP * (qu * x_t + fresh_s * to[:, None] + in_j * mix_in(tb, ta)) + slab * mix_in(t_lo, t_hi) + uaw * to[:, None] + uar * tsa[:, None] + kf_ * Tf[:, i] + ks_ * Ts_[:, i]
            t = T[:, i]
            kb = (base * act)[:, None] * birds
            for _ in range(2):
                s0 = shares(cage, t)[1] * sk["sens"][:, None]
                d = (shares(cage, t + 0.5)[1] * sk["sens"][:, None] - s0) / 0.5
                stay = np.ones((E, NJ))
                stay[:, :NJ - NW] -= pl[:, :NJ - NW]
                J = (kb * d * stay)[:, :, None] * eye
                src = kb * (s0 - d * t) * stay
                for j in range(NJ - NW):  # 위층으로 오르는 몫
                    J[:, j + NW, j] += pl[:, j] * kb[:, j] * d[:, j]
                    src[:, j + NW] += pl[:, j] * kb[:, j] * (s0 - d * t)[:, j]
                t = np.linalg.solve(K - J, (rhs + src)[:, :, None])[:, :, 0]
            tot, sen = shares(cage, t)
            lat = kb * np.maximum(0.05, tot - sen * sk["sens"][:, None]) / HFG / RHO
            co2 = kb * tot * 0.185 / 1000 / 3600 * 1e6
            am = nh3[:, None] * birds * np.clip(1.17 ** (t - 24), 0.25, 3) * NH3_PPM
            R = np.stack([qu * x_w + fresh_s * wo[:, None] + in_j * mix_in(wb, wa) + lat, qu * x_c + fresh_s * CO2_OUT + in_j * mix_in(cb, ca) + co2, qu * x_n + in_j * mix_in(nb_, na_) + am], 2)
            y = np.linalg.solve(M, R)
            x_t, x_w, x_c, x_n = t, np.minimum(y[:, :, 0], w_of(t, 100)), y[:, :, 1], y[:, :, 2]
            T[:, i] = t
            up_q = thru
            if s >= 0:
                out["store"][s, :, 0] += (kf_ * (Tf[:, i] - t)).sum(1)
                out["store"][s, :, 1] += (ks_ * (Ts_[:, i] - t)).sum(1)
                out["T"][s, :, i], out["W"][s, :, i], out["C"][s, :, i], out["N"][s, :, i], out["V"][s, :, i] = x_t, x_w, x_c, x_n, vel[:, None]
        if s >= 0:
            out["arc"][s] = arc
        if s < 0:
            Tf, Ts_ = T.copy(), T.copy()
            continue
        Tf = np.where(cf[:, None] > 0, (cf[:, None] / DT * Tf + hf[:, None] * T) / np.maximum(1e-9, cf[:, None] / DT + hf[:, None]), T)
        Ts_ = np.where(cs[:, None] > 0, (cs[:, None] / DT * Ts_ + hs[:, None] * T) / np.maximum(1e-9, cs[:, None] / DT + hs[:, None]), T)
    out["birds"] = birds
    return out


def shared(spec: dict) -> bool:
    """여러 층이 한 공간인지 (층 바닥이 복도에만 있거나 가운데가 뚫렸거나)."""
    kind = spec.get("floor_kind", "sealed")  # 복도 바닥 구조는 케이지에만 있다
    return int(spec.get("floors", 1)) > 1 and (kind == "side" or (kind == "walk" and spec["housing"] == "cage"))


def whole(spec: dict) -> dict:
    """한 공간인 여러 층을 높은 계사 하나로. 층 바닥은 위아래로 섞이고 오르는 것을 가리는 몫(rise)으로 들어간다."""
    n = int(spec["floors"])
    hens = (list(spec.get("floor_birds") or []) + [spec["birds"]] * n)[:n]
    W = spec["width"]
    if spec["floor_kind"] == "side":  # 양옆 바닥, 가운데 뚫림
        gap = min(W, spec.get("void_width", 3.0))
        rise = [max(0.0, gap - W / 2) / (W / 2), min(1.0, gap / (W / 2))]
    else:  # 케이지 사이 복도에만 바닥 (구멍 난 판)
        rows = max(1, round((W - 1.2) / 2.9))
        aisle = 1 - rows * min(1.7, (W - 1.2) / rows - 1) / W
        rise = [1 - aisle * (1 - spec.get("deck_open", 40) / 100)] * 2
    share = [[max(0.0, min((f + 1) / n, (j + 1) / NL) - max(f / n, j / NL)) for j in range(NL)] for f in range(n)]
    lw = [sum(hens[f] * share[f][j] for f in range(n)) for j in range(NL)]
    return {**spec, **{k: spec[k] * n for k in ("height", "tiers", "fans", "side_area", "inlet_area", "pad_area")}, "birds": sum(hens), "places": spec["birds"] * n, "floors": 1, "levels": n,
            "rise": rise, "layer_w": lw if sum(lw) else [1, 1, 1], "share": share, "hens": hens}


def building(spec: dict, wx: list[dict], control: dict | None, band: bool = True) -> list[dict]:
    """1층부터 맨 위층까지. 층 사이로 오가는 공기와 열은 앞서 푼 이웃 층 온도로 정하고 되풀이해 맞춘다.
    floor_birds 로 층마다 수수를 달리 둘 수 있다. 0 이면 빈 층: 팬을 끄고 입기창을 닫으며, 공기는 벽 틈과 층 사이 구멍으로만 드나든다."""
    if shared(spec):
        sp = whole(spec)
        n = sp["levels"]
        c = control and {**control, "fans": control["fans"] * n, "night_fans": None if control["night_fans"] is None else control["night_fans"] * n}
        plan, sh = schedule(sp, wx, c), shakes() if band else shakes(1)
        r = march([sp] * len(sh), [plan] * len(sh), sh)
        out = []
        for f in range(n):  # 층마다 그 높이의 칸만 모아 본다. 팬·풍량·전력은 건물 전체 값
            w = np.repeat(np.array(sp["share"][f]) * n, NW) / NW
            out.append({**_pack(sp, plan, {**{k: v for k, v in r.items() if k != "birds"}, "birds": w}), "empty": sp["hens"][f] <= 0})
        return out
    n = int(spec.get("floors", 1))
    specs = [{**spec, "u_roof": spec["u_roof"] if f == n - 1 else 0.0} for f in range(n)]
    hens = (list(spec.get("floor_birds") or []) + [spec["birds"]] * n)[:n]
    empty = [n > 1 and b <= 0 for b in hens]
    for f in range(n):
        specs[f].update({"places": spec["birds"], "birds": hens[f]} if n > 1 else {})
        if empty[f]:
            specs[f]["target"] = -50  # 빈 층의 틈새 공기는 바람만 민다
    shut = {"fans": 0, "speed": 100, "opening": 0, "night_fans": None, "night_from": 0, "night_to": 0}
    plans = [schedule(s, wx, shut if e else control) for s, e in zip(specs, empty, strict=True)]
    if n > 1:
        crack = envelope(spec)["leak"]
        area, hgt, slab = spec.get("shaft_area", 2.0), spec["height"], U_SLAB * spec["length"] * spec["width"]
        for f in range(n - 1):
            specs[f]["slab_hi"] = specs[f + 1]["slab_lo"] = slab
            plans[f]["a"][:, 28] = plans[f + 1]["a"][:, 27] = max(spec["target"], 0)
        for _ in range(10 if any(empty) else 4):
            r = march(specs, plans, shakes(1) * n)
            edge = lambda k, js: r[k].astype(float)[:, :, :, js].mean((2, 3))  # noqa: E731, B023
            top, low = {k: edge(k, [4, 5]) for k in "TWCN"}, {k: edge(k, [0, 1]) for k in "TWCN"}
            mid = r["T"].astype(float).mean((2, 3))
            for f in range(n - 1):
                to = plans[f]["a"][:, 0]
                dp = RHO * G * hgt * ((mid[:, f] + mid[:, f + 1]) / 2 - to) / (273.15 + to)
                # 빈 층으로 간 공기는 벽 틈으로 빠져나가야 하므로 구멍과 틈을 차례로 지난다
                hole = (max(area, 1e-9) ** -2 + (empty[f] + empty[f + 1]) * max(crack, 1e-9) ** -2) ** -0.5
                q = CD * hole * np.sign(dp) * np.sqrt(2 * np.abs(dp) / RHO)
                for g in (f, f + 1):
                    if not empty[g]:
                        q = np.clip(q, -0.5 * plans[g]["a"][:, 7], 0.5 * plans[g]["a"][:, 7])
                q = q if _ == 0 else (q + plans[f]["a"][:, 22]) / 2
                plans[f]["a"][:, 22:27] = np.stack([q] + [low[k][:, f + 1] for k in "TWCN"], 1)
                plans[f + 1]["a"][:, 17:22] = np.stack([q] + [top[k][:, f] for k in "TWCN"], 1)
                plans[f]["a"][:, 28], plans[f + 1]["a"][:, 27] = low["T"][:, f + 1], top["T"][:, f]
            for f in range(n):
                if empty[f]:
                    a = plans[f]["a"]
                    a[:, 7] = a[:, 8] + np.maximum(0, a[:, 17] - a[:, 22])
    sh = shakes() if band else shakes(1)
    k = len(sh)
    r = march([s for s in specs for _ in sh], [p for p in plans for _ in sh], sh * n)
    for f in range(n):  # CFD 에는 바닥·천장으로 드는 열(W)로 넘긴다
        own = r["T"][:, f * k].astype(float)
        plans[f]["a"][:, 27] = specs[f].get("slab_lo", 0) * (plans[f]["a"][:, 27] - own[:, :, [0, 1]].mean((1, 2)))
        plans[f]["a"][:, 28] = specs[f].get("slab_hi", 0) * (plans[f]["a"][:, 28] - own[:, :, [4, 5]].mean((1, 2)))
    res = [_pack(specs[i], plans[i], {a: (v[:, i * k:(i + 1) * k] if a != "birds" else v[i * k]) for a, v in r.items()}) for i in range(n)]
    for x, e in zip(res, empty, strict=True):
        x["empty"] = e
    return res


def simulate_many(cases: list[tuple[dict, list[dict], dict | None]], band: bool = True) -> list[dict]:
    """[(계사, 날씨, 제어)] 를 한 번에. 날씨 길이는 모두 같아야 한다."""
    plans = [schedule(*c) for c in cases]
    sh = shakes() if band else shakes(1)
    k = len(sh)
    r = march([c[0] for c in cases for _ in sh], [p for p in plans for _ in sh], sh * len(cases))
    return [_pack(c[0], plans[i], {a: (v[:, i * k:(i + 1) * k] if a != "birds" else v[i * k]) for a, v in r.items()}) for i, c in enumerate(cases)]


def simulate(spec: dict, wx: list[dict], control: dict | None, band: bool = False) -> dict:
    """control=None 이면 자동 제어. 아니면 {fans, speed, opening, night_fans, night_from, night_to} 로 고정 운전."""
    return simulate_many([(spec, wx, control)], band)[0]


def _pack(spec: dict, plan: dict, r: dict) -> dict:
    a, T = plan["a"], r["T"].astype(float)
    who = r["birds"]  # 닭이 있는 칸의 무게
    mean = (T * who).sum(3).mean(2)  # (시각, 경우)
    lo, hi = np.percentile(mean, 10, axis=1), np.percentile(mean, 90, axis=1)
    has = who > 0
    t0, w0, c0, n0, v0 = T[:, 0], r["W"][:, 0].astype(float), r["C"][:, 0], r["N"][:, 0], r["V"][:, 0]
    rh = rh_of(t0, w0)
    et = effective_temp(t0, rh, v0)
    m = lambda x: (x * who).sum(2).mean(1)  # noqa: E731
    hen = lambda x, f: f(x[:, :, has], axis=(1, 2))  # noqa: E731
    cols = dict(mean=mean[:, 0], lo=lo, hi=hi, tmin=hen(t0, np.min), tmax=hen(t0, np.max), rh=m(rh), rhx=hen(rh, np.max), co2=hen(c0, np.max), nh3=hen(n0, np.max), et=m(et), v=v0[:, :, 0].max(1))
    tail = np.percentile(r["C"][:, :, :, has].max((2, 3)), 90, axis=1)
    layers = (t0.reshape(len(t0), NX, NL, NW)).mean((1, 3))
    steps = []
    for s, at in enumerate(plan["at"]):
        x = a[s]
        steps.append({"at": at, "out": round(x[0], 1), "out_rh": round(x[1]), "zones": [round(float(z), 1) for z in (t0[s] * who).sum(1)], "cells": [round(float(z), 1) for z in t0[s].ravel()],
                      "cells_rh": [round(float(z)) for z in rh[s].ravel()], "layers": [round(float(z), 1) for z in layers[s]], "mean": round(float(cols["mean"][s]), 1), "lo": round(float(lo[s]), 1), "hi": round(float(hi[s]), 1),
                      "tmin": round(float(cols["tmin"][s]), 1), "tmax": round(float(cols["tmax"][s]), 1), "et": round(float(cols["et"][s]), 1), "rh": round(float(cols["rh"][s])),
                      "rh_max": round(float(cols["rhx"][s])), "co2": round(float(cols["co2"][s])), "nh3": round(float(cols["nh3"][s]), 1), "fans": round(float(x[12]), 2), "opening": round(x[13]), "dp": round(float(x[14]), 1),
                      "q": round(x[7] * 3600), "v": round(float(cols["v"][s]), 2), "kw": round(float(x[15]), 2), "pad": bool(x[16]), "end": bool(x[9]), "arc": round(float(r["arc"][s, 0])),
                      # CFD 경계조건: 바깥 온도·습기, 들어오는 공기 온도·습기, 지붕쪽 온도, 전체 풍량·틈새 풍량 ㎥/s, 닭 총열(20℃) W, 바닥·설비 열 W, 바닥 구멍·천장 구멍 (풍량 위로 +, 온도, 습기, CO2), 바닥·천장으로 드는 열 W
                      "bc": [round(float(z), 5) for z in (x[0], x[6], x[4], x[5], x[2], x[7], x[8], base_heat(spec) * activity(x[3]), *r["store"][s, 0], *x[17:21], *x[22:26], x[27], x[28])]})
    out = {"steps": steps, "summary": summary(steps)}
    out["summary"]["min_band"] = [round(float(np.percentile(mean.min(0), q)), 1) for q in (10, 90)]
    out["summary"]["max_band"] = [round(float(np.percentile(mean.max(0), q)), 1) for q in (10, 90)]
    out["summary"]["co2_high"] = round(float(tail.max()))
    return out


def summary(steps: list[dict]) -> dict:
    h = DT / 3600
    lo, hi = min(steps, key=lambda x: x["mean"]), max(steps, key=lambda x: x["mean"])
    f = lambda k: max(x[k] for x in steps)  # noqa: E731
    cnt = lambda ok: round(sum(h for x in steps if ok(x)), 1)  # noqa: E731
    return {"min": lo["mean"], "min_at": lo["at"], "min_fans": lo["fans"], "max": hi["mean"], "max_at": hi["at"], "max_fans": hi["fans"], "spot_min": min(x["tmin"] for x in steps), "spot_max": f("tmax"),
            "spread": round(max(x["tmax"] - x["tmin"] for x in steps), 1), "et_max": f("et"), "cold_h": cnt(lambda x: x["mean"] < COMFORT[0]), "ok_h": cnt(lambda x: COMFORT[0] <= x["mean"] <= COMFORT[1]),
            "warm_h": cnt(lambda x: x["mean"] > COMFORT[1]), "hot_h": cnt(lambda x: x["mean"] >= HOT), "swing": round(hi["mean"] - lo["mean"], 1), "co2_max": f("co2"), "nh3_max": f("nh3"), "rh_max": f("rh_max"),
            "dp_max": f("dp"), "v_max": f("v"), "drop_h": cnt(lambda x: x["arc"] > 75), "kwh_day": round(sum(x["kw"] for x in steps) / len(steps) * 24, 1), "hours": round(len(steps) * h, 1)}


# ---------------------------------------------------------------- 실측 맞추기

def predict(spec: dict, o: dict, k: float) -> tuple[float, float]:
    """잰 때의 조건이 이어졌다고 보고 계사 평균 (온도, CO2)."""
    sp = {**spec, "heat_adj": k}
    end = tunnel(sp, o["t_out"])
    f = solve_flow(sp, min(o["fans"], sp["fans"]), 1.0, o.get("opening"), end)
    ts, ws, _ = _supply(sp, o["t_out"], o["rh_out"], f["q"])
    t, _, c = steady(sp, max(f["q"], 1e-2), ts, ws, o["t_out"], o["hour"], envelope(sp)["ua"], end)
    return t, c


def calibrate(spec: dict, obs: list[dict]) -> dict:
    """잰 온도에 가장 잘 맞는 '닭 발열 보정'. 온도만으로는 발열이 센지 팬이 약한지 가를 수 없어 하나로 맞춘다."""
    rmse = lambda k: math.sqrt(sum((predict(spec, o, k)[0] - o["t_in"]) ** 2 for o in obs) / len(obs))  # noqa: E731
    best = min(range(50, 151), key=rmse)
    return {"heat_adj": best, "before": round(rmse(spec["heat_adj"]), 1), "after": round(rmse(best), 1), "edge": best in (50, 150),
            "rows": [{"t_in": o["t_in"], "before": round(predict(spec, o, spec["heat_adj"])[0], 1), "after": round(predict(spec, o, best)[0], 1)} for o in obs]}


# ---------------------------------------------------------------- 설계 점검

def _year_kwh(spec: dict, year: list[dict]) -> float | None:
    """지난 1년 날씨로 자동 운전했을 때 전력. 5일에 하루씩, 세 시간 간격으로 본다."""
    if len(year) < 300:
        return None
    st, ua, fan = {e: stages(spec, e) for e in (True, False)}, envelope(spec)["ua"], fan_of(spec)
    tot = n = 0
    for i in range(0, len(year), 5):
        for x in hourly_curve([year[i]])[::3]:
            ts, ws, _ = _supply(spec, x["t"], x["rh"])
            e = tunnel(spec, x["t"])
            c = st[e][pick_stage(spec, st[e], ts, ws, x["t"], int(x["at"][11:13]), ua, e)]
            tot += c["n"] * fan_watts(fan, c["dp"])
            n += 1
    return round(tot / n / 1000 * 24 * 365)


def check_design(spec: dict, hot: list[dict], cold: list[dict], year: list[dict], sweep: bool) -> dict:
    """가장 더운 때와 추운 때를 자동 운전으로 버티는지. sweep 이면 팬 대수를 바꿔 가며."""
    spec = {**spec, "floor_birds": None}  # 설계는 모든 층에 닭이 찼을 때로 본다
    n = int(spec["fans"])
    ks = sorted({max(1, round(n * f)) for f in (0.5, 0.65, 0.8, 1.0, 1.2, 1.4, 1.7)}) if sweep else [n]
    sp = [{**spec, "fans": k} for k in ks]
    # 여러 층이면 층마다 가장 나쁜 값
    worst = lambda fl: {k: (min if k == "min" else max)(f["summary"][k] for f in fl) for k in ("min", "max", "et_max", "hot_h", "v_max", "dp_max", "cold_h", "co2_max", "nh3_max")}  # noqa: E731
    if int(spec.get("floors", 1)) > 1:
        r = [worst(building(x, w, None, band=False)) for x in sp for w in (hot, cold)]
    else:
        r = [worst([y]) for y in simulate_many([(x, w, None) for x in sp for w in (hot, cold)], band=False)]
    rows = []
    for i, x in enumerate(sp):
        a, b = r[2 * i], r[2 * i + 1]
        y = whole(x) if shared(x) else x
        full = solve_flow(y, y["fans"], 1.0, None, tunnel(y, 99))
        rows.append({"fans": x["fans"], "hot_max": a["max"], "hot_et": a["et_max"], "hot_h": a["hot_h"], "v_max": a["v_max"], "dp_max": max(a["dp_max"], b["dp_max"]), "cold_min": b["min"], "cold_h": b["cold_h"],
                     "cold_co2": b["co2_max"], "cold_nh3": b["nh3_max"], "q_max": round(full["q"] * 3600), "q_bird": round(full["q"] * 3600 / max(1, y["birds"]), 1), "kwh_year": _year_kwh(y, year) if x["fans"] == n else None})
    # 전력은 모든 층을 더한다
    if int(spec.get("floors", 1)) > 1 and not shared(spec):
        for x in rows:
            if x["kwh_year"] is not None:
                x["kwh_year"] += (int(spec["floors"]) - 1) * _year_kwh({**spec, "u_roof": 0.0}, year)
    return {"now": next(x for x in rows if x["fans"] == n), "sweep": rows if sweep else []}


def size_fans(spec: dict, rise: float = 2.5, t: float = 30.0) -> int:
    """바깥 30℃일 때 끝쪽이 rise ℃ 넘게 오르지 않는 가장 적은 팬 대수 (처음 보여 줄 값)."""
    ua = envelope(spec)["ua"]
    for n in range(1, 201):
        q = solve_flow({**spec, "fans": n}, n, 1.0, None, tunnel(spec, t))["q"]
        if steady(spec, q, t, w_of(t, 60), t, 14, ua, False)[0] - t <= rise:
            return n
    return 200
