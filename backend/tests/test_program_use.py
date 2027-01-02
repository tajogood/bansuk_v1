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


# ---------- 생산일보 보관과 육성 → 산란 잇기 ----------

def _split(c, same_day=True, other_farm=False):
    """병아리를 육성사에 넣었다가 산란동 두 곳으로 나눠 옮겼는데, 산란동은 새 계군으로 적힌 농장 (엑셀로 가져온 모양)."""
    db = SessionLocal()
    farm = db.get(Farm, c.ids["farm"])
    if other_farm:
        farm = Farm(name="육성농장", consultancy_id=c.ids["a"])
        db.add(farm)
        db.flush()
    out = {}
    born = T - D(days=300)

    def put(farm_id, name, kind, placed, a, b, closed):
        h = House(farm_id=farm_id, name=name, kind=kind)
        db.add(h)
        db.flush()
        f = Flock(farm_id=farm_id, placed_on=placed, placed_count=5000, status="closed" if closed else "laying", closed_on=b if closed else None)
        db.add(f)
        db.flush()
        db.add(FlockLocation(flock_id=f.id, house_id=h.id, from_date=a, to_date=b if closed else None, start_count=5000))
        for i in range(0, ((b or T) - a).days, 10):
            db.add(DailyRecord(farm_id=farm_id, house_id=h.id, flock_id=f.id, date=a + D(days=i), bird_count=5000, mortality=i // 10, feed_kg=500,
                               egg_xl=4500 if kind == "laying" else None, memo="비밀 메모"))
        out[name] = (f.id, h.id)

    move = born + D(days=91)
    put(farm.id, "육성사", "rearing", born, born, move - D(days=1), True)
    for n in ("3동", "4동"):
        put(c.ids["farm"], n, "laying", born if same_day else born + D(days=2), move, None, False)
    db.commit()
    db.close()
    return out


def _use(c, h, flock_id):
    return next(r for r in c.get("/api/program-use", headers=h).json()["records"] if r["flock_id"] == flock_id)


def _days(c, h, flock_id):
    return c.get(f"/api/program-use/{_use(c, h, flock_id)['id']}/days", headers=h).json()["rows"]


def test_same_hatch_day_links_by_itself(c):
    h = H(c, 1)
    v, p = _program(c, h)
    f = _split(c)
    rear = f["육성사"][0]
    assert c.get("/api/program-use", headers=h).json()["records"] == []  # 프로그램을 쓰지 않은 농장의 일보는 보관하지 않는다
    r = c.post(f"/api/flocks/{rear}/program", headers=h, json={"program_id": p["id"], "from_date": (T - D(days=300)).isoformat()})
    assert r.status_code == 200, r.text
    item = r.json()["schedule"][0]["item_id"]
    c.post(f"/api/flocks/{rear}/vaccinations", headers=h, json={"date": (T - D(days=294)).isoformat(), "vaccine_id": v["id"], "program_item_id": item})
    for n in ("3동", "4동"):
        u = _use(c, h, f[n][0])
        assert u["state"] == "from" and u["origin"]["how"] == "auto" and u["programs"] == ["산란 기본 v1"] and u["done"] == 1 and u["due"] == 2
    days = _days(c, h, f["3동"][0])
    assert days[0]["stage"] == "rearing" and days[0]["age_days"] == 1 and days[-1]["stage"] == "laying" and days[-1]["lay_rate"] == 90.0
    assert {x["house"] for x in days} == {"육성사", "3동"} and "비밀" not in str(days)
    assert _use(c, h, rear)["days"] == 9 and len(days) == 9 + 21
    # 버전 화면에 산란 계군의 성적이 나온다
    fl = c.get(f"/api/programs/{p['id']}/lineage", headers=h).json()["versions"][0]["flocks"]
    assert {x["id"] for x in fl} == {rear, f["3동"][0], f["4동"][0]} and sum(x["lay"] is not None for x in fl) == 2
    # 이어 적용해도 옮기기 전 접종이 '밀림'으로 뜨지 않는다
    s = c.post(f"/api/flocks/{f['3동'][0]}/program", headers=h, json={"program_id": p["id"], "from_date": (T - D(days=209)).isoformat()}).json()
    assert s["schedule"] == [] or all(x["age_days"] > 91 for x in s["schedule"])
    # 자동으로 이은 것이 틀렸으면 끊는다
    assert c.put("/api/program-use/origin", headers=h, json={"flock_ids": [f["4동"][0]]}).status_code == 200
    assert all(r["flock_id"] != f["4동"][0] for r in c.get("/api/program-use", headers=h).json()["records"])


def test_daily_record_is_copied_as_it_changes_and_frozen_after_leaving(c):
    h, own = H(c, 1), H(c, 3)
    _, p = _program(c, h)
    _apply(c, h, p["id"])
    fid = c.ids["flock"]
    assert len(_days(c, h, fid)) == 20
    db = SessionLocal()
    r = db.query(DailyRecord).filter(DailyRecord.flock_id == fid).order_by(DailyRecord.date.desc()).first()
    r.egg_xl, r.water_l = 8000, 2100
    db.add(DailyRecord(farm_id=c.ids["farm"], house_id=c.ids["house"], flock_id=fid, date=T, bird_count=10000, egg_xl=7000))
    db.commit()
    d = _days(c, h, fid)
    assert len(d) == 21 and (d[-2]["egg_xl"], d[-2]["water_per_bird_ml"], d[-1]["lay_rate"]) == (8000, 210.0, 70.0)
    assert _use(c, h, fid)["lay"]["last"] == T.isoformat()
    # 다른 계군으로 옮겨 붙은 날은 빠진다
    last = db.query(DailyRecord).filter(DailyRecord.date == T).one()
    last.flock_id = None
    db.commit()
    assert len(_days(c, h, fid)) == 20
    c.put(f"/api/admin/farms/{c.ids['farm']}", headers=h, json=_farm_body(c, h, active=False))
    last.flock_id = fid
    db.commit()
    sync_all(db)
    assert len(_days(c, h, fid)) == 20
    # 농장이 원본을 모두 지워도 남는다 (빠지기 전이든 뒤든)
    c.put(f"/api/admin/farms/{c.ids['farm']}", headers=h, json=_farm_body(c, h, active=True))
    db.query(DailyRecord).delete()
    db.commit()
    sync_all(db)
    db.close()
    assert len(_days(c, h, fid)) == 21
    rid = _use(c, h, fid)["id"]
    assert c.get(f"/api/program-use/{rid}/days", headers=own).status_code == 403
    assert c.get(f"/api/program-use/{rid}/days", headers=H(c, 2)).status_code == 404


def test_manual_origin(c):
    h = H(c, 1)
    _, p = _program(c, h)
    f = _split(c, same_day=False, other_farm=True)
    rear, two = f["육성사"][0], [f["3동"][0], f["4동"][0]]
    put = lambda **b: c.put("/api/program-use/origin", headers=h, json={"flock_ids": two, **b})  # noqa: E731
    assert put(source_flock_id=rear).status_code == 400  # 프로그램을 적용했다는 기록이 없는 육성 계군
    c.post(f"/api/flocks/{rear}/program", headers=h, json={"program_id": p["id"], "from_date": (T - D(days=300)).isoformat()})
    assert next(x for x in c.get("/api/program-use", headers=h).json()["flocks"] if x["flock_id"] == two[0])["state"] == "unset"  # 저절로 잇지 않는다
    opt = c.get(f"/api/program-use/origin-options?flock_id={two[0]}", headers=h).json()["flocks"]
    assert opt[0]["flock_id"] == rear and opt[0]["gap_days"] == -2 and opt[0]["programs"] == ["산란 기본 v1"] and not opt[0]["same_farm"]
    assert put(source_flock_id=rear).status_code == 200
    u = _use(c, h, two[1])
    assert u["state"] == "from" and u["origin"]["how"] == "manual" and u["origin"]["farm"] == "육성농장" and u["days"] == 30
    d = _days(c, h, two[1])
    assert d[0]["age_days"] == 1 and d[-1]["age_days"] == 292  # 입추일을 이틀 늦게 적었어도 육성 계군의 부화일로 센다
    # 육성 계군이 시스템에 없으면 프로그램만
    assert put(program_id=p["id"]).status_code == 200
    u = _use(c, h, two[0])
    assert u["programs"] == ["산란 기본 v1"] and u["days"] == 21 and u["due"] == 0
    # 지우면 기록 없음으로 돌아간다
    assert put().status_code == 200
    d = c.get("/api/program-use", headers=h).json()
    assert {x["state"] for x in d["flocks"] if x["flock_id"] in two} == {"unset"} and not [r for r in d["records"] if r["flock_id"] in two]
    # 남의 계군·서로 물리기·농장 계정은 안 된다
    assert c.put("/api/program-use/origin", headers=H(c, 2), json={"flock_ids": two, "program_id": p["id"]}).status_code == 400
    assert c.put("/api/program-use/origin", headers=h, json={"flock_ids": [rear], "source_flock_id": rear}).status_code == 400
    assert c.put("/api/program-use/origin", headers=H(c, 3), json={"flock_ids": two}).status_code == 403


def test_moved_flock_needs_no_link(c):
    """같은 계군을 육성사에서 산란동으로 옮겨 적었으면 계군 하나로 이어져 일보도 한 줄로 쌓인다."""
    h = H(c, 1)
    _, p = _program(c, h)
    db = SessionLocal()
    r, l = House(farm_id=c.ids["farm"], name="육성사", kind="rearing"), House(farm_id=c.ids["farm"], name="5동", kind="laying")
    db.add_all([r, l])
    db.flush()
    f = Flock(farm_id=c.ids["farm"], placed_on=T - D(days=100), placed_count=100, status="laying")
    db.add(f)
    db.flush()
    db.add_all([FlockLocation(flock_id=f.id, house_id=r.id, from_date=T - D(days=100), to_date=T - D(days=10)), FlockLocation(flock_id=f.id, house_id=l.id, from_date=T - D(days=9))])
    for i, hs in ((50, r), (5, l)):
        db.add(DailyRecord(farm_id=c.ids["farm"], house_id=hs.id, flock_id=f.id, date=T - D(days=i), bird_count=100))
    db.commit()
    fid = f.id
    db.close()
    c.post(f"/api/flocks/{fid}/program", headers=h, json={"program_id": p["id"], "from_date": (T - D(days=100)).isoformat()})
    assert [(x["house"], x["stage"]) for x in _days(c, h, fid)] == [("육성사", "rearing"), ("5동", "laying")] and _use(c, h, fid)["origin"] is None
