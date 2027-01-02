"""계군 비교: 주령을 맞춘 주간 값, 육성 계군 잇기, 누적 기준, 볼 수 있는 계군 범위, 떠난 농장의 보관 기록."""
import datetime as dt

from app.db import SessionLocal
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, MedicationLog, NecropsyCase
from tests.test_program_use import D, H, T, _apply, _farm_body, _program, c  # noqa: F401


def _flock(db, farm_id, house_id, hatched, begin, days, birds, eggs, *, loss=0, until=None, **kw):
    """부화일·시작일을 따로 줄 수 있는 계군. eggs = 하루 산란 수 (0이면 안 적음)."""
    f = Flock(farm_id=farm_id, placed_on=begin, placed_age_days=(begin - hatched).days + 1, placed_count=birds, breed="갈색")
    db.add(f)
    db.flush()
    db.add(FlockLocation(flock_id=f.id, house_id=house_id, from_date=begin, to_date=until, start_count=birds))
    for i in range(days):
        db.add(DailyRecord(farm_id=farm_id, house_id=house_id, flock_id=f.id, date=begin + D(days=i), bird_count=birds, egg_xl=eggs or None, mortality=loss, **kw))
    return f


def _get(c, h, *keys):
    r = c.get("/api/flock-compare", headers=h, params={"keys": ",".join(keys)})
    assert r.status_code == 200, r.text
    return r.json()


def test_same_age_and_rearing_joined(c):  # noqa: F811
    """날짜가 달라도 같은 주령에 놓이고, 여러 동으로 나뉜 육성 계군은 비율에는 잇고 누적 기준에는 넣지 않는다."""
    db = SessionLocal()
    farm = c.ids["farm"]
    young = House(farm_id=farm, name="육성1", kind="rearing")
    b2, b3 = House(farm_id=farm, name="2동", kind="laying"), House(farm_id=farm, name="3동", kind="laying")
    db.add_all([young, b2, b3])
    db.flush()
    born = T - D(days=400)
    move = born + D(days=18 * 7 + 2)  # 18주령 중간에 산란동으로
    _flock(db, farm, young.id, born, born, (move - born).days, 30000, 0, loss=3, until=move, feed_kg=1500)
    down = _flock(db, farm, b2.id, born, move, 70, 10000, 8000, loss=5, feed_kg=1100, egg_weight=60)
    other = _flock(db, farm, b3.id, T - D(days=250), T - D(days=250) + D(days=140), 60, 5000, 4500, feed_kg=500)
    db.add(MedicationLog(farm_id=farm, medicine_name="비타민", house_ids=[young.id], start_date=born + D(days=10), end_date=born + D(days=12)))
    db.add(NecropsyCase(farm_id=farm, flock_id=down.id, status="done", performed_at=dt.datetime.combine(move + D(days=10), dt.time()), suspected=["nd"]))
    db.commit()
    a, b = down.id, other.id
    db.close()
    d = _get(c, H(c, 1), f"f{a}", f"f{b}")
    x, y = d["flocks"]
    assert x["born"] == born.isoformat() and x["cum_from"] == 18
    w = x["weeks"]
    assert w["5"]["feed_g"] == 50.0 and "lay" not in w["5"]  # 육성기는 이어 붙인 기록
    assert w["5"]["mort_week"] == round(3 * 7 / 30000 * 100, 3)
    assert w["22"]["lay"] == 80.0 and y["weeks"]["22"]["lay"] == 90.0  # 같은 주령, 다른 날짜
    assert w["22"]["fcr"] == round(1100 / (8000 * 0.06), 3)
    n = (22 * 7 + 6) - ((move - born).days + 1) + 1  # 산란동 첫날부터 22주령 끝까지
    assert w["22"]["hh_eggs"] == round(n * 8000 / 10005, 2)  # 3만 수가 아니라 이 동의 수수로 나눈다
    assert w["22"]["mort_cum"] == round(n * 5 / 10005 * 100, 3)
    last = max(w, key=int)
    assert w[last]["days"] < 7 and "hh_eggs" not in w[last] and "lay" in w[last]  # 덜 찬 마지막 주
    assert [e["kind"] for e in x["events"]] == ["med", "case"] and x["events"][0]["age_days"] == 11
    assert {m["key"] for m in d["metrics"]} >= {"lay", "hh_eggs", "mort_cum", "feed_g", "fcr"}
    # 공유 전 부검은 농장에 안 보인다
    f = _get(c, H(c, 3), f"f{a}")
    assert [e["kind"] for e in f["flocks"][0]["events"]] == ["med"]


def test_late_start_has_no_cumulative(c):  # noqa: F811
    """20주령이 지나 적기 시작한 계군은 누적을 내지 않는다 (앞이 빠진 값이라 견줄 수 없다)."""
    x = _get(c, H(c, 3), f"f{c.ids['flock']}")["flocks"][0]
    assert x["cum_from"] is None and all("hh_eggs" not in w and "mort_cum" not in w for w in x["weeks"].values())
    assert {w["lay"] for w in x["weeks"].values()} == {90.0}
    # 계군 성적표도 같다: 누적이 없으니 기준과 견주지도, 자체 데이터 기준에 섞이지도 않는다
    card = c.get(f"/api/flocks/{c.ids['flock']}/card", headers=H(c, 3)).json()
    s = card["summary"]
    assert s["late_start"] and s["hh_eggs"] is None and s["livability"] is None and s["peak_lay"] == 90.0
    db = SessionLocal()
    from app.models import Flock as F
    from app.services.reference_data import _flock_weeks

    rows = _flock_weeks(db, db.get(F, c.ids["flock"])).values()
    db.close()
    assert rows and all("hh_eggs_cum" not in r and "mort_cum" not in r and r["lay"] == 90.0 for r in rows)


def test_two_houses_and_missing_days(c):  # noqa: F811
    """한 계군이 두 동에 있으면 수수를 더하고, 빠진 날 수를 알려 준다."""
    db = SessionLocal()
    h2 = House(farm_id=c.ids["farm"], name="2동", kind="laying")
    db.add(h2)
    db.flush()
    born = T - D(days=300)
    f = _flock(db, c.ids["farm"], c.ids["house"], born, born + D(days=18 * 7 - 1), 35, 6000, 5400, loss=6)
    db.flush()
    for r in db.query(DailyRecord).filter(DailyRecord.flock_id == f.id).all():
        db.add(DailyRecord(farm_id=r.farm_id, house_id=h2.id, flock_id=f.id, date=r.date, bird_count=4000, egg_xl=3600, mortality=4))
    day = born + D(days=20 * 7)
    db.flush()
    for r in db.query(DailyRecord).filter(DailyRecord.flock_id == f.id, DailyRecord.date == day).all():
        db.delete(r)
    db.commit()
    k = f"f{f.id}"
    db.close()
    x = _get(c, H(c, 1), k)["flocks"][0]
    assert x["weeks"]["19"]["birds"] == 10000 and x["weeks"]["19"]["lay"] == 90.0
    assert x["weeks"]["19"]["mort_week"] == 0.7 and x["weeks"]["18"]["mort_cum"] == round(70 / 10010 * 100, 3)
    assert x["missing"] == 1


def test_scope(c):  # noqa: F811
    """다른 농장·다른 컨설팅사의 계군은 고를 수도 볼 수도 없다."""
    db = SessionLocal()
    farm = Farm(name="사아농장", region="충북", consultancy_id=c.ids["a"])
    db.add(farm)
    db.flush()
    h = House(farm_id=farm.id, name="1동", kind="laying")
    db.add(h)
    db.flush()
    f = _flock(db, farm.id, h.id, T - D(days=200), T - D(days=60), 30, 5000, 4000)
    db.commit()
    k = f"f{f.id}"
    db.close()
    mine = f"f{c.ids['flock']}"
    keys = lambda n: [x["key"] for x in c.get("/api/flock-compare/options", headers=H(c, n)).json()["flocks"]]  # noqa: E731
    assert set(keys(1)) == {mine, k} and keys(2) == [] and keys(3) == [mine]
    assert all(x["program"] is None for x in c.get("/api/flock-compare/options", headers=H(c, 3)).json()["flocks"])
    assert c.get("/api/flock-compare", headers=H(c, 3), params={"keys": f"{mine},{k}"}).status_code == 404
    assert c.get("/api/flock-compare", headers=H(c, 2), params={"keys": mine}).status_code == 404
    for bad in ("", "x1", "f1;f2", ",".join(f"f{i}" for i in range(9))):
        assert c.get("/api/flock-compare", headers=H(c, 1), params={"keys": bad}).status_code in (400, 422)


def test_left_farm_from_kept_record(c):  # noqa: F811
    """컨설팅 대상에서 빠진 농장은 보관 기록으로 견주고, 프로그램 버전 화면에도 주령별 산란율이 남는다."""
    h = H(c, 1)
    _, p = _program(c, h)
    _apply(c, h, p["id"])
    r = c.put(f"/api/admin/farms/{c.ids['farm']}", headers=h, json=_farm_body(c, h, active=False))
    assert r.status_code == 200, r.text
    o = c.get("/api/flock-compare/options", headers=h).json()["flocks"]
    assert len(o) == 1 and o[0]["key"][0] == "r" and o[0]["left_on"] and o[0]["program"] == "산란 기본 v1"
    x = _get(c, h, o[0]["key"])["flocks"][0]
    assert {w["lay"] for w in x["weeks"].values()} == {90.0} and x["reference_id"] is None
    fl = c.get(f"/api/programs/{p['id']}/lineage", headers=h).json()["versions"][0]["flocks"][0]
    assert set(fl["lay_weeks"].values()) == {90.0} and set(fl["lay_weeks"]) == set(x["weeks"])
    assert c.get("/api/flock-compare", headers=H(c, 2), params={"keys": o[0]["key"]}).status_code == 404
