"""계사별 평소 범위 경보와 생산 통계: 흔들림 폭에 맞춘 판정, 고정 기준 설정, 예측, 형제 계사 비교, 권한."""
import datetime as dt
import os
import random

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, UserFarm  # noqa: E402
from app.services import stats  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import add_reference, make_user, em  # noqa: E402

BIRDS = 10000


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    T = local_today()
    rnd = random.Random(7)
    f = Farm(name="통계농장")
    other = Farm(name="남의농장")
    db.add_all([f, other])
    db.flush()
    placed = T - dt.timedelta(days=280)  # 40주령 안팎
    for name in ("1동", "2동"):
        h = House(farm_id=f.id, name=name, kind="laying", sort_order=int(name[0]))
        db.add(h)
        db.flush()
        fl = Flock(farm_id=f.id, name=f"계군 {name}", placed_on=placed, placed_count=BIRDS)
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=placed, start_count=BIRDS))
        for d in range(120, 0, -1):
            day = T - dt.timedelta(days=d)
            last = d == 1
            lay = 94 + rnd.gauss(0, 0.8)
            if name == "1동" and last:
                lay = 85.0  # 하루 급락
            if name == "1동":
                water = 2300 * (1 + rnd.gauss(0, 0.02))  # 고른 계사
                feed = 1150.0  # 매일 같은 값 (정량 기록)
                deaths = rnd.choice([1, 2, 2, 3])
                if last:
                    deaths = 25
            else:
                water = 2300 * (1 + rnd.gauss(0, 0.07))  # 들쭉날쭉한 계사
                if last:
                    water = 2300 * 0.88  # 12% 감소: 이 동에서는 평소 흔들림 안
                feed = 1150 * (1 + rnd.gauss(0, 0.02))
                deaths = rnd.choice([1, 2, 3])
            db.add(DailyRecord(farm_id=f.id, house_id=h.id, flock_id=fl.id, date=day, bird_count=BIRDS,
                               mortality=deaths, egg_xl=int(lay * BIRDS / 100), feed_kg=feed, water_l=water,
                               egg_weight=62))
    owner = make_user("주", "01000000000", "farm_owner")
    viewer = make_user("열람", "01000000001", "farm_viewer")
    stranger = make_user("남", "01000000002", "farm_owner")
    db.add_all([owner, viewer, stranger])
    db.flush()
    db.add_all([UserFarm(user_id=owner.id, farm_id=f.id), UserFarm(user_id=viewer.id, farm_id=f.id),
                UserFarm(user_id=stranger.id, farm_id=other.id)])
    add_reference(db, [f])  # 비교 기준은 DB에 등록된 것만 쓴다 (시험용 기준표)
    db.commit()
    db.close()
    with TestClient(app) as c:
        c.farm_id = f.id
        yield c


def _h(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def test_settings_are_sanitized():
    s = stats.settings_of({"sensitivity": "weird", "metrics": {"lay": {"mode": "fixed", "fixed": 4}, "water": {"mode": "x", "fixed": -3}}})
    assert s["sensitivity"] == "normal"
    assert s["metrics"]["lay"] == {"mode": "fixed", "fixed": 4.0}
    assert s["metrics"]["water"] == {"mode": "auto", "fixed": 10.0}
    assert set(s["metrics"]) == {"lay", "water", "feed", "mort"}


def test_negative_binomial_tail():
    # 평균 2수인 날 25수는 거의 일어날 수 없고, 3수는 흔하다
    assert stats._nb_sf(25, 2.0, 1.0) < 1e-12
    assert stats._nb_sf(3, 2.0, 1.0) > 0.2
    # 분산이 크면(들쭉날쭉) 같은 수라도 덜 드물다
    assert stats._nb_sf(8, 2.0, 4.0) > stats._nb_sf(8, 2.0, 1.0)


def _alerts(client, h):
    """아침 조언을 계사마다 한 줄로."""
    return [{"kind": n["kind"], "house": x["name"], "level": x["level"], "detail": " ".join(x["facts"])}
            for n in client.get(f"/api/farms/{client.farm_id}/advice", headers=h).json()["notes"] for x in n["houses"]]


def test_briefing_uses_each_house_usual_range(client):
    h = _h(client, "01000000000")
    alerts = _alerts(client, h)
    kinds = {(a["house"], a["kind"]) for a in alerts}
    assert ("1동", "lay") in kinds  # 8%p 넘는 급락
    assert ("1동", "mort") in kinds  # 평소 2수 안팎인데 25수
    # 2동 급수 12% 감소는 이 동의 평소 흔들림(±7%) 안이라 자동 판정에서는 울리지 않는다
    assert ("2동", "water") not in kinds
    lay = next(a for a in alerts if a["house"] == "1동" and a["kind"] == "lay")
    assert lay["level"] == "danger" and "지난 7일 평균" in lay["detail"]

    # 고정 기준(10%)으로 바꾸면 울린다
    s = client.get(f"/api/farms/{client.farm_id}/alert-settings", headers=h).json()["settings"]
    s["metrics"]["water"] = {"mode": "fixed", "fixed": 10}
    r = client.put(f"/api/farms/{client.farm_id}/alert-settings", json=s, headers=h)
    assert r.status_code == 200 and r.json()["settings"]["metrics"]["water"]["mode"] == "fixed"
    alerts = _alerts(client, h)
    assert ("2동", "water") in {(a["house"], a["kind"]) for a in alerts}

    # 폐사 경보를 끄면 사라진다
    s["metrics"]["mort"] = {"mode": "off", "fixed": 0.05}
    client.put(f"/api/farms/{client.farm_id}/alert-settings", json=s, headers=h)
    alerts = _alerts(client, h)
    assert not any(a["kind"] == "mort" for a in alerts)


def test_stats_dashboard(client):
    r = client.get(f"/api/farms/{client.farm_id}/stats", headers=_h(client, "01000000001"))
    assert r.status_code == 200
    d = r.json()
    assert d["can_edit"] is False
    h1 = next(x for x in d["houses"] if x["house"] == "1동")
    assert h1["metrics"]["lay"]["status"] == "danger"
    assert h1["metrics"]["feed"]["status"] == "fixed"  # 매일 같은 사료량은 판정하지 않는다
    assert h1["metrics"]["mort"]["status"] == "danger"
    last = h1["metrics"]["lay"]["points"][-1]
    assert last["flag"] == "danger" and last["lo"] < last["expected"] < last["hi"]
    h2 = next(x for x in d["houses"] if x["house"] == "2동")
    assert h2["metrics"]["water"]["status"] == "ok"
    # 2동의 평소 범위가 1동보다 넓다 (흔들림이 크니까)
    assert h2["metrics"]["water"]["sigma"] > h1["metrics"]["water"]["sigma"]

    fc = d["forecast"]
    assert len(fc["total"]) == 8 and len(fc["history"]) == 8
    assert {r["house"] for r in fc["houses"]} == {"1동", "2동"}
    # 표준 곡선이 천천히 내려가는 주령이라 다음 주 예측은 지난주 실제와 비슷하다
    assert abs(fc["total"][0] - fc["last_week_total"]) / fc["last_week_total"] < 0.06
    assert fc["mape"] is not None and fc["mape"] < 5

    sib = d["siblings"]
    assert len(sib) == 1 and {r["house"] for r in sib[0]["houses"]} == {"1동", "2동"}


def test_alert_settings_permissions_and_preview(client):
    fid = client.farm_id
    body = {"sensitivity": "low", "metrics": {}}
    assert client.put(f"/api/farms/{fid}/alert-settings", json=body, headers=_h(client, "01000000001")).status_code == 403
    assert client.get(f"/api/farms/{fid}/alert-settings", headers=_h(client, "01000000002")).status_code == 403
    assert client.get(f"/api/farms/{fid}/stats", headers=_h(client, "01000000002")).status_code == 403
    h = _h(client, "01000000000")
    lo = client.post(f"/api/farms/{fid}/alert-settings/preview", json={"sensitivity": "low", "metrics": {}}, headers=h).json()
    hi = client.post(f"/api/farms/{fid}/alert-settings/preview", json={"sensitivity": "high", "metrics": {}}, headers=h).json()
    assert set(lo["preview"]) == {"lay", "water", "feed", "mort"}
    total = lambda p: sum(v["alerts"] for v in p["preview"].values())  # noqa: E731
    assert total(hi) >= total(lo) >= 2  # 마지막 날 급락·폐사는 둔감하게도 잡힌다
    # 미리보기는 저장하지 않는다
    assert client.get(f"/api/farms/{fid}/alert-settings", headers=h).json()["settings"]["sensitivity"] == "normal"


def test_signals_heatmap_and_overview(client):
    fid = client.farm_id
    s = client.get(f"/api/farms/{fid}/signals?days=14", headers=_h(client, "01000000000")).json()
    assert len(s["dates"]) == 14 and s["stale_days"] == 1
    h1 = next(h for h in s["houses"] if h["house"] == "1동")
    assert h1["level"] == "danger" and h1["cells"][-2]["level"] == "danger"  # 어제(마지막 기록) 급락·폐사
    assert h1["cells"][-1]["level"] == "missing"  # 오늘은 아직 기록 없음
    assert any("폐사" in w for w in h1["cells"][-2]["why"])
    assert s["level"] == "danger" and s["action"]
    assert s["evidence"][0]["level"] == "danger"
    # 남의 농장은 볼 수 없다
    assert client.get(f"/api/farms/{fid}/signals", headers=_h(client, "01000000002")).status_code == 403

    # 반석 홈: 농장마다 같은 판정이 붙는다
    from app.db import SessionLocal
    from tests.helpers import make_user

    db = SessionLocal()
    db.add(make_user("수의사", "01000000009", "bansuk_vet"))
    db.commit()
    db.close()
    ov = client.get("/api/bansuk/overview", headers=_h(client, "01000000009")).json()
    row = next(f for f in ov["farms"] if f["id"] == fid)
    assert row["signal"]["level"] == "danger"
    assert row["signal"]["evidence"][0]["action"]


def _lit(hours):
    """마지막 날이 어제인 점등 기록 (오래된 날부터)."""
    T = local_today()
    return [DailyRecord(date=T - dt.timedelta(days=len(hours) - i), light_hours=v) for i, v in enumerate(hours)]


def test_light_shift():
    T = local_today()
    y = T - dt.timedelta(days=1)
    now = lambda hs: stats._light_now(_lit(hs), y, 3.0)  # noqa: E731
    assert now([16] * 24) is None
    s = now([16] * 20 + [15.5] * 4)
    assert (s["before"], s["after"], s["since"]) == (16, 15.5, (T - dt.timedelta(days=4)).isoformat())
    assert now([16] * 22 + [15.5] * 2) is None  # 이틀로는 아직 (오타일 수 있다)
    assert now([15.5] * 20 + [16] * 4) is None  # 늘어난 것은 알리지 않는다
    assert now([16, 15.5] * 10 + [15.5] * 4) is None  # 평소에 이만큼 오르내리는 동
    assert now([None] * 20 + [15] * 4) is None  # 견줄 기록이 없다
    assert stats.hours_text(15.5) == "15시간 30분" and stats.hours_text(16) == "16시간"


def test_light_alert_in_briefing(client):
    db = SessionLocal()
    last = local_today() - dt.timedelta(days=1)
    hid = db.query(House).filter(House.name == "2동").one().id
    for r in db.query(DailyRecord).filter(DailyRecord.house_id == hid):
        r.light_hours = 15.0 if (last - r.date).days < 5 else 16.0
    db.commit()
    db.close()
    h = _h(client, "01000000000")
    get = lambda: [a for a in _alerts(client, h) if a["kind"] == "light"]  # noqa: E731
    a = get()
    assert len(a) == 1 and a[0]["house"] == "2동" and "16시간에서 15시간으로" in a[0]["detail"]
    stats._cache.clear()  # 앞 시험이 같은 농장 번호로 1분 동안 남겨 둔 것
    sig = client.get(f"/api/farms/{client.farm_id}/signals", headers=h).json()
    assert next(x for x in sig["houses"] if x["house"] == "2동")["level"] in ("warn", "danger")
    s = client.get(f"/api/farms/{client.farm_id}/alert-settings", headers=h).json()["settings"]
    assert s["light"] == "auto"
    client.put(f"/api/farms/{client.farm_id}/alert-settings", json={**s, "light": "off"}, headers=h)
    assert get() == []
