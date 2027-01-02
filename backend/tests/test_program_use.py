"""프로그램 적용 기록 보관: 적용 중·안 함 기록, 농장이 빠져도 남고 굳는지, 다른 컨설팅사·농장 계정에는 안 보이는지."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Consultancy, DailyRecord, Farm, Flock, FlockLocation, House, ProgramUse, User, UserFarm  # noqa: E402
from app.services.program_use import sync_all  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()
D = dt.timedelta


@pytest.fixture()
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    a, b = Consultancy(name="가나컨설팅"), Consultancy(name="다라컨설팅")
    db.add_all([a, b])
    db.flush()
    farm = Farm(name="마바농장", region="충북", consultancy_id=a.id)
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="1동", kind="laying")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - D(days=200), placed_count=10000, breed="갈색", unit_price=5500)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000))
    for i in range(20, 0, -1):
        db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=fl.id, date=T - D(days=i), bird_count=10000, egg_xl=9000))
    us = [make_user("가관리", "01000000001", "admin"), make_user("다관리", "01000000002", "admin"), make_user("농장주", "01000000003", "farm_owner")]
    us[0].consultancy_id, us[1].consultancy_id = a.id, b.id
    db.add_all(us)
    db.flush()
    db.add(UserFarm(user_id=us[2].id, farm_id=farm.id))
    db.commit()
    ids = {"farm": farm.id, "flock": fl.id, "a": a.id, "b": b.id, "house": h.id}
    db.close()
    with TestClient(app) as cl:
        cl.ids = ids
        yield cl


def H(c, n):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(f"0100000000{n}"), "pin": "1234"}).json()["token"]}


def _program(c, h):
    v = c.post("/api/vaccines", headers=h, json={"name": "시험 생독", "kind": "live", "route": "spray", "components": [{"disease": "nd"}]}).json()
    p = c.post("/api/programs", headers=h, json={"name": "산란 기본", "items": [{"age_days": 7, "vaccine_id": v["id"]}, {"age_days": 60, "vaccine_id": v["id"]}]}).json()
    return v, p


def _apply(c, h, pid, back=200, reason=None):
    r = c.post(f"/api/flocks/{c.ids['flock']}/program", headers=h, json={"program_id": pid, "from_date": (T - D(days=back)).isoformat(), "reason": reason})
    assert r.status_code == 200, r.text
    return r.json()


def test_states_and_record(c):
    h = H(c, 1)
    d = c.get("/api/program-use", headers=h).json()
    assert d["flocks"][0]["state"] == "unset" and d["records"] == []  # 아직 아무도 적지 않은 계군
    v, p = _program(c, h)
    s = _apply(c, h, p["id"])
    c.post(f"/api/flocks/{c.ids['flock']}/vaccinations", headers=h, json={"date": (T - D(days=194)).isoformat(), "vaccine_id": v["id"],
                                                                         "program_item_id": s["schedule"][0]["item_id"], "lot": "L1"})
    d = c.get("/api/program-use", headers=h).json()
    assert d["flocks"][0]["state"] == "on" and d["flocks"][0]["label"] == "산란 기본 v1"
    rec = d["records"][0]
    assert (rec["state"], rec["shots"], rec["due"], rec["done"], rec["lay"]["avg_lay"]) == ("on", 1, 2, 1, 90.0)
    one = c.get(f"/api/program-use/{rec['id']}", headers=h).json()
    assert [(x["planned_age"], x["status"], x["lot"]) for x in one["lines"]] == [(7, "done", "L1"), (60, "missed", None)]
    assert len(c.get("/api/program-use/lines", headers=h).json()["rows"]) == 2
    assert "5500" not in str(one)  # 단가는 담지 않는다
    # 중단하면 '적용 안 함'이 되고 앞서 쓴 프로그램은 남는다
    _apply(c, h, None, back=10, reason="농장 자체 접종")
    d = c.get("/api/program-use", headers=h).json()
    assert d["flocks"][0]["state"] == "off" and d["flocks"][0]["reason"] == "농장 자체 접종"
    assert d["records"][0]["programs"] == ["산란 기본 v1"] and d["records"][0]["label"] == "산란 기본 v1"


def _farm_body(c, h, **kw):
    f = next(x for x in c.get("/api/admin/farms", headers=h).json()["farms"] if x["id"] == c.ids["farm"])
    return {**f, **kw}


@pytest.mark.parametrize("change", [{"active": False}, {"contract_type": "test_only"}])
def test_record_survives_and_freezes(c, change):
    h = H(c, 1)
    v, p = _program(c, h)
    _apply(c, h, p["id"])
    r = c.put(f"/api/admin/farms/{c.ids['farm']}", headers=h, json=_farm_body(c, h, **change))
    assert r.status_code == 200, r.text
    d = c.get("/api/program-use", headers=h).json()
    assert d["flocks"] == [] and d["records"][0]["left_on"] == T.isoformat() and d["records"][0]["lay"]["avg_lay"] == 90.0
    # 빠진 뒤 농장에서 바뀐 것은 반영하지 않는다
    db = SessionLocal()
    db.get(Flock, c.ids["flock"]).breed = "백색"
    db.add(DailyRecord(farm_id=c.ids["farm"], house_id=c.ids["house"], flock_id=c.ids["flock"], date=T, bird_count=10000, egg_xl=1000))
    db.commit()
    sync_all(db)
    rec = db.query(ProgramUse).one()
    assert rec.breed == "갈색" and rec.lay["avg_lay"] == 90.0
    # 버전 화면도 지금 기록이 아니라 보관한 성적으로 보여 준다
    fl = c.get(f"/api/programs/{p['id']}/lineage", headers=h).json()["versions"][0]["flocks"]
    assert len(fl) == 1 and fl[0]["lay"]["avg_lay"] == 90.0 and fl[0]["left_on"] == T.isoformat()
    # 농장 자료를 통째로 지워도 남는다
    from sqlalchemy import text

    for t in ("daily_record", "flock_program", "flock_location", "flock", "house", "user_farm", "farm_input_config", "farm"):
        db.execute(text(f"DELETE FROM {t}"))
    db.commit()
    db.close()
    d = c.get("/api/program-use", headers=h).json()
    assert d["records"][0]["farm"] == "마바농장" and d["records"][0]["programs"] == ["산란 기본 v1"]


def test_back_to_consulting_continues(c):
    h = H(c, 1)
    _, p = _program(c, h)
    _apply(c, h, p["id"])
    for active in (False, True):
        assert c.put(f"/api/admin/farms/{c.ids['farm']}", headers=h, json=_farm_body(c, h, active=active)).status_code == 200
    recs = c.get("/api/program-use", headers=h).json()["records"]
    assert len(recs) == 1 and recs[0]["left_on"] is None


def test_moved_to_other_consultancy(c):
    h, other = H(c, 1), H(c, 2)
    _, p = _program(c, h)
    _apply(c, h, p["id"])
    db = SessionLocal()
    db.get(Farm, c.ids["farm"]).consultancy_id = c.ids["b"]
    db.commit()
    sync_all(db)
    db.close()
    mine = c.get("/api/program-use", headers=h).json()
    theirs = c.get("/api/program-use", headers=other).json()
    assert mine["records"][0]["left_on"] and mine["flocks"] == []
    assert theirs["records"] == []  # 예전 컨설팅사의 프로그램은 새 컨설팅사에 넘어가지 않는다
    assert c.get(f"/api/program-use/{mine['records'][0]['id']}", headers=other).status_code == 404
    assert c.get("/api/program-use", headers=H(c, 3)).status_code == 403
    # 새 컨설팅사가 자기 프로그램을 적용하면 그것만 담은 기록이 따로 생긴다
    _, q = _program(c, other)
    _apply(c, other, q["id"], back=5)
    r = c.get("/api/program-use", headers=other).json()["records"]
    assert len(r) == 1
    assert [x["program_id"] for x in c.get(f"/api/program-use/{r[0]['id']}", headers=other).json()["periods"]] == [q["id"]]


def test_wrong_flock_deleted_drops_record(c):
    h = H(c, 1)
    _, p = _program(c, h)
    _apply(c, h, p["id"])
    assert c.delete(f"/api/flocks/{c.ids['flock']}", headers=h).status_code == 200
    assert c.get("/api/program-use", headers=h).json()["records"] == []
