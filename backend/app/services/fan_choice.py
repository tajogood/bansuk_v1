"""환기팬 추천: 어느 모델을 몇 대 달 때 총비용(팬값 + 시공 + 전기료)이 가장 적은가.

1. 필요한 풍량: 마리당 기준 환기량과 '앞뒤 온도 차' 가운데 큰 쪽. 한 층에 한 대가 고장 나도 지키게 할 수 있다.
2. 모델마다 그 풍량을 내는 가장 적은 대수 (그 계사의 입기구·패드가 만드는 정압에서).
3. 지난 1년 날씨에서 시간마다 필요한 풍량을 구해 두고, 모델마다 그만큼 내는 데 드는 전기를 셈한다. 모두 같은 환기를 한다고 놓고 견준다.
4. 가격을 모르는 모델은 지어내지 않고, 지금 1등과 비용이 같아지는 값(break_even)을 알려 준다.

기준 환기량의 근거: 독일 DIN 18910 5.0㎥/h·수, 다단 터널 계사 여름 관행 9~10 (Big Dutchman), 미국 케이지 계사 실측 최대 6.0 (Zhao 외 2015).
앞뒤 온도 차: 5°F(2.8℃)를 넘지 않게 (Auburn대 터널환기 지침).
"""
from __future__ import annotations

import math

from . import ventilation as V

RISE_MAX = 2.8
BINS = 36

# 참고가: 국내 견적이 아니다. 원/대, 부가세·운임·관세·시공 빠짐
REF_PRICE = {"munters-em50n-15": {"won": 1220000, "low": 1100000, "high": 1350000,
                                 "note": "EM50 1.5마력 유럽 온라인 판매가 775~953유로를 2026-12-30 환율(1유로 1,416.71원)로 바꾼 값의 가운데. 국내 견적이 아닙니다"}}
# 농사용(을) 저압: 전력량 65.9 + 기후환경 9.0 + 연료비조정 5.0 (2026년 10~12월), 기본요금 1,150원/kW·월. 부가세·기금 빠짐
KWH_WON, BASE_WON = 79.9, 1150


def floor_specs(spec: dict) -> list[tuple[dict, int]]:
    """[(한 층의 계사, 층 수)]. 맨 위층만 지붕이 바깥에 닿고, 아래층들은 위가 다른 층이라 지붕으로 열이 드나들지 않는다."""
    n = int(spec.get("floors", 1))
    return [(spec, 1)] + ([(lower(spec), n - 1)] if n > 1 else [])


def lower(spec: dict) -> dict:
    return {**spec, "u_roof": 0.0}


def pressure(spec: dict, q: float, end: bool) -> float:
    """풍량 q 를 들일 때 정압: 입기창을 여닫아 목표 정압을 지키고, 다 열어도 모자라면 오른다."""
    if q <= 0:
        return 0.0
    env = V.envelope(spec)
    dp = V.RHO / 2 * (q / (V.CD * ((spec["inlet_area"] if end else spec["side_area"]) + env["leak"]))) ** 2
    if end and spec["pad_area"]:
        dp += V.PAD_K * (q / spec["pad_area"]) ** 2
    return max(dp, spec["dp_target"])


def need_flow(spec: dict, hot: dict, per_bird: float) -> tuple[float, str]:
    """한 층에 필요한 가장 큰 풍량 ㎥/s 와 무엇이 정했는지."""
    a = per_bird * spec["birds"] / 3600
    t = hot["t_max"]
    ua = V.envelope(spec)["ua"]
    lo, hi = 0.1, 2000.0
    for _ in range(40):  # 끝쪽 온도가 들어온 공기보다 RISE_MAX 넘게 오르지 않는 풍량
        mid = (lo + hi) / 2
        ts, ws, _ = V._supply(spec, t, 50.0, mid)
        if V.steady(spec, mid, ts, ws, t, 15, ua, False)[0] - ts > RISE_MAX:
            lo = mid
        else:
            hi = mid
    return (a, "bird") if a >= hi else (hi, "rise")


def demand(spec: dict, year: list[dict], cap: float) -> list[tuple[bool, float, float]]:
    """1년 동안 필요한 풍량의 분포 [(터널인지, ㎥/s, 시간)]. 5일에 하루, 세 시간 간격으로 본다."""
    ua = V.envelope(spec)["ua"]
    box: dict[tuple[bool, int], list[float]] = {}
    n = 0
    for i in range(0, len(year), 5):
        for x in V.hourly_curve([year[i]])[::3]:
            t, rh, h = x["t"], x["rh"], int(x["at"][11:13])
            end = V.tunnel(spec, t)
            ts, ws, _ = V._supply(spec, t, rh)
            lo, hi = 0.02 * cap, cap
            for _ in range(12):
                mid = (lo + hi) / 2
                a, _rh, c = V.steady(spec, mid, ts, ws, t, h, ua, end)
                if a > spec["target"] or c > spec["co2_max"]:
                    lo = mid
                else:
                    hi = mid
            box.setdefault((end, min(BINS - 1, int(hi / cap * BINS))), []).append(hi)
            n += 1
    return [(e, sum(q) / len(q), len(q) / n * 8760) for (e, _), q in sorted(box.items())]


def watts_for(spec: dict, fan: dict, n: int, q: float, dp: float) -> float:
    """팬 n대로 풍량 q 를 낼 때 드는 W. 켜고 끄는 팬은 모자란 몫을 타이머로, 변속 팬은 대수와 회전수를 가장 아끼는 쪽으로."""
    cond = spec["fan_condition"] / 100
    one = cond * V.fan_flow(fan["curve"], dp)
    if one <= 0:
        return math.inf
    base = min(n, q / one) * V.fan_watts(fan, dp)
    if not fan.get("vfd"):
        return base
    best = base
    for k in range(max(1, math.ceil(q / one - 1e-9)), n + 1):
        lo, hi = 0.2, 1.0
        for _ in range(14):
            mid = (lo + hi) / 2
            if k * cond * V.fan_flow(fan["curve"], dp, mid) < q:
                lo = mid
            else:
                hi = mid
        w = k * V.fan_watts(fan, dp, hi)
        if w > best * 1.15:
            break
        best = min(best, w)
    return best


def recommend(spec: dict, fans: list[dict], hot: dict, year: list[dict], q: dict) -> dict:
    """fans: [{id,name,curve,watts,sp?,vfd?,size_mm,price|None}], q: {per_bird, spare, years, kwh_won, base_won, install}"""
    floors = int(spec.get("floors", 1))
    qn, by = need_flow(spec, hot, q["per_bird"])
    end = V.tunnel(spec, 99)
    dp = pressure(spec, qn, end)
    dem = [(sp, k, demand(sp, year, qn)) for sp, k in floor_specs(spec)]
    spare = 1 if q["spare"] else 0
    want_area = qn / (V.CD * math.sqrt(2 * spec["dp_target"] / V.RHO))
    fit = max(1, int((spec["width"] - 0.6) / (fans[0]["size_mm"] / 1000 * 1.12))) * max(1, int(spec["height"] / (fans[0]["size_mm"] / 1000 * 1.12))) if fans else 0
    rows = []
    for f in fans:
        one = spec["fan_condition"] / 100 * V.fan_flow(f["curve"], dp)
        need = math.ceil(qn / one - 1e-6) + spare if one > 0 else 999
        if need > 80:
            rows.append({"id": f["id"], "fans": None, "why": "이 계사의 정압에서는 풍량이 나오지 않음"})
            continue

        def cost(n: int, f=f) -> dict:
            kwh = sum(k * h * watts_for(sp, f, n, x, pressure(sp, x, e)) / 1000 for sp, k, d in dem for e, x, h in d)
            kw = n * floors * V.fan_watts(f, dp) / 1000
            power = kwh * q["kwh_won"] + kw * q["base_won"] * 12
            buy = None if f.get("price") is None else n * floors * (f["price"] + q["install"])
            return {"fans": n, "kwh": round(kwh), "power": round(power), "buy": buy, "total": None if buy is None else round(buy + power * q["years"]), "run": round(power * q["years"] + n * floors * q["install"])}

        # 변속 팬은 더 달고 천천히 돌리면 총비용이 줄 수도 있다
        tries = [cost(n) for n in range(need, min(80, need + (max(2, need // 3) if f.get("vfd") else 0)) + 1)]
        c = min(tries, key=lambda x: x["total"] if x["total"] is not None else x["fans"])
        rows.append({"id": f["id"], "min_fans": need, **c, "q_bird": round(c["fans"] * one * 3600 / spec["birds"], 1), "price": f.get("price")})
    ok = [r for r in rows if r.get("total") is not None]
    best = min(ok, key=lambda r: r["total"]) if ok else None
    for r in rows:
        if r["fans"] and best:
            r["break_even"] = max(0, round((best["total"] - r["run"]) / (r["fans"] * floors), -3))
    rows.sort(key=lambda r: (r["fans"] is None, r.get("total") is None, r.get("total") or 0, r.get("power") or 0))
    return {"rows": rows, "best": best["id"] if best else None, "need_q": round(qn * 3600), "need_bird": round(qn * 3600 / spec["birds"], 1), "by": by, "dp": round(dp, 1), "floors": floors,
            "inlet_have": spec["inlet_area"] if end else spec["side_area"], "inlet_want": round(want_area, 1), "wall_fit": fit, "speed": round(qn / (spec["width"] * spec["height"] * spec["free_area"] / 100), 1)}
