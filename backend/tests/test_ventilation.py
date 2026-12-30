"""환기 시뮬레이션: 물리 수지, 팬 곡선, 자동 제어, 저장·권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, House, UserFarm, WeatherDay  # noqa: E402
from app.routers.ventilation import EXAMPLE  # noqa: E402
from app.services import ventilation as V  # noqa: E402
from app.services import weather  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()
CTRL = {"fans": 10, "speed": 100, "opening": 50, "night_fans": None, "night_from": 20, "night_to": 7}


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


def test_heat_balance_closes():
    """날씨가 일정하면 닭이 낸 현열 = 환기로 나간 열 + 벽으로 나간 열."""
    flat = [{"at": f"2026-04-0{1 + h // 24}T{h % 24:02d}:00", "t": 10.0, "rh": 60, "sun": 0} for h in range(72)]
    act, V.ACT = V.ACT, 0.0
    try:
        for mode in ("side", "end"):
            sp = {**EXAMPLE, "inlet": mode}
            x = V.simulate(sp, flat, CTRL)["steps"][-1]
            heat = sum(V.bird_heat(sp, z, 12)[1] for z in x["zones"]) / V.ZONES
            vent = x["q"] / 3600 * V.RHO * V.CP * (x["zones"][-1] - 10)
            wall = V.envelope(sp)["ua"] * (x["mean"] - 10)
            assert vent + wall == pytest.approx(heat, rel=0.03), mode
    finally:
        V.ACT = act


def test_cigr_total_heat():
    tot, sens = V.bird_heat({**EXAMPLE, "birds": 1000}, 20, 6 - 0.1 + 12)  # 활동 곡선이 1을 지나는 시각
    assert tot == pytest.approx(1000 * (6.28 * 1.9 ** 0.75 + 25 * 0.05), rel=0.02) and 0.4 < sens / tot < 0.6
    assert V.bird_heat(EXAMPLE, 35, 12)[1] < V.bird_heat(EXAMPLE, 10, 12)[1]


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
        assert r.json()["weather_source"] == "daily" and len(r.json()["mine"]["steps"][0]["zones"]) == V.ZONES
    r = client.post(client.base + "/simulate", json={"spec": o["example"], "control": CTRL, "weather": {"kind": "manual", "t_min": 5, "t_max": 20, "rh": 80}}, headers=h)
    assert r.json()["weather_source"] == "manual"
    c = client.post(client.base + "/check", json={"spec": o["example"]}, headers=h).json()
    assert c["now"]["kwh_year"] > 0 and len(c["sweep"]) >= 5 and c["sweep"][0]["hot_max"] >= c["sweep"][-1]["hot_max"]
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
