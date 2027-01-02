"""아침 조언: 규칙이 DB 값으로만 움직이는지, 묶음 규칙, 날씨와 함께 보기, 답·쉬기·결과, 보는 사람 범위."""
import datetime as dt
import os
import random

os.environ.setdefault("DATABASE_URL", "sqlite:///./test_bansuk.db")
os.environ["BANSUK_REMINDERS"] = "0"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AdviceNote, AdviceRule, Consultancy, DailyRecord, Farm, Flock, FlockLocation, House, Notification, UserFarm, UserHouse, WeatherDay  # noqa: E402
from app.services import advice as A  # noqa: E402
from app.services.advice_signals import METRICS, thi  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from app.services.weather import point_of  # noqa: E402
from tests.helpers import em, make_user, set_prices  # noqa: E402

D = dt.timedelta
T = local_today()
Y = T - D(days=1)


@pytest.fixture()
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    a, b = Consultancy(name="가컨설팅"), Consultancy(name="나컨설팅")
    db.add_all([a, b])
    db.flush()
    farm = Farm(name="가나농장", region="충남 논산시", consultancy_id=a.id, lat=36.2, lng=127.1)
    db.add(farm)
    db.flush()
    hs = [House(farm_id=farm.id, name=f"{i}동", kind="laying", sort_order=i) for i in (1, 2)]
    db.add_all(hs)
    db.flush()
    rnd = random.Random(3)
    for h in hs:
        f = Flock(farm_id=farm.id, placed_on=T - D(days=300), placed_count=20000, breed="갈색")
        db.add(f)
        db.flush()
        db.add(FlockLocation(flock_id=f.id, house_id=h.id, from_date=f.placed_on, start_count=20000))
        birds = 20000
        for i in range(60, 0, -1):
            dead = rnd.choice((4, 5, 6, 7))
            birds -= dead
            db.add(DailyRecord(farm_id=farm.id, house_id=h.id, flock_id=f.id, date=T - D(days=i), bird_count=birds, mortality=dead,
                               egg_xl=int(birds * (0.9 + rnd.uniform(-.004, .004))), egg_crack=int(birds * .01), feed_kg=round(birds * (0.115 + rnd.uniform(-.001, .001)), 1),
                               water_l=round(birds * (0.22 + rnd.uniform(-.003, .003)), 1), temp_max=22, temp_min=18, humidity=60))
    people = {}
    for n, (name, role, cid) in enumerate([("주", "farm_owner", None), ("담당", "farm_worker", None), ("열람", "farm_viewer", None), ("수의", "bansuk_vet", a.id), ("남", "bansuk_vet", b.id),
                                           ("직원", "bansuk_staff", a.id)]):
        u = make_user(name, f"0100000000{n}", role)
        u.consultancy_id = cid
        db.add(u)
        db.flush()
        people[name] = f"0100000000{n}"
        if role.startswith("farm"):
            db.add(UserFarm(user_id=u.id, farm_id=farm.id))
        if role == "farm_worker":
            db.add(UserHouse(user_id=u.id, house_id=hs[0].id))
    db.commit()
    with TestClient(app) as x:
        x.ids = {"farm": farm.id, "h1": hs[0].id, "h2": hs[1].id, "a": a.id}
        x.people = people
        db.close()
        yield x


def H(c, who):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(c.people[who]), "pin": "1234"}).json()["token"]}


def edit(house_id, day, **kw):
    db = SessionLocal()
    r = db.query(DailyRecord).filter(DailyRecord.house_id == house_id, DailyRecord.date == day).one()
    for k, v in kw.items():
        setattr(r, k, v)
    db.commit()
    db.close()


def notes(c, who="주"):
    r = c.get(f"/api/farms/{c.ids['farm']}/advice", headers=H(c, who))
    assert r.status_code == 200, r.text
    return {n["code"]: n for n in r.json()["notes"]}


def sky(farm_id, **days):
    """날씨 넣기: d1=(최저, 최고) 는 어제, d0 오늘, n1·n2 내일·모레."""
    db = SessionLocal()
    p = point_of(db.get(Farm, farm_id))[0]
    for k, (lo, hi, dew, wind) in days.items():
        d = T + D(days={"d1": -1, "d0": 0, "n1": 1, "n2": 2}[k])
        db.add(WeatherDay(point=p, date=d, t_min=lo, t_max=hi, t_mean=(lo + hi) / 2, dew_mean=dew, rh_mean=50, wind_max=wind, precip_mm=0, forecast=d > T))
    db.commit()
    db.close()


def test_rules_speak_only_known_metrics():
    """기본 규칙은 재료에 있는 이름만 쓰고, 공식 기준에는 출처가 있다. 병명을 단정하거나 약을 권하지 않는다."""
    from app.advice_rules import DEFAULT_RULES

    assert len({r["code"] for r in DEFAULT_RULES}) == len(DEFAULT_RULES)
    for r in DEFAULT_RULES:
        assert all(x["m"] in METRICS and x["op"] in A.OPS for x in r["conditions"]), r["code"]
        assert r["source"] and (r["origin"] != "official" or r["source_url"] or r["code"] == "withdrawal"), r["code"]
        assert r["group"] == "entry" or (r["why"] and r["todo"]), r["code"]
        assert "항생제" not in r["todo"] and len(r["title"]) <= 60, r["code"]


def test_quiet_day_says_nothing_about_birds(c):
    assert {n["group"] for n in notes(c).values()} <= {"care"}


def test_one_signal_and_combination(c):
    """물만 줄면 급수 라인, 물·사료·폐사가 함께면 수의사. 묶음이 나오면 하나씩 보는 규칙은 접는다."""
    edit(c.ids["h1"], Y, water_l=3300)
    n = notes(c)
    assert "water_only" in n and "water_down" not in n
    w = n["water_only"]
    assert [h["name"] for h in w["houses"]] == ["1동"] and "수당 음수" in w["houses"][0]["facts"][0] and w["houses"][0]["facts"][-1] == "사료·폐사는 평소와 같음"
    edit(c.ids["h1"], Y, feed_kg=1700, mortality=60)
    n = notes(c)
    assert n["sick_combo"]["level"] == "danger"
    assert not {"water_only", "eat_less", "feed_down", "mort_up", "ai_mort"} & set(n)
    assert next(iter(n)) == "sick_combo"  # 급한 것부터


def test_ai_report_rule_matches_official_criterion(c):
    edit(c.ids["h2"], Y, mortality=25)
    n = notes(c)
    assert n["ai_mort"]["level"] == "danger" and "배" in n["ai_mort"]["houses"][0]["facts"][0] and "mafra.go.kr" in n["ai_mort"]["source_url"]
    edit(c.ids["h2"], Y, mortality=5)
    assert "ai_mort" not in notes(c)  # 잘못 적은 것을 고치면 사라진다


def test_weather_changes_the_advice(c):
    """같은 음수 감소도 몹시 추운 날이면 결빙부터 보라고 한다. 예보만으로도 대비 조언이 나온다."""
    edit(c.ids["h1"], Y, water_l=3300)
    sky(c.ids["farm"], d1=(-9, 0, -12, 10), d0=(2, 8, -2, 10), n1=(-9, 0, -12, 60), n2=(-9, 0, -12, 10))
    db = SessionLocal()
    for r in db.query(AdviceRule).filter(AdviceRule.code.in_(("frozen_water", "wx_coldsnap"))):
        r.months = []  # 시험하는 달과 상관없이
    A.rules_of(db, c.ids["a"])
    for r in db.query(AdviceRule).filter(AdviceRule.code.in_(("frozen_water", "wx_coldsnap"))):
        r.months = []
    db.commit()
    db.close()
    n = notes(c)
    assert "frozen_water" in n and "water_only" not in n
    assert n["frozen_water"]["houses"][0]["facts"][1] == "사료·폐사는 평소와 같음" or "그날 바깥 최저 -9℃" in " ".join(n["frozen_water"]["houses"][0]["facts"])
    assert "전날보다 11℃ 낮음" in n["wx_coldsnap"]["houses"][0]["facts"][0] and n["wx_coldsnap"]["houses"][0]["id"] is None
    assert "wx_wind" in n


def test_forgotten_things(c):
    """빠뜨린 칸, 똑같이 옮겨 적은 산란수, 앞날과 안 맞는 수수, 비어 있는 어제 일보."""
    edit(c.ids["h1"], Y, water_l=None, bird_count=15000)
    db = SessionLocal()
    for i in (1, 2, 3):
        r = db.query(DailyRecord).filter(DailyRecord.house_id == c.ids["h2"], DailyRecord.date == T - D(days=i)).one()
        r.egg_xl, r.egg_crack = 17900, 180
    db.commit()
    db.close()
    n = notes(c)
    assert "음수" in n["rec_items"]["houses"][0]["facts"][0] and n["rec_items"]["group"] == "care"
    assert "rec_count" in n and n["rec_same"]["houses"][0]["name"] == "2동"
    db = SessionLocal()
    db.query(DailyRecord).filter(DailyRecord.house_id == c.ids["h2"], DailyRecord.date == Y).delete()
    db.commit()
    db.close()
    assert [h["name"] for h in notes(c)["rec_gap"]["houses"]] == ["2동"]


def test_answer_rest_and_return(c):
    """답하면 며칠 쉬고, 더 나빠지거나 다른 동에서 나오면 다시 말한다."""
    edit(c.ids["h1"], Y, water_l=3900)
    w = notes(c)["water_only"]
    h = H(c, "주")
    assert c.put(f"/api/advice/{w['id']}/answer", headers=H(c, "열람"), json={"answer": "ok"}).status_code == 403
    assert c.put(f"/api/advice/{w['id']}/answer", headers=H(c, "수의"), json={"answer": "ok"}).status_code == 403
    assert c.put(f"/api/advice/{w['id']}/answer", headers=h, json={"answer": "found", "note": "필터 막힘"}).json()["answer"] == "found"
    assert notes(c)["water_only"]["answer_note"] == "필터 막힘"
    edit(c.ids["h2"], Y, water_l=3900)  # 다른 동에서도 나오면 답이 풀린다
    n = notes(c)["water_only"]
    assert n["answer"] is None and len(n["houses"]) == 2
    db = SessionLocal()  # 이틀 전에 답한 것으로 옮겨 두면 오늘은 쉰다
    x = db.get(AdviceNote, n["id"])
    x.day = x.first_on = T - D(days=2)
    x.answer = "ok"
    db.commit()
    db.close()
    assert "water_only" not in notes(c)
    edit(c.ids["h1"], Y, water_l=2000)  # 훨씬 나빠지면 쉬는 중이라도 그 동만 다시
    n = notes(c)["water_only"]
    assert n["level"] == "danger" and [h["name"] for h in n["houses"]] == ["1동"]


def test_result_is_measured(c):
    """며칠 뒤 그 동의 값이 평소로 돌아왔는지 기록으로 잰다."""
    db = SessionLocal()
    day = T - D(days=6)
    for h, later in ((c.ids["h1"], None), (c.ids["h2"], 3300)):
        db.query(DailyRecord).filter(DailyRecord.house_id == h, DailyRecord.date == day).update({"water_l": 3300})
        if later:
            db.query(DailyRecord).filter(DailyRecord.house_id == h, DailyRecord.date > day).update({"water_l": later})
    db.commit()
    farm = db.get(Farm, c.ids["farm"])
    made = A.refresh(db, farm, day)[0]
    n = next(x for x in made if x.code == "water_only")
    assert n.check_days == 1 and len(n.houses) == 2
    assert A.check(db, farm, T) >= 1
    got = {x["house"]: x["status"] for x in n.result["houses"]}
    assert got == {"1동": "recovered", "2동": "same"} and n.result["status"] == "same"
    db.close()


def test_who_sees_what(c):
    """돈 이야기는 농장주만. 동 담당은 맡은 동만 보고, 남의 동이 섞인 조언에는 답하지 못한다. 다른 컨설팅사는 못 본다."""
    edit(c.ids["h1"], Y, water_l=3300)
    edit(c.ids["h2"], Y, water_l=3300)
    db = SessionLocal()
    set_prices(db, db.get(Farm, c.ids["farm"]), feed_price=5000)  # 이미 손익분기 아래
    db.commit()
    db.close()
    own = notes(c)
    assert own["cull"]["level"] == "warn"
    for who in ("담당", "수의"):
        assert not {"prices", "cull"} & set(notes(c, who))
    w = notes(c, "담당")["water_only"]
    assert [h["name"] for h in w["houses"]] == ["1동"] and w["can_answer"] is False
    assert c.put(f"/api/advice/{w['id']}/answer", headers=H(c, "담당"), json={"answer": "ok"}).status_code == 403
    assert c.get(f"/api/farms/{c.ids['farm']}/advice", headers=H(c, "남")).status_code == 403
    o = c.get("/api/advice/overview", headers=H(c, "수의")).json()["farms"]
    assert o[0]["farm"] == "가나농장" and not {"prices", "cull"} & {n["code"] for n in o[0]["notes"]}
    assert c.get("/api/advice/overview", headers=H(c, "남")).json()["farms"] == []
    assert c.get("/api/advice/rules", headers=H(c, "주")).status_code == 403


def test_vet_edits_rule(c):
    """수의사가 고친 기준이 바로 쓰이고, 되돌릴 수 있고, 시험해 볼 수 있다. 다른 컨설팅사 규칙은 그대로다."""
    h = H(c, "수의")
    edit(c.ids["h1"], Y, temp_max=27, humidity=45)
    assert "house_hot" not in notes(c)
    rules = {r["code"]: r for r in c.get("/api/advice/rules", headers=h).json()["rules"]}
    r = rules["house_hot"]
    body = {k: r[k] for k in ("title", "group", "level", "why", "house_kind", "months", "min_days", "quiet_days", "source", "enabled")} | {"todo": "팬 확인", "conditions": [{"m": "temp_max", "op": ">=", "v": 26}]}
    assert c.put(f"/api/advice/rules/{r['id']}", headers=H(c, "직원"), json=body).status_code == 403
    assert c.put(f"/api/advice/rules/{r['id']}", headers=H(c, "남"), json=body).status_code == 404
    x = c.put(f"/api/advice/rules/{r['id']}", headers=h, json=body).json()
    assert x["changed"] and x["reviewed_at"]
    assert notes(c)["house_hot"]["todo"] == ["팬 확인"]
    p = c.post("/api/advice/preview", headers=h, json=body).json()
    assert p["total"] == 1 and p["episodes"][0]["house"] == "1동"
    assert c.post(f"/api/advice/rules/{r['id']}/reset", headers=h).json()["changed"] is False
    assert "house_hot" not in notes(c)
    other = {r["code"]: r for r in c.get("/api/advice/rules", headers=H(c, "남")).json()["rules"]}
    assert other["house_hot"]["id"] != r["id"] and other["house_hot"]["conditions"][0]["v"] == 30
    new = {**body, "title": "새 규칙", "conditions": [{"m": "temp_max", "op": ">=", "v": 25}, {"m": "humidity", "op": ">=", "v": 40}]}
    made = c.post("/api/advice/rules", headers=h, json=new).json()
    assert made["origin"] == "consultant" and made["code"] in notes(c)
    assert c.post("/api/advice/rules", headers=h, json={**new, "conditions": [{"m": "cull_days", "op": "<=", "v": 30}]}).status_code == 422  # 손익은 컨설팅사가 볼 수 없다
    assert c.delete(f"/api/advice/rules/{made['id']}", headers=h).json()["ok"] and c.delete(f"/api/advice/rules/{r['id']}", headers=h).status_code == 400


def test_entry_warning_uses_db_rule(c):
    """일보를 저장한 직후의 확인도 같은 규칙표의 값을 쓴다."""
    url, h = f"/api/farms/{c.ids['farm']}/houses/{c.ids['h1']}/daily/{T.isoformat()}", H(c, "주")
    codes = lambda: [w["code"] for w in c.put(url, headers=h, json={"mortality": 9, "water_l": 4000}).json()["warnings"]]  # noqa: E731
    assert codes() == []
    db = SessionLocal()
    r = db.query(AdviceRule).filter(AdviceRule.code == "mortality_spike", AdviceRule.consultancy_id == c.ids["a"]).one()
    r.conditions = [{"m": "mort_ratio", "op": ">=", "v": 1.3}]
    db.commit()
    db.close()
    assert codes() == ["mortality_spike"]


def test_morning_sends_one_bell(c):
    edit(c.ids["h1"], Y, water_l=3300)
    db = SessionLocal()
    assert A.morning(db, T) == 1 and A.morning(db, T) == 0
    n = db.query(Notification).filter(Notification.kind == "advice_daily").one()
    assert n.data["title"].startswith("급수 라인") and n.data["house"] == "1동"
    db.close()


def test_heat_index():
    """Hy-Line 식: 0.6 × 건구 + 0.4 × 습구 (℉). 습도 100%면 건구와 습구가 같다."""
    assert abs(thi(25, 100) - 77) < 0.6
    assert thi(33, 40) < thi(33, 70) and 76 <= thi(30, 60) < 82


def test_default_notes_in_english(c):
    """기본 문구와 근거는 영어 화면에서 영어로 나온다."""
    import re

    from app.advice_en import EN, texts
    from app.advice_rules import DEFAULT_RULES

    for r in DEFAULT_RULES:
        assert len(EN[r["code"]][2]) == len(r["todo"].split("\n") if r["todo"] else []), r["code"]
        assert all(x in texts() for x in (r["title"], *([r["why"]] if r["why"] else []), r["source"])), r["code"]
    edit(c.ids["h1"], Y, water_l=3300)
    edit(c.ids["h2"], Y, mortality=25, egg_weight=None, temp_max=None)
    out = c.get(f"/api/farms/{c.ids['farm']}/advice", headers={**H(c, "주"), "Accept-Language": "en"}).json()
    left = [x for n in out["notes"] for x in (n["title"], n["why"], n["source"], *n["todo"], *(f for h in n["houses"] for f in h["facts"])) if re.search("[가-힣]", x)]
    assert not left, left


def test_ignored_reminder_rests(c):
    """급하지 않은 메모는 사흘 내리 답이 없으면 규칙의 쉬는 날만큼 떼어 둔다. 급한 메모는 계속 붙는다."""
    db = SessionLocal()
    farm = db.get(Farm, c.ids["farm"])
    seen = []
    for i in range(12):
        seen.append("disinfect" in {n.code for n in A.refresh(db, farm, T + D(days=i))[0]})
        db.commit()
    db.close()
    assert seen == [True] * 3 + [False] * 7 + [True] * 2
