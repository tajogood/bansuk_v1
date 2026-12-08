"""백신프로그램 편집 엔진: 초안·확정, 저장 이력, 이름 바꾸기, 복제, 비교, 점검 규칙, 조건부 항목."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, Flock, FlockLocation, House, ProgramItem, VaccineProgram  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv("BANSUK_VACCINE_LIBRARY", "0")
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="가", region="충북")
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="육성1동", kind="rearing")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=4), placed_count=10000, status="rearing")
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000))
    db.add(make_user("수의", "01011111111", "bansuk_vet"))
    db.commit()
    ids = {"flock": fl.id, "farm": farm.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        c.h = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em("01011111111"), "pin": "1234"}).json()["token"]}
        yield c


def vac(c, name, kind, route, comps):
    return c.post("/api/vaccines", headers=c.h, json={"name": name, "kind": kind, "route": route, "components": [{"disease": d} for d in comps]}).json()["id"]


def catalog(c):
    return {
        "nd": vac(c, "ND 생독", "live", "spray", ["nd"]),
        "ib": vac(c, "IB 생독", "live", "spray", ["ib"]),
        "ilt": vac(c, "ILT", "live", "eye_drop", ["ilt"]),
        "mg": vac(c, "MG 생균", "live", "eye_drop", ["mg_ms"]),
        "fp": vac(c, "계두", "live", "wing_web", ["fowl_pox"]),
        "oil": vac(c, "ND+IB+EDS 사독", "inactivated", "injection_im", ["nd", "ib", "eds"]),
        "tia": vac(c, "티아물린", "other", "drinking", ["mg_ms"]),
    }


def test_draft_edit_publish_history(client):
    c, h = client, client.h
    v = catalog(c)
    p = c.post("/api/programs", headers=h, json={"name": "가농장 육성", "draft": True, "items": [{"age_days": 7, "vaccine_id": v["nd"]}]}).json()
    assert p["status"] == "draft"
    # 초안은 계군에 적용 불가
    r = c.post(f"/api/flocks/{c.ids['flock']}/program", headers=h, json={"program_id": p["id"], "from_date": T.isoformat()})
    assert r.status_code == 400
    body = {"name": "가농장 육성", "items": [{"age_days": 10, "vaccine_id": v["nd"]}, {"age_days": 21, "vaccine_id": v["ib"], "route": "spray"}], "reason": "ND 10일령으로"}
    assert c.put(f"/api/programs/{p['id']}", headers=h, json=body).status_code == 200
    body["items"].append({"age_days": 35, "vaccine_id": v["ilt"], "mix_group": "a"})
    body["items"].append({"age_days": 35, "vaccine_id": v["fp"], "mix_group": "A", "dose": "1수분"})
    body["reason"] = None
    c.put(f"/api/programs/{p['id']}", headers=h, json=body)
    c.put(f"/api/programs/{p['id']}", headers=h, json=body)  # 바뀐 게 없으면 이력 안 남김
    pub = c.post(f"/api/programs/{p['id']}/publish", headers=h, json={"reason": "육성 프로그램 확정"}).json()
    assert pub["status"] == "published" and {i["mix_group"] for i in pub["items"] if i["age_days"] == 35} == {"A"}

    hist = c.get(f"/api/programs/{p['id']}/history", headers=h).json()["revisions"]
    assert [x["action"] for x in hist] == ["publish", "edit", "edit", "create"]
    edit1 = hist[2]
    assert edit1["reason"] == "ND 10일령으로"
    assert {d["type"] for d in edit1["diff"]} == {"moved", "added"}
    # 이전 상태 그대로 보기·비교
    old = c.get(f"/api/programs/revisions/{hist[3]['id']}", headers=h).json()
    assert [i["age_days"] for i in old["items"]] == [7]
    cmp = c.get(f"/api/programs/compare?a_rev={hist[3]['id']}&b={p['id']}", headers=h).json()
    assert len(cmp["b"]["items"]) == 4 and cmp["diff"]

    # 확정·적용 뒤 일정 변경은 새 버전으로
    assert c.post(f"/api/flocks/{c.ids['flock']}/program", headers=h, json={"program_id": p["id"], "from_date": T.isoformat()}).status_code == 200
    body["items"][0]["age_days"] = 12
    assert c.put(f"/api/programs/{p['id']}", headers=h, json=body).status_code == 409
    nv = c.post(f"/api/programs/{p['id']}/new-version", headers=h, json={**body, "draft": True, "reason": "ND 12일령"}).json()
    assert nv["version"] == 2 and nv["status"] == "draft"
    assert c.post(f"/api/programs/{nv['id']}/publish", headers=h, json={"retire_previous": True}).status_code == 200
    db = SessionLocal()
    assert db.get(VaccineProgram, p["id"]).active is False
    db.close()
    hist = c.get(f"/api/programs/{nv['id']}/history", headers=h).json()
    assert hist["revisions"][0]["action"] == "publish" and any(x["action"] == "version" and x["source"] == "가농장 육성 v1" for x in hist["revisions"])

    # 이름을 바꾸면 계보 전체가 같이 바뀐다
    c.put(f"/api/programs/{nv['id']}", headers=h, json={**body, "name": "가농장 육성 프로그램"})
    names = {x["name"] for x in c.get("/api/programs", headers=h).json()["programs"]}
    assert names == {"가농장 육성 프로그램"}
    assert c.get(f"/api/programs/{p['id']}/history", headers=h).json()["name"] == "가농장 육성 프로그램"

    # 복제 (다른 농장용)
    f = c.post(f"/api/programs/{nv['id']}/fork", headers=h, json={"name": "나농장 육성", "farm_id": c.ids["farm"]}).json()
    assert f["version"] == 1 and f["status"] == "draft" and f["item_count"] == 4
    assert c.post(f"/api/programs/{nv['id']}/fork", headers=h, json={"name": "나농장 육성"}).status_code == 400
    assert c.get(f"/api/programs/{nv['id']}/history", headers=h).json()["forks"][0]["label"] == "나농장 육성 v1"
    # 초안 버리기 → 목록에서 빠지고 이력은 남는다
    assert c.post(f"/api/programs/{f['id']}/discard", headers=h, json={}).status_code == 200
    assert "나농장 육성" not in {x["name"] for x in c.get("/api/programs", headers=h).json()["programs"]}
    assert c.get(f"/api/programs/{f['id']}/history", headers=h).json()["revisions"][0]["action"] == "discard"


def test_checks_and_coverage(client):
    c, h = client, client.h
    v = catalog(c)
    r = c.post("/api/programs/check", headers=h, json={"items": [
        {"age_days": 7, "vaccine_id": v["nd"]},
        {"age_days": 7, "vaccine_id": v["nd"]},  # 중복
        {"age_days": 22, "vaccine_id": v["tia"]},  # MG 생균 6일 전 시작 → 충돌
        {"age_days": 28, "vaccine_id": v["mg"], "mix_group": "A"},
        {"age_days": 29, "vaccine_id": v["ilt"], "mix_group": "A", "route": "drinking"},  # 묶음 일령 다름, ILT 음수
        {"age_days": 40, "vaccine_id": v["fp"], "route": "eye_drop"},  # 계두 경로
        {"age_days": 20, "vaccine_id": v["oil"], "route": "drinking"},  # 사독 음수 + IB 기초접종 없음
        {"age_days": 120, "vaccine_id": v["oil"]},  # 산란 직전 사독
        {"age_days": 60, "vaccine_id": v["ib"], "optional": True},  # 조건 없음
    ]}).json()
    codes = {w["code"] for w in r["validation"]}
    assert {"duplicate", "mg_antibiotic", "mix_group_age", "ilt_route", "fp_route", "inactivated_route", "priming",
            "oil_near_lay", "optional_no_condition", "no_marek"} <= codes
    assert r["validation"][0]["level"] == "error"
    cov = {x["disease"]: x for x in r["coverage"]}
    assert cov["nd"]["live"] == 2 and cov["nd"]["inactivated"] == 2 and cov["marek"]["missing"] and cov["ae"]["required"]


def test_optional_items_and_baseline(client):
    c, h = client, client.h
    v = catalog(c)
    # 이력이 없던 옛 프로그램 (직접 넣음) → 고칠 때 지금 모습이 첫 이력으로 남는다
    db = SessionLocal()
    old = VaccineProgram(name="옛 프로그램", version=1, status="published")
    db.add(old)
    db.flush()
    db.add(ProgramItem(program_id=old.id, age_days=10, vaccine_id=v["nd"]))
    db.commit()
    oid = old.id
    db.close()
    items = [{"age_days": 10, "vaccine_id": v["nd"]}, {"age_days": 5, "vaccine_id": v["ilt"], "optional": True, "condition": "ILT 국내 유행 시"}]
    c.put(f"/api/programs/{oid}", headers=h, json={"name": "옛 프로그램", "items": items, "reason": "조건부 ILT 추가"})
    hist = c.get(f"/api/programs/{oid}/history", headers=h).json()["revisions"]
    assert [x["action"] for x in hist] == ["edit", "baseline"]
    assert hist[0]["diff"][0]["type"] == "added"
    c.post(f"/api/flocks/{c.ids['flock']}/program", headers=h, json={"program_id": oid, "from_date": (T - dt.timedelta(days=4)).isoformat()})
    sched = c.get(f"/api/flocks/{c.ids['flock']}/vaccination", headers=h).json()["schedule"]
    ilt = [s for s in sched if s["vaccine"]["name"] == "ILT"][0]
    assert ilt["status"] == "optional" and ilt["condition"] == "ILT 국내 유행 시"  # 5일령이 지났어도 밀림 아님
    due = c.get("/api/vaccination/due?days=30", headers=h).json()["items"]
    assert all(d["vaccine"]["name"] != "ILT" for d in due)


def test_vaccine_info(client):
    c, h = client, client.h
    v = catalog(c)
    tia = c.get(f"/api/vaccines/{v['tia']}/info", headers=h).json()
    assert tia["known"] and any("이오노포어" in x for s in tia["sections"] for x in s["cautions"])
    ilt = c.get(f"/api/vaccines/{v['ilt']}/info?age=10&route=eye_drop", headers=h).json()
    assert ilt["route_guide"]["route"] == "eye_drop" and ilt["route_guide"]["steps"]
    assert ilt["timing"]["ok"] is False and ilt["handling"]
    oil = c.get(f"/api/vaccines/{v['oil']}/info?age=105", headers=h).json()
    assert {s["disease"] for s in oil["sections"]} == {"nd", "ib", "eds"} and oil["timing"]["ok"]
    assert any("병원" in x for x in oil["handling"])  # 오일 백신 자가 주사 주의
    en = c.get(f"/api/vaccines/{v['ilt']}/info", headers={**h, "Accept-Language": "en"}).json()
    assert en["sections"][0]["traits"][0].startswith("Chick-embryo")
    # 반석 메모
    r = c.put(f"/api/vaccines/{v['ilt']}", headers=h, json={"name": "ILT", "kind": "live", "route": "eye_drop", "components": [{"disease": "ilt"}],
                                                           "dose_default": "1수분", "usage_note": "전용 희석액 30 mL"})
    assert r.json()["dose_default"] == "1수분"
    assert c.get(f"/api/vaccines/{v['ilt']}/info", headers=h).json()["memo"]["usage"] == "전용 희석액 30 mL"
    chk = c.post("/api/programs/check", headers=h, json={"items": [{"age_days": 60, "vaccine_id": v["oil"]}]}).json()
    assert "eds_required" in {w["code"] for w in chk["validation"]}
    # 55일령 EDS가 있어도 105일령 EDS가 있으면 경고가 없어야 한다 (예전 오경고)
    chk = c.post("/api/programs/check", headers=h, json={"items": [{"age_days": 55, "vaccine_id": v["oil"]}, {"age_days": 105, "vaccine_id": v["oil"]}]}).json()
    assert "eds_required" not in {w["code"] for w in chk["validation"]}


def test_vaccine_fit(client):
    c, h = client, client.h
    v = catalog(c)
    ae = vac(c, "AE 생독", "live", "drinking", ["ae"])
    mk = vac(c, "마렉", "live", "injection_sc", ["marek"])
    items = [{"age_days": 7, "vaccine_id": v["nd"]}, {"age_days": 50, "vaccine_id": v["ib"]}]
    r = c.post("/api/programs/vaccine-fit", headers=h, json={"items": items, "index": 1, "age_days": 50}).json()
    by = {x["vaccine_id"]: x for x in r["vaccines"]}
    assert by[ae]["status"] == "off" and by[ae]["reasons"]  # AE 70일령 전
    assert by[mk]["status"] == "off"  # 마렉은 1일령
    assert by[v["oil"]]["dose"] == "0.5 mL" and by[mk]["dose"] == "0.2 mL"
    assert r["vaccines"][0]["status"] == "good"
    r1 = c.post("/api/programs/vaccine-fit", headers=h, json={"items": items, "index": None, "age_days": 0}).json()
    m = next(x for x in r1["vaccines"] if x["vaccine_id"] == mk)
    assert m["status"] == "good" and any("빠진" in x for x in m["reasons"])
    c.put(f"/api/vaccines/{v['oil']}", headers=h, json={"name": "ND+IB+EDS 사독", "kind": "inactivated", "route": "injection_im",
                                                      "components": [{"disease": d} for d in ("nd", "ib", "eds")], "dose_default": "0.3 mL"})
    r2 = c.post("/api/programs/vaccine-fit", headers=h, json={"items": items, "age_days": 105}).json()
    o = next(x for x in r2["vaccines"] if x["vaccine_id"] == v["oil"])
    assert o["dose"] == "0.3 mL" and o["status"] == "good"


def test_vaccine_fit_on_empty_draft_follows_age(client):
    """새 프로그램 첫 줄: 일정 전체에서 빠진 것(마렉·EDS 없음) 때문에 모든 백신이 '맞지 않음'이 되면 안 되고,
    일령을 바꾸면 추천도 바뀐다. 혼합사독은 성분이 모두 시기 안일 때만 추천."""
    c, h = client, client.h
    v = catalog(c)
    mk = vac(c, "마렉", "live", "injection_sc", ["marek"])
    c.put(f"/api/vaccines/{v['oil']}", headers=h, json={"name": "ND+IB+EDS 사독", "kind": "inactivated", "route": "injection_im",
                                                      "components": [{"disease": d} for d in ("nd", "ib", "eds")]})

    def fit(age):
        r = c.post("/api/programs/vaccine-fit", headers=h, json={"items": [{"age_days": age}], "index": 0, "age_days": age}).json()
        return {x["vaccine_id"]: x["status"] for x in r["vaccines"]}

    d1, d40 = fit(1), fit(40)
    assert "good" in d1.values() and "good" in d40.values()
    assert d1[mk] == "good" and d40[mk] == "off"  # 마렉은 0~1일령
    assert d1[v["nd"]] == "good"
    assert d1[v["oil"]] == "ok"  # ND는 시기 안이지만 EDS·IB는 아직 → 가능
    # 생독 기초접종이 앞에 있으면 105일령 혼합사독은 추천
    pre = [{"age_days": 7, "vaccine_id": v["nd"]}, {"age_days": 50, "vaccine_id": v["ib"]}, {"age_days": 105}]
    r = c.post("/api/programs/vaccine-fit", headers=h, json={"items": pre, "index": 2, "age_days": 105}).json()
    assert next(x for x in r["vaccines"] if x["vaccine_id"] == v["oil"])["status"] == "good"
