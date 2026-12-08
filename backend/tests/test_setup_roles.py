"""농장 설정과 권한: 직원(관리인·동 담당·열람), 반석의 단가·수익 차단, 수수 실사·일부 출하, 입추 일령."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, User, UserFarm  # noqa: E402
from app.security import hash_pin  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="권한농장")
    db.add(farm)
    db.flush()
    h1 = House(farm_id=farm.id, name="1동", kind="laying", sort_order=0)
    h2 = House(farm_id=farm.id, name="2동", kind="laying", sort_order=1)
    db.add_all([h1, h2])
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=200), placed_count=10000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h1.id, from_date=fl.placed_on, start_count=10000))
    for i in range(10, 0, -1):
        db.add(DailyRecord(farm_id=farm.id, house_id=h1.id, flock_id=fl.id, date=T - dt.timedelta(days=i),
                           bird_count=9900, mortality=2, egg_xl=8000, egg_weight=62, feed_kg=1200, water_l=2200))
    owner = make_user("농장주", "01000000000", "farm_owner")
    vet = make_user("반석", "01022222222", "admin")
    db.add_all([owner, vet])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    ids = {"farm": farm.id, "h1": h1.id, "h2": h2.id, "flock": fl.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def _login(c, phone, pin="1234"):
    r = c.post("/api/auth/login", json={"login": em(phone), "pin": pin})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _staff(c, h, fid, name, phone, role, houses=()):
    r = c.post(f"/api/farms/{fid}/staff", headers=h, json={"name": name, "email": em(phone), "phone": phone, "role": role, "house_ids": list(houses)})
    assert r.status_code == 200, r.text
    # 임시 비밀번호 대신 테스트용 비밀번호로 맞춘다
    db = SessionLocal()
    u = db.get(User, r.json()["staff"]["id"])
    u.pin_hash, u.must_change_pin = hash_pin("1234"), False
    db.commit()
    db.close()
    return _login(c, phone)


def test_roles_and_money(client):
    c, ids = client, client.ids
    fid = ids["farm"]
    own = _login(c, "01000000000")
    ban = _login(c, "01022222222")

    worker = _staff(c, own, fid, "김동담", "01011112222", "farm_worker", [ids["h2"]])
    manager = _staff(c, own, fid, "박관리", "01033334444", "farm_manager")
    viewer = _staff(c, own, fid, "이열람", "01055556666", "farm_viewer")

    day = T.isoformat()
    # 동 담당: 맡은 2동만
    assert c.put(f"/api/farms/{fid}/houses/{ids['h1']}/daily/{day}", headers=worker, json={"mortality": 1}).status_code == 403
    assert c.put(f"/api/farms/{fid}/houses/{ids['h2']}/daily/{day}", headers=worker, json={"mortality": 1}).status_code == 200
    dv = c.get(f"/api/farms/{fid}/day", headers=worker).json()
    assert {v["house"]["name"]: v["editable"] for v in dv["houses"]} == {"1동": False, "2동": True}
    # 열람: 바꾸는 요청은 모두 막힘, 보기는 됨
    assert c.put(f"/api/farms/{fid}/houses/{ids['h1']}/daily/{day}", headers=viewer, json={"mortality": 1}).status_code == 403
    assert c.get(f"/api/farms/{fid}/day", headers=viewer).status_code == 200
    # 동 담당은 계사·거래처를 못 바꾼다, 관리인은 된다
    assert c.post(f"/api/farms/{fid}/masters/partners", headers=worker, json={"kind": "egg", "name": "A유통"}).status_code == 403
    p = c.post(f"/api/farms/{fid}/masters/partners", headers=manager, json={"kind": "egg", "name": "한빛유통", "prices": {"xl": 5600}})
    assert p.status_code == 200 and p.json()["prices"]["xl"] == 5600
    # 직원 계정은 농장주만
    assert c.post(f"/api/farms/{fid}/staff", headers=manager, json={"name": "x", "email": em("01077778888"), "role": "farm_viewer"}).status_code == 403

    # 단가·수익: 농장주만. 반석·관리인은 economics 403, briefing money 없음
    assert c.get(f"/api/farms/{fid}/economics", headers=own).status_code == 200
    for h in (ban, manager):
        assert c.get(f"/api/farms/{fid}/economics", headers=h).status_code == 403
        b = c.get(f"/api/farms/{fid}/briefing", headers=h).json()
        assert b["money"] is None and b["economics"] is None
    assert c.get(f"/api/farms/{fid}/briefing", headers=own).json()["money"] is not None

    # 출하 단가: 반석에게는 숨김
    c.post(f"/api/farms/{fid}/egg-shipments", headers=own, json={"date": day, "buyer": "한빛유통", "grade": "xl", "trays": 10, "price": 5600})
    sb = c.get(f"/api/farms/{fid}/shipments", headers=ban).json()
    assert sb["eggs"][0]["price"] is None and sb["eggs"][0]["amount"] is None and sb["prices_visible"] is False
    assert c.get(f"/api/farms/{fid}/shipments", headers=manager).json()["eggs"][0]["amount"] == 56000

    setup = c.get(f"/api/farms/{fid}/setup", headers=own).json()
    assert {s["role"] for s in setup["staff"]} == {"farm_owner", "farm_worker", "farm_manager", "farm_viewer"}
    assert "staff" not in c.get(f"/api/farms/{fid}/setup", headers=manager).json()


def test_counts_and_placement(client):
    c, ids = client, client.ids
    fid = ids["farm"]
    own = _login(c, "01000000000")
    day = T.isoformat()
    # 오늘: 폐사 5, 도태 3 → 9900 - 8 = 9892
    r = c.put(f"/api/farms/{fid}/houses/{ids['h1']}/daily/{day}", headers=own, json={"mortality": 5, "cull": 3}).json()
    assert r["record"]["bird_count"] == 9892
    # 실사로 9850
    r = c.put(f"/api/farms/{fid}/houses/{ids['h1']}/daily/{day}", headers=own, json={"bird_count": 9850}).json()
    assert r["record"]["bird_count"] == 9850 and r["record"]["bird_count_manual"] is True
    assert r["record"]["entered_by"] == "농장주"
    # 자동으로 되돌리기
    r = c.put(f"/api/farms/{fid}/houses/{ids['h1']}/daily/{day}", headers=own, json={"bird_count_auto": True}).json()
    assert r["record"]["bird_count"] == 9892 and r["record"]["bird_count_manual"] is False
    # 일부 노계 출하 500수 → 그날 수수에서 빠짐
    b = c.post(f"/api/farms/{fid}/bird-shipments", headers=own,
               json={"flock_id": ids["flock"], "date": day, "count": 500, "full": False})
    assert b.status_code == 200, b.text
    dv = c.get(f"/api/farms/{fid}/day", headers=own).json()
    h1 = next(v for v in dv["houses"] if v["house"]["id"] == ids["h1"])
    assert h1["record"]["shipped"] == 500 and h1["record"]["bird_count"] == 9392

    # 중추 입추: 112일령에 들어오면 오늘 112일령(16주령)
    r = c.post(f"/api/farms/{fid}/flocks", headers=own, json={"house_id": ids["h2"], "placed_on": day, "placed_count": 8000,
                                                             "placed_age_days": 112, "source": "pullet", "unit_price": 7500})
    assert r.status_code == 200, r.text
    dv = c.get(f"/api/farms/{fid}/day", headers=own).json()
    h2 = next(v for v in dv["houses"] if v["house"]["id"] == ids["h2"])
    assert h2["flock"]["age_days"] == 112 and h2["flock"]["age_weeks"] == 16

    # 계사 추가와 사양
    r = c.post(f"/api/farms/{fid}/houses", headers=own, json={"name": "3동", "capacity": 50000, "area_m2": 3800, "housing": "aviary", "silo_t": 30})
    assert r.status_code == 200 and r.json()["capacity"] == 50000
