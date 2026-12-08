import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="백신농장")
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="1동")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=50), placed_count=20000)  # 51일령
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=20000))
    owner, vet = make_user("농장주", "01000000000", "farm_owner"), make_user("수의", "01011111111", "bansuk_vet")
    db.add_all([owner, vet])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    ids = {"flock": fl.id, "farm": farm.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def H(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def make_program(c, v):
    nd = c.post("/api/vaccines", headers=v, json={"name": "ND+IB 생독", "kind": "live", "route": "spray", "components": [{"disease": "nd", "strain": "La Sota"}, {"disease": "ib", "strain": "H120"}]}).json()
    kill = c.post("/api/vaccines", headers=v, json={"name": "ND+IB+EDS+AI 사독", "kind": "inactivated", "route": "injection_im", "components": [{"disease": "nd"}, {"disease": "ib"}, {"disease": "eds"}, {"disease": "lpai", "strain": "H9N2"}]}).json()
    p = c.post("/api/programs", headers=v, json={"name": "반석 산란계", "items": [
        {"age_days": 7, "vaccine_id": nd["id"]},
        {"age_days": 49, "vaccine_id": nd["id"], "note": "부스터"},
        {"age_days": 56, "vaccine_id": nd["id"]},
        {"age_days": 112, "vaccine_id": kill["id"]},
    ]}).json()
    return nd, kill, p


def test_program_assign_schedule_and_vaccination(client):
    v, f = H(client, "01011111111"), H(client, "01000000000")
    nd, kill, p = make_program(client, v)
    assert p["label"] == "반석 산란계 v1" and p["item_count"] == 4
    fid = client.ids["flock"]
    r = client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=50)).isoformat()})
    assert r.status_code == 200, r.text
    sched = {s["age_days"]: s for s in r.json()["schedule"]}
    # 51일령 기준: 7·49일령 지남(밀림), 56일령 5일 뒤(이번 주), 112일령 예정
    assert sched[7]["status"] == "overdue" and sched[49]["status"] == "overdue"
    assert sched[56]["status"] == "due" and sched[112]["status"] == "upcoming"
    assert sched[56]["planned"] == (T + dt.timedelta(days=5)).isoformat()
    # 접종 기록 → 완료
    r = client.post(f"/api/flocks/{fid}/vaccinations", headers=v, json={"date": (T - dt.timedelta(days=44)).isoformat(), "vaccine_id": nd["id"], "program_item_id": sched[7]["item_id"], "lot": "A123", "birds": 20000})
    assert {s["age_days"]: s["status"] for s in r.json()["schedule"]}[7] == "done"
    assert r.json()["vaccinations"][0]["lot"] == "A123" and r.json()["vaccinations"][0]["house"] == "1동"
    # 같은 항목 두 번은 안 됨
    assert client.post(f"/api/flocks/{fid}/vaccinations", headers=v, json={"date": T.isoformat(), "vaccine_id": nd["id"], "program_item_id": sched[7]["item_id"]}).status_code == 409
    # 분석기·보고서용 표시 이름
    flocks = client.get(f"/api/farms/{client.ids['farm']}/flocks", headers=v).json()["flocks"]
    assert flocks[0]["program"] == "반석 산란계 v1"
    # 농장은 보기만
    seen = client.get(f"/api/flocks/{fid}/vaccination", headers=f).json()
    assert seen["current"]["label"] == "반석 산란계 v1" and seen["can_edit"] is False
    assert client.post(f"/api/flocks/{fid}/vaccinations", headers=f, json={"date": T.isoformat(), "vaccine_id": nd["id"]}).status_code == 403
    # 반석 접종 일정판
    due = client.get("/api/vaccination/due", headers=v).json()["items"]
    assert {d["age_days"] for d in due} == {49, 56}


def test_program_in_use_needs_new_version_and_change_history(client):
    v = H(client, "01011111111")
    nd, kill, p = make_program(client, v)
    fid = client.ids["flock"]
    client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=50)).isoformat()})
    body = {"name": "반석 산란계", "items": [{"age_days": 7, "vaccine_id": nd["id"]}, {"age_days": 63, "vaccine_id": kill["id"]}]}
    r = client.put(f"/api/programs/{p['id']}", headers=v, json=body)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "program_in_use"
    p2 = client.post(f"/api/programs/{p['id']}/new-version", headers=v, json=body).json()
    assert p2["version"] == 2 and p2["based_on_id"] == p["id"]
    # 계군을 v2로 변경 (오늘부터) → 이력 2줄, 오늘 이후 항목은 v2 기준
    r = client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p2["id"], "from_date": T.isoformat(), "reason": "IB 유행으로 사독 앞당김"}).json()
    assert [h["label"] for h in r["history"]] == ["반석 산란계 v1", "반석 산란계 v2"]
    assert r["history"][0]["to"] == (T - dt.timedelta(days=1)).isoformat()
    future = [s for s in r["schedule"] if s["planned"] >= T.isoformat()]
    assert {s["program"] for s in future} == {"반석 산란계 v2"} and future[0]["age_days"] == 63
    # 프로그램 중단
    r = client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": None, "from_date": (T + dt.timedelta(days=1)).isoformat()}).json()
    assert r["current"]["label"] is None
    flocks = client.get(f"/api/farms/{client.ids['farm']}/flocks", headers=v).json()["flocks"]
    assert flocks[0]["program"] is None


def test_vaccination_reminders(client):
    from app.services import reminders

    v, f = H(client, "01011111111"), H(client, "01000000000")
    nd, kill, p = make_program(client, v)
    fid = client.ids["flock"]
    client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=50)).isoformat()})
    db = SessionLocal()
    # 오늘: 7·49일령 밀림(49는 2일 전이라 14일 안 → 알림, 7은 44일 전이라 너무 오래돼 알림 없음), 56일령은 5일 뒤라 아직 아님
    n1 = reminders.run(db, T)
    farm_notes = client.get("/api/notifications", headers=f).json()["items"]
    vet_notes = client.get("/api/notifications", headers=v).json()["items"]
    assert [x["kind"] for x in farm_notes] == ["vaccination_overdue"]
    assert farm_notes[0]["data"]["age_days"] == 49 and farm_notes[0]["data"]["house"] == "1동"
    assert {x["kind"] for x in vet_notes} >= {"vaccination_overdue"}
    # 다시 돌려도 같은 알림은 안 생김
    assert reminders.run(db, T) == 0
    # 이틀 뒤: 56일령이 3일 뒤 → 농장에 '곧 접종'
    n2 = reminders.run(db, T + dt.timedelta(days=2))
    kinds = [x["kind"] for x in client.get("/api/notifications", headers=f).json()["items"]]
    assert "vaccination_soon" in kinds
    # 접종 기록하면 그 항목은 더 알리지 않는다
    sched = {s["age_days"]: s for s in client.get(f"/api/flocks/{fid}/vaccination", headers=v).json()["schedule"]}
    client.post(f"/api/flocks/{fid}/vaccinations", headers=v, json={"date": T.isoformat(), "vaccine_id": nd["id"], "program_item_id": sched[56]["item_id"]})
    before = len(client.get("/api/notifications", headers=f).json()["items"])
    reminders.run(db, T + dt.timedelta(days=10))  # 56일령이 지났지만 이미 접종함
    after = [x for x in client.get("/api/notifications", headers=f).json()["items"]][: len(client.get("/api/notifications", headers=f).json()["items"]) - before]
    assert all(x["data"].get("age_days") != 56 for x in after)
    db.close()
    assert n1 >= 2 and n2 >= 1
    # 농장 화면용 다가오는 접종 (농장주도 볼 수 있음)
    up = client.get(f"/api/farms/{client.ids['farm']}/vaccination/upcoming", headers=f)
    assert up.status_code == 200 and any(i["age_days"] == 49 for i in up.json()["items"])


def test_weekly_digest_for_bansuk(client):
    from app.services import reminders

    v = H(client, "01011111111")
    nd, kill, p = make_program(client, v)
    fid = client.ids["flock"]
    client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=50)).isoformat()})
    db = SessionLocal()
    day = T + dt.timedelta(days=5)  # 56일령 접종이 있는 날의 주
    reminders.run(db, day)
    reminders.run(db, day)
    week = [x for x in client.get("/api/notifications", headers=v).json()["items"] if x["kind"] == "vaccination_week"]
    assert len(week) == 1 and week[0]["data"]["count"] >= 1 and week[0]["data"]["farms"] == 1
    db.close()


def test_planned_one_off_vaccination(client):
    """프로그램 없이 접종 일정판에서 한 번짜리 일정을 잡고, 접종하면 완료, 접종한 일정은 못 지운다."""
    v, f = H(client, "01011111111"), H(client, "01000000000")
    nd, _, _ = make_program(client, v)
    fid = client.ids["flock"]
    # 농장주는 일정을 만들 수 없다
    assert client.post(f"/api/flocks/{fid}/planned", headers=f, json={"vaccine_id": nd["id"], "planned_on": T.isoformat()}).status_code == 403
    # 입추 전 날짜는 안 됨
    assert client.post(f"/api/flocks/{fid}/planned", headers=v, json={"vaccine_id": nd["id"], "planned_on": (T - dt.timedelta(days=60)).isoformat()}).status_code == 400
    r = client.post(f"/api/flocks/{fid}/planned", headers=v, json={"vaccine_id": nd["id"], "planned_on": (T + dt.timedelta(days=3)).isoformat(), "note": "보강 접종"})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    # 프로그램이 없어도 접종 일정판에 나온다
    due = client.get("/api/vaccination/due?days=14", headers=v).json()["items"]
    row = next(x for x in due if x.get("planned_id") == pid)
    assert row["status"] == "due" and row["item_id"] == -pid and row["program"] == "개별 일정"
    # 일정 잡을 대상 목록
    tg = client.get("/api/vaccination/targets", headers=v).json()["farms"]
    assert tg[0]["flocks"][0]["id"] == fid
    # 접종 → 완료, 같은 일정 두 번은 안 됨, 접종한 일정은 못 지움
    r = client.post(f"/api/flocks/{fid}/vaccinations", headers=v, json={"date": T.isoformat(), "vaccine_id": nd["id"], "planned_id": pid})
    assert next(s for s in r.json()["schedule"] if s.get("planned_id") == pid)["status"] == "done"
    assert client.post(f"/api/flocks/{fid}/vaccinations", headers=v, json={"date": T.isoformat(), "vaccine_id": nd["id"], "planned_id": pid}).status_code == 409
    assert client.delete(f"/api/planned/{pid}", headers=v).status_code == 409
    # 접종 안 한 일정은 지울 수 있다
    p2 = client.post(f"/api/flocks/{fid}/planned", headers=v, json={"vaccine_id": nd["id"], "planned_on": (T + dt.timedelta(days=9)).isoformat()}).json()["id"]
    assert client.delete(f"/api/planned/{p2}", headers=v).status_code == 200
