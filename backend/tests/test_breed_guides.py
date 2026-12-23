"""국내 품종사 사양관리 지침 기준표(로만·하이라인·이사)와 계사별 기준 사양."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import breed_guides as bg  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, FarmEconomics, Flock, FlockLocation, House, ReferenceSet, UserFarm  # noqa: E402
from app.services.references import resolver, standard  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = dt.date.today()


@pytest.fixture()
def db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    s = SessionLocal()
    yield s
    s.close()


def test_tables_check_themselves():
    """옮겨 적은 표가 표 안의 다른 칸과 맞는지: 누적값 = 앞 주 누적 + 그 주 값 × 7."""
    # 로만: 헨하우스 누계 산란수 증가 = 헨하우스 산란율 × 7 / 100, 육성 사료 누계 = 일일 사료 × 7 누적
    prev = None
    for w, hh_cum, hh, *_ in bg._rows("lohmann_lay"):
        if prev:
            assert abs(float(hh_cum) - prev - float(hh) * 7 / 100) <= 0.15, w
        prev = float(hh_cum)
    cum = 0
    for w, *_r, feed, feed_cum in bg._rows("lohmann_rear"):
        cum += float(feed) * 7
        assert abs(cum - float(feed_cum)) <= 8, w
    # 하이라인: 헨데이 누계 산란수 증가 = 헨데이 산란율 × 7 (범위 양 끝 각각)
    prev = None
    for w, _bw, _feed, hd, hdc, *_ in bg._rows("hyline_lay"):
        lo, hi = (float(x) for x in hdc.split("-"))
        if prev and int(w) - prev[0] == 1:
            r_lo, r_hi = (float(x) for x in hd.split("-"))
            assert abs(lo - prev[1] - r_lo * 7 / 100) <= 0.25 and abs(hi - prev[2] - r_hi * 7 / 100) <= 0.25, w
        prev = (int(w), lo, hi)
    # 이사: 육성 누적 사료 = 일일 사료 × 7 누적
    for w, f_lo, _f_hi, c_lo, *_ in bg._rows("isa_rear"):
        if int(w) > 1:
            assert abs(float(c_lo) - prev_c - float(f_lo) * 7) <= 2, w
        prev_c = float(c_lo)


def test_isa_skips_misprinted_cells_instead_of_guessing():
    pts = {(p["metric"], p["week"]): p["value"] for p in bg.points(bg.GUIDES[2])}
    for m, w in bg.ISA_SKIP:
        assert (m, w - 0.5) not in pts
    hh = sorted((w, v) for (m, w), v in pts.items() if m == "hh_eggs_cum")
    assert all(b[1] >= a[1] for a, b in zip(hh, hh[1:]))  # 누계는 줄지 않는다
    assert pts[("mort_cum", 89.5)] == 6.0  # 90주령 생존율 94.0 → 누적 폐사 6.0
    assert pts[("body_weight", 0.5)] == 65.5  # 1주령 64~67 의 가운데


def test_ensure_registers_once_and_follows_new_edition(db):
    made = bg.ensure(db)
    assert len(made) == 3 and bg.ensure(db) == []
    sets = db.query(ReferenceSet).filter(ReferenceSet.id.in_(made)).all()
    assert all(s.kind == "official" and s.consultancy_id is None and s.source_title for s in sets)
    hy = next(s for s in sets if s.breed == "하이라인 브라운")
    # 새 판(숫자를 고친 것)이 나오면 새로 등록하고 예전 판을 가리키던 계사 설정을 옮긴다
    f = Farm(name="판농장")
    db.add(f)
    db.flush()
    h = House(farm_id=f.id, name="1동", reference_set_id=hy.id)
    db.add(h)
    db.commit()
    g = dict(bg.GUIDES[1], source_note=bg.GUIDES[1]["source_note"] + " (고침)")
    old = bg.GUIDES[1]
    bg.GUIDES[1] = g
    try:
        new = bg.ensure(db)
    finally:
        bg.GUIDES[1] = old
    assert len(new) == 1
    db.refresh(h)
    db.refresh(hy)
    assert h.reference_set_id == new[0] and hy.active is False


def test_house_standard_wins_over_farm_default_and_breed(db):
    lo, hy, isa = bg.ensure(db)
    f = Farm(name="동별품종농장")
    db.add(f)
    db.flush()
    h1 = House(farm_id=f.id, name="1동", reference_set_id=isa)
    h2 = House(farm_id=f.id, name="2동")
    db.add_all([h1, h2])
    db.flush()
    db.add(FarmEconomics(farm_id=f.id, egg_prices={}, feed_alert_days=1, reference_set_id=lo))
    fl1 = Flock(farm_id=f.id, placed_on=T - dt.timedelta(days=200), placed_count=1000, breed="하이라인브라운")
    fl2 = Flock(farm_id=f.id, placed_on=T - dt.timedelta(days=200), placed_count=1000, breed="하이라인브라운")
    db.add_all([fl1, fl2])
    db.flush()
    db.add(FlockLocation(flock_id=fl1.id, house_id=h1.id, from_date=fl1.placed_on, start_count=1000))
    db.add(FlockLocation(flock_id=fl2.id, house_id=h2.id, from_date=fl2.placed_on, start_count=1000))
    db.commit()
    r = resolver(db, f.id)
    c1, c2 = r.of(fl1), r.of(fl2)
    assert c1.id == isa and c1.how == "계사 기준 사양"
    assert c2.id == lo and c2.how == "농장 기본 기준"  # 계사에 고르지 않으면 농장 기본값
    assert standard(c1, "lay", 28.5) == 96.0  # 이사 29주령 헨데이 산란율
    # 농장 기본값이 없으면 계군 품종(하이라인브라운)에 맞는 기준표
    db.query(FarmEconomics).filter_by(farm_id=f.id).update({"reference_set_id": None})
    db.commit()
    c2 = resolver(db, f.id).of(fl2)
    assert c2.id == hy and c2.how == "품종 일치 품종사 기준표"
    # 계군에 직접 고른 기준이 가장 먼저
    fl1.reference_set_id = lo
    db.commit()
    assert resolver(db, f.id).of(fl1).id == lo


def test_standards_api(db):
    bg.ensure(db)
    f = Farm(name="설정농장")
    db.add(f)
    db.flush()
    h = House(farm_id=f.id, name="1동", kind="laying")
    db.add(h)
    owner = make_user("농장주", "01011112222", "farm_owner")
    db.add(owner)
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=f.id))
    db.commit()
    fid, hid = f.id, h.id
    with TestClient(app) as c:
        tok = c.post("/api/auth/login", json={"login": em("01011112222"), "pin": "1234"}).json()["token"]
        H = {"Authorization": f"Bearer {tok}"}
        s = c.get(f"/api/farms/{fid}/setup", headers=H).json()
        opts = {o["name"]: o["id"] for o in s["standards"]["options"]}
        isa = next(v for k, v in opts.items() if k.startswith("이사"))
        lo = next(v for k, v in opts.items() if k.startswith("로만"))
        r = c.put(f"/api/farms/{fid}/standards", headers=H, json={"farm_default": lo, "houses": {str(hid): isa}})
        assert r.status_code == 200, r.text
        s = c.get(f"/api/farms/{fid}/setup", headers=H).json()
        assert s["standards"]["farm_default"] == lo and s["houses"][0]["reference_set_id"] == isa
        # 계사 정보를 고칠 때 기준 사양을 보내지 않으면 그대로 둔다
        r = c.put(f"/api/farms/{fid}/houses/{hid}", headers=H, json={"name": "1동", "kind": "laying", "capacity": 5000})
        assert r.status_code == 200 and r.json()["reference_set_id"] == isa
        r = c.put(f"/api/farms/{fid}/houses/{hid}", headers=H, json={"name": "1동", "kind": "laying", "reference_set_id": None})
        assert r.json()["reference_set_id"] is None
        assert c.put(f"/api/farms/{fid}/standards", headers=H, json={"houses": {str(hid): 99999}}).status_code == 400
