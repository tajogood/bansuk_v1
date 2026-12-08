"""컨설팅사 격리: 한 컨설팅사의 농장·기록·백신 목록·프로그램·규칙·공급처·신호·사진은 다른 컨설팅사에 보이지 않는다.

에이컨설팅 자료의 이름에는 모두 '에이'를 넣고, 다른 컨설팅사 계정으로 모든 조회 경로를 돌려
응답에 '에이'가 한 번도 나오지 않는지 본다 (경로를 새로 만들면 자동으로 검사 대상이 된다).
"""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.consultancies import seed_consultancy  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AnalysisDashboard,
    CasePhoto,
    Consultancy,
    DailyRecord,
    Flock,
    FlockLocation,
    House,
    LabSubmission,
    NecropsyCase,
    UserFarm,
)
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

MARK = "에이"
PHONES = {
    "platform": "01000000100",
    "a_admin": "01000000101", "a_vet": "01000000102", "a_owner": "01000000103",
    "b_admin": "01000000111", "b_vet": "01000000112", "b_owner": "01000000113",
    "c_admin": "01000000121",
}


def _h(c, who):
    r = c.post("/api/auth/login", json={"login": em(PHONES[who]), "pin": "1234"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture(scope="module")
def world():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    cons = {k: Consultancy(name=n) for k, n in (("a", "에이컨설팅"), ("b", "비컨설팅"), ("c", "씨컨설팅"))}
    db.add_all(cons.values())
    db.flush()
    cid = {k: c.id for k, c in cons.items()}
    users = {}
    for who, phone in PHONES.items():
        role = {"platform": "platform_admin", "admin": "admin", "vet": "bansuk_vet", "owner": "farm_owner"}[who.split("_")[-1]]
        label = {"a": "에이", "b": "비", "c": "씨"}.get(who[0], "플랫폼")
        u = make_user(f"{label}{who}", phone, role)
        if role in ("admin", "bansuk_vet"):
            u.consultancy_id = cid[who[0]]
        users[who] = u
    db.add_all(users.values())
    db.commit()
    seed_consultancy(db, cid["a"], programs=True)  # 매뉴얼 프로그램은 에이에만
    seed_consultancy(db, cid["b"])
    seed_consultancy(db, cid["c"])
    db.close()

    with TestClient(app) as c:
        ids = {}
        for k, name in (("a", "에이농장"), ("b", "비농장")):
            h = _h(c, f"{k}_admin")
            r = c.post("/api/admin/farms", headers=h, json={"name": name, "group": f"{name}그룹", "region": "충북 음성",
                                                            "houses": [{"name": "1동"}]})
            assert r.status_code == 200, r.text
            ids[f"{k}_farm"] = r.json()["farm"]["id"]
            ids[f"{k}_group"] = c.get("/api/groups", headers=h).json()["groups"][0]["id"]

        db = SessionLocal()
        T = local_today()
        for k in ("a", "b"):
            fid = ids[f"{k}_farm"]
            db.add(UserFarm(user_id=db.query(type(users["a_owner"])).filter_by(name=users[f"{k}_owner"].name).one().id, farm_id=fid))
            h = db.query(House).filter_by(farm_id=fid).one()
            fl = Flock(farm_id=fid, name=f"{MARK if k == 'a' else '비'}계군", placed_on=T - dt.timedelta(days=200), placed_count=10000, status="laying")
            db.add(fl)
            db.flush()
            db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000))
            for d in range(20, 0, -1):
                db.add(DailyRecord(farm_id=fid, house_id=h.id, flock_id=fl.id, date=T - dt.timedelta(days=d), bird_count=10000,
                                   mortality=3, egg_xl=8500, feed_kg=1150))
            case = NecropsyCase(farm_id=fid, house_id=h.id, flock_id=fl.id, status="done", dead_count=5, suspected=["ib"],
                                final_diseases=["ib"], performed_at=dt.datetime.combine(T - dt.timedelta(days=3), dt.time(10)))
            db.add(case)
            db.flush()
            lab = LabSubmission(farm_id=fid, flock_id=fl.id, kind="pcr", status="issued", sampled_on=T - dt.timedelta(days=2),
                                disease="ib", title=f"{MARK if k == 'a' else '비'}검사", report_no=f"R-{k}")
            db.add(lab)
            db.add(CasePhoto(source="archive", stage="archive", consultancy_id=cid[k], key=f"x/{k}.jpg", thumb_key=f"x/{k}_t.jpg",
                             caption=f"{MARK if k == 'a' else '비'}사진"))
            db.flush()
            ids[f"{k}_flock"], ids[f"{k}_case"], ids[f"{k}_lab"] = fl.id, case.id, lab.id
        db.commit()
        ids["a_photo"] = db.query(CasePhoto).filter_by(caption="에이사진").one().id
        db.close()

        # 에이 수의사가 만드는 노하우 자료
        va = _h(c, "a_vet")
        v = c.post("/api/vaccines", headers=va, json={"name": "에이백신", "components": [{"disease": "nd", "strain": "La Sota"}],
                                                      "usage_note": "에이용법"}).json()
        ids["a_vaccine"] = v["id"]
        p = c.post("/api/programs", headers=va, json={"name": "에이프로그램", "farm_id": ids["a_farm"],
                                                      "items": [{"age_days": 7, "vaccine_id": v["id"]}]}).json()
        ids["a_program"] = p["id"]
        ids["a_rev"] = c.get(f"/api/programs/{p['id']}/history", headers=va).json()["revisions"][0]["id"]
        sup = c.post("/api/vaccine-suppliers", headers=va, json={"name": "에이공급"}).json()
        ids["a_supplier"] = sup["id"]
        assert c.put(f"/api/vaccines/{v['id']}/offers", headers=va, json=[{"supplier_id": sup["id"], "price": 1234}]).status_code == 200
        r = c.post("/api/vaccine-signals", headers=va, json={"scope": "farm", "farm_id": ids["a_farm"], "disease": "ilt",
                                                             "from_date": (T - dt.timedelta(days=5)).isoformat(), "note": "에이신호"})
        assert r.status_code == 200, r.text
        rules = c.get("/api/engine/rules", headers=va).json()
        rid = rules["checks"][0]["id"]
        assert c.put(f"/api/engine/rules/{rid}", headers=va, json={"title": "에이규칙"}).status_code == 200
        ids["a_rule"] = rid
        assert c.post(f"/api/flocks/{ids['a_flock']}/program", headers=va,
                      json={"program_id": p["id"], "from_date": (T - dt.timedelta(days=200)).isoformat()}).status_code == 200
        db = SessionLocal()
        db.add(AnalysisDashboard(owner_id=users["a_vet"].id, name="에이대시보드", shared=True, widgets=[]))
        db.commit()
        db.close()
        yield c, ids


def _fill(path: str, ids: dict) -> str | None:
    m = {"farm_id": ids["a_farm"], "flock_id": ids["a_flock"], "case_id": ids["a_case"], "program_id": ids["a_program"],
         "vaccine_id": ids["a_vaccine"], "rule_id": ids["a_rule"], "group_id": ids["a_group"], "sid": ids["a_lab"],
         "rev_id": ids["a_rev"], "pid": ids["a_photo"], "report_no": "R-a", "batch_id": 1, "board": "farm_ops"}
    if "{photo_id}" in path or "{img_id}" in path:
        return None  # 서명 링크로만 여는 파일
    for k, v in m.items():
        path = path.replace("{" + k + "}", str(v))
    return path


def _params(path: str, ids: dict, T: dt.date) -> dict:
    p = {"farm_id": ids["a_farm"], "start": (T - dt.timedelta(days=30)).isoformat(), "end": T.isoformat(), "keys": "lay_rate"}
    if path.startswith("/api/dashboards/"):
        p["scope"] = f"farm:{ids['a_farm']}"
    if path == "/api/vaccine-advice":
        p = {"flock_id": ids["a_flock"]}
    if path == "/api/programs/compare":
        p = {"a": ids["a_program"], "b": ids["a_program"]}
    return p


def test_markers_exist_for_owner_consultancy(world):
    """검사가 헛돌지 않게: 에이 계정에는 에이 자료가 보인다."""
    c, ids = world
    va = _h(c, "a_vet")
    assert "에이프로그램" in c.get("/api/programs", headers=va).text
    assert "에이백신" in c.get("/api/vaccines", headers=va).text
    assert "에이공급" in c.get("/api/vaccine-suppliers", headers=va).text
    assert "에이신호" in c.get("/api/vaccine-signals", headers=va).text
    assert "에이규칙" in c.get("/api/engine/rules", headers=va).text
    assert [x["id"] for x in c.get("/api/labeling/photos", headers=va).json()["items"]] == [ids["a_photo"]]
    assert "에이대시보드" in c.get("/api/analysis/dashboards", headers=va).text
    assert "에이농장" in c.get("/api/admin/farms", headers=_h(c, "a_admin")).text
    assert "천등산" in c.get("/api/programs", headers=va).text  # 매뉴얼 프로그램은 기본 컨설팅사에


@pytest.mark.parametrize("who", ["b_admin", "b_vet", "b_owner", "c_admin", "platform"])
def test_no_get_route_leaks_other_consultancy(world, who):
    c, ids = world
    h = _h(c, who)
    T = local_today()
    leaks, ok = [], 0
    for path, ops in app.openapi()["paths"].items():
        if "get" not in ops or (who == "platform" and path.startswith("/api/platform/")):
            continue  # 플랫폼 관리자는 컨설팅사 이름·관리자 목록을 보는 것이 일
        url = _fill(path, ids)
        if url is None:
            continue
        r = c.get(url, headers=h, params=_params(path, ids, T))
        ok += r.status_code < 400
        if r.status_code < 400 and MARK.encode() in r.content:
            leaks.append(f"{path} [{r.status_code}]")
    if who == "b_vet":
        assert ok > 18  # 대부분의 목록 화면이 실제로 응답했는지 (검사가 헛돌지 않게)
    assert not leaks, f"{who}에게 보인 다른 컨설팅사 자료: {leaks}"


def test_other_consultancy_cannot_change_or_use(world):
    c, ids = world
    vb, ab = _h(c, "b_vet"), _h(c, "b_admin")
    T = local_today()
    assert c.put(f"/api/programs/{ids['a_program']}", headers=vb, json={"name": "x", "items": []}).status_code == 404
    assert c.post(f"/api/programs/{ids['a_program']}/fork", headers=vb, json={"name": "복제"}).status_code == 404
    assert c.put(f"/api/vaccines/{ids['a_vaccine']}", headers=vb,
                 json={"name": "x", "components": [{"disease": "nd"}]}).status_code == 404
    assert c.put(f"/api/vaccine-suppliers/{ids['a_supplier']}", headers=vb, json={"name": "x"}).status_code == 404
    assert c.put(f"/api/engine/rules/{ids['a_rule']}", headers=vb, json={"title": "x"}).status_code == 404
    # 남의 백신·프로그램을 내 일정에 넣을 수 없다
    assert c.post("/api/programs", headers=vb, json={"name": "비프로그램", "items": [{"age_days": 7, "vaccine_id": ids["a_vaccine"]}]}).status_code == 400
    # 남의 농장
    assert c.post(f"/api/flocks/{ids['a_flock']}/program", headers=vb,
                  json={"program_id": None, "from_date": T.isoformat()}).status_code == 403
    assert c.post("/api/vaccine-signals", headers=vb, json={"scope": "farm", "farm_id": ids["a_farm"], "disease": "ilt",
                                                            "from_date": T.isoformat()}).status_code == 400
    assert c.put(f"/api/admin/farms/{ids['a_farm']}", headers=ab, json={"name": "x"}).status_code == 404
    assert c.post("/api/admin/users", headers=ab, json={"name": "x", "email": em("01077778888"), "role": "farm_owner",
                                                         "farm_ids": [ids["a_farm"]]}).status_code == 400
    # 사진 태깅: 자기 컨설팅사 사진만
    photos = c.get("/api/labeling/photos", headers=vb).json()["items"]
    assert len(photos) == 1 and photos[0]["id"] != ids["a_photo"]
    assert c.get("/api/labeling/summary", headers=vb).json()["total"] == 1
    users = c.get("/api/admin/users", headers=ab).json()["users"]
    assert not [u for u in users if MARK in u["name"]]
    a_owner = c.get("/api/admin/users", headers=_h(c, "a_admin")).json()["users"]
    target = next(u for u in a_owner if u["role"] == "farm_owner")
    assert c.post(f"/api/admin/users/{target['id']}/reset-pin", headers=ab).status_code == 404
    # 같은 이름의 농장·그룹·프로그램을 다른 컨설팅사가 따로 만들 수 있다
    r = c.post("/api/admin/farms", headers=ab, json={"name": "에이농장", "houses": [{"name": "1동"}]})
    assert r.status_code == 200, r.text
    assert c.post("/api/programs", headers=vb, json={"name": "에이프로그램", "items": []}).status_code == 200


def test_platform_admin_manages_consultancies_only(world):
    c, _ = world
    h = _h(c, "platform")
    r = c.get("/api/platform/consultancies", headers=h)
    assert r.status_code == 200 and len(r.json()["consultancies"]) == 3
    assert c.get("/api/programs", headers=h).status_code == 403
    r = c.post("/api/platform/consultancies", headers=h, json={"name": "디컨설팅"})
    assert r.status_code == 200, r.text
    new = r.json()
    r = c.post(f"/api/platform/consultancies/{new['id']}/admins", headers=h, json={"name": "디관리자", "email": em("01055556666")})
    assert r.status_code == 200 and len(r.json()["temp_pin"]) == 6
    # 새 컨설팅사 관리자는 기본 백신 목록과 규칙은 있고, 프로그램·농장은 비어 있다
    pin = r.json()["temp_pin"]
    tok = c.post("/api/auth/login", json={"login": em("01055556666"), "pin": pin}).json()["token"]
    hd = {"Authorization": f"Bearer {tok}"}
    assert c.post("/api/auth/change-pin", headers=hd, json={"current": pin, "new": "Dd123456!x"}).status_code == 200
    assert c.get("/api/programs", headers=hd).json()["programs"] == []
    assert len(c.get("/api/vaccines", headers=hd).json()["vaccines"]) > 5
    assert c.get("/api/me", headers=hd).json()["consultancy"]["name"] == "디컨설팅"
    assert c.get("/api/admin/farms", headers=hd).json()["farms"] == []
    # 컨설팅사 관리자는 플랫폼 화면을 못 쓴다
    assert c.get("/api/platform/consultancies", headers=_h(c, "a_admin")).status_code == 403


def test_platform_console(world):
    """플랫폼 콘솔: 이용 현황 숫자·전체 계정·시스템·변경 기록. 농장 생산 내용은 내주지 않는다."""
    c, _ = world
    h = _h(c, "platform")
    for path in ("/api/platform/overview", "/api/platform/users", "/api/platform/system", "/api/platform/audit"):
        assert c.get(path, headers=_h(c, "a_admin")).status_code == 403
        assert c.get(path, headers=_h(c, "a_owner")).status_code == 403
    o = c.get("/api/platform/overview", headers=h).json()
    a = next(r for r in o["consultancies"] if r["name"] == "에이컨설팅")
    assert a["farms"] == 1 and a["records_7d"] > 0 and a["farm_users"] == 1
    assert o["totals"]["records"] >= 40
    body = str(o)
    assert "에이계군" not in body and "egg_xl" not in body  # 계군·생산 기록 내용은 없다

    us = c.get("/api/platform/users", headers=h).json()["users"]
    owner = next(u for u in us if u["name"] == "에이a_owner")
    assert owner["consultancy"] == "에이컨설팅" and owner["farms"] == ["에이농장"] and owner["login"] == em(PHONES["a_owner"])
    assert len(c.get("/api/platform/users?role=staff", headers=h).json()["users"]) >= 5
    assert [u["name"] for u in c.get("/api/platform/users?q=에이a_vet", headers=h).json()["users"]] == ["에이a_vet"]

    # 잠금 풀기·비밀번호 초기화·끄기/켜기 (기록이 남는다)
    me = next(u for u in us if u["role"] == "platform_admin")
    assert c.post(f"/api/platform/users/{me['id']}/active", headers=h, json={"active": False}).status_code == 400
    assert c.post(f"/api/platform/users/{me['id']}/reset-pin", headers=h).status_code == 400
    vet = next(u for u in us if u["name"] == "비b_vet")
    assert c.post(f"/api/platform/users/{vet['id']}/unlock", headers=h).status_code == 200
    r = c.post(f"/api/platform/users/{vet['id']}/reset-pin", headers=h)
    assert r.status_code == 200 and len(r.json()["temp_pin"]) == 6
    assert c.post("/api/auth/login", json={"login": em(PHONES["b_vet"]), "pin": "1234"}).status_code == 401
    assert c.post(f"/api/platform/users/{vet['id']}/active", headers=h, json={"active": False}).status_code == 200
    assert c.post("/api/auth/login", json={"login": em(PHONES["b_vet"]), "pin": r.json()["temp_pin"]}).status_code in (401, 403)
    assert c.post(f"/api/platform/users/{vet['id']}/active", headers=h, json={"active": True}).status_code == 200
    log = c.get("/api/platform/audit", headers=h).json()
    acts = [x["action"] for x in log["rows"][:3]]
    assert acts == ["user_updated", "user_updated", "pin_reset"]
    assert log["rows"][2]["target_user"] == "비b_vet"
    s = c.get("/api/platform/system", headers=h).json()
    assert s["runtime"]["db"] == "sqlite" and s["tables"]["농장"] >= 2 and "uptime_s" in s["runtime"]
