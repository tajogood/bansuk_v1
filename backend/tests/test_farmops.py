"""농장 운영: 브리핑, 단가, 계란 출고·재고, 노계 출하로 계군 종료."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from tests.helpers import add_reference, make_user, set_prices, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="운영농장")
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="1동", kind="laying")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=300), placed_count=20000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=20000))
    for i in range(14, 0, -1):
        d = T - dt.timedelta(days=i)
        db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=fl.id, date=d, bird_count=19000, mortality=3,
                           egg_xl=12000, egg_l=4000, egg_weight=63, feed_kg=2400, feed_in_kg=4800 if i % 2 else 0,
                           water_l=4000 if i > 1 else 3000))
    owner = make_user("농장주", "01000000000", "farm_owner")
    db.add(owner)
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    mgr = make_user("관리인", "01000000001", "farm_manager")
    vet = make_user("반석", "01000000009", "bansuk_vet")
    db.add_all([mgr, vet])
    db.flush()
    db.add(UserFarm(user_id=mgr.id, farm_id=farm.id))
    add_reference(db, [farm])  # 비교 기준은 DB에 등록된 것만 쓴다 (시험용 기준표)
    set_prices(db, farm)  # 단가는 농장이 넣은 값만 쓴다
    db.commit()
    ids = {"farm": farm.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def test_farm_ops_flow(client):
    h = {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login": em("01000000000"), "pin": "1234"}).json()["token"]}
    fid = client.ids["farm"]
    b = client.get(f"/api/farms/{fid}/briefing", headers=h)
    assert b.status_code == 200, b.text
    body = b.json()
    assert "economics" in body
    notes = client.get(f"/api/farms/{fid}/advice", headers=h).json()["notes"]
    assert any(n["kind"] == "water" for n in notes), notes
    assert body["houses"][0]["std_lay"] and body["money"]["farm"]["revenue"] > 0
    assert body["economics"]["egg_prices"]["xl"] > 0

    e = client.put(f"/api/farms/{fid}/economics", headers=h,
                   json={"egg_prices": {"xl": 6000}, "feed_price": 650, "other_cost": 40, "feed_alert_days": 2})
    assert e.status_code == 200 and e.json()["egg_prices"]["xl"] == 6000

    today = dt.date.today().isoformat()
    r = client.post(f"/api/farms/{fid}/egg-shipments", headers=h,
                    json={"date": today, "buyer": "한빛유통", "grade": "xl", "trays": 120, "price": 5800})
    assert r.status_code == 200 and r.json()["amount"] == 696000
    sh = client.get(f"/api/farms/{fid}/shipments", headers=h).json()
    assert sh["eggs"][0]["buyer"] == "한빛유통" and "한빛유통" in sh["buyers"]
    assert any(g["grade"] == "xl" and g["shipped"] == 120 for g in sh["egg_stock"]["grades"])
    assert sh["targets"], "출하 대상 계군이 있어야 한다"

    t = sh["targets"][0]
    r = client.post(f"/api/farms/{fid}/bird-shipments", headers=h,
                    json={"flock_id": t["flock_id"], "date": today, "count": 1000, "price": 1100, "full": True})
    assert r.status_code == 200, r.text
    assert r.json()["amount"] == 1100000
    db = SessionLocal()
    f = db.get(Flock, t["flock_id"])
    assert f.status == "closed" and f.close_reason == "shipped"
    db.close()
    again = client.post(f"/api/farms/{fid}/bird-shipments", headers=h,
                        json={"flock_id": t["flock_id"], "date": today, "count": 10})
    assert again.status_code == 400


def test_flock_card(client):
    h = {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login": em("01000000000"), "pin": "1234"}).json()["token"]}
    fid = client.ids["farm"]
    flock_id = client.get(f"/api/farms/{fid}/flocks", headers=h).json()["flocks"][0]["id"]
    # 42주령부터 적은 계군은 앞이 빠졌으므로 누적을 내지 않는다
    late = client.get(f"/api/flocks/{flock_id}/card", headers=h).json()["summary"]
    assert late["late_start"] and late["hh_eggs"] is None and late["mort_cum_pct"] is None and late["fcr"]
    db = SessionLocal()
    db.get(Flock, flock_id).placed_on = T - dt.timedelta(days=14 + 18 * 7 - 1)  # 첫 기록이 18주령 첫날
    db.commit()
    db.close()
    r = client.get(f"/api/flocks/{flock_id}/card", headers=h)
    assert r.status_code == 200, r.text
    c = r.json()
    s = c["summary"]
    # 18주령 이후 첫 기록 수수(19,000 + 그날 폐사 3)를 기준으로 누적: 14일 × 16,000개
    assert s["base_birds"] == 19003
    assert abs(s["hh_eggs"] - 14 * 16000 / 19003) < 0.06 and s["std_hh_eggs"] > 0
    assert abs(s["mort_cum_pct"] - 14 * 3 / 19003 * 100) < 0.01
    assert c["weeks"][-1]["std_lay"] and c["weeks"][-1]["lay"] > 80
    assert s["fcr"] and 2 < s["fcr"] < 3


def test_exec_dashboard(client):
    tok = lambda p: {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login": em(p), "pin": "1234"}).json()["token"]}  # noqa: E731
    fid = client.ids["farm"]
    o = tok("01000000000")
    r = client.get(f"/api/farms/{fid}/exec", headers=o)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["as_of"] and len(d["months"]) == 13
    cur = [m for m in d["months"] if m.get("eggs")][-1]
    assert cur["eggs"] > 0 and cur["feed_cost"] > 0 and cur["revenue"] > 0
    assert d["kpi"]["this"]["eggs"] > 0
    assert d["capacity"]["birds"] > 0 and d["flocks"]
    # 돈이 있으니 관리인·반석은 못 본다
    for phone in ("01000000001", "01000000009"):
        assert client.get(f"/api/farms/{fid}/exec", headers=tok(phone)).status_code in (403, 401)


def test_flock_board(client):
    tok = lambda p: {"Authorization": "Bearer " + client.post("/api/auth/login", json={"login": em(p), "pin": "1234"}).json()["token"]}  # noqa: E731
    fid = client.ids["farm"]
    for phone in ("01000000000", "01000000001", "01000000009"):
        r = client.get(f"/api/farms/{fid}/flock-status", headers=tok(phone))
        assert r.status_code == 200, r.text
    d = r.json()
    assert "flocks" in d, d
    c = d["flocks"][0]
    assert c["hh_eggs"] is None and c["weeks"] and c["level"] in ("ok", "watch", "bad")
    assert c["cull"] is None  # 반석에는 손익분기 정보 없음
    assert d["summary"]["laying"] == 1 and d["summary"]["birds"] > 0
