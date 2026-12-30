"""계군 고유번호, 접수번호 자동 매기기, 계군 누적 추이."""
import datetime as dt

import pytest

from app.db import SessionLocal
from app.lab_kind import guess
from app.models import Consultancy, Farm, Flock, FlockLocation, House, LabLetterhead, LabSubmission, User
from app.services import flockcode as fc
from app.services.sero_spread import spread
from tests.test_lab_desk import H, T, client  # noqa: F401  (fixture)


@pytest.mark.parametrize("name,want", [("가나양계 다라농장", "다라"), ("가나농장", "가나"), ("가나축산 1농장", "가나1"), ("골드팜", "골드"),
                                       ("하늘알로들길(청양)농장", "하늘알로들길"), ("조은;마루농장", "마루"), ("해뜰 양계장", "해뜰"), ("농장", "농장"),
                                       ("하늘 홍길동 농가", "홍길동"), ("농업회사법인㈜하늘", "하늘")])
def test_short_farm(name, want):
    assert fc.short_farm(name) == want


@pytest.mark.parametrize("name,kind,want", [("1동", "laying", "1L"), ("육성 2동", "rearing", "2B"), ("육성사", None, "B"), ("나동", None, "나L"), ("사동", None, "사L"),
                                            ("중추3동", None, "3B"), ("A동", None, "AL"), ("1동(260512)", None, "1L"), ("3동-1호차(가나부화장)", None, "3L")])
def test_house_part(name, kind, want):
    assert fc.house_part(name, kind) == want


def test_split_houses():
    assert fc.split_houses("1,4동") == ["1동", "4동"]
    assert fc.split_houses("1~3동") == ["1동", "2동", "3동"]
    assert fc.split_houses("육성1동") == ["육성1동"]


def test_kind_guess():
    assert guess("세균성 질병 분리동정 검사결과서", "Salmonella 모니터링", None, "XX25-Bact-0190") == "culture"
    assert guess("미생물검사결과서", None, "건조필름배지법", None) == "culture"
    assert guess("혈청검사결과서", None, "단계별 희석 응집반응", None) == "serology"
    assert guess("LPAI RT PCR", None, None, None) == "pcr"
    assert guess("수분 측정", None, None, None) is None


def test_codes_follow_move_and_rename(client):  # noqa: F811
    db = SessionLocal()
    f = Farm(name="새봄양계 들녘농장", consultancy_id=db.get(Farm, client.ids["farm"]).consultancy_id)
    db.add(f)
    db.flush()
    r, l1 = House(farm_id=f.id, name="육성 1동", kind="rearing"), House(farm_id=f.id, name="3동", kind="laying")
    db.add_all([r, l1])
    db.flush()
    fl = Flock(farm_id=f.id, placed_on=dt.date(2026, 6, 8), placed_count=1000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=r.id, from_date=dt.date(2026, 6, 8), to_date=dt.date(2026, 9, 30)))
    db.commit()
    assert fc.codes_of(db, fl.id) == ["들녘-260608-1B"]
    db.add(FlockLocation(flock_id=fl.id, house_id=l1.id, from_date=dt.date(2026, 10, 1)))
    s = LabSubmission(farm_id=f.id, consultancy_id=f.consultancy_id, kind="serology", flock_id=fl.id, sampled_on=dt.date(2026, 7, 1))
    # 등록된 계군이 없는 농장처럼: 입추일과 계사 이름만 (계사 둘)
    s2 = LabSubmission(farm_id=f.id, consultancy_id=f.consultancy_id, kind="pcr", house_label="5,6동", placed_on=dt.date(2026, 5, 1), sampled_on=dt.date(2026, 7, 1))
    s3 = LabSubmission(farm_id=f.id, consultancy_id=f.consultancy_id, kind="pcr", house_label="7동", sampled_on=dt.date(2026, 7, 10), age_days=10)
    db.add_all([s, s2, s3])
    db.commit()
    assert fc.codes_of(db, fl.id) == ["들녘-260608-1B", "들녘-260608-3L"]
    assert s.flock_code == "들녘-260608-1B"  # 검사한 때의 번호
    assert s2.flock_code == "들녘-260501-5L, 들녘-260501-6L"
    assert s3.flock_code == "들녘-260701-7L"
    # 약칭·입추일을 고치면 모두 따라간다
    f.code = "DN"
    fl.placed_on = dt.date(2026, 6, 9)
    db.commit()
    assert fc.codes_of(db, fl.id) == ["DN-260609-1B", "DN-260609-3L"] and s.flock_code == "DN-260609-1B"
    db.close()


def test_numbers_shared_per_order_and_group(client):  # noqa: F811
    c, ids = client, client.ids
    db = SessionLocal()
    con = Consultancy(name="가나연구소")
    db.add(con)
    db.flush()
    db.get(Farm, ids["farm"]).consultancy_id = con.id
    db.query(User).update({User.consultancy_id: con.id})
    db.commit()
    db.close()
    boss = H(c, "01011111111")
    y = f"{T:%y}"
    r = c.put("/api/lab/numbering", headers=boss, json={"prefix": "ZZ"})
    assert r.status_code == 200 and r.json()["next"]["pcr"] == f"ZZ{y}-PCR-0001"
    db = SessionLocal()
    cid = db.get(Farm, ids["farm"]).consultancy_id
    db.add(LabSubmission(consultancy_id=cid, farm_id=ids["farm"], kind="pcr", report_no=f"ZZ{y}-PCR-0049", status="issued"))
    db.commit()
    base = {"farm_id": ids["farm"], "house_id": ids["house"], "sampled_on": T.isoformat()}
    o = c.post("/api/lab/orders", headers=boss, json={**base, "tests": [
        {"kind": "pcr", "target": "APV"}, {"kind": "pcr", "target": "IBV real time"}, {"kind": "serology", "target": "MS ELISA"},
        {"kind": "serology", "target": "HI"}, {"kind": "culture", "target": "SE"}]}).json()
    assert [t["report_no"] for t in o["tests"]] == [f"ZZ{y}-PCR-0050"] * 2 + [f"ZZ{y}-SERO-0001"] * 2 + [f"ZZ{y}-Bact-0001"]
    assert o["flock_code"]
    # 다음 접수는 다음 번호, 접수 없이 바로 넣어도 이어진다
    o2 = c.post("/api/lab/orders", headers=boss, json={**base, "tests": [{"kind": "pcr", "target": "APV"}]}).json()
    assert o2["tests"][0]["report_no"] == f"ZZ{y}-PCR-0051"
    d = c.post("/api/lab", headers=boss, json={**base, "kind": "culture", "form": "culture", "target": "SE", "requested_on": T.isoformat(),
                                               "samples": [{"sample": "1", "result": "negative"}]}).json()
    assert d["report_no"] == f"ZZ{y}-Bact-0002" and d["form"] == "culture" and d["flock_code"] == o["flock_code"]


def test_order_needs_flock(client):  # noqa: F811
    c = client
    boss = H(c, "01011111111")
    f = c.post("/api/lab/farms", headers=boss, json={"name": "검사만농장", "houses": ["1동"]}).json()
    base = {"farm_id": f["id"], "house_id": f["houses"][0]["id"], "sampled_on": T.isoformat(), "tests": [{"kind": "pcr", "target": "APV"}]}
    assert c.post("/api/lab/orders", headers=boss, json=base).status_code == 400
    ok = c.post("/api/lab/orders", headers=boss, json={**base, "age_days": 100}).json()
    assert ok["flock_code"] == f"검사만-{T - dt.timedelta(days=99):%y%m%d}-1L"
    env = c.post("/api/lab/orders", headers=boss, json={**base, "house_id": None, "no_flock": True})
    assert env.status_code == 200 and env.json()["flock_code"] is None


def test_history_links_same_flock(client):  # noqa: F811
    c, ids = client, client.ids
    boss, res = H(c, "01011111111"), H(c, "01044444444")
    vals = [(3, 3), (7, 3), (8, 7)]
    code = None
    for i, (a, b) in enumerate(vals):
        day = T - dt.timedelta(days=80 - 30 * i)
        body = {"farm_id": ids["farm"], "house_id": ids["house"], "kind": "serology", "form": "sero_table", "sampled_on": day.isoformat(),
                "sero": [{"antigen": "ib_elisa", "layer": "1층", "position": "front", "counts": [0] * a + [10]},
                         {"antigen": "ib_elisa", "layer": "3층", "position": "back", "counts": [0] * b + [10]}]}
        d = c.post("/api/lab", headers=boss, json=body).json()
        code = d["flock_code"]
        c.post(f"/api/lab/{d['id']}/issue", headers=res)
    h = c.get("/api/lab/history", headers=boss, params={"farm_id": ids["farm"], "code": code}).json()
    assert h["n"] == 3
    a = h["spread"][0]
    assert [x["diag"]["gap"] for x in a["dates"]] == [0, -4, -1]
    assert a["reach"]["days"] == 30 and a["reach"]["diag"] is True
    assert c.get("/api/lab/history", headers=boss, params={"farm_id": ids["farm"], "code": "S-" + code.split("-", 1)[1]}).json()["n"] == 3
    assert len(c.get("/api/lab", headers=boss, params={"q": code, "field": "no"}).json()["items"]) == 3
    # 성적서에 싣는 누적: 그 채취일까지, 발행한 것만
    q = lambda sid, h=boss: c.get("/api/lab/history", headers=h, params={"farm_id": ids["farm"], "code": code, "report_id": sid})  # noqa: E731
    allp = [p["submission_id"] for p in c.get("/api/lab/history", headers=boss, params={"farm_id": ids["farm"], "code": code}).json()["series"][0]["points"]]
    s1, s2, s3 = sorted(set(allp))
    assert q(s2).json()["n"] == 2 and q(s3).json()["n"] == 3
    c.post(f"/api/lab/{s1}/unissue", headers=boss)
    r3 = q(s3).json()
    assert r3["n"] == 2 and r3["held"] == 1
    assert q(s1, H(c, "01000000000")).status_code == 404  # 발행 전 성적서는 농장이 못 본다
    c.post(f"/api/lab/{s1}/issue", headers=boss)
    fl = c.get("/api/lab/flocks", headers=boss, params={"farm_id": ids["farm"]}).json()["items"]
    assert fl[0]["code"] == code and fl[0]["sero"] == 3


def test_trucks_are_not_floors():
    p = {"sampled_on": "2026-01-01", "age_days": 1, "position": None, "counts": [0, 5]}
    out = spread([{"antigen": "ms_elisa", "points": [{**p, "layer": "1호차"}, {**p, "layer": "2호차"}]}])
    assert out[0]["dates"][0]["cells"] == []




def test_fill_serology_numbers(client):  # noqa: F811
    from app.services import labno

    db = SessionLocal()
    con = Consultancy(name="가나연구소")
    db.add(con)
    db.flush()
    f = Farm(name="들녘농장", consultancy_id=con.id)
    f2 = Farm(name="마루농장", consultancy_id=con.id)
    db.add_all([f, f2, LabLetterhead(consultancy_id=con.id, numbering={"prefix": "ZZ"})])
    db.flush()

    def add(day, no=None, farm=f, kind="serology", source="import", **kw):
        s = LabSubmission(consultancy_id=con.id, farm_id=farm.id, kind=kind, status="issued", source=source, sampled_on=day, report_no=no, **kw)
        db.add(s)
        db.flush()
        return s

    b = add(dt.date(2025, 5, 2))
    a = add(dt.date(2025, 3, 1), no="5.0")
    a2 = add(dt.date(2025, 3, 1))
    c = add(dt.date(2025, 3, 1), farm=f2)
    d = add(dt.date(2026, 1, 5), no="접수구분")
    keep = add(dt.date(2025, 1, 1), no="ZZ24-MS-E0034")
    bad = add(dt.date(2022, 3, 29), placed_on=dt.date(2026, 6, 8))
    pcr = add(dt.date(2025, 1, 1), kind="pcr")
    db.commit()
    r = labno.fill_serology(db)
    assert r == {"filled": 5, "numbers": 4, "skipped": 1}
    assert (a.report_no, a2.report_no, c.report_no, b.report_no, d.report_no) == (
        "ZZ25-SERO-0001", "ZZ25-SERO-0001", "ZZ25-SERO-0002", "ZZ25-SERO-0003", "ZZ26-SERO-0001")
    assert a.report_no_src == "5.0" and a.report_no_auto and not keep.report_no_auto
    assert keep.report_no == "ZZ24-MS-E0034" and bad.report_no is None and pcr.report_no is None
    assert labno.fill_serology(db)["filled"] == 0
    assert "ZZ: 전체 7장, 자동 5장(번호 4개), 원래 번호 1장, 비어 있음 1장" in labno.serology_state(db)
    assert labno.next_no(db, con.id, "serology", dt.date(2025, 12, 1)) == "ZZ25-SERO-0004"
    db.close()


def test_cumulative_tag_and_filter(client):  # noqa: F811
    c, ids = client, client.ids
    boss = H(c, "01011111111")
    got = []
    for i in range(3):
        day = T - dt.timedelta(days=60 - 30 * i)
        d = c.post("/api/lab", headers=boss, json={
            "farm_id": ids["farm"], "house_id": ids["house"], "kind": "serology", "form": "sero_table", "sampled_on": day.isoformat(),
            "sero": [{"antigen": "ib_elisa", "counts": [0, 5]}] + ([{"antigen": "nd_hi", "counts": [0, 5]}] if i else [])}).json()
        c.post(f"/api/lab/{d['id']}/issue", headers=boss)
        got.append(d["id"])
    p = c.post("/api/lab", headers=boss, json={"farm_id": ids["farm"], "house_id": ids["house"], "kind": "pcr", "form": "gel", "target": "APV",
                                               "sampled_on": T.isoformat(), "samples": [{"sample": "1", "result": "negative"}]}).json()
    items = {x["id"]: x["cum"] for x in c.get("/api/lab", headers=boss).json()["items"]}
    assert [items[i] for i in got] == [1, 2, 3] and items[p["id"]] == 1
    ls = lambda **kw: [x["id"] for x in c.get("/api/lab", headers=boss, params=kw).json()["items"]]  # noqa: E731
    assert ls(cum=2) == [got[2], got[1]] and ls(cum=3) == [got[2]] and ls(cum=2, latest=True) == [got[2]]
    n = c.get("/api/lab/history", headers=boss, params={"farm_id": ids["farm"], "code": c.get("/api/lab", headers=boss).json()["items"][0]["flock_code"],
                                                       "report_id": got[2]}).json()
    assert max(len(a["dates"]) for a in n["spread"]) == items[got[2]]  # 성적서에 실리는 누적과 같은 횟수


def test_entered_reports_count_before_issue(client):  # noqa: F811
    """발행 전이라도 입력을 마친 검사는 누적에 들어가고, 발행본의 누적은 발행할 때 고정된다."""
    from app.models import LabSubmission as L

    c, ids = client, client.ids
    boss, farm = H(c, "01011111111"), H(c, "01000000000")

    def add(ago, status):
        d = c.post("/api/lab", headers=boss, json={
            "farm_id": ids["farm"], "house_id": ids["house"], "kind": "serology", "form": "sero_table",
            "sampled_on": (T - dt.timedelta(days=ago)).isoformat(), "sero": [{"antigen": "ib_elisa", "counts": [0, 5]}]}).json()
        db = SessionLocal()
        db.get(L, d["id"]).status = status
        db.commit()
        db.close()
        return d["id"], d["flock_code"]

    a, code = add(60, "ready")
    b, _ = add(30, "ready")
    typing, _ = add(20, "draft")
    last, _ = add(0, "draft")
    cum = lambda h=boss: {x["id"]: x["cum"] for x in c.get("/api/lab", headers=h).json()["items"]}  # noqa: E731
    his = lambda h=boss: c.get("/api/lab/history", headers=h, params={"farm_id": ids["farm"], "code": code, "report_id": last}).json()  # noqa: E731
    assert (cum()[a], cum()[b], cum()[last]) == (1, 2, 3)
    h = his()
    assert len(h["spread"][0]["dates"]) == 3 and h["waiting"] == 2 and h["held"] == 1
    c.post(f"/api/lab/{last}/issue", headers=boss)
    late, _ = add(40, "ready")  # 발행한 뒤 입력을 마친 이전 검사
    for who in (boss, farm):
        assert len(his(who)["spread"][0]["dates"]) == 3 and cum(who)[last] == 3
    assert a not in cum(farm) and c.get(f"/api/lab/{a}", headers=farm).status_code == 404  # 이전 성적서 자체는 발행 전까지 안 보인다


def test_sero_patterns_group_same_farm(client):  # noqa: F811
    """성적서 표기가 달라도 같은 농장이면 한 열쇠로 묶인다."""
    c, ids = client, client.ids
    boss = H(c, "01011111111")
    for i, label in enumerate(("들녘 농장", "들녘농장(주)")):
        r = c.post("/api/lab", headers=boss, json={
            "farm_id": ids["farm"], "house_id": ids["house"], "farm_label": label, "kind": "serology", "form": "sero_table",
            "sampled_on": (T - dt.timedelta(days=30 * i)).isoformat(), "sero": [{"antigen": "ib_elisa", "counts": [0, 5]}]})
        assert r.status_code == 200, r.text
    xs = c.get("/api/lab/sero/patterns", headers=boss).json()["tests"]
    assert len(xs) == 2 and {x["who"] for x in xs} == {f"f{ids['farm']}"} and len({x["who_name"] for x in xs}) == 1
    assert len({x["farm"] for x in xs}) == 2 and all(x["flock"] for x in xs)
