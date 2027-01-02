"""방역·투약 기록부: 휴약 계산, 브리핑·출하 경고, 권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, Medicine, UserFarm, UserHouse  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="기록농장")
    db.add(farm)
    db.flush()
    h1 = House(farm_id=farm.id, name="1동", kind="laying")
    h2 = House(farm_id=farm.id, name="2동", kind="laying")
    db.add_all([h1, h2])
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=300), placed_count=20000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h1.id, from_date=fl.placed_on, start_count=20000))
    for i in range(8, 0, -1):
        d = T - dt.timedelta(days=i)
        db.add(DailyRecord(farm_id=farm.id, house_id=h1.id, flock_id=fl.id, date=d, bird_count=19000, mortality=3,
                           egg_xl=12000, egg_l=4000, egg_crack=100 if i > 1 else 1200, egg_broken=20,
                           feed_kg=2400, water_l=4000))
    med = Medicine(farm_id=farm.id, name="아목시실린", withdrawal_days=7)
    db.add(med)
    users = {}
    for name, phone, role in [("주", "01000000000", "farm_owner"), ("담당", "01000000001", "farm_worker"),
                              ("열람", "01000000002", "farm_viewer"), ("반석", "01000000009", "bansuk_vet")]:
        u = make_user(name, phone, role)
        db.add(u)
        db.flush()
        users[role] = u.id
        if role.startswith("farm"):
            db.add(UserFarm(user_id=u.id, farm_id=farm.id))
    db.add(UserHouse(user_id=users["farm_worker"], house_id=h2.id))
    db.commit()
    ids = {"farm": farm.id, "h1": h1.id, "h2": h2.id, "med": med.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def _h(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_medication_withdrawal_flow(client):
    fid, ids = client.ids["farm"], client.ids
    o = _h(client, "01000000000")
    body = {"medicine_id": ids["med"], "house_ids": [ids["h1"]], "start_date": (T - dt.timedelta(days=2)).isoformat(),
            "end_date": T.isoformat(), "dose": "물 1톤당 500g", "route": "water"}
    r = client.post(f"/api/farms/{fid}/medications", json=body, headers=o)
    assert r.status_code == 200, r.text
    assert r.json()["withdrawal_days"] == 7 and r.json()["until"] == (T + dt.timedelta(days=7)).isoformat()
    lst = client.get(f"/api/farms/{fid}/medications", headers=o).json()
    assert lst["active"][0]["houses"] == ["1동"] and lst["active"][0]["dosing"] is True
    b = client.get(f"/api/farms/{fid}/briefing", headers=o).json()
    notes = client.get(f"/api/farms/{fid}/advice", headers=o).json()["notes"]
    wd = next(n for n in notes if n["kind"] == "withdrawal")
    assert wd["level"] == "danger" and wd["houses"][0]["name"] == "1동" and "투약 중" in wd["houses"][0]["facts"][0]
    assert notes[0]["level"] == "danger"
    assert any(n["kind"] == "quality" for n in notes), notes
    assert any(n["kind"] == "disinfect" for n in notes)
    h1row = next(x for x in b["houses"] if x["house_id"] == ids["h1"])
    assert h1row["withdrawal_until"] == (T + dt.timedelta(days=7)).isoformat()
    s = client.get(f"/api/farms/{fid}/shipments", headers=o).json()
    assert s["withdrawals"] and s["withdrawals"][0]["medicine"] == "아목시실린"
    # 종료일이 시작일보다 빠르면 거절, 휴약일 없는 직접 입력도 거절
    bad = {**body, "end_date": (T - dt.timedelta(days=5)).isoformat()}
    assert client.post(f"/api/farms/{fid}/medications", json=bad, headers=o).status_code == 422
    nowd = {**body, "medicine_id": None, "medicine_name": "직접 쓴 약"}
    assert client.post(f"/api/farms/{fid}/medications", json=nowd, headers=o).status_code == 422
    # 지난 기록은 휴약이 끝나 목록에서 빠진다
    old = {**body, "start_date": (T - dt.timedelta(days=40)).isoformat(), "end_date": (T - dt.timedelta(days=30)).isoformat()}
    oid = client.post(f"/api/farms/{fid}/medications", json=old, headers=o).json()["id"]
    lst = client.get(f"/api/farms/{fid}/medications", headers=o).json()
    assert len(lst["active"]) == 1 and next(m for m in lst["items"] if m["id"] == oid)["active"] is False
    assert client.delete(f"/api/farms/{fid}/medications/{oid}", headers=o).status_code == 200


def test_record_permissions(client):
    fid, ids = client.ids["farm"], client.ids
    w, v, bs = _h(client, "01000000001"), _h(client, "01000000002"), _h(client, "01000000009")
    body = {"medicine_name": "비타민", "withdrawal_days": 0, "house_ids": [ids["h1"]], "start_date": T.isoformat(),
            "end_date": T.isoformat()}
    assert client.post(f"/api/farms/{fid}/medications", json=body, headers=w).status_code == 403  # 담당 아닌 동
    assert client.post(f"/api/farms/{fid}/medications", json={**body, "house_ids": [ids["h2"]]}, headers=w).status_code == 200
    assert client.post(f"/api/farms/{fid}/medications", json=body, headers=v).status_code == 403  # 열람
    assert client.post(f"/api/farms/{fid}/medications", json=body, headers=bs).status_code == 403  # 반석은 보기만
    assert client.get(f"/api/farms/{fid}/medications", headers=bs).status_code == 200


def test_biosecurity_log(client):
    fid = client.ids["farm"]
    o, w = _h(client, "01000000000"), _h(client, "01000000001")
    r = client.post(f"/api/farms/{fid}/biosecurity", json={"date": T.isoformat(), "time": "08:30", "kind": "disinfect",
                                                            "area": "농장 입구", "product": "버콘", "dilution": "1:200"}, headers=w)
    assert r.status_code == 200, r.text
    assert client.post(f"/api/farms/{fid}/biosecurity", json={"date": T.isoformat(), "kind": "disinfect"}, headers=o).status_code == 422
    v = client.post(f"/api/farms/{fid}/biosecurity", json={"date": T.isoformat(), "kind": "vehicle", "vehicle_no": "12가3456",
                                                            "purpose": "사료 배송", "org": "OO사료"}, headers=o)
    assert v.status_code == 200
    fut = (T + dt.timedelta(days=1)).isoformat()
    assert client.post(f"/api/farms/{fid}/biosecurity", json={"date": fut, "kind": "visitor", "person": "가"}, headers=o).status_code == 422
    lst = client.get(f"/api/farms/{fid}/biosecurity", headers=o).json()
    assert len(lst["items"]) == 2 and lst["last_disinfect"] == T.isoformat()
    assert len(client.get(f"/api/farms/{fid}/biosecurity?kind=vehicle", headers=o).json()["items"]) == 1
    # 담당은 남이 쓴 기록을 못 지운다
    assert client.delete(f"/api/farms/{fid}/biosecurity/{v.json()['id']}", headers=w).status_code == 403
    assert not any(n["kind"] == "disinfect" for n in client.get(f"/api/farms/{fid}/advice", headers=o).json()["notes"])
