"""입력 화면을 농장 일보에 맞추기: 일보에서 채운 칸만 묻고, 관리자가 고친 설정은 덮지 않는다."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, FarmInputConfig, Flock, FlockLocation, House, UserFarm  # noqa: E402
from app.services.input_fit import fit, fit_all, suggest  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

TODAY = dt.date.today()


@pytest.fixture()
def world():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="일보농장")
    db.add(farm)
    db.flush()
    # 잘못 들어간 처음 설정 (다른 양식의 규격)
    db.add(FarmInputConfig(farm_id=farm.id, egg_unit="egg", grades=["jumbo", "fertile", "smallmed"], show_water=True))
    h = House(farm_id=farm.id, name="1동", sort_order=1)
    db.add(h)
    db.flush()
    fl = Flock(farm_id=farm.id, placed_on=TODAY - dt.timedelta(days=300), placed_count=10000)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000))
    for d in range(40, 0, -1):
        db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=fl.id, date=TODAY - dt.timedelta(days=d), source="upload",
                           bird_count=10000, mortality=2, egg_jumbo=2000, egg_xl=5000, egg_double=0, feed_kg=1150,
                           out_temp_min=-3.5, out_temp_max=4, feed_in_kg=8000 if d % 10 == 0 else None))
    owner = make_user("농장주", "01000000000", "farm_owner")
    admin = make_user("관리자", "01011111111", "admin")
    db.add_all([owner, admin])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    ids = {"farm": farm.id, "house": h.id}
    db.close()
    yield ids


def _login(c, phone):
    return {"Authorization": f"Bearer {c.post('/api/auth/login', json={'login': em(phone), 'pin': '1234'}).json()['token']}"}


def test_suggest_follows_report_columns(world):
    db = SessionLocal()
    s = suggest(db, world["farm"])
    # 0이라도 적어 온 쌍란은 묻고, 일보에 없는 유정란·중소란은 뺀다. 순서는 지금 설정을 먼저
    assert s["grades"] == ["jumbo", "xl", "double"]
    assert s["show_out_temp"] and s["show_feed_in"] and s["show_feed"]
    assert not s["show_water"] and not s["show_humidity"] and not s["show_male"]
    db.close()


def test_fit_once_then_keeps_admin_changes(world):
    db = SessionLocal()
    assert fit_all(db) == ["일보농장"]
    cfg = db.get(FarmInputConfig, world["farm"])
    assert cfg.grades == ["jumbo", "xl", "double"] and cfg.show_out_temp and cfg.fitted_at
    assert fit(db, db.get(Farm, world["farm"])) is False  # 한 번 맞춘 뒤로는 자동으로 다시 바꾸지 않는다
    db.close()


def test_entry_screen_config_and_new_fields_save(world):
    with TestClient(app) as c:  # 서버 시작 때 아직 맞추지 않은 농장을 맞춘다
        h = _login(c, "010-0000-0000")
        day = c.get(f"/api/farms/{world['farm']}/day", params={"date": TODAY.isoformat()}, headers=h).json()
        cfg = day["config"]
        assert [g["code"] for g in cfg["grades"]] == ["jumbo", "xl", "double"]
        assert cfg["show_out_temp"] is True and cfg["show_feed_in"] is True and cfg["show_water"] is False
        r = c.put(f"/api/farms/{world['farm']}/houses/{world['house']}/daily/{TODAY.isoformat()}", headers=h,
                  json={"mortality": 1, "egg_jumbo": 2000, "egg_xl": 5000, "egg_double": 10, "feed_kg": 1100,
                        "out_temp_min": -7.5, "out_temp_max": 2, "feed_in_kg": 9000})
        assert r.status_code == 200, r.text
        rec = r.json()["record"]
        assert rec["out_temp_min"] == -7.5 and rec["feed_in_kg"] == 9000
        # 관리자 화면 '올린 일보에 맞추기'
        ha = _login(c, "010-1111-1111")
        s = c.get(f"/api/admin/farms/{world['farm']}/input-suggest", headers=ha).json()
        assert s["grades"] == ["jumbo", "xl", "double"]
