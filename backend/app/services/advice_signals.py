"""아침 조언의 재료: 농장·계사마다 '어제 어땠나, 오늘·앞으로 날씨가 어떤가, 무엇이 밀렸나'를 이름 붙은 숫자로 모은다.

규칙(AdviceRule)은 이 이름들로만 조건을 쓴다. 여기에는 '얼마면 위험하다' 같은 기준을 두지 않는다 — 기준은 모두 규칙에 있다.
    생산일보  마지막 기록일의 값과 그 앞 7일 평균, 계사별 평소 범위(services/stats), 비교 기준의 범위(services/references)
    날씨     농장 지점의 오늘 값과 앞 3일 예보 (services/weather)
    일정·기록 접종, 휴약, 소독, 사료 재고, 부검, 빠진 일보
값을 알 수 없으면 None 이고, None 은 어떤 조건에도 맞지 않는다 (모르는 것을 정상이나 이상으로 보지 않는다).
"""
from __future__ import annotations

import datetime as dt
import math
from collections import defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import BiosecurityLog, DailyRecord, EggShipment, Farm, NecropsyCase, OfficialOutbreak, WeatherDay
from . import stats
from .flocks import age_days
from .metrics import compute, total_eggs
from .references import band, standard

D = dt.timedelta
# 이름: (화면 이름, 단위, 묶음, 지난 기록으로 시험할 수 있나)
METRICS: dict[str, tuple[str, str, str, bool]] = {
    "lay": ("산란율", "%", "산란", True),
    "lay_level": ("산란율 경보 (0 평소, 1 주의, 2 위험)", "", "산란", True),
    "lay_drop": ("산란율 하락 (7일 평균 대비)", "%", "산란", True),
    "lay_drift": ("산란율이 서서히 떨어짐 (1이면 해당)", "", "산란", True),
    "lay_short": ("산란율이 기준 범위보다 낮은 폭", "%p", "산란", True),
    "light_cut": ("점등이 줄어든 시간", "시간", "산란", True),
    "crack": ("파란·깨진 알 비율", "%", "계란", True),
    "crack_rise": ("파란 비율 증가 (7일 평균 대비)", "%p", "계란", True),
    "dirty": ("오란 비율", "%", "계란", True),
    "dirty_rise": ("오란 비율 증가 (7일 평균 대비)", "%p", "계란", True),
    "mort": ("폐사", "수", "폐사", True),
    "mort_level": ("폐사 경보 (0 평소, 1 주의, 2 위험)", "", "폐사", True),
    "mort_ratio": ("폐사 (7일 평균의 배수)", "배", "폐사", True),
    "water_level": ("음수 감소 경보 (0 평소, 1 주의, 2 위험)", "", "물·사료", True),
    "water_drop": ("음수 감소 (7일 평균 대비)", "%", "물·사료", True),
    "water_rise": ("음수 증가 (7일 평균 대비)", "%", "물·사료", True),
    "feed_level": ("사료 감소 경보 (0 평소, 1 주의, 2 위험)", "", "물·사료", True),
    "feed_drop": ("사료 감소 (7일 평균 대비)", "%", "물·사료", True),
    "feed_low": ("사료 재고가 농장이 정한 일수보다 적음 (1이면 해당)", "", "물·사료", False),
    "feed_over": ("쓴 사료가 재고보다 많은 양", "kg", "물·사료", False),
    "temp_max": ("계사 최고온도", "℃", "계사 환경", True),
    "temp_min": ("계사 최저온도", "℃", "계사 환경", True),
    "humidity": ("계사 습도", "%", "계사 환경", True),
    "house_thi": ("계사 열 스트레스 지수", "", "계사 환경", True),
    "age_days": ("일령", "일", "계군", True),
    "age_weeks": ("주령", "주", "계군", True),
    "weigh_gap": ("마지막 체중 측정 뒤 지난 날", "일", "계군", True),
    "weight_short": ("체중이 기준 범위보다 모자란 비율", "%", "계군", True),
    "uniformity": ("균일도", "%", "계군", True),
    "wx_tmax": ("일보 날 최고기온", "℃", "날씨", True),
    "wx_tmin": ("일보 날 최저기온", "℃", "날씨", True),
    "wx_tmax_next": ("오늘부터 3일 최고기온", "℃", "날씨", True),
    "wx_tmin_next": ("오늘부터 3일 최저기온", "℃", "날씨", True),
    "wx_fall": ("앞 이틀 아침 기온이 전날보다 떨어지는 폭", "℃", "날씨", True),
    "wx_fall_to": ("그날 아침 최저기온", "℃", "날씨", True),
    "wx_thi_next": ("오늘부터 3일 바깥 열 스트레스 지수", "", "날씨", True),
    "wx_wind_next": ("오늘부터 3일 최대 풍속", "km/h", "날씨", True),
    "wx_rain_next": ("오늘부터 3일 하루 최대 강수량", "mm", "날씨", True),
    "hpai_near": ("같은 시·군 고병원성 AI 발생 (최근 3주)", "건", "방역", False),
    "hpai_region": ("같은 시·도 고병원성 AI 발생 (최근 3주)", "건", "방역", False),
    "disinfect_gap": ("마지막 소독 기록 뒤 지난 날", "일", "방역", False),
    "vaccine_in": ("다음 접종까지 남은 날", "일", "일정", False),
    "vaccine_over": ("접종이 밀린 날", "일", "일정", False),
    "withdrawal_left": ("휴약이 끝날 때까지 남은 날", "일", "일정", False),
    "case_wait": ("농장이 확인할 부검", "건", "일정", False),
    "record_gap": ("일보가 비어 있는 날 (어제까지)", "일", "일보", False),
    "missing_items": ("늘 적던 칸인데 빠진 수", "칸", "일보", True),
    "same_eggs": ("산란수가 똑같이 적힌 날", "일", "일보", True),
    "count_gap": ("수수가 앞날과 맞지 않는 수", "수", "일보", True),
    "stopped": ("사료·산란 기록이 이틀째 없음 (1이면 해당)", "", "일보", False),
    "egg_short": ("출하가 생산보다 많은 양", "판", "일보", False),
    "cull_days": ("손익분기까지 남은 날", "일", "수익", False),
    "price_missing": ("빠진 단가", "개", "수익", False),
}
LEVELS = {"lay_level": "lay", "water_level": "water", "feed_level": "feed", "mort_level": "mort"}
# 같은 계사에서 같은 이야기를 두 번 하지 않도록 묶는 계열
FAMILY = {"lay": "lay", "lay_level": "lay", "lay_drop": "lay", "lay_drift": "lay", "lay_short": "lay", "light_cut": "light", "crack": "crack", "crack_rise": "crack",
          "dirty": "dirty", "dirty_rise": "dirty", "mort": "mort", "mort_level": "mort", "mort_ratio": "mort", "water_level": "water", "water_drop": "water",
          "water_rise": "water", "feed_level": "feed", "feed_drop": "feed", "feed_low": "stock", "feed_over": "stock", "temp_max": "hot", "house_thi": "hot",
          "temp_min": "chill", "humidity": "damp", "weight_short": "weight", "uniformity": "weight", "weigh_gap": "weigh", "wx_thi_next": "wx_heat",
          "wx_fall": "wx_cold", "wx_wind_next": "wx_wind", "wx_rain_next": "wx_rain", "hpai_near": "hpai", "hpai_region": "hpai",
          "vaccine_in": "vaccine_in", "vaccine_over": "vaccine_over"}
# 빠졌는지 볼 생산일보 칸
ITEMS = {"feed_kg": "사료", "water_l": "음수", "mortality": "폐사", "egg_weight": "난중", "temp_max": "최고온도", "temp_min": "최저온도", "humidity": "습도"}
STATE = {k for k, v in METRICS.items() if not v[3]}
MONEY = {"cull_days", "price_missing"}  # 농장주에게만


def _avg(xs) -> float | None:
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def _n(v: float, d: int = 0) -> str:
    return f"{v:,.{d}f}"


def md(d: dt.date) -> str:
    return f"{d.month}/{d.day}"


def thi(t_c: float, rh: float) -> float:
    """산란계 열 스트레스 지수 = 0.6 × 건구온도 + 0.4 × 습구온도 (℉). Hy-Line 기술자료의 식. 습구온도는 Stull(2011) 근사."""
    rh = min(100.0, max(5.0, rh))
    w = (t_c * math.atan(0.151977 * math.sqrt(rh + 8.313659)) + math.atan(t_c + rh) - math.atan(rh - 1.676331)
         + 0.00391838 * rh ** 1.5 * math.atan(0.023101 * rh) - 4.686035)
    f = lambda c: c * 9 / 5 + 32  # noqa: E731
    return 0.6 * f(t_c) + 0.4 * f(w)


def _rh(t: float, dew: float) -> float:
    e = lambda x: math.exp(17.625 * x / (243.04 + x))  # noqa: E731
    return min(100.0, 100 * e(dew) / e(t))


def _bad(r: DailyRecord, keys: tuple[str, ...]) -> float | None:
    """총 산란 가운데 keys 규격의 비율. 적지 않았으면 None."""
    vals = [r.egg(k) for k in keys]
    tot = total_eggs(r)
    return sum(v or 0 for v in vals) / tot * 100 if tot and any(v is not None for v in vals) else None


def diary(r: DailyRecord, before: list[DailyRecord]) -> tuple[dict, dict, dict]:
    """하루치 생산일보를 앞 기록과 견준 값, 그 근거 글, 결과 확인용 (값, 평소 값).

    before: 같은 계군의 앞 기록 (날짜 오름차순). 산란·폐사·사료·음수 비교는 앞 7일 평균 (농식품부 AI 신고 기준과 같은 창)."""
    v: dict = {}
    txt: dict[str, str] = {}
    base: dict[str, tuple[float, float]] = {}
    week = [x for x in before if r.date - D(days=7) <= x.date < r.date]
    c, cw = compute(r), [compute(x) for x in week]
    lay, lays = c["lay_rate"], [x["lay_rate"] for x in cw if x["lay_rate"] is not None and x["lay_rate"] <= 100]
    if lay is not None:
        v["lay"] = lay
        txt["lay"] = f"산란율 {lay:.1f}%"
        if lay <= 100 and len(lays) >= 3 and (a := _avg(lays)):
            v["lay_drop"] = (1 - lay / a) * 100
            txt["lay_drop"] = f"산란율 {lay:.1f}%, 지난 7일 평균 {a:.1f}%"
            base["lay"] = (lay, a)
    for key, k, name, unit, d in (("water", "water_per_bird_ml", "수당 음수", "mL", 0), ("feed", "feed_per_bird_g", "수당 사료", "g", 0)):
        x, prev = c[k], [y[k] for y in cw if y[k]]
        if x and len(prev) >= 3 and (a := _avg(prev)):
            v[f"{key}_drop"] = (1 - x / a) * 100
            t = f"{name} {_n(x, d)}{unit}, 지난 7일 평균 {_n(a, d)}{unit}"
            txt[f"{key}_drop"] = t
            if key == "water":
                v["water_rise"] = (x / a - 1) * 100
                txt["water_rise"] = t
            base[key] = (x, a)
    if r.mortality is not None:
        v["mort"] = r.mortality
        txt["mort"] = f"폐사 {r.mortality:,}수"
        prev = [x.mortality for x in week if x.mortality is not None]
        if len(prev) >= 3 and (a := _avg(prev)) >= 1:  # 평소 하루 1수가 안 되면 배수는 뜻이 없다
            v["mort_ratio"] = r.mortality / a
            txt["mort_ratio"] = f"폐사 {r.mortality:,}수, 지난 7일 평균 {a:.1f}수의 {r.mortality / a:.1f}배"
        if prev:
            base["mort"] = (r.mortality, _avg(prev))
    for key, ks, name in (("crack", ("crack", "broken"), "파란·깨진 알"), ("dirty", ("dirty",), "오란")):
        x = _bad(r, ks)
        if x is None:
            continue
        v[key] = x
        txt[key] = f"{name} {x:.1f}%"
        prev = [y for y in (_bad(z, ks) for z in week) if y is not None]
        if len(prev) >= 3:
            a = _avg(prev)
            v[f"{key}_rise"] = x - a
            txt[key] = txt[f"{key}_rise"] = f"{name} {x:.1f}%, 지난 7일 평균 {a:.1f}%"
            base[key] = (x, a)
    for k, name in (("temp_max", "계사 최고"), ("temp_min", "계사 최저")):
        if getattr(r, k) is not None:
            v[k] = getattr(r, k)
            txt[k] = f"{name} {v[k]:.1f}℃"
    if r.humidity:
        v["humidity"] = r.humidity
        txt["humidity"] = f"계사 습도 {r.humidity:.0f}%"
        if r.temp_max is not None:
            v["house_thi"] = thi(r.temp_max, r.humidity)
            txt["house_thi"] = f"계사 {r.temp_max:.1f}℃, 습도 {r.humidity:.0f}% (열 스트레스 지수 {v['house_thi']:.0f})"
    if r.uniformity:
        v["uniformity"] = r.uniformity
        txt["uniformity"] = f"균일도 {r.uniformity:.0f}%"
    # 기록 자체의 이상
    hist = [x for x in before if x.date >= r.date - D(days=14)]
    gone = [n for k, n in ITEMS.items() if getattr(r, k) is None and len(hist) >= 7 and sum(getattr(x, k) is not None for x in hist) >= 0.8 * len(hist)]
    v["missing_items"] = len(gone)
    txt["missing_items"] = f"{md(r.date)} 일보에 빠진 칸: {', '.join(gone)}"
    eggs, same = total_eggs(r), 1
    for x in reversed(before):
        if not eggs or x.date != r.date - D(days=same) or total_eggs(x) != eggs:
            break
        same += 1
    v["same_eggs"] = same if eggs else 0
    txt["same_eggs"] = f"{same}일 내리 산란수가 {eggs or 0:,}개로 똑같습니다"
    p = before[-1] if before and before[-1].date == r.date - D(days=1) else None
    if p and p.bird_count and r.bird_count and not r.bird_count_manual:
        want = p.bird_count - (r.mortality or 0) - (r.cull or 0) - (r.shipped or 0)
        v["count_gap"] = abs(r.bird_count - want)
        txt["count_gap"] = f"{md(r.date)} 수수 {r.bird_count:,}수, 앞날 수수에서 폐사·도태를 빼면 {want:,}수"
    return v, txt, base


class Signals:
    """한 농장의 재료. 기록은 한 번만 읽고 날짜별로 값을 낸다 (오늘 조언과 '지난 기록으로 시험'이 같은 계산을 쓴다)."""

    def __init__(self, db: Session, farm: Farm, today: dt.date, past: int = 0):
        from .farmops import economics
        from .references import resolver
        from .weather import point_of

        self.db, self.farm, self.today = db, farm, today
        self.eco = economics(db, farm.id)
        self.cfg = stats.settings_of(self.eco.alert_settings)
        self.refs = resolver(db, farm)
        last = (db.query(func.max(DailyRecord.date)).filter(DailyRecord.farm_id == farm.id, DailyRecord.date <= today,
                                                            (DailyRecord.feed_kg.isnot(None)) | (DailyRecord.mortality.isnot(None)) | (DailyRecord.egg_xl.isnot(None))
                                                            | (DailyRecord.egg_l.isnot(None)) | (DailyRecord.egg_pass.isnot(None))).scalar())
        self.as_of: dt.date | None = last
        self.items = stats.current_houses(db, farm, last or today, lookback=110 + past)
        self.points: dict[int, dict] = {}
        for it in self.items:
            self.points[it["house"].id] = stats.house_metrics(it, self.refs, self.cfg) if it["recs"] else {}
        p = point_of(farm)
        rows = (db.query(WeatherDay).filter(WeatherDay.point == p[0], WeatherDay.date >= today - D(days=past + 2), WeatherDay.date <= today + D(days=4)).all()) if p else []
        self.wx = {w.date: w for w in rows}

    # ---------- 계사 ----------
    def house(self, it: dict, day: dt.date) -> tuple[dict, dict, dict] | None:
        """그날 일보로 낸 값. 그날 기록이 없으면 None."""
        recs = [r for r in it["recs"] if r.date <= day]
        if not recs or recs[-1].date != day:
            return None
        r, before = recs[-1], recs[:-1]
        v, txt, base = diary(r, before)
        flock, laying, cfg = it["flock"], it["house"].kind == "laying", self.cfg
        days = age_days(flock, day)
        v["age_days"], v["age_weeks"] = days, days // 7
        txt["age_days"] = txt["age_weeks"] = f"{days // 7}주령 ({days}일령)"
        if not laying:
            for k in ("lay", "lay_drop", "crack", "crack_rise", "dirty", "dirty_rise"):
                v.pop(k, None)
        # 계사별 평소 범위 판정 (민감도와 끄기는 농장 경보 설정을 따른다)
        iso = day.isoformat()
        res = {}
        for m, a in self.points[it["house"].id].items():
            pts = [p for p in a["points"] if p["date"] <= iso]
            if a["mode"] == "off":
                for k in [k for k in v if k == m or k.startswith(f"{m}_")]:
                    v.pop(k)
                continue
            if not pts or pts[-1]["date"] != iso or ("expected" not in pts[-1] and not pts[-1].get("flag")):
                continue
            f = pts[-1].get("flag")
            v[f"{m}_level"] = 2 if f == "danger" else 1 if f == "warn" else 0
            if m == "lay":
                v["lay_drift"] = 1 if f == "drift" else 0
            res[m] = {**a, "points": pts}
        for a in stats.alerts_for({**it, "recs": recs}, res, day, cfg):
            k = {"lay": "lay_level", "lay_drift": "lay_drift", "water": "water_level", "feed_intake": "feed_level", "mort": "mort_level", "light": "light_cut"}.get(a["kind"])
            if k:
                txt[k] = f"{a['title']}. {a['detail']}".rstrip(". ")
        if laying and cfg["light"] != "off" and (x := stats.light_now(recs, day, cfg)):
            v["light_cut"] = x["before"] - x["after"]
        cur = self.refs.of(flock, it["house"].id)
        wk = days / 7
        if laying and v.get("lay") is not None and v["lay"] <= 100:
            lo = band(cur, "lay", wk)[0]
            if lo is not None:  # 범위가 있는 기준일 때만. 고정 폭은 쓰지 않는다
                v["lay_short"] = lo - v["lay"]
                txt["lay_short"] = f"{days // 7}주령 {cur.name}: 아래쪽 {lo:.1f}%, 가운데 {standard(cur, 'lay', wk):.1f}%, 지금 {v['lay']:.1f}%"
        weighed = [x for x in recs if x.body_weight]
        if weighed:
            w = weighed[-1]
            v["weigh_gap"] = (day - w.date).days
            txt["weigh_gap"] = f"마지막 체중 측정 {md(w.date)}"
            wa = age_days(flock, w.date) / 7
            lo = band(cur, "body_weight", wa)[0]
            if lo and v["weigh_gap"] <= 7:
                v["weight_short"] = (1 - w.body_weight / lo) * 100
                txt["weight_short"] = f"체중 {w.body_weight:,.0f}g ({md(w.date)}), {wa:.0f}주령 기준 아래쪽 {lo:,.0f}g"
        return v, txt, base

    # ---------- 날씨 ----------
    def weather(self, day: dt.date, diary_day: dt.date | None = None) -> tuple[dict, dict]:
        """day 아침에 보는 날씨. 일보 날 기온은 일보의 값과 함께 볼 때(더워서 덜 먹었나, 얼어서 못 마셨나) 쓴다."""
        v, txt = {}, {}
        w = self.wx.get(diary_day) if diary_day else None
        ahead = [self.wx[day + D(days=i)] for i in range(3) if day + D(days=i) in self.wx]
        if w:
            for k, a, n in (("wx_tmax", w.t_max, "바깥 최고"), ("wx_tmin", w.t_min, "바깥 최저")):
                if a is not None:
                    v[k] = a
                    txt[k] = f"그날 {n} {a:.0f}℃"
        if not ahead:
            return v, txt

        def top(key, get, fn, text):
            xs = [(get(x), x) for x in ahead if get(x) is not None]
            if xs:
                a, x = fn(xs, key=lambda y: y[0])
                v[key] = a
                txt[key] = f"{'오늘' if x.date == day else md(x.date)} {text.format(a)}"
        top("wx_tmax_next", lambda x: x.t_max, max, "최고 {:.0f}℃ 예보")
        top("wx_tmin_next", lambda x: x.t_min, min, "최저 {:.0f}℃ 예보")
        top("wx_wind_next", lambda x: x.wind_max, max, "최대 풍속 {:.0f}km/h 예보")
        top("wx_rain_next", lambda x: x.precip_mm, max, "비 {:.0f}mm 예보")
        top("wx_thi_next", lambda x: thi(x.t_max, _rh(x.t_max, x.dew_mean)) if x.t_max is not None and x.dew_mean is not None else None, max, "바깥 열 스트레스 지수 {:.0f} 예상")
        falls = []
        for i in (1, 2):
            a, b = self.wx.get(day + D(days=i - 1)), self.wx.get(day + D(days=i))
            if a and b and a.t_min is not None and b.t_min is not None:
                falls.append((a.t_min - b.t_min, b))
        if falls:
            a, b = max(falls, key=lambda x: x[0])
            v["wx_fall"], v["wx_fall_to"] = a, b.t_min
            txt["wx_fall"] = f"{md(b.date)} 아침 {b.t_min:.0f}℃, 전날보다 {a:.0f}℃ 낮음"
        return v, txt

    # ---------- 지금 상태 (오늘만) ----------
    def state(self) -> tuple[dict, dict, dict[int, dict], dict[int, dict]]:
        """농장 값·글, 계사별 값·글: 일정, 밀린 기록, 재고처럼 지난날로 되돌려 볼 수 없는 것."""
        from .farmops import cull_point, feed_stock, price_gaps
        from .records import active_withdrawals
        from .vaccines import schedule

        db, farm, today = self.db, self.farm, self.today
        fv, ft = {}, {}
        hv: dict[int, dict] = defaultdict(dict)
        ht: dict[int, dict] = defaultdict(dict)
        yesterday = today - D(days=1)
        for it in self.items:
            hid, recs = it["house"].id, it["recs"]
            last = recs[-1].date if recs else None
            tail = recs[-2:]
            stopped = len(tail) == 2 and last == self.as_of and all(not r.feed_kg and not total_eggs(r) for r in tail)
            hv[hid]["stopped"] = int(stopped)
            if stopped:
                ht[hid]["stopped"] = f"{md(tail[0].date)}부터 산란·사료 기록이 없습니다"
                continue
            begin = last or it["loc"].from_date - D(days=1)
            gap = (yesterday - begin).days
            hv[hid]["record_gap"] = max(0, gap)
            ht[hid]["record_gap"] = f"마지막 기록 {md(last)}" if last else "기록이 아직 없습니다"
            fs = feed_stock(db, it["house"], [r for r in recs if r.date >= today - D(days=70)], self.eco.feed_alert_days)
            if fs:
                hv[hid]["feed_low"] = int(bool(fs["alert"]))
                if fs["days_left"] is not None:
                    ht[hid]["feed_low"] = f"사료 약 {fs['days_left']:.1f}일분 남음 (재고 {fs['stock_kg']:,}kg, 하루 {fs['daily_use_kg']:,}kg)"
                if fs["short_kg"] > 0:
                    hv[hid]["feed_over"] = fs["short_kg"]
                    ht[hid]["feed_over"] = f"재고를 잰 {fs['checked_on'][5:].replace('-', '/')} 뒤로 쓴 사료가 재고보다 {fs['short_kg']:,}kg 많습니다"
            due = []
            for s in schedule(db, it["flock"], today):
                if s["status"] in ("done", "optional") or not s["vaccine"]:
                    continue
                due.append((dt.date.fromisoformat(s["planned"]), s["vaccine"]["name"]))
            due += self._planned(it["flock"].id)
            soon = sorted(x for x in due if x[0] >= today)
            late = sorted(x for x in due if today - D(days=14) <= x[0] < today)
            if soon:
                hv[hid]["vaccine_in"] = (soon[0][0] - today).days
                ht[hid]["vaccine_in"] = f"{md(soon[0][0])} " + ", ".join(dict.fromkeys(n for d, n in soon if d == soon[0][0]))
            if late:
                hv[hid]["vaccine_over"] = (today - late[0][0]).days
                ht[hid]["vaccine_over"] = ", ".join(dict.fromkeys(f"{n} (예정 {md(d)})" for d, n in late))
            c = cull_point(db, self.eco, it["house"], recs)
            if c:
                hv[hid]["cull_days"] = c["days"]
                ht[hid]["cull_days"] = f"손익분기 산란율 {c['breakeven']:.1f}%, 지금 추세 주당 {c['slope_week']:+.2f}%p"
        for w in active_withdrawals(db, farm.id, today):
            for hid in w["house_ids"]:
                if hv[hid].get("withdrawal_left", -1) < w["days_left"]:
                    hv[hid]["withdrawal_left"] = w["days_left"]
                    ht[hid]["withdrawal_left"] = f"{w['medicine']} {'투약 중' if w['dosing'] else '휴약 중'}, {md(dt.date.fromisoformat(w['until']))}까지"
        last = db.query(func.max(BiosecurityLog.date)).filter(BiosecurityLog.farm_id == farm.id, BiosecurityLog.kind == "disinfect").scalar()
        fv["disinfect_gap"] = (today - last).days if last else 999
        ft["disinfect_gap"] = f"마지막 소독 기록 {md(last)}" if last else "소독 기록이 아직 없습니다"
        n = db.query(func.count(NecropsyCase.id)).filter(NecropsyCase.farm_id == farm.id, NecropsyCase.awaiting == "farm", NecropsyCase.status != "done").scalar()
        fv["case_wait"] = n
        ft["case_wait"] = f"부검 {n}건이 농장 확인을 기다립니다"
        miss = price_gaps(db, self.eco)
        fv["price_missing"] = len(miss)
        ft["price_missing"] = "빠진 단가: " + ", ".join(miss[:4]) + (" 외" if len(miss) > 4 else "")
        self._eggs(fv, ft)
        self._hpai(fv, ft)
        return fv, ft, hv, ht

    def _planned(self, flock_id: int) -> list[tuple[dt.date, str]]:
        from ..models import PlannedVaccination, Vaccination, Vaccine

        q = (self.db.query(PlannedVaccination.planned_on, Vaccine.name).outerjoin(Vaccine, Vaccine.id == PlannedVaccination.vaccine_id)
             .outerjoin(Vaccination, Vaccination.planned_id == PlannedVaccination.id)
             .filter(PlannedVaccination.flock_id == flock_id, Vaccination.id.is_(None)))
        return [(d, n or "접종") for d, n in q]

    def _eggs(self, fv: dict, ft: dict) -> None:
        """출하를 적기 시작한 날부터 출하가 생산보다 많으면 어느 한쪽이 빠졌거나 두 번 적혔다."""
        ships = self.db.query(func.min(EggShipment.date), func.sum(EggShipment.trays)).filter(EggShipment.farm_id == self.farm.id, EggShipment.date <= self.today).one()
        if not ships[0]:
            return
        made = sum(total_eggs(r) or 0 for r in self.db.query(DailyRecord).filter(DailyRecord.farm_id == self.farm.id, DailyRecord.date >= ships[0] - D(days=7), DailyRecord.date <= self.today)) / 30
        fv["egg_short"] = max(0.0, float(ships[1] or 0) - made)  # 첫 출하 전 한 주 생산까지 쳐 주고도 모자랄 때만
        ft["egg_short"] = f"{md(ships[0])} 뒤 출하가 생산보다 {fv['egg_short']:,.0f}판 많습니다"

    def _hpai(self, fv: dict, ft: dict) -> None:
        from .official_outbreaks import split_place

        places = [split_place(x) for x in (self.farm.address, self.farm.region) if x]
        sido = next((p[0] for p in places if p[0]), None)
        gun = next((p[1] for p in places if p[1]), None)
        if not sido:
            return
        rows = (self.db.query(OfficialOutbreak).filter(OfficialOutbreak.poultry.is_(True), OfficialOutbreak.disease == "hpai", OfficialOutbreak.sido == sido,
                                                       OfficialOutbreak.occurred_on >= self.today - D(days=21), OfficialOutbreak.occurred_on <= self.today)
                .order_by(OfficialOutbreak.occurred_on.desc()).all())
        near = [x for x in rows if gun and x.sigungu == gun]
        fv["hpai_region"], fv["hpai_near"] = len(rows), len(near)
        for k, xs in (("hpai_region", rows), ("hpai_near", near)):
            if xs:
                ft[k] = f"최근 3주 {xs[0].sido} {(xs[0].sigungu or '') if k == 'hpai_near' else ''} {len(xs)}건, 마지막 {md(xs[0].occurred_on)} {xs[0].sigungu or ''}".replace("  ", " ")
