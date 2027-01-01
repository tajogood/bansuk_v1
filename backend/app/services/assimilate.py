"""실측값을 계산에 녹인다.

1) 센서 자리의 계산값이 잰 값과 맞도록, 밖에서 알 수 없는 조건(실제 설정 온도, 최소 환기, 팬 성능, 닭 발열, 틈새)을 찾는다.
   미리 아는 값에서 멀어질수록 벌점을 주는 베이즈 최소제곱이라, 센서가 하나여도 답이 하나로 정해지고 터무니없는 값으로 가지 않는다.
2) 그래도 남는 차이는 최적 내삽(optimal interpolation)으로 가까운 곳에 크게, 먼 곳에 작게 나눈다. 잰 때에서 멀어질수록 옅어진다.

화면의 CFD 도 1)의 조건으로 풀고 2)의 목표값(sensors[].t)에 맞춘다 (frontend/components/vent/nudge.ts 와 상수가 같아야 한다)."""
import datetime as dt
import math
from statistics import NormalDist

import numpy as np

from . import ventilation as V

# 이름: (사전 표준편차, 아래, 위). 로그 값. target 만 ℃ 차이
PRIOR = {"target": (2.0, -6.0, 6.0), "co2_max": (0.25, -0.6, 0.6), "fan_condition": (0.2, -0.7, 0.2), "heat_adj": (0.12, -0.35, 0.35), "leak_k": (0.5, -1.5, 1.5)}
SD_T, SD_C, SD_DAY = 0.5, 0.15, 1.0  # 잰 온도 ℃(센서 오차와 칸 크기), CO2 비, 하루 최저·최고로 적은 온도 ℃
TAU = 6 * 3600.0  # 남은 차이가 옅어지는 시간 (초)
SD_ALL, SD_NEAR, NOISE = 1.0, 1.0, 0.3  # 계사 전체에 걸친 차이, 자리마다 다른 차이, 센서 오차 ℃
REACH = (0.2, 1.5, 0.25)  # 자리마다 다른 차이가 닿는 거리: 길이의 몫, 높이 m, 폭의 몫
ODD = 8.0  # 다른 센서들과 이만큼 더 다르면 그 자리만의 사정(입기구 앞, 열풍기 곁)으로 본다 ℃. 잰 값은 그대로 반영하되 계사 전체의 조건을 찾을 때는 가볍게 본다
MAX_OBS = 48


def _apply(spec: dict, names: list[str], x: np.ndarray) -> dict:
    out = dict(spec)
    for k, v in zip(names, x, strict=True):
        v = float(v) * PRIOR[k][0]
        out[k] = spec[k] + v if k == "target" else spec.get(k, 1.0) * math.exp(v)
    return out


def _solve(specs: list[dict], wx: list[dict], control: dict | None) -> list[dict]:
    plans = [V.schedule(s, wx, control) for s in specs]
    r = V.march(specs, plans, V.shakes(1) * len(specs))
    T = r["T"].astype(float)
    return [{"T": T[:, i], "W": r["W"][:, i].astype(float), "C": r["C"][:, i].astype(float), "birds": r["birds"][i]} for i in range(len(specs))]


def cell_of(spec: dict, x: float, y: float, z: float) -> tuple[int, int]:
    f = lambda v, n: min(n - 1, max(0, int(v * n)))  # noqa: E731
    return f(x / spec["length"], V.NX), f(y / spec["height"], V.NL) * V.NW + (1 if min(z, spec["width"] - z) > spec["width"] / 4 else 0)


def _step(start: dt.datetime, at: dt.datetime) -> int:
    return round((at - start).total_seconds() / V.DT)


def kernel(spec: dict, a: np.ndarray, b: np.ndarray, both: bool = False) -> np.ndarray:
    """두 자리의 남은 차이가 함께 움직이는 정도. both: 72칸은 왼쪽과 오른쪽을 가르지 않는다"""
    sc = np.array([REACH[0] * spec["length"], REACH[1], REACH[2] * spec["width"]])
    fold = (lambda p: np.stack([p[:, 0], p[:, 1], np.minimum(p[:, 2], spec["width"] - p[:, 2])], 1)) if both else (lambda p: p)
    d = (fold(a)[:, None, :] - fold(b)[None, :, :]) / sc
    return SD_ALL ** 2 + SD_NEAR ** 2 * np.exp(-0.5 * (d ** 2).sum(2))


def _trust(res: np.ndarray, w: np.ndarray) -> np.ndarray:
    """센서의 오차 분산. 남은 차이가 클수록 센서 오차로 볼 수 없으므로 잰 값을 더 믿는다"""
    return (NOISE / max(1.0, math.sqrt(float((res ** 2).mean()))) / w) ** 2


def _spread(spec: dict, where: np.ndarray, sens: np.ndarray, res: np.ndarray, w: np.ndarray) -> np.ndarray:
    """센서마다 남은 차이 res(믿음 w)를 where 의 자리로 나눈 값"""
    ok = w > 0.05
    if not ok.any():
        return np.zeros(len(where))
    s = sens[ok]
    K = kernel(spec, s, s, True) + np.diag(_trust(res[ok], w[ok]))
    return kernel(spec, where, s, True) @ np.linalg.solve(K, res[ok])


def _odd(rows: list[dict], base: dict) -> set[str]:
    """한때에 잰 셋 이상의 센서 가운데 혼자 크게 다른 것"""
    gap: dict[str, list[float]] = {}
    for r in rows:
        if r["temp"] is not None:
            gap.setdefault(r["sensor"], []).append(r["temp"] - base["T"][r["s"]][r["cell"]])
    med = {k: float(np.median(v)) for k, v in gap.items()}
    out: set[str] = set()
    while len(med) - len(out) >= 3:
        left = {k: v for k, v in med.items() if k not in out}
        far = {k: abs(v - float(np.median([u for j, u in left.items() if j != k]))) for k, v in left.items()}
        k = max(far, key=far.get)
        if far[k] <= ODD:
            break
        out.add(k)
    return out


def fit(spec: dict, wx: list[dict], control: dict | None, sensors: dict[str, dict], readings: list[dict], daily: dict | None = None) -> dict | None:
    """sensors: {id: {x, y, z}}, readings: [{sensor, at, temp, rh, co2}] (시각순), daily: {lo, hi, date, at: 센서 id 또는 None(계사 평균)}.
    돌려주는 것: spec(맞춘 조건), params, sensors(센서마다 맞추기 전·후와 시각별 목표), apart. 쓸 실측값이 없으면 None."""
    start = dt.datetime.fromisoformat(wx[0]["at"])
    n = int((len(wx) - 1) * 3600 / V.DT) + 1
    rows = []
    for r in readings:
        at = r["at"] if isinstance(r["at"], dt.datetime) else dt.datetime.fromisoformat(r["at"])
        s = _step(start, at)
        t = r["temp"] if r["temp"] is not None and -20 <= r["temp"] <= 50 else None
        c = r["co2"] if r["co2"] is not None and 350 <= r["co2"] <= 20000 else None
        h = r["rh"] if r["rh"] is not None and 5 <= r["rh"] <= 100 else None
        if r["sensor"] in sensors and 0 <= s < n and not (t is None and c is None and h is None):
            p = sensors[r["sensor"]]
            rows.append({"sensor": r["sensor"], "s": s, "temp": t, "co2": c, "rh": h, "cell": cell_of(spec, p["x"], p["y"], p["z"])})
    if not rows and not daily:
        return None
    last = max([r["s"] for r in rows] + ([_step(start, dt.datetime.fromisoformat(daily["date"])) + 96] if daily else []))
    # 첫 실측값 12시간 앞부터만 푼다 (바닥과 설비가 데워지고 식는 기억은 그 안에 거의 사라진다)
    lead = max(0, int(min([r["s"] for r in rows] + ([0] if daily else [])) * V.DT / 3600) - 12)
    short = wx[lead:min(len(wx), max(lead + 3, math.ceil(last * V.DT / 3600) + 2))]
    lead = lead * 4
    for r in rows:
        r["s"] -= lead
    names = [k for k in PRIOR if control is None or k not in ("target", "co2_max")]
    lim = np.array([[PRIOR[k][1] / PRIOR[k][0], PRIOR[k][2] / PRIOR[k][0]] for k in names])
    base = _solve([spec], short, control)[0]
    apart = _odd(rows, base)
    full = _solve([spec], wx[:min(len(wx), lead // 4 + len(short))], control)[0] if lead else base  # 반영하기 전 계산 (어제 0시부터)
    used = rows

    # 자주 재는 센서가 다른 값을 덮지 않게 솎고, 한 센서의 무게를 묶는다
    obs: list[tuple] = []  # (종류, 걸음, 칸, 값, 표준편차)
    for sid in {r["sensor"] for r in used}:
        mine = [r for r in used if r["sensor"] == sid]
        mine = [mine[i] for i in sorted({round(j) for j in np.linspace(0, len(mine) - 1, min(len(mine), MAX_OBS))})]
        k = math.sqrt(max(1.0, len(mine) / 6)) * (4 if sid in apart else 1)
        for r in mine:
            if r["temp"] is not None:
                obs.append(("t", r["s"], r["cell"], r["temp"], SD_T * k, sid))
            if r["co2"] is not None:
                obs.append(("c", r["s"], r["cell"], math.log(r["co2"]), SD_C * k, sid))
    if daily:
        a = max(0, _step(start, dt.datetime.fromisoformat(daily["date"])) - lead)
        cell = cell_of(spec, **{k: sensors[daily["at"]][k] for k in "xyz"}) if daily.get("at") else None
        line = base["T"][a:a + 96, cell[0], cell[1]] if cell else (base["T"][a:a + 96] * base["birds"]).sum(2).mean(1)
        if len(line):
            obs += [("t", a + int(f(line)), cell, v, SD_DAY, None) for f, v in ((np.argmin, daily["lo"]), (np.argmax, daily["hi"])) if v is not None]
    if not obs:
        return None if not used else _done(spec, spec, names, np.zeros(len(names)), full, used, apart, sensors, n, None, lead)

    y, sd = np.array([o[3] for o in obs]), np.array([o[4] for o in obs])

    def look(b: dict) -> np.ndarray:
        pick = lambda o: (b["T"][o[1]] * b["birds"]).sum(1).mean() if o[2] is None else b["T" if o[0] == "t" else "C"][o[1]][o[2]]  # noqa: E731
        return np.array([math.log(max(1.0, pick(o))) if o[0] == "c" else pick(o) for o in obs])

    cost = lambda h, x: float((((y - h) / sd) ** 2).sum() + (x ** 2).sum())  # noqa: E731
    # 팬은 한 대씩 켜지므로 계산값이 계단처럼 바뀐다. 기울기 대신 여러 조건을 한꺼번에 풀어 좁혀 간다 (앙상블)
    x, best, hx = np.zeros(len(names)), base, look(base)
    now, tried, made = cost(hx, x), [(x, hx)], []
    for m, width in ((20, 1.0), (12, 0.45), (8, 0.2)):
        X = np.clip(x + _cloud(m, len(names)) * width, lim[:, 0], lim[:, 1])
        if len(tried) > len(names) + 2:  # 지금까지 푼 것으로 어림한 답도 함께 풀어 본다
            go = _leap(x, hx, _slope(tried, x, width * 2), y, sd)
            X[:2] = np.clip([go, x + (go - x) / 2], lim[:, 0], lim[:, 1])
        made.append((x.copy(), width, m))
        for a, b in zip(X, _solve([_apply(spec, names, a) for a in X], short, control), strict=True):
            h = look(b)
            tried.append((a, h))
            if cost(h, a) < now:
                x, best, hx, now = a, b, h, cost(h, a)
    # 한 점이 아니라 그럴듯한 조건들의 평균을 쓴다. 실측값이 적으면 저절로 처음 값 가까이에 머문다
    X, c = np.array([a for a, _ in tried]), np.array([cost(h, a) for a, h in tried])
    drew = sum(m * np.exp(-0.5 * ((X - at) ** 2).sum(1) / wd ** 2) / wd ** X.shape[1] for at, wd, m in made)
    lw = -0.5 * (c - c.min()) - np.log(drew + 1e-12)
    w = np.exp(lw - lw.max())
    x = np.clip((X * w[:, None]).sum(0) / w.sum(), lim[:, 0], lim[:, 1])
    best = _solve([_apply(spec, names, x)], short, control)[0]
    hx = look(best)
    return _done(spec, _apply(spec, names, x), names, x, full, used, apart, sensors, n, (obs, y, sd, hx, _slope(tried, x, 1.0), x), lead)


def _cloud(m: int, k: int) -> np.ndarray:
    """표준정규를 고르게 덮는 점들 (늘 같은 결과)"""
    return np.random.default_rng(7).permuted(np.array([[NormalDist().inv_cdf((i + 0.5) / m) for _ in range(k)] for i in range(m)]), axis=0)


def _slope(tried: list[tuple], x: np.ndarray, width: float) -> np.ndarray:
    """x 둘레에서 조건 하나가 바뀔 때 계산값이 바뀌는 정도 (가까운 것에 무게를 둔 직선 맞춤)"""
    X, H = np.array([a for a, _ in tried]) - x, np.array([h for _, h in tried])
    w = np.exp(-0.5 * (X ** 2).sum(1) / max(width, 0.3) ** 2 / X.shape[1])[:, None]
    P = np.concatenate([X, np.ones((len(X), 1))], 1)
    return np.linalg.solve((P * w).T @ P + 1e-2 * np.eye(P.shape[1]), (P * w).T @ H)[:-1].T


def _leap(x: np.ndarray, h: np.ndarray, J: np.ndarray, y: np.ndarray, sd: np.ndarray) -> np.ndarray:
    Jw = J / sd[:, None]
    return x + np.linalg.solve(Jw.T @ Jw + np.eye(len(x)), Jw.T @ ((y - h) / sd) - x)


def _done(spec, tuned, names, x, full, used, apart, sensors, n, lin, lead) -> dict:
    ids = sorted({r["sensor"] for r in used if r["temp"] is not None or r["rh"] is not None})
    out = {}
    for sid in ids:
        mine = [r for r in used if r["sensor"] == sid]
        one = {k: sensors[sid][k] for k in "xyz"} | {"cell": mine[0]["cell"]}
        for key in ("temp", "rh"):
            m = {r["s"] + lead: r[key] for r in mine if r[key] is not None}
            if not m:
                continue
            ks = np.array(sorted(m))
            g = np.arange(n)
            w = np.exp(-np.abs(g[:, None] - ks[None, :]).min(1) * V.DT / TAU)
            one[key] = {"seen": m, "w": w, "last": int(ks[-1])}
        if "temp" in one:
            k = one["temp"]["last"]
            one["before"], one["got"] = float(full["T"][k][one["cell"]]), float([r["temp"] for r in mine if r["s"] == k - lead and r["temp"] is not None][-1])
        out[sid] = one
    params = {}
    for k, v in zip(names, x, strict=True):
        if abs(v) * PRIOR[k][0] > (0.3 if k == "target" else 0.03):
            params[k] = {"from": round(spec.get(k, 1.0), 2), "to": round(tuned[k], 2), "edge": bool(min(abs(v - PRIOR[k][1] / PRIOR[k][0]), abs(v - PRIOR[k][2] / PRIOR[k][0])) < 1e-6)}
    return {"spec": tuned, "params": params, "sensors": out, "apart": sorted(apart), "blind": _blind(spec, out, lin)}


def _blind(spec: dict, out: dict, lin) -> float | None:
    """센서를 하나씩 빼고 나머지로 그 자리를 맞혀 본 평균 오차 ℃ (조건 찾기는 선형으로 어림). 센서가 둘 이상일 때만"""
    ids = [k for k, v in out.items() if "temp" in v]
    if len(ids) < 2 or lin is None or lin[4] is None:
        return None
    obs, y, sd, h, J, x = lin
    who = np.array([o[5] or "" for o in obs])
    err = []
    pos = np.array([[out[k][c] for c in "xyz"] for k in ids])
    for i, k in enumerate(ids):
        m = who != k
        Jm = J[m] / sd[m, None]
        dx = np.clip(np.linalg.solve(Jm.T @ Jm + np.eye(len(x)), Jm.T @ ((y[m] - h[m]) / sd[m]) - x), -1.5, 1.5)
        j = [n for n, o in enumerate(obs) if o[5] == k and o[0] == "t"][-1:]
        if not j:
            continue
        j, s = j[0], obs[j[0]][1]
        res, w = [], []
        for q in ids:
            near = [n for n, o in enumerate(obs) if o[5] == q and o[0] == "t"]
            n = min(near, key=lambda n: abs(obs[n][1] - s))  # noqa: B023
            res.append(y[n] - (h + J @ dx)[n])
            w.append(0.0 if q == k else math.exp(-abs(obs[n][1] - s) * V.DT / TAU))
        add = _spread(spec, pos[i:i + 1], pos, np.array(res), np.array(w))[0]
        err.append(abs(y[j] - (h + J @ dx)[j] - add))
    return round(float(np.mean(err)), 1) if err else None


def correct(spec: dict, steps: list[dict], got: dict) -> None:
    """맞춘 조건으로 다시 푼 steps 의 72칸에 남은 차이를 나눈다. 센서마다 시각별 목표(t, rh)와 믿음(w)을 적는다."""
    L, W, H = spec["length"], spec["width"], spec["height"]
    where = np.array([[(i + 0.5) * L / V.NX, (j + 0.5) * H / V.NL, W * (0.375 if c else 0.125)] for i in range(V.NX) for j in range(V.NL) for c in range(V.NW)])
    layer = np.array([1, 1, 0.58] if spec["housing"] == "cage" else [1.0, 0, 0])
    birds = np.repeat(layer / layer.sum() / V.NW, V.NW)
    ids = list(got["sensors"])
    pos = np.array([[got["sensors"][k][c] for c in "xyz"] for k in ids]).reshape(-1, 3)
    for v in got["sensors"].values():  # 남은 차이는 처음부터 끝까지 푼 이 계산에서 잰다
        at = v["cell"][0] * V.NJ + v["cell"][1]
        for key, name in (("temp", "cells"), ("rh", "cells_rh")):
            if key in v:
                ks = sorted(k for k in v[key]["seen"] if k < len(steps))
                v[key]["res"] = np.interp(np.arange(len(steps)), ks, [v[key]["seen"][k] - steps[k][name][at] for k in ks])
        v["t"], v["h"], v["w"] = [], [], []
    for s, st in enumerate(steps):
        cells, hum = np.array(st["cells"], float), np.array(st["cells_rh"], float)
        pick = lambda key, f: np.array([got["sensors"][k][key][f][s] if key in got["sensors"][k] else 0.0 for k in ids])  # noqa: E731, B023
        wt, wh = pick("temp", "w"), pick("rh", "w")
        for i, k in enumerate(ids):
            v, c = got["sensors"][k], got["sensors"][k]["cell"]
            at = c[0] * V.NJ + c[1]
            v["t"].append(round(float(cells[at] + v["temp"]["res"][s]), 2) if wt[i] > 0.05 else None)
            v["h"].append(round(float(np.clip(hum[at] + v["rh"]["res"][s], 5, 100)), 1) if wh[i] > 0.05 else None)
            v["w"].append(round(float(max(wt[i], wh[i])), 3))
        if (wt <= 0.05).all() and (wh <= 0.05).all():
            continue
        dT = _spread(spec, where, pos, pick("temp", "res"), wt)
        vapor = V.w_of(cells, hum)
        T = cells + dT
        RH = V.rh_of(T, vapor)
        if (wh > 0.05).any():  # 온도를 고친 뒤의 습도에서 남는 차이
            at = [got["sensors"][k]["cell"][0] * V.NJ + got["sensors"][k]["cell"][1] for k in ids]
            left = np.array([(got["sensors"][k]["h"][-1] - RH[a]) if got["sensors"][k]["h"][-1] is not None else 0.0 for k, a in zip(ids, at, strict=True)])
            K = kernel(spec, pos[wh > 0.05], pos[wh > 0.05], True) + np.diag(_trust(left[wh > 0.05], wh[wh > 0.05]))
            RH = RH + kernel(spec, where, pos[wh > 0.05], True) @ np.linalg.solve(K, left[wh > 0.05])
        RH = np.clip(RH, 5, 100)
        g, who = T.reshape(V.NX, V.NJ), birds > 0
        m = float((dT.reshape(V.NX, V.NJ) * birds).sum(1).mean())
        st.update(cells=[round(float(v), 1) for v in T], cells_rh=[round(float(v)) for v in RH], zones=[round(float(v), 1) for v in (g * birds).sum(1)], layers=[round(float(v), 1) for v in g.reshape(V.NX, V.NL, V.NW).mean((0, 2))],
                  mean=round(st["mean"] + m, 1), lo=round(st["lo"] + m, 1), hi=round(st["hi"] + m, 1), et=round(st["et"] + m, 1), tmin=round(float(g[:, who].min()), 1), tmax=round(float(g[:, who].max()), 1),
                  rh=round(float((RH.reshape(V.NX, V.NJ) * birds).sum(1).mean())), rh_max=round(float(RH.reshape(V.NX, V.NJ)[:, who].max())))


def public(got: dict, steps: list[dict]) -> dict:
    """화면에 보낼 것"""
    rows = []
    for k, v in got["sensors"].items():
        r = {"id": k, "x": v["x"], "y": v["y"], "z": v["z"], "t": v["t"], "h": v["h"], "w": v["w"], "at": None}
        if "temp" in v:
            s = v["temp"]["last"]
            r.update(at=steps[s]["at"], temp=round(v["got"], 1), before=round(v["before"], 1), after=steps[s]["cells"][v["cell"][0] * V.NJ + v["cell"][1]])
        rows.append(r)
    return {"params": got["params"], "sensors": rows, "apart": got["apart"], "blind": got["blind"]}
