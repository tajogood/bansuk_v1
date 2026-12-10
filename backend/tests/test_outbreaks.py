"""나라 공식 발생 받기(검역본부 API 형식)와 컨설팅사 간 발생 공유."""
import datetime as dt
import json
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Consultancy, Farm, NecropsyCase, OfficialOutbreak, UserFarm  # noqa: E402
from app.services import official_outbreaks as oo  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = dt.date.today()


def _row(no, name, addr, day, species="닭(산란계)", ceased=""):
    return {"ICTSD_OCCRRNC_NO": no, "LKNTS_NM": name, "FARM_NM": "홍길동", "FARM_LOCPLC_LEGALDONG_CODE": "4423025021",
            "FARM_LOCPLC": addr, "OCCRRNC_DE": day.strftime("%Y%m%d"), "LVSTCKSPC_CODE": "412002", "LVSTCKSPC_NM": species,
            "OCCRRNC_LVSTCKCNT": "53000", "DGNSS_ENGN_CODE": "1", "DGNSS_ENGN_NM": "농림축산검역본부", "CESSATION_DE": ceased}


def _payload(rows, code="INFO-000"):
    return json.dumps({oo.SERVICE: {"totalCnt": len(rows), "startRow": 1, "endRow": len(rows),
                                    "result": {"code": code, "message": "정상 처리되었습니다."}, "row": rows}})


def _h(c, phone):
    r = c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture(scope="module")
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        ca, cb = Consultancy(name="가나컨설팅"), Consultancy(name="다라컨설팅")
        db.add_all([ca, cb])
        db.flush()
        fa = Farm(name="가나비밀농장", consultancy_id=ca.id, region="충남 논산", active=True)
        fb = Farm(name="다라농장", consultancy_id=cb.id, region="충남 논산", active=True)
        fc = Farm(name="다라먼농장", consultancy_id=cb.id, region="경북 의성", active=True)
        db.add_all([fa, fb, fc])
        db.flush()
        ua = make_user("가나관리", "01070000001", "admin")
        ua.consultancy_id = ca.id
        ub = make_user("다라관리", "01070000002", "admin")
        ub.consultancy_id = cb.id
        ow = make_user("다라농장주", "01070000003", "farm_owner")
        db.add_all([ua, ub, ow])
        db.flush()
        db.add(UserFarm(user_id=ow.id, farm_id=fb.id))
        at = dt.datetime.combine(T - dt.timedelta(days=5), dt.time(10))
        db.add(NecropsyCase(farm_id=fa.id, status="done", final_diseases=["nd"], suspected=["nd"], performed_at=at))
        db.add(NecropsyCase(farm_id=fb.id, status="done", final_diseases=["ib"], suspected=["ib"], performed_at=at))
        db.commit()
    with TestClient(app) as client:
        yield client


def test_parse_and_place():
    assert oo.split_place("충청남도 논산시 연무읍 고내리 123-4") == ("충남", "논산", "충남 논산시 연무읍 고내리")
    assert oo.split_place("경상북도 의성군 안계면 산 12") == ("경북", "의성", "경북 의성군 안계면")
    assert oo.split_place("강원특별자치도 철원군 동송읍")[0] == "강원"
    assert oo.split_place("전남광주통합특별시 나주시 세지면 성산리") == ("전남", "나주", "전남 나주시 세지면 성산리")
    assert oo.split_place("경기 김포시 대곶면 대능리 12")[:2] == ("경기", "김포")
    rec = oo.to_record(_row("2026-1", "고병원성 조류인플루엔자", "충청남도 논산시 연무읍 고내리 1", T))
    assert rec["disease"] == "hpai" and rec["poultry"] and rec["heads"] == 53000 and "홍길동" not in json.dumps(rec, default=str)
    assert "1" not in rec["place"].split()[-1]  # 번지 없음
    assert oo.to_record(_row("x", "구제역", "경기도 이천시 1", T, species="소"))["poultry"] is False
    with pytest.raises(RuntimeError):
        oo.parse(json.loads(_payload([], code="ERROR-300")))
    assert oo.parse(json.loads(_payload([], code="INFO-200")))[1] == []


def test_sync_with_fake_api(c, monkeypatch):
    monkeypatch.setenv("MAFRA_API_KEY", "testkey")
    calls = []

    def opener(url):
        calls.append(url)
        day = dt.datetime.strptime(url.split("OCCRRNC_DE=")[1], "%Y%m%d").date()
        rows = []
        if day == T - dt.timedelta(days=3):
            rows = [_row("2026-H1", "고병원성 조류인플루엔자", "충청남도 논산시 연무읍 고내리 1", day),
                    _row("2026-F1", "구제역", "경기도 이천시 부발읍 1", day, species="돼지")]
        if day == T - dt.timedelta(days=10):
            rows = [_row("2026-H0", "고병원성조류인플루엔자", "전라남도 나주시 세지면 1", day, species="오리(육용오리)")]
        return _payload(rows)

    with SessionLocal() as db:
        r = oo.sync(db, days=14, opener=opener)
        assert r["rows"] == 3 and r["added"] == 3 and len(calls) == 14 and "testkey" in calls[0]
        r = oo.sync(db, days=14, opener=opener)  # 다시 받아도 늘지 않는다
        assert r["added"] == 0 and db.query(OfficialOutbreak).count() == 3

    h = _h(c, "01070000001")
    d = c.get("/api/outbreaks/around?days=30", headers=h).json()
    assert d["official_configured"] is True
    off = d["official"]
    assert [o["place"] for o in off] == ["충남 논산시 연무읍 고내리", "전남 나주시 세지면"]  # 가금만, 가까운 것 먼저
    assert off[0]["near"] == "sigungu" and off[0]["farms"] == ["가나비밀농장"] and off[1]["near"] is None
    assert d["summary"]["official_sigungu"] == 1


def test_shared_between_consultancies(c):
    ha, hb, ho = _h(c, "01070000001"), _h(c, "01070000002"), _h(c, "01070000003")
    # 다라 관리자: 가나 발생(뉴캐슬병)이 지역·질병으로만 보인다
    d = c.get("/api/outbreaks/around?days=30", headers=hb).json()
    assert [(s["disease"], s["sido"], s["sigungu"], s["near"]) for s in d["shared"]] == [("nd", "충남", "논산", "sigungu")]
    assert set(d["shared"][0]["farms"]) == {"다라농장"}
    assert "가나비밀농장" not in json.dumps(d, ensure_ascii=False) and "가나컨설팅" not in json.dumps(d, ensure_ascii=False)

    e = c.get("/api/epidemic?days=30", headers=hb).json()
    assert e["total"] == 2 and e["own_total"] == 1
    body = json.dumps(e, ensure_ascii=False)
    assert "가나비밀농장" not in body
    other = [r for r in e["recent"] if r["other"]]
    assert len(other) == 1 and "farm" not in other[0] and other[0]["disease"] == "nd"
    assert any(p.get("other") and p["region"] == "충남" for p in e["map"])
    assert next(x for x in e["diseases"] if x["disease"] == "nd")["own"] == 0

    # 농장 계정도 지역 단위로 공유 발생을 본다 (이름 없음)
    o = c.get("/api/epidemic?days=30", headers=ho).json()
    assert o["total"] == 2 and "가나비밀농장" not in json.dumps(o, ensure_ascii=False)
    ar = c.get("/api/outbreaks/around?days=30", headers=ho).json()
    assert ar["shared"][0]["near"] == "sigungu" and "farms" not in ar["shared"][0]

    # 가나 쪽에서는 자기 발생은 공유 목록에 없고, 다라의 IB 가 보인다
    a = c.get("/api/outbreaks/around?days=30", headers=ha).json()
    assert [s["disease"] for s in a["shared"]] == ["ib"]


def test_no_key_means_off(c, monkeypatch):
    monkeypatch.delenv("MAFRA_API_KEY", raising=False)
    h = _h(c, "01070000001")
    assert c.get("/api/outbreaks/around", headers=h).json()["official_configured"] is False


def test_ungrouped_farm_is_its_own_group(c):
    hb, ha, ho = _h(c, "01070000002"), _h(c, "01070000001"), _h(c, "01070000003")
    gs = c.get("/api/groups", headers=hb).json()["groups"]
    assert [(g["name"], g["single"]) for g in gs] == [("다라농장", True), ("다라먼농장", True)]
    gid = gs[0]["id"]
    assert gid < 0
    d = c.get(f"/api/groups/{gid}/dashboard", headers=hb)
    assert d.status_code == 200 and d.json()["group"]["name"] == "다라농장"
    assert c.get(f"/api/groups/{gid}/dashboard", headers=ha).status_code == 403  # 다른 컨설팅사
    assert [g["name"] for g in c.get("/api/groups", headers=ho).json()["groups"]] == ["다라농장"]  # 농장주는 자기 농장만
    v = c.get(f"/api/viz/houses?scope=group:{gid}", headers=hb)
    assert v.status_code in (200, 404)  # 계사가 없으면 404
