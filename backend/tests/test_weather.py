"""기상 위험 엔진: 날씨 받기(가짜 API), 규칙 구간, 농장 주의, 경험 후보 만들기."""
import os

os.environ.setdefault("DATABASE_URL", "sqlite:///./test_bansuk.db")
import datetime as dt

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db import Base
from app.models import Consultancy, DailyRecord, Farm, House, User, WeatherCase, WeatherDay
from app.security import consultancy_scope
from app.services import weather as W
from app.services import weather_engine as E

TODAY = dt.date(2026, 12, 21)


@pytest.fixture(autouse=True)
def _scope():
    with consultancy_scope(None):
        yield


def hourly(days: dict[dt.date, tuple[float, float, float, float]]):
    """날짜 → (기온, 습도, 이슬점, 시간당 비) 로 하루 24시간을 같은 값으로 채운 가짜 응답."""
    h = {"time": [], "temperature_2m": [], "relative_humidity_2m": [], "dew_point_2m": [], "precipitation": [], "wind_speed_10m": []}
    for d, (t, rh, dew, p) in sorted(days.items()):
        for hr in range(24):
            h["time"].append(f"{d.isoformat()}T{hr:02d}:00")
            h["temperature_2m"].append(t + (3 if 12 <= hr <= 16 else -2 if hr < 6 else 0))
            h["relative_humidity_2m"].append(rh)
            h["dew_point_2m"].append(dew)
            h["precipitation"].append(p)
            h["wind_speed_10m"].append(5.0)
    return {"hourly": h}


def weather_for(day: dt.date):
    """12/10~12/16 비가 이어지고 습도 높음 (겨울 고습 구간), 12/23부터 다시 예보. 나머지는 맑고 건조."""
    if dt.date(2026, 12, 10) <= day <= dt.date(2026, 12, 16) or day >= dt.date(2026, 12, 23):
        return (4.0, 93.0, 3.2, 0.6)
    return (2.0, 60.0, -5.0, 0.0)


def fake_fetch(url, params):
    if "archive" in url:
        s, e = dt.date.fromisoformat(params["start_date"]), dt.date.fromisoformat(params["end_date"])
    else:
        s, e = TODAY - dt.timedelta(days=params["past_days"]), TODAY + dt.timedelta(days=params["forecast_days"] - 1)
    days = {}
    d = s
    while d <= e:
        days[d] = weather_for(d)
        d += dt.timedelta(days=1)
    return hourly(days)


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    s = Session(engine, expire_on_commit=False, autoflush=False)  # 운영 세션과 같게
    c = Consultancy(name="반석")
    s.add(c)
    s.flush()
    f = Farm(name="농장", consultancy_id=c.id, region="충남 논산", contract_type="program")
    vet = User(name="원장", role="bansuk_vet", consultancy_id=c.id, pin_hash="x")
    s.add_all([f, vet])
    s.flush()
    h = House(farm_id=f.id, name="1동")
    s.add(h)
    s.flush()
    d = TODAY - dt.timedelta(days=60)
    while d <= TODAY:
        dead = 40 if dt.date(2026, 12, 12) <= d <= dt.date(2026, 12, 18) else 10  # 고습 구간에 폐사 늘어남
        s.add(DailyRecord(farm_id=f.id, house_id=h.id, date=d, bird_count=100000, mortality=dead))
        d += dt.timedelta(days=1)
    s.commit()
    return s


def test_daily_from_hourly():
    out = W.daily_from_hourly(hourly({dt.date(2026, 12, 1): (4.0, 90.0, 3.0, 0.5)})["hourly"])
    d = out[dt.date(2026, 12, 1)]
    assert d["t_min"] == 2.0 and d["t_max"] == 7.0 and d["rh_mean"] == 90.0 and d["precip_mm"] == 12.0 and d["precip_hours"] == 24


def test_sync_outlook_and_learn(db):
    r = W.sync(db, TODAY, fake_fetch)
    assert r["points"] == 1 and not r["failed"]
    farm = db.scalar(select(Farm))
    assert W.point_of(farm)[3]  # 지도 위치가 없어 도 중심
    fc = db.scalars(select(WeatherDay).where(WeatherDay.forecast.is_(True))).all()
    assert fc and min(w.date for w in fc) == TODAY + dt.timedelta(days=1)
    o = E.outlook(db, farm, TODAY)
    by = {(w["rule"]["code"], w["phase"]) for w in o["warnings"]}
    assert ("winter_damp", "soon") in by  # 12/23부터 예보
    assert ("winter_damp", "after") in by  # 12/16에 끝난 구간 (1주 안)
    a = E.alerts(db, farm, TODAY)
    assert any(x["kind"] == "weather" and "겨울 장기 강우" in x["title"] and "12/23부터 예보" in x["detail"] for x in a)
    # 지난 구간(12/10~16)에 폐사가 늘었으므로 확인할 후보가 생긴다 (끝난 지 8일 넘어야 하므로 날짜를 옮겨 다시)
    assert E.learn(db, TODAY + dt.timedelta(days=10)) == 1
    c = db.scalar(select(WeatherCase))
    assert c.status == "review" and c.start == dt.date(2026, 12, 10) and c.summary["farm"]["ratio"] >= 3
    assert E.learn(db, TODAY + dt.timedelta(days=10)) == 0  # 같은 구간은 다시 만들지 않음
    c.status = "confirmed"
    db.commit()
    o = E.outlook(db, farm, TODAY)
    w = next(x for x in o["warnings"] if x["rule"]["code"] == "winter_damp")
    assert w["evidence"]["confirmed"] == 1 and w["farm_cases"]


def test_rule_runs_need_consecutive_days(db):
    rule = E.rules_of(db, db.scalar(select(Consultancy)).id)[0]
    assert rule.code == "winter_damp"
    days = [WeatherDay(point="x", date=dt.date(2026, 12, 1) + dt.timedelta(days=i), t_min=1, t_max=6, t_mean=4, rh_mean=92, dew_mean=3)
            for i in (0, 1, 3, 4, 5)]  # 12/3이 빠져 2일 + 3일
    rs = E.runs(rule, days)
    assert len(rs) == 1 and rs[0][0].date == dt.date(2026, 12, 4)
