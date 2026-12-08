"""백신프로그램 추천·검증·변경 이력, 상황 신호, 판매처 (천등산 매뉴얼 규칙)."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, Flock, FlockLocation, House, LabSubmission, SeroResult, UserFarm, VaccineProgram  # noqa: E402
from app.vaccine_library import PROGRAM_NAME  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="천등산", region="충북 충주")
    db.add(farm)
    db.flush()
    rear = House(farm_id=farm.id, name="육성1동", kind="rearing")
    db.add(rear)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=9), placed_count=13000, status="rearing")  # 10일령
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=rear.id, from_date=fl.placed_on, start_count=13000))
    owner, vet = make_user("농장주", "01000000000", "farm_owner"), make_user("수의", "01011111111", "bansuk_vet")
    db.add_all([owner, vet])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    ids = {"flock": fl.id, "farm": farm.id}
    db.close()
    with TestClient(app) as c:  # 서버 시작 때 천등산 라이브러리가 들어간다
        c.ids = ids
        yield c


def H(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def latest(c, v):
    ps = [p for p in c.get("/api/programs", headers=v).json()["programs"] if p["name"] == PROGRAM_NAME]
    return max(ps, key=lambda p: p["version"])


def test_library_versions_and_lineage(client):
    v = H(client, "01011111111")
    p = latest(client, v)
    assert p["version"] == 4 and p["ref_date"]
    lin = client.get(f"/api/programs/{p['id']}/lineage", headers=v).json()
    vers = lin["versions"]
    assert [x["version"] for x in vers] == [1, 2, 3, 4]
    # v1: APV 생독(50일령)이 35일령 오일백신 뒤 → 경고. v3에서 28일령으로 옮김
    assert "apv_after_oil" in [w["code"] for w in vers[0]["validation"]]
    moved = [d for d in vers[2]["diff"] if d["type"] == "moved" and "네모박" in d["vaccine"]]
    assert moved and moved[0]["from_age"] == 50 and moved[0]["age_days"] == 28
    # v4: 28일령 Y280 추가 → LPAI 3회, 경고 없음
    assert [d for d in vers[3]["diff"] if d["type"] == "added" and "Y280" in d["vaccine"]]
    assert [w for w in vers[3]["validation"] if w["level"] != "info"] == []
    assert vers[3]["change_log"][0]["reason"].startswith("2020년")


def test_advice_from_signals_and_apply(client):
    v = H(client, "01011111111")
    fid, farm = client.ids["flock"], client.ids["farm"]
    p = latest(client, v)
    client.post(f"/api/flocks/{fid}/program", headers=v, json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=9)).isoformat()})
    a = client.get(f"/api/vaccine-advice?flock_id={fid}", headers=v).json()
    assert a["context"]["current_age"] == 10 and a["context"]["flock"]["house_kind"] == "rearing"
    ids = {s["id"] for s in a["suggestions"]}
    assert "R7-ilt-early" not in ids  # 유행 신호 없으면 ILT는 35일령 그대로

    # 국내 ILT 유행 + 평사 육성 + 입추 MS 모체항체
    assert client.post("/api/vaccine-signals", headers=v, json={"scope": "national", "disease": "ilt", "kind": "outbreak",
                                                                "from_date": (T - dt.timedelta(days=5)).isoformat()}).status_code == 200
    client.put(f"/api/farms/{farm}/vaccine-profile", headers=v, json={"flags": ["floor_rearing", "nearby_broiler"]})
    db = SessionLocal()
    sub = LabSubmission(farm_id=farm, flock_id=fid, kind="serology", status="issued", sampled_on=T - dt.timedelta(days=9), age_days=1)
    db.add(sub)
    db.flush()
    db.add(SeroResult(submission_id=sub.id, antigen="ms_elisa", counts=[4, 0, 0, 2, 2], n=8, mean=2.0))
    db.commit()
    db.close()

    a = client.get(f"/api/vaccine-advice?flock_id={fid}", headers=v).json()
    codes = {s["code"] for s in a["signals"]}
    assert {"outbreak:ilt", "profile:floor_rearing", "profile:nearby_broiler", "maternal:mg_ms"} <= codes
    sug = {s["id"]: s for s in a["suggestions"]}
    assert sug["R7-ilt-early"]["applicable"] and sug["R7-ilt-early"]["action"]["to_age"] == 26
    assert sug["R13-apv-spray-28"]["applicable"]  # 인근 육계농장 → APV 생독 분무
    assert sug["R11-tiamulin-2"]["applicable"] and not sug["R11-tiamulin-1"]["applicable"]  # 5일령은 지남, 15일령은 아직
    assert "R5-cocci" not in sug  # 이미 7일령 콕시듐 있음

    accepted = ["R7-ilt-early", "R13-apv-spray-28", "R11-tiamulin-2"]
    pv = client.post("/api/vaccine-advice/preview", headers=v, json={"flock_id": fid, "accepted": accepted}).json()
    assert {d["type"] for d in pv["diff"]} == {"moved", "route", "added"}

    r = client.post("/api/vaccine-advice/apply", headers=v, json={"flock_id": fid, "accepted": accepted, "reason": "국내 ILT 조기 발생"})
    assert r.status_code == 200 and r.json()["assigned"]
    new = r.json()["program"]
    assert new["version"] == 5 and new["farm_id"] == farm
    fv = client.get(f"/api/flocks/{fid}/vaccination", headers=v).json()
    assert fv["current"]["program_id"] == new["id"] and fv["history"][-1]["reason"] == "국내 ILT 조기 발생"
    ilt = [s for s in fv["schedule"] if s["vaccine"] and s["vaccine"]["name"] == "ILT 생독"]
    assert ilt[0]["age_days"] == 26
    lin = client.get(f"/api/programs/{new['id']}/lineage", headers=v).json()["versions"][-1]
    assert sorted(x["rule"] for x in lin["change_log"]) == ["R11", "R13", "R7", "vet"]

    # 농장주는 추천을 볼 수 없다
    assert client.get(f"/api/vaccine-advice?flock_id={fid}", headers=H(client, "01000000000")).status_code == 403


def test_validation_and_draft_check(client):
    v = H(client, "01011111111")
    vac = {x["name"]: x["id"] for x in client.get("/api/vaccines", headers=v).json()["vaccines"]}
    r = client.post("/api/programs/check", headers=v, json={"items": [
        {"age_days": 50, "vaccine_id": vac["AEP (AE+계두 생독)"]},
        {"age_days": 35, "vaccine_id": vac["Y280 단독 (LPAI 사독)"]},
        {"age_days": 45, "vaccine_id": vac["네모박 (APV 생독)"]},
        {"age_days": 42, "vaccine_id": vac["가금티푸스 생균 (SG9R)"]},
        {"age_days": 130, "vaccine_id": vac["가금티푸스 생균 (SG9R)"]},
    ]}).json()
    codes = {w["code"] for w in r["validation"]}
    assert {"ae_early", "apv_after_oil", "sg_after_lay", "eds_required", "lpai_count"} <= codes
    en = client.post("/api/programs/check", headers={**v, "Accept-Language": "en"}, json={"items": [{"age_days": 50, "vaccine_id": vac["AEP (AE+계두 생독)"]}]}).json()
    assert en["validation"][0]["text"].startswith("Day 50 AEP") and "earlier than day 70" in en["validation"][0]["text"]


def test_suppliers_offers_and_signals(client):
    v = H(client, "01011111111")
    s1 = client.post("/api/vaccine-suppliers", headers=v, json={"name": "가 대리점", "phone": "043-000-0000"}).json()
    s2 = client.post("/api/vaccine-suppliers", headers=v, json={"name": "나 약품"}).json()
    vac = {x["name"]: x["id"] for x in client.get("/api/vaccines", headers=v).json()["vaccines"]}
    pid = vac["PABEN-Q (Y280)"]
    r = client.put(f"/api/vaccines/{pid}/offers", headers=v, json=[{"supplier_id": s1["id"], "unit": "1,000수", "price": 99000},
                                                                   {"supplier_id": s2["id"], "price": 95000}])
    assert [o["supplier"] for o in r.json()["offers"]] == ["나 약품", "가 대리점"]  # 싼 순
    assert client.put(f"/api/vaccines/{pid}/offers", headers=v, json=[{"supplier_id": s1["id"]}, {"supplier_id": s1["id"]}]).status_code == 400
    got = [x for x in client.get("/api/vaccines", headers=v).json()["vaccines"] if x["id"] == pid][0]
    assert len(got["offers"]) == 2
    assert client.get("/api/vaccine-suppliers", headers=v).json()["suppliers"][0]["offers"] == 1

    bad = client.post("/api/vaccine-signals", headers=v, json={"scope": "region", "disease": "ib", "from_date": T.isoformat()})
    assert bad.status_code == 400
    sid = client.post("/api/vaccine-signals", headers=v, json={"scope": "region", "region": "충북", "disease": "ib", "kind": "damage",
                                                              "from_date": T.isoformat(), "note": "IB 변이주 피해"}).json()["id"]
    lst = client.get("/api/vaccine-signals", headers=v).json()
    assert lst["manual"][0]["active"] and any(f["code"] == "floor_rearing" for f in lst["flags"])
    a = client.get(f"/api/vaccine-advice?flock_id={client.ids['flock']}&program_id={latest(client, v)['id']}", headers=v).json()
    assert "damage:ib" in {s["code"] for s in a["signals"]}
    assert client.delete(f"/api/vaccine-signals/{sid}", headers=v).status_code == 200
    assert client.put(f"/api/farms/{client.ids['farm']}/vaccine-profile", headers=v, json={"flags": ["nope"]}).status_code == 400


def test_library_is_idempotent(client):
    from app.vaccine_library import ensure_library

    db = SessionLocal()
    assert ensure_library(db) is False
    assert db.query(VaccineProgram).filter(VaccineProgram.name == PROGRAM_NAME).count() == 4
    db.close()
