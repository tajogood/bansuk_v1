"""환기 시뮬레이션: 물리 수지, 팬 곡선, 자동 제어, 저장·권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, House, UserFarm, WeatherDay  # noqa: E402
from app.routers.ventilation import EXAMPLE as _EXAMPLE  # noqa: E402
from app.services import ventilation as V  # noqa: E402
from app.services import weather  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()
CTRL = {"fans": 10, "speed": 100, "opening": 50, "night_fans": None, "night_from": 20, "night_to": 7}

EXAMPLE = {**_EXAMPLE, "floor_kind": "sealed"}


def _wx(lo, hi, dew, sun=0):
    return V.hourly_curve([{"date": f"2026-04-0{i}", "t_min": lo, "t_max": hi, "dew": dew, "sun": sun} for i in (1, 2, 3)])


def test_fan_curve_and_affinity():
    c = [[0, 36000], [50, 18000]]
    assert V.fan_flow(c, 0) == 10 and V.fan_flow(c, 25) == 7.5 and V.fan_flow(c, 100) == 0
    assert V.fan_flow(c, 25 / 4, 0.5) == pytest.approx(7.5 / 2)  # 회전수 절반: 풍량 절반, 정압 1/4
    for f in V.FANS:  # 자료를 옮겨 적은 표가 정압이 오를수록 줄어드는지
        assert all(b[0] > a[0] and b[1] < a[1] for a, b in zip(f["curve"], f["curve"][1:], strict=False))


def test_pressure_balance():
    half, full = (V.solve_flow(EXAMPLE, 20, 1, o, True) for o in (20, 100))
    assert half["dp"] > full["dp"] and half["q"] < full["q"]  # 입기창을 닫으면 정압이 오르고 풍량이 준다
    held = V.solve_flow(EXAMPLE, 5, 1, None, True)
    assert held["dp"] == pytest.approx(EXAMPLE["dp_target"], abs=0.2) and held["opening"] < 100
    assert V.solve_flow(EXAMPLE, 0.5, 1, None, True)["q"] == pytest.approx(V.solve_flow(EXAMPLE, 1, 1, None, True)["q"] / 2)


def _flat(t, rh=60, hours=73, wind=0.0):
    return [{"at": f"2026-04-{1 + h // 24:02d}T{h % 24:02d}:00", "t": float(t), "rh": rh, "sun": 0, "wind": wind} for h in range(hours)]


def test_heat_water_and_gas_balance_close(monkeypatch):
    """날씨가 일정하면 닭이 낸 것 = 팬으로 나간 것 + 벽으로 나간 열. 72칸을 다 더해도 새거나 생기지 않는다."""
    monkeypatch.setattr(V, "ACT", 0.0)
    for mode in ("side", "end"):
        for housing in ("cage", "floor"):
            sp = {**EXAMPLE, "inlet": mode, "housing": housing}
            plan = V.schedule(sp, _flat(10), CTRL)
            r = V.march([sp], [plan], V.shakes(1))
            T, W, C = (r[k][-1, 0].astype(float) for k in "TWC")
            tot, sen = V.shares(housing == "cage", T)
            k = V.base_heat(sp) / V.NX * r["birds"][0]
            q, e = plan["a"][-1, 7], V.envelope(sp)
            out = lambda x: (x[-1] * V.COL).sum()  # noqa: E731  끝 칸에서 팬으로 나가는 공기 (줄마다 풍량 몫)
            wall = ((T - 10) * (e["wall"] * sp["u_wall"] * V.WALLS + e["roof"] * sp["u_roof"] * V.np.array([0, 0, 0, 0, .5, .5]))).sum() / V.NX
            # 바닥은 72시간 지나면 거의 평형
            assert q * V.RHO * V.CP * (out(T) - 10) + wall == pytest.approx((k * sen).sum(), rel=0.02), (mode, housing)
            assert q * V.RHO * V.HFG * (out(W) - V.w_of(10, 60)) == pytest.approx((k * (tot - sen)).sum(), rel=0.02)
            assert q * (out(C) - V.CO2_OUT) == pytest.approx((k * tot).sum() * 0.185 / 1000 / 3600 * 1e6, rel=0.02)


def test_cigr_heat():
    """CIGR 2002 식 17·26·34·35."""
    tot, sen = V.bird_heat({**EXAMPLE, "birds": 1000}, 20, 5.9)  # 활동 곡선이 1을 지나는 시각
    assert tot == pytest.approx(1000 * (6.28 * 1.9 ** 0.75 + 25 * 0.05), rel=0.01) and sen / tot == pytest.approx(0.67 - 9.8e-8 * 20 ** 6 / 1000, abs=1e-6)
    assert float(V.shares(False, 20)[1]) == pytest.approx(0.64 - 0.24 * 400 / 1000)
    assert float(V.shares(True, 40)[1]) == pytest.approx(max(0, 0.67 * 0.6 - 9.8e-8 * 40 ** 6 / 1000), abs=1e-6)


def test_against_field_data():
    """Zhao 외 2015 (Poultry Science, PMC4990888): 20만 수 케이지 계사 27개월. 바깥 기온 구간별 CO2와 최대 환기량.
    논문에 없는 것: 체중 1.65kg·산란 55g, 계사 크기, 목표 온도 24.5℃(보고된 평균 24.6℃)·CO2 상한. 팬은 보고된 최대 환기량(6.0㎥/h·수)에 맞췄다."""
    sp = {**EXAMPLE, "birds": 200000, "weight_kg": 1.65, "egg_kg": 0.055, "length": 140, "width": 24, "height": 7, "fans": 31, "target": 24.5, "co2_max": 4100, "rh_max": 70, "side_area": 100,
          "inlet_area": 180, "tunnel_on": 25}
    for t, ppm in ((-13, 4052), (-4, 3359), (5, 2448), (15, 1402), (22.5, 891), (27, 722)):
        wx = [{**x, "t": t + 4 * V.math.sin((h - 9) / 12 * V.math.pi), "wind": 3} for h, x in enumerate(_flat(t, 72, 49))]
        st = V.simulate(sp, wx, None)["steps"]
        assert sum(x["co2"] for x in st) / len(st) == pytest.approx(ppm, rel=0.10), t
    assert max(x["q"] for x in st) / sp["birds"] == pytest.approx(6.0, rel=0.12)


def test_band_covers_nominal_and_is_repeatable():
    a, b = (V.simulate(EXAMPLE, _wx(3, 18, 1), CTRL, band=True) for _ in range(2))
    assert a == b
    assert all(x["lo"] - 0.6 <= x["mean"] <= x["hi"] + 0.6 and x["lo"] < x["hi"] for x in a["steps"])
    assert a["summary"]["min_band"][0] < a["summary"]["min"] < a["summary"]["min_band"][1]


def test_batch_equals_single():
    wx = _wx(3, 18, 1)
    many = V.simulate_many([(EXAMPLE, wx, CTRL), (EXAMPLE, wx, None)], band=False)
    assert many[0] == V.simulate(EXAMPLE, wx, CTRL) and many[1] == V.simulate(EXAMPLE, wx, None)


def test_cold_jet_drops_when_inlets_too_open():
    """적은 풍량에 입기창을 활짝 열면 느리게 들어온 찬 공기가 벽 쪽 닭에게 떨어진다."""
    wide, tight = (V.simulate(EXAMPLE, _flat(-5, hours=25), {**CTRL, "fans": 2, "opening": o})["steps"][-1] for o in (100, 5))
    assert wide["arc"] > 75 > tight["arc"]
    assert wide["tmax"] - wide["tmin"] > tight["tmax"] - tight["tmin"] + 1


def test_effective_temperature():
    assert float(V.effective_temp(25.0, 50.0, 0.2)) == pytest.approx(25, abs=0.3)  # 기준 조건에서는 기온과 같다
    assert V.effective_temp(30.0, 50.0, 3.0) < V.effective_temp(30.0, 50.0, 0.5)
    assert V.effective_temp(30.0, 90.0, 1.0) > V.effective_temp(30.0, 40.0, 1.0)


def test_fan_power_follows_maker_table():
    f = next(x for x in V.FANS if x["id"] == "bd-vc130-3-15")
    assert V.fan_watts(f, 30) == pytest.approx(43.1 * 36.4) and V.fan_watts(f, 0, 0.5) == pytest.approx(49 * 29.9 / 8)


def test_calibrate_recovers_truth():
    obs = [{"hour": 5, "t_out": t, "rh_out": 60, "fans": n} for t, n in ((-3, 4), (5, 6), (12, 9))]
    for o in obs:
        o["t_in"] = V.predict(EXAMPLE, o, 118)[0]
    r = V.calibrate(EXAMPLE, obs)
    assert r["heat_adj"] == 118 and r["after"] < 0.1 < r["before"] and not r["edge"]


def test_auto_holds_when_weather_swings():
    """낮 18℃ 밤 3℃: 고정 운전은 새벽에 식고, 자동은 팬을 줄여 지킨다."""
    wx = _wx(3, 18, 1)
    a, b = V.simulate(EXAMPLE, wx, CTRL)["summary"], V.simulate(EXAMPLE, wx, None)["summary"]
    assert a["min"] < 13 and a["cold_h"] > 20
    assert b["min"] > 17 and b["max"] < 24 and b["cold_h"] == 0 and b["co2_max"] < EXAMPLE["co2_max"] * 1.1
    assert b["kwh_day"] < a["kwh_day"]


def test_pad_cools_and_more_fans_alone_do_not():
    wx = _wx(26, 36, 24, 800)
    base = V.simulate(EXAMPLE, wx, None)["summary"]
    assert V.simulate({**EXAMPLE, "pad_area": 120}, wx, None)["summary"]["max"] < base["max"] - 3
    assert V.simulate({**EXAMPLE, "fans": 40}, wx, None)["summary"]["max"] > 35.9  # 팬은 바깥보다 차갑게 하지 못한다


def test_night_schedule():
    s = V.simulate(EXAMPLE, _wx(3, 18, 1), {**CTRL, "night_fans": 2})["steps"]
    assert {x["fans"] for x in s if x["at"][11:13] in ("23", "03")} == {2} and {x["fans"] for x in s if x["at"][11:13] == "12"} == {10}


def test_hourly_curve_hits_extremes():
    w = _wx(3, 18, 1)
    assert min(x["t"] for x in w) == 3 and max(x["t"] for x in w) == 18 and len(w) == 72
    assert all(abs(a["t"] - b["t"]) < 3 for a, b in zip(w, w[1:], strict=False))


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(weather, "enabled", lambda: False)
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm, other = Farm(name="가나농장", lat=36.5, lng=127.0), Farm(name="다라농장")
    db.add_all([farm, other])
    db.flush()
    db.add(House(farm_id=farm.id, name="1동", kind="laying"))
    for i in range(-3, 400):
        d = T - dt.timedelta(days=i)
        db.add(WeatherDay(point="36.5,127.0", date=d, t_min=5, t_max=15, dew_mean=3))
    db.flush()
    for i, lo, hi in ((100, 26, 37), (99, 20, 28), (202, 2, 8), (201, -6, 0), (200, -17, -5), (50, 8, 25), (49, -2, 6)):
        w = db.query(WeatherDay).filter(WeatherDay.date == T - dt.timedelta(days=i)).one()
        w.t_min, w.t_max, w.dew_mean = lo, hi, lo - 2
    for name, phone, role, f in [("주", "01000000000", "farm_owner", farm), ("담당", "01000000001", "farm_worker", farm), ("수의", "01000000009", "bansuk_vet", None), ("남", "01000000005", "farm_owner", other)]:
        u = make_user(name, phone, role)
        db.add(u)
        db.flush()
        if f:
            db.add(UserFarm(user_id=u.id, farm_id=f.id))
    db.commit()
    fid = farm.id
    db.close()
    with TestClient(app) as c:
        c.base = f"/api/farms/{fid}/ventilation"
        yield c


def _h(c, phone="01000000000"):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_api(client):
    h = _h(client)
    o = client.get(client.base, headers=h).json()
    assert o["weather"]["hot"]["t_max"] == 37 and o["weather"]["cold"]["t_min"] == -17
    assert o["weather"]["swing"] == {"date": (T - dt.timedelta(days=50)).isoformat(), "t_min": -2, "t_max": 25}
    assert 5 <= o["example"]["fans"] <= 40
    for k in ("hot", "cold", "swing", "live"):
        r = client.post(client.base + "/simulate", json={"spec": o["example"], "control": CTRL, "weather": {"kind": k}}, headers=h)
        assert r.status_code == 200, r.text
        assert r.json()["weather_source"] == "daily" and len(r.json()["floors"][0]["mine"]["steps"][0]["zones"]) == V.NX and len(r.json()["floors"][0]["mine"]["steps"][0]["cells"]) == len(r.json()["floors"][0]["mine"]["steps"][0]["cells_rh"]) == 72
    r = client.post(client.base + "/simulate", json={"spec": o["example"], "control": CTRL, "weather": {"kind": "manual", "t_min": 5, "t_max": 20, "rh": 80}}, headers=h)
    assert r.json()["weather_source"] == "manual"
    c = client.post(client.base + "/check", json={"spec": o["example"]}, headers=h).json()
    assert c["now"]["kwh_year"] > 0 and len(c["sweep"]) >= 5 and c["sweep"][0]["hot_max"] >= c["sweep"][-1]["hot_max"]
    k = client.post(client.base + "/calibrate", json={"spec": o["example"], "obs": [{"hour": 5, "t_out": 3, "fans": 6, "t_in": 19}]}, headers=h)
    assert k.status_code == 200 and k.json()["after"] <= k.json()["before"]
    bad = {**o["example"], "fan_id": "custom", "fan_curve": [[0, 100], [10, 200]]}
    assert client.post(client.base + "/simulate", json={"spec": bad, "control": CTRL, "weather": {"kind": "hot"}}, headers=h).status_code == 422


def test_designs_and_scope(client):
    h = _h(client)
    body = {"name": "새 계사 A", "spec": EXAMPLE, "control": CTRL}
    r = client.post(client.base + "/designs", json=body, headers=h).json()
    assert r["designs"][0]["name"] == "새 계사 A"
    r2 = client.post(f"{client.base}/designs?design_id={r['id']}", json={**body, "name": "새 계사 B"}, headers=h).json()
    assert [d["name"] for d in r2["designs"]] == ["새 계사 B"]
    assert client.get(client.base, headers=_h(client, "01000000009")).status_code == 200
    assert client.get(client.base, headers=_h(client, "01000000001")).status_code == 403
    assert client.get(client.base, headers=_h(client, "01000000005")).status_code == 403
    assert client.delete(f"{client.base}/designs/{r['id']}", headers=h).json()["designs"] == []


# ---------------------------------------------------------------- 팬 추천·층수

from app.services import fan_choice as FC  # noqa: E402

YEAR = [{"date": f"2026-{1 + i // 31 % 12:02d}-01", "t_min": 10 - 14 * V.math.cos(i / 365 * 2 * V.math.pi), "t_max": 20 - 14 * V.math.cos(i / 365 * 2 * V.math.pi), "dew": 3 - 12 * V.math.cos(i / 365 * 2 * V.math.pi), "sun": 0}
        for i in range(365)]
HOT = {"date": "2026-08-01", "t_min": 26.0, "t_max": 36.0, "dew": 24.0}
Q = {"per_bird": 6, "spare": False, "years": 10, "kwh_won": 80, "base_won": 1150, "install": 0}


def _fans(**price):
    return [{**f, "price": price.get(f["id"])} for f in V.FANS]


def test_choice_meets_need_with_fewest_fans():
    r = FC.recommend(EXAMPLE, _fans(**{f["id"]: 1e6 for f in V.FANS}), HOT, YEAR, Q)
    assert r["best"] == r["rows"][0]["id"] and all(a["total"] <= b["total"] for a, b in zip(r["rows"], r["rows"][1:], strict=False))
    for x in r["rows"]:
        f = next(v for v in V.FANS if v["id"] == x["id"])
        one = 0.9 * V.fan_flow(f["curve"], r["dp"]) * 3600
        assert x["min_fans"] * one >= r["need_q"] * 0.999 > (x["min_fans"] - 1) * one
        assert x["total"] == pytest.approx(x["fans"] * 1e6 + x["power"] * 10, abs=20)
    s = FC.recommend(EXAMPLE, _fans(), HOT, YEAR, {**Q, "spare": True})
    assert {x["id"]: x["min_fans"] for x in s["rows"]} == {x["id"]: x["min_fans"] + 1 for x in r["rows"]}


def test_break_even_price():
    """가격을 모르는 팬: 알려 준 값을 넣으면 1등과 비용이 같아진다."""
    p = {"munters-em50n-15": 1.2e6}
    r = FC.recommend(EXAMPLE, _fans(**p), HOT, YEAR, Q)
    assert r["best"] == "munters-em50n-15" and [x["id"] for x in r["rows"] if x["total"] is not None] == ["munters-em50n-15"]
    o = next(x for x in r["rows"] if x["id"] == "bd-vc130-3-15")
    r2 = FC.recommend(EXAMPLE, _fans(**p, **{o["id"]: o["break_even"]}), HOT, YEAR, Q)
    t = {x["id"]: x["total"] for x in r2["rows"]}
    assert t["bd-vc130-3-15"] == pytest.approx(t["munters-em50n-15"], rel=0.002)


def test_variable_speed_saves_power():
    f = next(x for x in V.FANS if x["vfd"])
    q = 5 * 0.9 * V.fan_flow(f["curve"], 20)
    assert FC.watts_for(EXAMPLE, f, 20, q, 20) < FC.watts_for(EXAMPLE, {**f, "vfd": False}, 20, q, 20) * 0.8


def test_floors_scale_cost_and_roof_matters_only_on_top():
    one, three = (FC.recommend({**EXAMPLE, "floors": n}, _fans(**{"munters-em50n-15": 1e6}), HOT, YEAR, Q)["rows"][0] for n in (1, 3))
    assert three["fans"] == one["fans"] and three["buy"] == 3 * one["buy"] and three["kwh"] == pytest.approx(3 * one["kwh"], rel=0.05)
    cold = _flat(-10, hours=49)
    top, low = V.simulate({**EXAMPLE, "u_roof": 1.5}, cold, None)["summary"], V.simulate(FC.lower({**EXAMPLE, "u_roof": 1.5}), cold, None)["summary"]
    assert low["min"] > top["min"] + 1


def test_choose_api(client):
    h = _h(client)
    o = client.get(client.base, headers=h).json()
    q = {**o["quote"], "prices": {"munters-em50n-15": o["ref_price"]["munters-em50n-15"]["won"]}, "mine": [{"id": "my-1", "name": "국산 50인치", "curve": [[0, 44000], [25, 37000], [50, 30000]], "watts": 1100}]}
    r = client.post(client.base + "/choose-fan", json={"spec": {**o["example"], "floors": 2}, "quote": q}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["best"] == "munters-em50n-15" and any(x["id"] == "my-1" and x["break_even"] > 0 for x in r.json()["rows"])
    bad = {**q, "mine": [{**q["mine"][0], "curve": [[0, 100], [25, 200]]}]}
    assert client.post(client.base + "/choose-fan", json={"spec": o["example"], "quote": bad}, headers=h).status_code == 422
    s = client.post(client.base + "/simulate", json={"spec": {**o["example"], "floors": 3}, "control": CTRL, "weather": {"kind": "cold"}}, headers=h).json()
    lows = [f["auto"]["summary"]["min"] for f in s["floors"]]
    assert lows[0] < lows[1] < lows[2] and len(s["floors"][0]["mine"]["steps"][0]["bc"]) == 20
    d = client.post(client.base + "/designs", json={"name": "3층", "spec": {**o["example"], "floors": 3}, "control": CTRL, "quote": q}, headers=h).json()["designs"][0]
    assert (d["spec"]["floors"], d["spec"]["birds"]) == (1, o["example"]["birds"] * 3) and d["quote"]["mine"][0]["name"] == "국산 50인치"  # 건물은 단층으로 읽는다


def test_storeys_warm_air_rises():
    """추운 날 층 사이가 뚫려 있으면 위층이 더 따뜻하고 CO2 가 높다 (2층 산란계사 실측 2022). 막혀 있으면 거의 같다."""
    last = lambda a, t: [f["steps"][-1] for f in V.building({**EXAMPLE, "floors": 3, "shaft_area": a}, _flat(t, hours=25), None, band=False)]  # noqa: E731
    a, b, c = last(2, -5)
    assert a["mean"] + 1 < b["mean"] < c["mean"] - 1 and a["co2"] < b["co2"] < c["co2"]
    a, b, c = last(0, -5)
    assert abs(a["mean"] - b["mean"]) < 0.1 and c["mean"] <= b["mean"]
    a, _, c = last(2, 34)
    assert abs(a["mean"] - c["mean"]) < 0.3


def test_storeys_conserve_heat():
    """구멍으로 나간 공기는 위층으로 들어가고, 건물 전체의 열이 맞는다."""
    r = V.building({**EXAMPLE, "floors": 2, "shaft_area": 3}, _flat(0, hours=49), None, band=False)
    lo, hi = (f["steps"][-1]["bc"] for f in r)
    assert lo[14] == pytest.approx(hi[10]) and lo[14] > 1 and lo[19] == pytest.approx(-hi[18], rel=0.02)
    assert hi[11] == pytest.approx(r[0]["steps"][-1]["layers"][2], abs=0.3)


def test_empty_floor():
    """빈 층은 팬을 끄고 열이 없다: 바깥에 가깝게 춥고, 닭이 있는 이웃 층도 더 추워진다. 아래층 온기가 올라오면 바깥보다는 따뜻하다."""
    run = lambda hens: [f for f in V.building({**EXAMPLE, "floors": 3, "floor_birds": hens}, _flat(-5, hours=49), None, band=False)]  # noqa: E731
    n = EXAMPLE["birds"]
    full, top, mid, low = (run(h) for h in (None, [n, n, 0], [n, 0, n], [0, n, n]))
    t = lambda r: [f["steps"][-1]["mean"] for f in r]  # noqa: E731
    assert [f["empty"] for f in mid] == [False, True, False] and mid[1]["steps"][-1]["fans"] == 0 and mid[1]["summary"]["kwh_day"] == 0
    assert -5 < t(low)[0] < t(top)[2] < 17 and t(low)[1] < t(full)[1] - 0.5
    assert t(run([n, n, n])) == t(full)
    assert t(run([n, n // 2, n]))[1] < t(full)[1] + 0.5
    s = [f["steps"][-1]["bc"] for f in top]
    assert s[2][5] == pytest.approx(s[2][6] + max(0, s[2][10]), rel=0.01)  # 올라온 공기는 틈으로 빠져나간다


def test_shared_storeys():
    """한 공간인 여러 층: 위가 더 따뜻하지만 막힌 층보다 훨씬 고르다. 풍량은 1층 계사 셋만큼이다."""
    run = lambda **k: [f["steps"][-1] for f in V.building({**EXAMPLE, "floors": 3, **k}, _flat(-5, hours=49), None, band=False)]  # noqa: E731
    gap = lambda r: r[2]["mean"] - r[0]["mean"]  # noqa: E731
    sealed, open_, side = run(floor_kind="sealed"), run(floor_kind="walk"), run(floor_kind="side", void_width=2)
    assert 0 < gap(open_) < gap(sealed) and 0 < gap(side) < gap(sealed)
    assert open_[0]["fans"] == open_[2]["fans"] and open_[0]["q"] == pytest.approx(3 * V.building(EXAMPLE, _flat(-5, hours=49), None, band=False)[0]["steps"][-1]["q"], rel=0.2)
    lone = run(floor_birds=[0, 0, EXAMPLE["birds"]])
    assert lone[0]["mean"] < lone[2]["mean"] and lone[0]["mean"] > 0


def test_interior_fields():
    """구조물 값은 저장된 예전 설계에도 채워지고, 복도 바닥 구조는 케이지에만 있다."""
    from app.routers.ventilation import Spec
    sp = Spec(**{k: v for k, v in EXAMPLE.items() if k not in ("cage_form", "rows", "nests", "perch")})
    assert (sp.cage_form, sp.rows, sp.nests, sp.perch) == ("h", 0, "one", True)
    three = {**EXAMPLE, "floors": 3, "floor_kind": "walk"}
    assert V.shared(three) and not V.shared({**three, "housing": "floor"}) and V.shared({**three, "housing": "floor", "floor_kind": "side"})
