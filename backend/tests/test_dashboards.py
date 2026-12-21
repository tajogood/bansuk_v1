"""편집 대시보드: 농장마다 생산일보 항목이 다르다 → 항목 목록, 값, 배치 저장 권한."""
import datetime as dt
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, FarmGroup, House, UserFarm  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    T = local_today()
    g = FarmGroup(name="시험그룹")
    db.add(g)
    db.flush()
    a = Farm(name="가농장", group_id=g.id)  # 규격(특란)·난중을 적는 농장
    b = Farm(name="나농장", group_id=g.id)  # 왕란·체중을 적고 난중은 안 적는 농장
    db.add_all([a, b])
    db.flush()
    ha = House(farm_id=a.id, name="1동", kind="laying", sort_order=1)
    hb = House(farm_id=b.id, name="1동", kind="laying", sort_order=1)
    db.add_all([ha, hb])
    db.flush()
    for d in range(30, 0, -1):
        day = T - dt.timedelta(days=d)
        db.add(DailyRecord(farm_id=a.id, house_id=ha.id, date=day, bird_count=10000, mortality=2,
                           egg_xl=9000, egg_weight=62.0, feed_kg=1150, water_l=2300))
        db.add(DailyRecord(farm_id=b.id, house_id=hb.id, date=day, bird_count=20000, mortality=3,
                           egg_jumbo=17000, feed_kg=2300, body_weight=1800 if d % 7 == 0 else None,
                           feed_brand="디허스"))
    users = {
        "owner": make_user("주인", "01000000010", "farm_owner"),
        "viewer": make_user("열람", "01000000011", "farm_viewer"),
        "stranger": make_user("남", "01000000012", "farm_owner"),
        "admin": make_user("반석", "01000000013", "admin"),
    }
    db.add_all(users.values())
    db.flush()
    db.add_all([UserFarm(user_id=users["owner"].id, farm_id=a.id), UserFarm(user_id=users["viewer"].id, farm_id=a.id),
                UserFarm(user_id=users["stranger"].id, farm_id=b.id)])
    db.commit()
    ids = (a.id, b.id, g.id)
    db.close()
    with TestClient(app) as c:
        c.a, c.b, c.g = ids
        yield c


def _h(c, phone):
    r = c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()
    return {"Authorization": "Bearer " + r["token"]}


def _avail(cat):
    return {m["key"] for m in cat["metrics"] if m["available"]}


def test_catalog_follows_each_farms_daily_report(client):
    adm = _h(client, "01000000013")
    a = _avail(client.get(f"/api/farms/{client.a}/catalog", headers=adm).json())
    b = _avail(client.get(f"/api/farms/{client.b}/catalog", headers=adm).json())
    assert {"birds", "mortality", "lay_rate", "egg_weight", "egg_xl"} <= a
    assert "egg_jumbo" not in a and "body_weight" not in a and "feed_brand" not in a
    assert {"egg_jumbo", "feed_brand"} <= b
    assert "egg_weight" not in b and "egg_xl" not in b
    # 체중은 주 1회(30일 중 4번) → 7일 기준에 못 미쳐 없는 항목
    assert "body_weight" not in b


def test_series_returns_farm_and_house_values(client):
    adm = _h(client, "01000000013")
    s = client.get(f"/api/farms/{client.a}/series?keys=lay_rate,mortality,nope&days=14", headers=adm).json()
    assert len(s["dates"]) == 14 and set(s["data"]) == {"lay_rate", "mortality"}
    assert s["data"]["lay_rate"]["farm"][-1] == pytest.approx(90.0)
    assert len(s["data"]["mortality"]["houses"]) == 1


def test_farm_cannot_read_another_farms_catalog(client):
    st = _h(client, "01000000012")
    assert client.get(f"/api/farms/{client.a}/catalog", headers=st).status_code == 403
    assert client.get(f"/api/dashboards/farm_ops?scope=farm:{client.a}", headers=st).status_code == 403


def test_layout_default_and_personal(client):
    own, view = _h(client, "01000000010"), _h(client, "01000000011")
    scope = f"farm:{client.a}"
    lay = {"v": 1, "items": [{"i": "kpi-lay_rate", "type": "kpi", "x": 0, "y": 0, "w": 3, "h": 4, "metric": "lay_rate"}]}
    r = client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=own).json()
    assert r["default"] is None and r["can_edit_default"] is True
    assert client.put(f"/api/dashboards/farm_ops?scope={scope}&target=default", json=lay, headers=own).status_code == 200

    # 열람 계정: 기본 배치는 보이지만 바꿀 수 없고, 내 화면에만 저장할 수 있다
    r = client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=view).json()
    assert r["default"]["items"][0]["metric"] == "lay_rate" and r["can_edit_default"] is False and r["mine"] is None
    assert client.put(f"/api/dashboards/farm_ops?scope={scope}&target=default", json=lay, headers=view).status_code == 403
    mine = {"v": 1, "items": [{"i": "kpi-birds", "type": "kpi", "x": 0, "y": 0, "w": 3, "h": 4, "metric": "birds"}]}
    assert client.put(f"/api/dashboards/farm_ops?scope={scope}&target=mine", json=mine, headers=view).status_code == 200
    assert client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=view).json()["mine"]["items"][0]["metric"] == "birds"
    # 내 배치는 남에게 영향 없음
    assert client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=own).json()["mine"] is None
    # 저장을 다시 하면 덮어쓴다 (행이 늘지 않음)
    client.put(f"/api/dashboards/farm_ops?scope={scope}&target=default", json=mine, headers=own)
    assert client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=view).json()["default"]["items"][0]["metric"] == "birds"
    # 내 배치 지우기 → 기본 배치로
    assert client.delete(f"/api/dashboards/farm_ops?scope={scope}&target=mine", headers=view).status_code == 200
    assert client.get(f"/api/dashboards/farm_ops?scope={scope}", headers=view).json()["mine"] is None


def test_layout_rejects_bad_input(client):
    own = _h(client, "01000000010")
    scope = f"farm:{client.a}"
    bad = {"v": 1, "items": [{"i": "x", "type": "script", "x": 0, "y": 0, "w": 3, "h": 4}]}
    assert client.put(f"/api/dashboards/farm_ops?scope={scope}&target=mine", json=bad, headers=own).status_code in (400, 422)
    assert client.get(f"/api/dashboards/nope?scope={scope}", headers=own).status_code == 404


def test_group_and_all_scopes(client):
    own, adm = _h(client, "01000000010"), _h(client, "01000000013")
    lay = {"v": 1, "items": []}
    gs = f"group:{client.g}"
    # 그룹의 일부 농장만 가진 농장주는 그룹 기본 배치를 바꿀 수 없다
    assert client.get(f"/api/dashboards/group?scope={gs}", headers=own).json()["can_edit_default"] is False
    assert client.put(f"/api/dashboards/group?scope={gs}&target=default", json=lay, headers=own).status_code == 403
    assert client.put(f"/api/dashboards/group?scope={gs}&target=default", json=lay, headers=adm).status_code == 200
    # 반석 전체 화면은 농장 계정에 안 보인다
    assert client.get("/api/dashboards/bansuk_home?scope=all", headers=own).status_code == 403
    assert client.get("/api/dashboards/bansuk_home?scope=all", headers=adm).json()["can_edit_default"] is True


def test_flows_and_treemap_data(client):
    own, st, adm = _h(client, "01000000010"), _h(client, "01000000012"), _h(client, "01000000013")
    r = client.get(f"/api/farms/{client.a}/flows", headers=own).json()
    assert r["as_of"] and any(l["target"] == "특란" for l in r["eggs"]["links"])
    assert sum(l["value"] for l in r["eggs"]["links"]) == 9000 * 7
    assert client.get(f"/api/farms/{client.a}/flows", headers=st).status_code == 403
    # 트리맵: 반석 전체는 반석만, 그룹은 그 그룹에 내 농장이 있으면 내 농장만
    assert client.get("/api/viz/houses?scope=all", headers=own).status_code == 403
    from app.models import Flock, FlockLocation, House
    db = SessionLocal()
    for fid in (client.a, client.b):
        h = db.query(House).filter_by(farm_id=fid).first()
        fl = Flock(farm_id=fid, placed_on=local_today() - dt.timedelta(days=300), placed_count=10000, status="laying")
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on))
    db.commit()
    db.close()
    allh = client.get("/api/viz/houses?scope=all", headers=adm).json()["houses"]
    assert {h["farm_id"] for h in allh} == {client.a, client.b}
    mine = client.get(f"/api/viz/houses?scope=group:{client.g}", headers=own).json()["houses"]
    assert {h["farm_id"] for h in mine} == {client.a}
    # 산란동·육성 화면 구분: 기록이 없는 산란동 계군은 '산란 전', 육성 지표 칸이 함께 온다
    assert all(h["stage"] in ("laying", "prelay", "rearing") for h in allh)
    assert all({"feed_g7", "bw", "uniformity"} <= set(h) for h in allh)
    assert client.get(f"/api/viz/houses?scope=farm:{client.a}", headers=st).status_code == 403


def test_treemap_rearing_body_weight_vs_standard(client):
    """육성사 화면: 최근 체중을 계군 기준표의 체중과 비교한다 (기준표에 체중이 있을 때만)."""
    from app.models import DailyRecord, Farm, Flock, FlockLocation, House, ReferencePoint
    from tests.helpers import add_reference
    adm = _h(client, "01000000013")
    db = SessionLocal()
    farm = db.get(Farm, client.a)
    last = db.query(DailyRecord).filter_by(farm_id=client.a).order_by(DailyRecord.date.desc()).first().date
    s = add_reference(db, farms=[farm])
    db.add(ReferencePoint(set_id=s.id, metric="body_weight", week=4, value=300))
    db.add(ReferencePoint(set_id=s.id, metric="body_weight", week=8, value=700))
    h = House(farm_id=client.a, name="육추동", kind="rearing")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=client.a, placed_on=last - dt.timedelta(days=42), placed_count=10000, status="rearing")
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on))
    for i in range(3):
        db.add(DailyRecord(farm_id=client.a, house_id=h.id, date=last - dt.timedelta(days=i), bird_count=9900, mortality=2,
                           feed_kg=495.0, body_weight=450.0 if i == 0 else None, uniformity=85.0 if i == 0 else None))
    db.commit()
    db.close()
    rows = client.get(f"/api/viz/houses?scope=farm:{client.a}", headers=adm).json()["houses"]
    r = next(x for x in rows if x["house"] == "육추동")
    assert r["stage"] == "rearing" and r["bw"] == 450.0 and r["uniformity"] == 85.0 and r["feed_g7"] == 50.0
    # 6주령 근처 기준 (4주 300g ~ 8주 700g 사이를 주령으로 나눈 값)
    assert 500 <= r["bw_std"] <= 520 and r["bw_std_name"]
    assert r["bw_vs_std"] == round((450 - r["bw_std"]) / r["bw_std"] * 100, 1)
