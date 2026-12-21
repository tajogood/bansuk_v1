"""두 엑셀 양식(동별 기록부, 사양관리·생산 분리)과 그룹 화면. 실제 농장 파일 대신 같은 모양의 가상 통합문서로 시험한다."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import openpyxl  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.importers import feed_prod_book as uiseong, house_ledger as nonsan  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, EggShipment, Farm, UserFarm  # noqa: E402
from app.realfarms import purge_farm, setup_group  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

D0 = dt.date(2026, 3, 1)


def ledger(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "1동"
    ws["C2"] = "260101 하이라인브라운"
    ws["B3"], ws["E3"] = 1000, 40
    for k, v in {"M3": "합격란", "N3": "경란", "O3": "쌍란", "P3": "오란", "Q3": "파란", "R3": "방란", "S3": "총산란", "C4": "날짜"}.items():
        ws[k] = v
    hens = 1000.0
    for i in range(10):
        r = 6 + i
        d = D0 + dt.timedelta(days=i)
        ws[f"B{r}"], ws[f"C{r}"] = 60 + i, d
        ws[f"H{r}"] = 1
        hens -= 1
        ws[f"I{r}"] = hens + (0.5 if i == 3 else 0)  # 하루는 소수 수수
        ws[f"J{r}"], ws[f"K{r}"] = 0, 40
        ws[f"M{r}"], ws[f"N{r}"], ws[f"O{r}"], ws[f"P{r}"], ws[f"Q{r}"], ws[f"R{r}"] = 850, 10, 0, 20, 10, 300
        ws[f"S{r}"] = 890
        ws[f"V{r}"], ws[f"AC{r}"], ws[f"AD{r}"] = 62.5, 120, 210
        ws[f"AG{r}"] = "=AG5+1"  # 보간 체중은 버린다
        ws[f"AJ{r}"], ws[f"AK{r}"], ws[f"AM{r}"], ws[f"AN{r}"] = 15, 22, 60, 70
        ws[f"AP{r}"] = "IB음수백신" if i == 2 else None
    # 오늘 이후 줄: 수식만 있는 빈 날 (읽지 않아야 함)
    ws["C16"], ws["I16"], ws["S16"] = D0 + dt.timedelta(days=10), "=I15-H16", "=M16+N16"
    s = wb.create_sheet("종합")
    s["AG4"] = "출고"
    s["C5"], s["AG5"] = D0 + dt.timedelta(days=5), 3000
    wb.save(path)


def book(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "3동 사양관리260101"
    r = 3
    h = 3000
    for i in range(130):
        d = dt.date(2026, 1, 1) + dt.timedelta(days=i)
        ws[f"A{r}"] = d
        ws[f"F{r}"] = 1
        if i == 90:  # 이동: 수수를 손으로 다시 적음
            h = 1000
            ws[f"H{r}"] = h
            ws[f"V{r}"] = "1동 →3동으로 1000수 이동"
        else:
            h -= 1
            ws[f"H{r}"] = h
        ws[f"Q{r}"], ws[f"S{r}"], ws[f"U{r}"] = 100, 200, "04:00-20:00"
        r += 1
    p = wb.create_sheet("3동 생산")
    p["A3"], p["H3"] = "날짜", "산란수"
    for i in range(10):  # 연도를 한 해 앞서 적은 생산 시트
        d = dt.date(2025, 5, 1) + dt.timedelta(days=i)
        p[f"A{4 + i}"] = d
        p[f"C{4 + i}"], p[f"D{4 + i}"], p[f"E{4 + i}"], p[f"F{4 + i}"], p[f"G{4 + i}"] = 30, 0, 900, 30, 30
        p[f"H{4 + i}"] = 990
    wb.save(path)


def test_ledger_adapter(tmp_path):
    p = tmp_path / "l.xlsx"
    ledger(p)
    days, rep = nonsan.parse_workbook(str(p))
    assert len(days) == 10 and rep.shipments == [{"date": (D0 + dt.timedelta(days=5)).isoformat(), "eggs": 3000}]
    v = days[0].values
    assert v["egg_pass"] == 850 and v["egg_floor"] == 300 and v["male_count"] == 40 and "body_weight" not in v
    assert v["humidity"] == 65 and v["feed_kg"] == 120
    assert any("소수" in n for n in rep.notes)
    assert rep.flocks[0]["placed_on"] == "2026-01-01" and rep.flocks[0]["hens"] == 1000


def test_book_adapter(tmp_path):
    p = tmp_path / "b.xlsx"
    book(p)
    days, rep = uiseong.parse_workbook(str(p))
    lay = next(f for f in rep.flocks if f["kind"] == "laying")
    rear = next(f for f in rep.flocks if f["kind"] == "rearing")
    assert lay["from"] == (dt.date(2026, 1, 1) + dt.timedelta(days=90)).isoformat() and lay["start_count"] == 1000
    assert rear["house"] == "1동" and rear["last"] == (dt.date(2026, 1, 1) + dt.timedelta(days=89)).isoformat()
    assert any("1년을 더해" in n for n in rep.notes)
    egg_days = [d for d in days if d.house == "3동" and d.values.get("egg_fertile")]
    assert egg_days and egg_days[0].date == dt.date(2026, 5, 1) and egg_days[0].values["light_hours"] == 16


@pytest.fixture()
def client(tmp_path):
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    db.add(make_user("관리자", "01000000099", "admin"))
    db.commit()
    l, b = tmp_path / "l.xlsx", tmp_path / "b.xlsx"
    ledger(l)
    book(b)
    setup_group(db, "가나그룹", [("가농장", "충남", "house_ledger"), ("나농장", "경북", "feed_prod_book")], {"가": [str(l)], "나": [str(b)]})
    fa, fb = db.query(Farm).filter_by(name="가농장").one(), db.query(Farm).filter_by(name="나농장").one()
    owner = make_user("그룹주", "01000000000", "farm_owner")
    solo = make_user("가관리인", "01000000001", "farm_manager")
    db.add_all([owner, solo])
    db.flush()
    db.add_all([UserFarm(user_id=owner.id, farm_id=fa.id), UserFarm(user_id=owner.id, farm_id=fb.id), UserFarm(user_id=solo.id, farm_id=fa.id)])
    db.commit()
    ids = {"a": fa.id, "b": fb.id, "group": fa.group_id, "l": str(l), "b_path": str(b)}
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def _h(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_setup_import_and_group(client):
    ids = client.ids
    db = SessionLocal()
    assert db.query(DailyRecord).filter_by(farm_id=ids["a"]).count() == 10
    assert db.query(DailyRecord).filter(DailyRecord.farm_id == ids["a"], DailyRecord.flock_id.is_(None)).count() == 0
    assert db.query(EggShipment).filter_by(farm_id=ids["a"]).count() == 1
    db.close()
    o = _h(client, "01000000000")
    me = client.get("/api/me", headers=o).json()
    assert {f["group"]["name"] for f in me["farms"]} == {"가나그룹"}
    g = client.get(f"/api/groups/{ids['group']}/dashboard", headers=o).json()
    assert len(g["farms"]) == 2 and g["kpi"]["birds"] > 0
    # 한 농장만 맡은 관리인은 그 농장만 보인다
    m = client.get(f"/api/groups/{ids['group']}/dashboard", headers=_h(client, "01000000001")).json()
    assert [f["farm"] for f in m["farms"]] == ["가농장"]
    # 같은 파일을 다시 올리면 바뀐 날이 없고, 출고도 두 번 들어가지 않는다
    with open(ids["l"], "rb") as fh:
        r = client.post(f"/api/farms/{ids['a']}/imports", files={"file": ("l.xlsx", fh.read())}, headers=o)
    assert r.status_code == 200, r.text
    bt = r.json()
    assert bt["summary"]["totals"]["new"] == 0 and bt["summary"]["totals"]["unchanged"] == 10
    assert client.post(f"/api/imports/{bt['id']}/apply", headers=o).status_code == 200
    db = SessionLocal()
    assert db.query(EggShipment).filter_by(farm_id=ids["a"]).count() == 1
    purge_farm(db, ids["b"])
    db.commit()
    assert db.get(Farm, ids["b"]) is None
    db.close()


def test_ensure_account_creates_and_relinks():
    from app.realfarms import ensure_account
    from app.security import find_user_by_phone, verify_pin

    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    for n in ("가농장", "나농장"):
        if not db.query(Farm).filter_by(name=n).first():
            db.add(Farm(name=n))
    db.commit()
    ensure_account(db, "임시", "010-3333-4444", "farm_owner", ["가농장", "나농장"], pin="bansuk2026")
    u = find_user_by_phone(db, "01033334444")
    assert u.role == "farm_owner" and not u.must_change_pin and verify_pin("bansuk2026", u.pin_hash)
    assert {uf.farm_id for uf in db.query(UserFarm).filter_by(user_id=u.id)} == {f.id for f in db.query(Farm).filter(Farm.name.in_(["가농장", "나농장"]))}
    # 다시 부르면 같은 계정을 고친다 (연결 농장 줄이기)
    ensure_account(db, "임시", "010-3333-4444", "farm_owner", ["가농장"])
    assert db.query(UserFarm).filter_by(user_id=u.id).count() == 1
    with pytest.raises(ValueError):
        ensure_account(db, "x", "010-3333-5555", "admin", ["가농장"])
    db.close()


def wide_ledger(path):
    """대/특란·중란 칸이 있는 변형 양식 (동일피에스). C2 는 8자리 날짜."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "4동"
    ws["C2"] = "20260428 하이라인브라운"
    ws["B3"], ws["E3"] = 8500, 200
    heads = {"M3": "대/특란", "N3": "중란", "O3": "경란", "P3": "쌍란", "Q3": "오란", "R3": "파란", "S3": "방란",
             "T3": "총산란", "X3": "난중", "AE3": "사료\n합산", "C4": "날짜"}
    for k, v in heads.items():
        ws[k] = v
    for i in range(3):
        r = 6 + i
        ws[f"B{r}"], ws[f"C{r}"] = 200 + i, D0 + dt.timedelta(days=i)
        ws[f"H{r}"], ws[f"I{r}"], ws[f"J{r}"], ws[f"K{r}"] = 2, 6400 - i * 2, 0, 195
        ws[f"M{r}"], ws[f"N{r}"], ws[f"O{r}"], ws[f"P{r}"], ws[f"Q{r}"], ws[f"R{r}"], ws[f"S{r}"] = 4800, 50, 0, 60, 250, 110, 3300
        ws[f"T{r}"] = 5270
        ws[f"X{r}"], ws[f"AE{r}"], ws[f"AF{r}"] = 62.5, 824, 1700
        ws[f"AI{r}"] = f"=AI{r - 1}+1"  # 보간 체중은 버린다
        ws[f"AL{r}"], ws[f"AM{r}"], ws[f"AO{r}"], ws[f"AP{r}"] = 13.7, 15.2, 76, 91
        ws[f"AR{r}"] = "거담제" if i == 1 else None
    wb.save(path)


def test_wide_ledger_adapter(tmp_path):
    p = tmp_path / "w.xlsx"
    wide_ledger(p)
    days, rep = nonsan.parse_workbook(str(p))
    assert rep.houses == {"4동"} and not rep.skipped_sheets and len(days) == 3
    assert rep.flocks[0]["placed_on"] == "2026-04-28" and rep.flocks[0]["hens"] == 8500
    v = days[1].values
    assert (v["egg_pass"], v["egg_m"], v["egg_double"], v["egg_dirty"], v["egg_broken"], v["egg_floor"]) == (4800, 50, 60, 250, 110, 3300)
    assert v["egg_weight"] == 62.5 and v["feed_kg"] == 824 and v["water_l"] == 1700
    assert (v["temp_min"], v["temp_max"], v["humidity"]) == (13.7, 15.2, 83.5)
    assert "body_weight" not in v and v["memo"] == "거담제" and v["bird_count"] == 6398


def test_book_body_weight_variants():
    """현장 표기: '체증체크', 천 단위 쉼표, 뒤에 붙은 균일도 %."""
    def bw(t):
        m = uiseong.BW_RE.search(t)
        return m and (float(m.group(1).replace(",", "") + (m.group(2) or "")), m.group(3))
    assert bw("[건강] 체증체크 평균:2,009g 87%") == (2009.0, "87")
    assert bw("10/27 체증체크 평균:330.1g") == (330.1, None)
    assert bw("체중체크 평균:66.96g") == (66.96, None)
    assert bw("체중 미달 등등") is None and bw("체중체크 보류") is None
