"""날씨 모으기 — 기상 위험 엔진의 재료.

- 출처: Open-Meteo (열쇠 없이 쓰는 공개 날씨 API). 지난 2년은 재분석 자료(archive), 최근·앞으로 7일은 예보 API.
  나중에 기상청 API 열쇠를 받으면 같은 표(WeatherDay)에 source="kma" 로 넣으면 된다.
- 지점: 농장 위치(지도에서 정한 위경도)를 0.1° 격자(약 10km)로 묶는다. 위치가 없으면 시·도 중심.
- 시간별 값을 받아 하루 값(최저·최고·평균 기온, 평균·최고 습도, 평균 이슬점, 강수량·강수 시간, 최대 풍속)으로 줄인다.
- 알림 반복(reminders.loop)에서 3시간마다 maybe_sync. 처음 보는 지점은 지난 2년을 한 번에 채운다.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
import time
import urllib.parse
import urllib.request
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..geo import REGION_CENTER, region_key
from ..models import DailyRecord, Farm, WeatherDay

log = logging.getLogger("bansuk")
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
HOURLY = "temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,wind_speed_10m"
BACKFILL_DAYS = 730
EVERY_S = 3 * 3600
_last_run = 0.0


def enabled() -> bool:
    return os.environ.get("BANSUK_WEATHER", "1") not in ("0", "false", "off")


def point_of(farm: Farm) -> tuple[str, float, float, bool] | None:
    """(지점 이름, 위도, 경도, 대략 위치 여부). 위치·지역 모두 모르면 None."""
    if farm.lat is not None and farm.lng is not None:
        lat, lng, rough = round(farm.lat, 1), round(farm.lng, 1), False
    else:
        c = REGION_CENTER.get(region_key(farm.region))
        if not c:
            return None
        lat, lng, rough = round(c[0], 1), round(c[1], 1), True
    return f"{lat:.1f},{lng:.1f}", lat, lng, rough


def weather_farms(db: Session) -> list[Farm]:
    """날씨를 볼 농장: 운영 중이고 일보가 있거나 백신 프로그램 농장."""
    with_records = set(db.scalars(select(DailyRecord.farm_id).distinct()))
    return [f for f in db.scalars(select(Farm).where(Farm.active.is_(True)))
            if f.contract_type != "test_only" or f.id in with_records]


def _get(url: str, params: dict) -> dict:
    q = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{url}?{q}", headers={"User-Agent": "bansuk-farm/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:  # noqa: S310 (정해진 공개 날씨 API 주소)
        return json.loads(r.read().decode())


def daily_from_hourly(h: dict) -> dict[dt.date, dict]:
    """시간별 → 하루 값. 한 날의 값이 절반도 없으면 그날은 뺀다."""
    by = defaultdict(lambda: defaultdict(list))
    times = h.get("time") or []
    for i, t in enumerate(times):
        d = dt.date.fromisoformat(t[:10])
        for k in ("temperature_2m", "relative_humidity_2m", "dew_point_2m", "precipitation", "wind_speed_10m"):
            v = (h.get(k) or [None] * len(times))[i]
            if v is not None:
                by[d][k].append(float(v))
    out = {}
    for d, m in by.items():
        t, rh, dew, p, w = (m[k] for k in ("temperature_2m", "relative_humidity_2m", "dew_point_2m", "precipitation", "wind_speed_10m"))
        if len(t) < 12:
            continue
        out[d] = {
            "t_min": round(min(t), 1), "t_max": round(max(t), 1), "t_mean": round(sum(t) / len(t), 1),
            "rh_mean": round(sum(rh) / len(rh), 1) if rh else None, "rh_max": round(max(rh), 1) if rh else None,
            "dew_mean": round(sum(dew) / len(dew), 1) if dew else None,
            "precip_mm": round(sum(p), 1) if p else None, "precip_hours": float(sum(1 for x in p if x >= 0.1)) if p else None,
            "wind_max": round(max(w), 1) if w else None,
        }
    return out


def store(db: Session, point: str, days: dict[dt.date, dict], forecast_from: dt.date | None, source: str = "open-meteo") -> int:
    """하루 값을 넣거나 고친다. forecast_from 이후 날은 예보로 표시."""
    db.flush()  # 앞서 넣은(재분석) 줄도 찾게 (운영 DB 세션은 자동 flush를 끈다)
    have = {w.date: w for w in db.scalars(select(WeatherDay).where(WeatherDay.point == point, WeatherDay.date.in_(list(days))))}
    now = dt.datetime.utcnow()
    for d, vals in days.items():
        w = have.get(d) or WeatherDay(point=point, date=d)
        for k, v in vals.items():
            setattr(w, k, v)
        w.forecast = bool(forecast_from and d >= forecast_from)
        w.source, w.fetched_at = source, now
        db.add(w)
    return len(days)


def sync_point(db: Session, point: str, lat: float, lng: float, today: dt.date | None = None, fetch=_get) -> int:
    today = today or dt.date.today()
    n = 0
    first = db.scalar(select(func.min(WeatherDay.date)).where(WeatherDay.point == point, WeatherDay.forecast.is_(False)))
    if first is None or first > today - dt.timedelta(days=BACKFILL_DAYS - 30):
        start, end = today - dt.timedelta(days=BACKFILL_DAYS), today - dt.timedelta(days=6)
        data = fetch(ARCHIVE_URL, {"latitude": lat, "longitude": lng, "start_date": start.isoformat(), "end_date": end.isoformat(),
                                   "hourly": HOURLY, "timezone": "Asia/Seoul"})
        n += store(db, point, daily_from_hourly(data.get("hourly") or {}), None, "open-meteo-archive")
    data = fetch(FORECAST_URL, {"latitude": lat, "longitude": lng, "hourly": HOURLY, "past_days": 10, "forecast_days": 7,
                                "timezone": "Asia/Seoul"})
    n += store(db, point, daily_from_hourly(data.get("hourly") or {}), today + dt.timedelta(days=1))
    db.commit()
    return n


def sync(db: Session, today: dt.date | None = None, fetch=_get) -> dict:
    """모든 농장 지점의 날씨를 받고, 지난 날씨 구간과 폐사를 맞춰 경험 후보를 만든다."""
    points = {}
    for f in weather_farms(db):
        p = point_of(f)
        if p:
            points[p[0]] = p
    done, failed = 0, []
    for key, (_, lat, lng, _rough) in points.items():
        try:
            done += sync_point(db, key, lat, lng, today, fetch)
        except Exception as e:  # noqa: BLE001 — 한 지점이 안 되어도 나머지는 받는다
            db.rollback()
            failed.append(key)
            log.warning("날씨 받기 실패 %s: %s", key, e)
    from .weather_engine import learn

    found = learn(db, today)
    return {"points": len(points), "days": done, "failed": failed, "cases": found}


def maybe_sync(db: Session) -> None:
    global _last_run
    if not enabled() or time.time() - _last_run < EVERY_S:
        return
    _last_run = time.time()
    from . import monitor

    with monitor.track("weather"):
        sync(db)


def series(db: Session, point: str, start: dt.date, end: dt.date) -> list[WeatherDay]:
    return list(db.scalars(select(WeatherDay).where(WeatherDay.point == point, WeatherDay.date >= start, WeatherDay.date <= end)
                           .order_by(WeatherDay.date)))


if __name__ == "__main__":  # python -m app.services.weather  (지금 바로 받기)
    from ..db import SessionLocal

    with SessionLocal() as s:
        print(sync(s))
