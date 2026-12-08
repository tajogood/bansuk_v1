"""반석 농장 성적 비교: 표준 대비 순위, 하위 농장 표시, 권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    T = local_today()
    for i, (name, eggs, deaths) in enumerate([("가", 18500, 3), ("나", 18000, 4), ("다", 17000, 5), ("라", 14000, 30)]):
        f = Farm(name=f"농장{name}")
        db.add(f)
        db.flush()
        h = House(farm_id=f.id, name="1동", kind="laying")
        db.add(h)
        db.flush()
        fl = Flock(farm_id=f.id, placed_on=T - dt.timedelta(days=280), placed_count=20000)
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=20000))
        for d in range(30, 0, -1):
            db.add(DailyRecord(farm_id=f.id, house_id=h.id, flock_id=fl.id, date=T - dt.timedelta(days=d), bird_count=20000,
                               mortality=deaths, egg_xl=eggs, feed_kg=2300, egg_weight=62))
        if i == 0:
            u = make_user("주", "01000000000", "farm_owner")
            db.add(u)
            db.flush()
            db.add(UserFarm(user_id=u.id, farm_id=f.id))
    db.add(make_user("반석", "01000000009", "bansuk_vet"))
    db.commit()
    db.close()
    with TestClient(app) as c:
        yield c


def _h(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_benchmark(client):
    assert client.get("/api/bansuk/benchmark", headers=_h(client, "01000000000")).status_code == 403
    r = client.get("/api/bansuk/benchmark", headers=_h(client, "01000000009"))
    assert r.status_code == 200, r.text
    d = r.json()
    names = [f["farm"] for f in d["farms"]]
    assert names[0] == "농장가" and names[-1] == "농장라"
    last = d["farms"][-1]
    assert last["quartile"] == 4 and last["lay_dev"] < d["farms"][0]["lay_dev"]
    assert any(a["farm"] == "농장라" for a in d["attention"])
    assert d["dist"]["lay_dev"]["median"] is not None
    assert "revenue" not in str(d) and "price" not in str(d)


def test_biosecurity_dashboard(client):
    assert client.get("/api/bansuk/biosecurity", headers=_h(client, "01000000000")).status_code == 403
    r = client.get("/api/bansuk/biosecurity", headers=_h(client, "01000000009"))
    assert r.status_code == 200, r.text
    d = r.json()
    assert len(d["months"]) == 6 and len(d["work"]) == 6
    assert d["kpi"]["farms"] == 4
    # 농장라: 주간 폐사율이 평소의 1.5배 넘지 않으므로(늘 30수) 급증 아님, 소독 기록은 모두 없음
    assert d["spikes"] == [] and len(d["no_disinfect"]) == 4
