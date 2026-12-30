"""검사 접수함: 접수(대표·운영팀장) → 결과 입력(연구원) → 입력 완료 → 발행 결정 → 농장 조회, 연구원 권한, 기관 의뢰 방역 반영."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="청북농장", region="충북 음성군", note="11월 말부터 산란 저하")
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="3동")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=163), placed_count=32000, breed="하이라인")
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=32000))
    boss = make_user("대표", "01011111111", "admin")
    lead = make_user("운영팀장", "01022222222", "bansuk_staff")
    res = make_user("연구원", "01044444444", "lab_researcher")
    owner = make_user("농장주", "01000000000", "farm_owner")
    db.add_all([boss, lead, res, owner])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    ids = {"farm": farm.id, "house": h.id, "flock": fl.id}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def H(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_researcher_sees_only_lab_work(client):
    c, ids = client, client.ids
    r = H(c, "01044444444")
    assert c.get("/api/me", headers=r).json()["user"]["role_label"] == "연구원 (검사실)"
    # 생산 자료·대시보드는 막힌다
    for url in (f"/api/farms/{ids['farm']}/daily", "/api/bansuk/overview", f"/api/farms/{ids['farm']}/economics", "/api/epidemic", "/api/cases"):
        assert c.get(url, headers=r).status_code == 403, url
    # 농장 기본 정보는 본다: 계사, 현재 일령, 특이사항
    farms = c.get("/api/lab/farms", headers=r).json()["items"]
    f = farms[0]
    assert f["note"] == "11월 말부터 산란 저하"
    assert f["houses"][0]["flock"]["age_days"] == 164 and f["houses"][0]["flock"]["breed"] == "하이라인"
    # 접수는 대표·운영팀장만
    body = {"farm_id": ids["farm"], "house_id": ids["house"], "tests": [{"kind": "pcr", "target": "IBV"}]}
    assert c.post("/api/lab/orders", headers=r, json=body).status_code == 403


def test_order_flow_due_dates_and_publish(client):
    c, ids = client, client.ids
    boss, lead, res, owner = H(c, "01011111111"), H(c, "01022222222"), H(c, "01044444444"), H(c, "01000000000")
    # 소요일 설정 전: 예정일 없음 → 검사 대기
    body = {"farm_id": ids["farm"], "house_id": ids["house"], "sampled_on": (T - dt.timedelta(days=1)).isoformat(),
            "samples": [{"kind": "혈청", "count": 20}, {"kind": "기관 스왑", "count": 5}], "note": "연란 증가",
            "tests": [{"kind": "serology", "target": "IB ELISA"}, {"kind": "pcr", "target": "IBV", "disease": "ibv"}]}
    r = c.post("/api/lab/orders", headers=lead, json=body)
    assert r.status_code == 200, r.text
    o = r.json()
    assert o["age_days"] == 163 and o["due_on"] is None and o["due"]["state"] == "none"
    assert len(o["tests"]) == 2 and all(t["status"] == "requested" for t in o["tests"])
    assert o["tests"][0]["report_no"] == f"{T:%y}-SERO-0001" and o["order_no"].startswith("R")
    # 연구원에게 접수 알림
    assert c.get("/api/notifications", headers=res).json()["items"][0]["kind"] == "lab_order_new"
    # 소요일 설정(분야 기본 + 구체 항목) → 예정일 = 가장 늦은 검사
    ta = {"items": [{"kind": "pcr", "days": 2}, {"kind": "serology", "days": 3}, {"kind": "serology", "target": "ELISA", "days": 5}]}
    assert c.put("/api/lab/turnaround", headers=res, json=ta).status_code == 403
    assert c.put("/api/lab/turnaround", headers=boss, json=ta).status_code == 200
    o = c.get(f"/api/lab/orders/{o['id']}", headers=res).json()
    assert o["due_on"] == (T + dt.timedelta(days=5)).isoformat() and o["due"] == {"state": "upcoming", "days": 5}
    assert {t["target"]: t["due_on"] for t in o["tests"]}["IBV"] == (T + dt.timedelta(days=2)).isoformat()
    assert o["farm_info"]["houses"][0]["focus"] is True
    # 연구원이 예정일을 당기면 접수한 사람에게 알림, 지연이면 맨 위
    r = c.post(f"/api/lab/orders/{o['id']}/due", headers=res, json={"due_on": (T - dt.timedelta(days=1)).isoformat(), "reason": "재검"})
    assert r.json()["due"]["state"] == "late"
    assert c.get("/api/notifications", headers=lead).json()["items"][0]["kind"] == "lab_due_changed"
    inbox = c.get("/api/lab/orders", headers=res).json()
    assert inbox["counts"]["late"] == 1 and inbox["items"][0]["id"] == o["id"] and inbox["can_order"] is False
    # 연구원 결과 입력 → 입력 중 → 입력 완료(발행 결정 알림)
    pcr = next(t for t in o["tests"] if t["kind"] == "pcr")
    lab = c.get(f"/api/lab/{pcr['id']}", headers=res).json()
    assert lab["can_edit"] is True and lab["can_issue"] is True and lab["can_opinion"] is False
    put = {k: lab[k] for k in ("kind", "farm_id", "client_id", "project_id", "house_id", "report_no", "sampled_on", "age_days",
                               "target", "disease", "requester")}
    put["samples"] = [{"sample": "기관", "result": "positive"}, {"sample": "맹장편도", "result": "negative"}]
    r = c.put(f"/api/lab/{pcr['id']}", headers=res, json=put)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "draft"
    assert c.post(f"/api/lab/{pcr['id']}/complete", headers=res).json()["status"] == "ready"
    kinds = {n["kind"] for n in c.get("/api/notifications", headers=boss).json()["items"]}
    assert "lab_ready" in kinds
    # 아직 발행 전: 농장주는 못 본다
    assert c.get(f"/api/lab/{pcr['id']}", headers=owner).status_code == 404
    # 연구원이 바로 발행 → 농장주 조회 가능. 발행본은 연구원이 바로 고치지 못한다 (발행 취소 뒤 고침)
    assert c.post(f"/api/lab/{pcr['id']}/issue", headers=owner).status_code == 403
    assert c.post(f"/api/lab/{pcr['id']}/issue", headers=res).json()["status"] == "issued"
    assert c.get(f"/api/lab/{pcr['id']}", headers=owner).status_code == 200
    assert c.put(f"/api/lab/{pcr['id']}", headers=res, json=put).status_code == 403
    # 접수함: 한 검사가 남아 있으니 아직 open, 진행 1/2
    item = next(i for i in c.get("/api/lab/orders", headers=lead).json()["items"] if i["id"] == o["id"])
    assert item["stage"] == "entering" and item["done"] == 1
    # 결과가 있는 접수는 못 지운다
    assert c.delete(f"/api/lab/orders/{o['id']}", headers=boss).status_code == 409


def test_client_order_and_epi_decision(client):
    c = client
    boss, res = H(c, "01011111111"), H(c, "01044444444")
    cl = c.post("/api/lab/clients", headers=boss, json={"name": "축산과학원 가금연구센터", "kind": "institute",
                                                         "sido": "충남", "sigungu": "천안시"}).json()
    assert c.post("/api/lab/clients", headers=boss, json={"name": "축산과학원 가금연구센터"}).status_code == 409
    pj = c.post("/api/lab/projects", headers=boss, json={"name": "재래닭 계통 모니터링", "client_id": cl["id"]}).json()
    assert c.post("/api/lab/projects", headers=res, json={"name": "x"}).status_code == 403
    o = c.post("/api/lab/orders", headers=boss, json={
        "client_id": cl["id"], "project_id": pj["id"], "house_label": "재래닭 1계통", "species": "재래닭", "age_days": 1,
        "tests": [{"kind": "pcr", "target": "MG PCR", "disease": "mg"}]}).json()
    assert o["origin"] == "client" and o["client"] == "축산과학원 가금연구센터" and o["project"] == "재래닭 계통 모니터링"
    sid = o["tests"][0]["id"]
    lab = c.get(f"/api/lab/{sid}", headers=res).json()
    put = {k: lab[k] for k in ("kind", "farm_id", "client_id", "project_id", "report_no", "target", "disease", "age_days", "requested_on", "requester")}
    put["samples"] = [{"sample": "기관 1", "result": "positive"}]
    c.put(f"/api/lab/{sid}", headers=res, json=put)
    c.post(f"/api/lab/{sid}/complete", headers=res)
    c.post(f"/api/lab/{sid}/issue", headers=boss)
    # 결정 전에는 발생 집계에 안 들어간다
    assert c.get("/api/epidemic", headers=boss).json()["total"] == 0
    assert c.post(f"/api/lab/{sid}/epi", headers=res, json={"share": True, "sido": "충남"}).status_code == 403
    assert c.post(f"/api/lab/{sid}/epi", headers=boss, json={"share": True}).status_code == 400  # 지역 필요
    r = c.post(f"/api/lab/{sid}/epi", headers=boss, json={"share": True, "sido": "충남", "sigungu": "천안시", "species": "재래닭"})
    assert r.status_code == 200 and r.json()["epi"]["share"] is True
    ep = c.get("/api/epidemic", headers=boss).json()
    assert ep["total"] == 1 and ep["diseases"][0]["disease"] == "mg"
    assert any(p.get("farm") == "축산과학원 가금연구센터" for p in ep["map"])
    # 반영 취소
    c.post(f"/api/lab/{sid}/epi", headers=boss, json={"share": False})
    assert c.get("/api/epidemic", headers=boss).json()["total"] == 0
    # 의뢰처·과제별 성적서 목록
    assert len(c.get(f"/api/lab?project_id={pj['id']}", headers=res).json()["items"]) == 1
    assert len(c.get("/api/lab?origin=client", headers=res).json()["items"]) == 1
    assert c.get("/api/lab/clients", headers=res).json()["items"][0]["reports"] == 1


def test_test_only_farm_from_desk(client):
    c = client
    boss = H(c, "01011111111")
    f = c.post("/api/lab/farms", headers=boss, json={"name": "백학농장", "region": "경기 연천군", "houses": ["1동", "2동"]}).json()
    assert f["contract_type"] == "test_only" and [h["name"] for h in f["houses"]] == ["1동", "2동"]
    o = c.post("/api/lab/orders", headers=boss, json={"farm_id": f["id"], "house_id": f["houses"][0]["id"], "age_days": 5,
                                                       "tests": [{"kind": "culture", "target": "살모넬라 SE"}]}).json()
    assert o["origin"] == "test_only" and o["age_days"] == 5
    assert c.get("/api/lab/targets", headers=boss).json()["items"][0]["target"] == "살모넬라 SE"
