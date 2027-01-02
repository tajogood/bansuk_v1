"""계사 일정표: 지난 기록에서 만든 빈 기간, 이 농장의 '보통', 예정과 어긋남, 권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import BiosecurityLog, Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

T = local_today()


def d(n):
    return T + dt.timedelta(days=n)


@pytest.fixture()
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    f, other = Farm(name="일정농장"), Farm(name="남의농장")
    db.add_all([f, other])
    db.flush()
    hs = [House(farm_id=f.id, name=f"{i}동", kind="laying", sort_order=i) for i in (1, 2)]
    db.add_all([*hs, House(farm_id=other.id, name="9동")])
    db.flush()

    def stay(h, a, b):
        fl = Flock(farm_id=f.id, placed_on=d(a), placed_count=1000, status="closed" if b is not None else "laying", closed_on=d(b) if b is not None else None)
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=d(a), to_date=d(b) if b is not None else None, start_count=1000))

    # 1동: 두 번 비웠다 (20일, 30일). 지금 계군은 100일째
    stay(hs[0], -950, -551)
    stay(hs[0], -530, -131)
    stay(hs[0], -100, None)
    # 2동: 40일 비웠고 지금은 5일 전부터 비어 있다
    stay(hs[1], -800, -450)
    stay(hs[1], -409, -6)
    db.add(BiosecurityLog(farm_id=f.id, date=d(-115), kind="disinfect", house_ids=[hs[0].id]))
    us = [make_user("농장주", "01000000001", "farm_owner"), make_user("보기", "01000000002", "farm_viewer"), make_user("남", "01000000003", "farm_owner")]
    db.add_all(us)
    db.flush()
    db.add_all([UserFarm(user_id=us[0].id, farm_id=f.id), UserFarm(user_id=us[1].id, farm_id=f.id), UserFarm(user_id=us[2].id, farm_id=other.id)])
    db.commit()
    ids = (f.id, hs[0].id, hs[1].id, other.houses[0].id)
    db.close()
    with TestClient(app) as cl:
        cl.fid, cl.h1, cl.h2, cl.h9 = ids
        yield cl


def H(c, n):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(f"0100000000{n}"), "pin": "1234"}).json()["token"]}


def _url(c, tail=""):
    return f"/api/farms/{c.fid}/house-schedule{tail}"


def _plan(c, h, house, kind, a, b=None, **kw):
    r = c.post(_url(c), headers=h, json={"house_id": house, "kind": kind, "start": d(a).isoformat(), "end": d(a if b is None else b).isoformat(), **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_history(c):
    s = c.get(_url(c), headers=H(c, 1)).json()
    one, two = s["houses"]
    assert [g["days"] for g in one["gaps"]] == [20, 30] and one["gaps"][1]["cleans"] == 1 and one["empty_since"] is None
    assert [g["days"] for g in two["gaps"]] == [40] and two["empty_since"] == d(-5).isoformat()
    assert s["usual"]["laying"]["gap"] == {"value": 30, "low": 20, "high": 40, "n": 3}
    # 나갈 때 일령 400·400·351·404 → 가운데 400. 지금 계군이 그 일령이 되는 날을 어림으로 보여 준다
    assert s["usual"]["laying"]["out_age"]["n"] == 4 and one["guess"]["age_days"] == 400 and one["guess"]["date"] == d(299).isoformat()
    assert two["guess"] is None and s["warnings"] == []


def test_plans_and_conflicts(c):
    h = H(c, 1)
    codes = lambda s: [(w["house"], w["code"]) for w in s["warnings"]]  # noqa: E731
    s = _plan(c, h, c.h1, "in", 30)
    assert codes(s) == [("1동", "in_full")]  # 닭이 있는데 입추
    s = _plan(c, h, c.h1, "out", 20, 21)
    assert codes(s) == [("1동", "short_gap"), ("1동", "no_clean")] and s["warnings"][0]["days"] == 8 and s["houses"][0]["guess"] is None
    s = _plan(c, h, c.h1, "clean", 23, 25)
    assert codes(s) == [("1동", "short_gap")]
    pid = next(p["id"] for p in s["houses"][0]["plans"] if p["kind"] == "in")
    s = c.put(_url(c, f"/{pid}"), headers=h, json={"house_id": c.h1, "kind": "in", "start": d(50).isoformat(), "end": d(50).isoformat()}).json()
    assert codes(s) == []
    s = _plan(c, h, c.h2, "out", 3)
    assert codes(s) == [("2동", "out_empty")]


def test_plan_is_done_when_it_happens(c):
    h = H(c, 1)
    _plan(c, h, c.h2, "in", 1)
    s = _plan(c, h, c.h2, "in", 400)
    r = c.post(f"/api/farms/{c.fid}/flocks", headers=h, json={"house_id": c.h2, "placed_on": T.isoformat(), "placed_count": 900})
    if r.status_code != 200:  # 입추 등록 창구의 모양이 달라도 시험은 기록으로 한다
        db = SessionLocal()
        fl = Flock(farm_id=c.fid, placed_on=d(0), placed_count=900)
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=c.h2, from_date=d(0), start_count=900))
        db.commit()
        db.close()
    s = c.get(_url(c), headers=h).json()
    # 오늘 만든 예정 가운데 내일 것은 아직(오늘 들어온 것이 아니라), 400일 뒤 것도 아직
    assert [p["done"] for p in s["houses"][1]["plans"]] == [False, False]
    db = SessionLocal()
    from app.models import HousePlan

    for p in db.query(HousePlan):
        p.created_at -= dt.timedelta(days=10)
    db.commit()
    db.close()
    s = c.get(_url(c), headers=h).json()
    assert [p["done"] for p in s["houses"][1]["plans"]] == [True, False]  # 하나의 입추는 예정 하나만 끝낸다


def test_permissions(c):
    h, v, o = H(c, 1), H(c, 2), H(c, 3)
    body = {"house_id": c.h1, "kind": "clean", "start": T.isoformat(), "end": T.isoformat()}
    assert c.get(_url(c), headers=v).json()["can_edit"] is False
    assert c.post(_url(c), headers=v, json=body).status_code == 403
    assert c.get(_url(c), headers=o).status_code == 403
    assert c.post(_url(c), headers=h, json={**body, "house_id": c.h9}).status_code == 400
    assert c.post(_url(c), headers=h, json={**body, "end": d(-1).isoformat()}).status_code == 400
    pid = _plan(c, h, c.h1, "clean", 0)["houses"][0]["plans"][0]["id"]
    assert c.delete(_url(c, f"/{pid}"), headers=v).status_code == 403
    assert c.delete(_url(c, f"/{pid}"), headers=h).json()["houses"][0]["plans"] == []
