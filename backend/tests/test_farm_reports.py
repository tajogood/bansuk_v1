"""진료 자료 · 생산 전망 · 점검 서류."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (BiosecurityLog, DailyRecord, EggShipment, Farm, Flock, FlockLocation, House, LabSample, LabSubmission,  # noqa: E402
                        MedicationLog, NecropsyCase, ReferencePoint, ReferenceSet, UserFarm, UserHouse, Vaccination, Vaccine)
from app.services import outlook, stats  # noqa: E402
from app.services.references import Curve  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()


def _lay(age: int) -> float:
    return 95 - max(0, age / 7 - 30) * 0.3


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm, other = Farm(name="가나농장"), Farm(name="다라농장")
    db.add_all([farm, other])
    db.flush()
    h1, h2 = House(farm_id=farm.id, name="1동", kind="laying"), House(farm_id=farm.id, name="2동", kind="laying")
    db.add_all([h1, h2])
    ref = ReferenceSet(kind="official", name="품종 기준", breed="갈색종", breed_aliases=[], active=True)
    db.add(ref)
    db.flush()
    for w in range(18, 61):  # 60주에서 끝나는 기준표
        db.add(ReferencePoint(set_id=ref.id, metric="lay", week=w, value=round(_lay(w * 7), 2)))
    ids = {"farm": farm.id, "h1": h1.id, "h2": h2.id}
    for h, weeks in ((h1, 40), (h2, 58)):
        fl = Flock(farm_id=farm.id, placed_on=T - dt.timedelta(days=weeks * 7), placed_count=10000, breed="갈색종")
        db.add(fl)
        db.flush()
        ids[f"f{h.id}"] = fl.id
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000, code=f"가나-{fl.placed_on:%y%m%d}-{h.name[0]}L"))
        for i in range(200, 0, -1):
            d = T - dt.timedelta(days=i)
            eggs = round(10000 * _lay(weeks * 7 - i) / 100)
            db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=fl.id, date=d, bird_count=10000, mortality=2 if i > 3 else 40, cull=1 if i == 5 else None,
                               egg_xl=round(eggs * 0.7), egg_l=eggs - round(eggs * 0.7), feed_kg=1150, water_l=2100, memo="뒤쪽 조류독감 걱정" if i == 2 and h is h1 else None))
    vac = Vaccine(name="ND 생독", kind="live", route="spray")
    db.add(vac)
    db.flush()
    f1 = ids[f"f{h1.id}"]
    db.add_all([
        Vaccination(flock_id=f1, date=T - dt.timedelta(days=20), vaccine_id=vac.id, route="spray", birds=10000),
        MedicationLog(farm_id=farm.id, medicine_name="아목시실린", house_ids=[h1.id], start_date=T - dt.timedelta(days=5), end_date=T - dt.timedelta(days=2), route="water",
                      withdrawal_days=7, reason="호흡기"),
        BiosecurityLog(farm_id=farm.id, date=T - dt.timedelta(days=25), kind="disinfect", area="농장 입구", product="소독약", person="김가나"),
        BiosecurityLog(farm_id=farm.id, date=T - dt.timedelta(days=3), kind="vehicle", vehicle_no="12가3456", purpose="사료 배송", disinfected=True),
        EggShipment(farm_id=farm.id, date=T - dt.timedelta(days=1), buyer="라마유통", grade="xl", trays=100, price=6000),
        NecropsyCase(farm_id=farm.id, house_id=h1.id, flock_id=f1, reported_at=dt.datetime.combine(T, dt.time()) - dt.timedelta(days=2), dead_count=40,
                     symptoms=["sudden_death"], status="done", summary="아직 공유 안 한 결과", internal_note="내부 메모"),
    ])
    for st, no in (("issued", "GN-1"), ("draft", "GN-2")):
        s = LabSubmission(farm_id=farm.id, flock_id=f1, kind="pcr", status=st, report_no=no, target="IB", sampled_on=T - dt.timedelta(days=10), form="other")
        db.add(s)
        db.flush()
        db.add(LabSample(submission_id=s.id, sample="1", result="positive"))
    users = {}
    for name, phone, role in [("주", "01000000000", "farm_owner"), ("담당", "01000000001", "farm_worker"), ("열람", "01000000002", "farm_viewer"),
                              ("수의", "01000000009", "bansuk_vet"), ("남", "01000000005", "farm_owner")]:
        u = make_user(name, phone, role)
        db.add(u)
        db.flush()
        users[phone] = u.id
        if role.startswith("farm"):
            db.add(UserFarm(user_id=u.id, farm_id=other.id if name == "남" else farm.id))
    db.add(UserHouse(user_id=users["01000000001"], house_id=h2.id))
    db.commit()
    db.close()
    with TestClient(app) as c:
        c.ids = ids
        yield c


def _h(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def _clinic(c, phone, **b):
    return c.post(f"/api/farms/{c.ids['farm']}/clinic", json=b, headers=_h(c, phone))


def test_clinic_gathers_records(client):
    r = _clinic(client, "01000000000")
    assert r.status_code == 200, r.text
    d = r.json()
    assert [h["house"] for h in d["houses"]] == ["1동", "2동"] and d["made_by"] == "주"
    h = d["houses"][0]
    rows = {x["code"]: x for x in h["rows"]}
    assert rows["mort"]["now"] == round((40 * 3 + 2 * 4) / 7, 1) and rows["mort"]["before"] == 2
    assert rows["lay"]["ref"] is not None and h["mort14"] == 40 * 3 + 2 * 11
    assert "난중" in h["missing"]  # 적지 않은 항목은 없다고 알린다
    assert [v["vaccine"] for v in h["vaccines"]["done"]] == ["ND 생독"]
    assert h["meds"][0]["active"] and h["memos"][0]["text"].startswith("뒤쪽")
    assert len(h["daily"]) == 14
    assert d["houses"][1]["meds"] == []


def test_clinic_hides_unshared_and_money(client):
    r = _clinic(client, "01000000000", house_ids=[client.ids["h1"]])
    h = r.json()["houses"][0]
    assert h["cases"][0]["dead_count"] == 40 and h["cases"][0]["summary"] is None
    assert [x["report_no"] for x in h["lab"]["tests"]] == ["GN-1"]  # 발행 전 성적서는 빠진다
    for w in ("아직 공유", "내부 메모", "GN-2", "6000", "price"):
        assert w not in r.text


def test_clinic_scope(client):
    r = _clinic(client, "01000000001")
    assert [h["house"] for h in r.json()["houses"]] == ["2동"] and [h["name"] for h in r.json()["all_houses"]] == ["2동"]  # 동 담당은 맡은 동만
    assert _clinic(client, "01000000001", house_ids=[client.ids["h1"]]).json()["houses"] == []
    assert _clinic(client, "01000000005").status_code == 403
    assert _clinic(client, "01000000000", house_ids=[9999]).status_code == 422
    assert _clinic(client, "01000000009").status_code == 200


def test_outlook_by_grade(client):
    url = f"/api/farms/{client.ids['farm']}/outlook"
    d = client.get(url, headers=_h(client, "01000000000")).json()
    assert d["as_of"] == (T - dt.timedelta(days=1)).isoformat() and len(d["houses"]) == 2 and not d["left_out"]
    g = {x["code"]: x for x in d["grades"]}
    assert set(g) == {"xl", "l"}
    for i, t in enumerate(d["total"]):
        assert abs(sum(x["weeks"][i] for x in d["grades"]) - t) <= 3
        assert abs(g["xl"]["weeks"][i] / t - 0.7) < 0.01
    assert g["xl"]["error_pct"] < 3
    # 기준표(60주)가 끝나도 0으로 떨어지지 않는다
    old = next(h for h in d["houses"] if h["house"] == "2동")
    assert old["beyond"] == 60 and min(old["weeks"]) > old["weeks"][0] * 0.93
    assert client.get(url, headers=_h(client, "01000000001")).status_code == 403


def test_lay_beyond_reference():
    c = Curve(id=1, kind="official", name="", breed=None, source="", points={"lay": [(20, 50, None, None, None), (52, 90, None, None, None), (60, 82, None, None, None)]})
    assert stats.lay_beyond(c, 60) == 82 and stats.lay_beyond(c, 64) == 78 and stats.lay_beyond(c, 10) is None


def test_grade_drift_needs_two_flocks():
    a, b = {30: {"xl": .5, "l": .5}, 40: {"xl": .6, "l": .4}}, {30: {"xl": .4, "l": .6}, 40: {"xl": .7, "l": .3}}
    fill = lambda c: {w: {**dict.fromkeys(outlook.EGG_GRADES, 0.0), **v} for w, v in c.items()}  # noqa: E731
    assert outlook._drift({1: fill(a)}, 9, 30, 40) == {}
    assert round(outlook._drift({1: fill(a), 2: fill(b)}, 9, 30, 40)["xl"], 2) == 0.2


def test_documents(client):
    url = f"/api/farms/{client.ids['farm']}/documents?from={T - dt.timedelta(days=29)}&to={T}"
    r = client.get(url, headers=_h(client, "01000000000"))
    assert r.status_code == 200, r.text
    d = {x["key"]: x for x in r.json()["docs"]}
    assert len(d["disinfect"]["rows"]) == 1 and any("7일 넘게" in g for g in d["disinfect"]["gaps"]) and "희석배수가 비어 있는 기록 1건" in d["disinfect"]["gaps"]
    assert d["visit"]["rows"][0][2:4] == ["차량", "12가3456"]
    assert "처방 수의사가 비어 있는 기록 1건" in d["med"]["gaps"]
    assert d["mort"]["rows"][-1][0] == "합계" and d["mort"]["rows"][-1][-1] == f"{2 * (40 * 3 + 2 * 26 + 1):,}"
    assert d["mort"]["gaps"] == []  # 오늘은 아직 안 적었어도 빠진 날로 세지 않는다
    assert any("(도태 1)" in c for row in d["mort"]["rows"] for c in row)
    assert len(d["lab"]["rows"]) == 1 and d["lab"]["rows"][0][5] == "양성 1 / 시료 1"
    assert len(d["ship"]["rows"]) == 1 and "6000" not in r.text and "6,000" not in r.text
    for x in d.values():
        assert all(len(row) == len(x["cols"]) for row in x["rows"])


def test_documents_scope(client):
    base = f"/api/farms/{client.ids['farm']}/documents"
    q = f"?from={T - dt.timedelta(days=29)}&to={T}"
    assert client.get(base + q, headers=_h(client, "01000000002")).status_code == 403
    assert client.get(base + q, headers=_h(client, "01000000005")).status_code == 403
    r = client.get(base + q, headers=_h(client, "01000000009"))  # 컨설팅사는 출하 기록을 받지 않는다
    assert r.status_code == 200 and "ship" not in {x["key"] for x in r.json()["docs"]}
    assert client.get(f"{base}?from={T - dt.timedelta(days=800)}&to={T}", headers=_h(client, "01000000000")).status_code == 422
    assert client.get(f"{base}?from={T}&to={T}&kinds=nope", headers=_h(client, "01000000000")).status_code == 422


def test_no_drift_alarm_while_lay_is_rising():
    """기준보다 일찍 산란이 오른 계군: 기준이 따라잡아도 '서서히 떨어짐'이 아니다."""
    db = SessionLocal()
    fl = Flock(farm_id=1, placed_on=T - dt.timedelta(days=171), placed_count=10000)
    pts = [(w, max(2.0, min(92.0, (w - 18) * 14)), None, None, None) for w in range(18, 60)]

    class Refs:
        def of(self, *_):
            return Curve(id=1, kind="official", name="", breed=None, source="", points={"lay": pts})

    recs = [DailyRecord(farm_id=1, house_id=1, date=T - dt.timedelta(days=i), bird_count=10000, egg_xl=round(100 * min(91, 60 + (45 - i)))) for i in range(45, 0, -1)]
    out = stats.analyze(recs, fl, Refs(), "lay", stats.settings_of(None))
    db.close()
    assert not [p for p in out["points"] if p.get("flag") == "drift"]
