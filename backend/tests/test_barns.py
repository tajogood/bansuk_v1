"""3D 계사: 배치 저장, 센서 값, 일일기록 연계, 경고, 권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import SensorReading, DailyRecord, Farm, Flock, FlockLocation, House, UserFarm, WeatherDay  # noqa: E402
from app.routers import barns  # noqa: E402
from app.services import weather  # noqa: E402
from app.services.vaccines import local_now, local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(weather, "enabled", lambda: False)
    barns._runs.clear()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm, other = Farm(name="가나농장", lat=36.5, lng=127.0), Farm(name="다라농장")
    db.add_all([farm, other])
    db.flush()
    h, empty = House(farm_id=farm.id, name="1동", kind="laying", housing="floor", area_m2=1200), House(farm_id=farm.id, name="2동", kind="laying", sort_order=1)
    db.add_all([h, empty])
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=200), placed_count=9000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on))
    for i in range(10):
        db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=fl.id, date=T - dt.timedelta(days=i), bird_count=8000, temp_min=20 if i else None, temp_max=20 if i else None))
    for i in range(-5, 10):
        db.add(WeatherDay(point="36.5,127.0", date=T - dt.timedelta(days=i), t_min=-12, t_max=-3, dew_mean=-14))
    for name, phone, role, f in [("주", "01000000000", "farm_owner", farm), ("담당", "01000000001", "farm_worker", farm), ("보기", "01000000002", "farm_viewer", farm), ("남", "01000000005", "farm_owner", other), ("플", "01000000007", "platform_admin", None)]:
        u = make_user(name, phone, role)
        db.add(u)
        db.flush()
        if f:
            db.add(UserFarm(user_id=u.id, farm_id=f.id))
    db.commit()
    ids = farm.id, h.id, empty.id
    db.close()
    with TestClient(app) as c:
        c.base, c.house, c.empty = f"/api/farms/{ids[0]}/barns", ids[1], ids[2]
        yield c


def _h(c, phone="01000000000"):
    return {"Authorization": f"Bearer {c.post('/api/auth/login', json={'login': em(phone), 'pin': '1234'}).json()['token']}"}


def _put(c, h, **kw):
    o = c.get(c.base, headers=h).json()["houses"][0]
    body = {"spec": o["start"], "items": [{"id": "s1", "kind": "sensor", "name": "앞", "x": 10, "z": 8, "y": 1.5}, {"id": "s2", "kind": "sensor", "x": 60, "z": 8, "y": 1.5}, {"id": "n1", "kind": "nest", "x": 40, "z": 0.7, "len": 70, "wid": 1.3, "hei": 1}], **kw}
    return c.put(f"{c.base}/{c.house}", json=body, headers=h)


def test_start_save_and_rights(client):
    h = _h(client)
    o = client.get(client.base, headers=h).json()
    one, two = o["houses"]
    assert one["layout"] is None and one["start"]["housing"] == "floor" and one["start"]["birds"] == 8000 and one["start"]["length"] == 75
    assert one["looks_set"] and two["flock"] is None
    assert _put(client, h).status_code == 200
    assert client.get(client.base, headers=h).json()["houses"][0]["layout"]["items"][2]["kind"] == "nest"
    assert client.put(f"{client.base}/{client.house}", json={"spec": one["start"], "items": [{"id": "a", "kind": "sensor", "x": 1, "z": 1}] * 2}, headers=h).status_code == 422
    for phone in ("01000000001", "01000000002"):  # 담당과 보기 계정은 보기만
        w = _h(client, phone)
        assert client.get(client.base, headers=w).json()["can_edit"] is False
        assert _put(client, w).status_code == 403
    for phone in ("01000000005", "01000000007"):  # 다른 농장, 플랫폼 관리자
        assert client.get(client.base, headers=_h(client, phone)).status_code == 403


def test_live_uses_records_and_warns(client):
    h = _h(client)
    assert client.post(f"{client.base}/{client.house}/live", json={}, headers=h).status_code == 409
    _put(client, h)
    r = client.post(f"{client.base}/{client.house}/live", json={}, headers=h)
    assert r.status_code == 200, r.text
    r = r.json()
    st = r["floors"][0]["run"]["steps"]
    assert r["spec"]["birds"] == 8000 and r["weather_source"] == "daily" and abs((dt.datetime.fromisoformat(st[r["now"]]["at"]) - local_now()).total_seconds()) < 900
    assert "cold" in {a["code"] for a in r["alerts"]}  # 평사 8000수, 영하 12도
    assert r["compare"] and r["compare"]["min"] <= r["compare"]["max"] and r["aim"] is None
    # 적은 온도가 설정값이면 목표로 쓰고 비교하지 않는다
    _put(client, h, options={"means": "set"})
    r = client.post(f"{client.base}/{client.house}/live", json={}, headers=h).json()
    assert r["aim"] == 20 and r["spec"]["target"] == 20 and r["compare"] is None


def test_readings_fill_only_empty_cells(client):
    h, url = _h(client), f"{client.base}/{client.house}/readings"
    _put(client, h)
    assert client.post(url, json={"rows": [{"sensor": "zz", "temp": 20}]}, headers=h).status_code == 422
    assert client.post(url, json={"rows": [{"sensor": "s1"}]}, headers=h).status_code == 422
    assert client.post(url, json={"rows": [{"sensor": "s1", "temp": 20}]}, headers=_h(client, "01000000002")).status_code == 403
    r = client.post(url, json={"rows": [{"sensor": "s1", "temp": 35, "rh": 60}, {"sensor": "s2", "temp": 33, "rh": 70}], "fill_daily": True}, headers=h).json()
    assert r["saved"] == 2 and r["filled"] == ["temp", "humidity"] and r["readings"]["s1"]["temp"] == 35
    db = SessionLocal()
    rec = db.query(DailyRecord).filter_by(house_id=client.house, date=T).one()
    assert (rec.temp_min, rec.temp_max, rec.humidity) == (34, 34, 65)
    db.close()
    r = client.post(url, json={"at": (local_now() - dt.timedelta(minutes=1)).isoformat(), "rows": [{"sensor": "s1", "temp": 10}], "fill_daily": True}, headers=h).json()
    assert r["filled"] == []  # 이미 있는 값은 그대로
    assert len(client.get(url, headers=h).json()["rows"]) == 3
    codes = {a["code"]: a for a in client.post(f"{client.base}/{client.house}/live", json={}, headers=h).json()["alerts"]}
    assert codes["sensor_hot"]["sensor"] in ("s1", "s2") and "sensor_gap" not in codes  # 잰 값은 계산에 반영한다
    # 배치를 지워도 센서 값은 남는다
    assert client.delete(f"{client.base}/{client.house}", headers=h).status_code == 200
    assert len(client.get(url, headers=h).json()["rows"]) == 3


def test_building_is_one_storey(client):
    """여러 층으로 보내도 단층으로 저장되고 전체 수수는 그대로다."""
    h = _h(client)
    sp = {**client.get(client.base, headers=h).json()["houses"][0]["start"], "housing": "cage", "tiers": 3, "floors": 3, "floor_kind": "walk", "height": 3, "birds": 1000}
    _put(client, h, spec=sp, items=[{"id": "s1", "kind": "sensor", "x": 10, "z": 8, "y": 1.5, "q": 2}])
    got = client.get(client.base, headers=h).json()["houses"][0]["layout"]
    assert (got["spec"]["floors"], got["spec"]["tiers"], got["spec"]["birds"], got["items"][0]["q"]) == (1, 3, 3000, 0)
    r = client.post(f"{client.base}/{client.house}/live", json={}, headers=h).json()
    assert len(r["floors"]) == 1 and r["spec"]["floors"] == 1


def test_live_follows_sensor(client):
    """잰 값이 있으면 계산이 그 값을 따라가고, 지우거나 자리가 없으면 그대로다. 찬 공기 경고도 그대로 나온다."""
    h = _h(client)
    sp = client.get(client.base, headers=h).json()["houses"][0]["start"]
    _put(client, h, spec=sp, items=[{"id": "s9", "kind": "sensor", "x": 37, "z": 8, "y": 1.4, "q": 0}])
    db = SessionLocal()
    db.query(SensorReading).delete()
    db.commit()
    live = lambda: client.post(f"{client.base}/{client.house}/live", json={}, headers=h)  # noqa: E731
    a = live().json()
    assert a["fit"] is None or a["fit"]["daily"]
    was = a["floors"][0]["run"]["steps"][a["now"]]["mean"]
    client.post(f"{client.base}/{client.house}/readings", json={"rows": [{"sensor": "s9", "temp": was + 5, "rh": 70}]}, headers=h)
    b = live()
    assert b.status_code == 200
    b = b.json()
    one = b["fit"]["sensors"][0]
    assert abs(one["after"] - (was + 5)) < 1 and b["floors"][0]["run"]["steps"][b["now"]]["mean"] > was + 2
    assert len(one["t"]) == len(b["floors"][0]["run"]["steps"])
    db.close()
