"""'사양기록부' 양식 (계사마다 '사양관리' 시트와 '생산' 시트가 따로 있는 통합문서).

시트
- 'N동 사양관리YYMMDD' : 입식일(YYMMDD)부터 하루 한 줄. A 날짜, E 도태, F 폐사, H 수수(암탉), I/J 내부 최고/최저,
  K 내부 습도, L/M 외부 최고/최저, N 사료 입고, P 사료 종류, Q 사료 섭취 kg, S 물 L, U 점등, V 기록, W 환기·가스,
  X 약품, Y 개체 건강기록(체중 메모 포함)
- 'N동 생산' : A 날짜, C 왕란, D 혈란/파기, E 유정란, F 중소란, G 오란, H 산란수(=C~G), I 난중

이 농장의 운영 방식 (원본에서 확인)
- 병아리는 1동(육추·육성사)에 한 번에 들이고, 약 13주 뒤 산란동 2~3곳으로 나눠 옮긴다 (예: '1동 →3동으로 6000수 이동').
- 산란동 사양관리 시트는 육성 기간 기록을 1동에서 복사해 와서 시작한다. 그래서 산란동 시트에서는
  '수수를 손으로 다시 적은 마지막 날'(이동일)부터가 그 동의 기록이다. 그 전은 1동 육성 기록으로 한 번만 넣는다.
- 일부 생산 시트는 연도가 1년 앞서 적혀 있다 (계군 입식보다 산란이 먼저인 것처럼 보임). 이 경우 1년을 더해 맞추고 알린다.
매크로·수식은 실행하지 않고 저장된 값만 읽는다. 수식 여부는 수식 통합문서로 구별한다.
"""
from __future__ import annotations

import datetime as dt
import re
from collections import defaultdict
from dataclasses import dataclass, field

import openpyxl

from .sayang import DayRow

FEED_SHEET = re.compile(r"^(\d+)동\s*사양관리\s*([\d.]+)\.?$")
PROD_SHEET = re.compile(r"^(\d+)동\s*생산$")
REARING_HOUSE = "1동"
LIGHT_RANGE = re.compile(r"(\d{1,2}):(\d{2})\s*[-~]\s*(\d{1,2}):(\d{2})")
LIGHT_HOURS = re.compile(r"(\d+(?:\.\d+)?)\s*시간")
# '체중체크 평균:1,019g 87%' — 현장에서 '체증'으로도 적고, 천 단위 쉼표를 쓰며, 뒤에 균일도(%)를 붙인다
BW_RE = re.compile(r"체[중증][^\d]{0,12}(\d{1,2},\d{3}|\d{2,4})(\.\d+)?\s*g(?:\s*(\d{2,3}(?:\.\d+)?)\s*%)?")


@dataclass
class Report:
    houses: set[str] = field(default_factory=set)
    rows: int = 0
    months: list[str] = field(default_factory=list)
    flocks: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    lay_over_100: list[tuple[str, str, float]] = field(default_factory=list)
    skipped_sheets: list[str] = field(default_factory=list)


def _num(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.strip().replace(",", ""))
        except ValueError:
            return None
    return None


def _typed(c) -> bool:
    v = c.value
    return v is not None and not (isinstance(v, str) and v.startswith("="))


def _date(v):
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    return None


def _placed(code: str) -> dt.date | None:
    digits = re.sub(r"\D", "", code)
    try:
        return dt.datetime.strptime(digits[:6], "%y%m%d").date()
    except ValueError:
        return None


def _light(v) -> float | None:
    if not isinstance(v, str):
        x = _num(v)
        return x if x and 0 < x <= 24 else None
    m = LIGHT_RANGE.search(v)
    if m:
        a = int(m.group(1)) + int(m.group(2)) / 60
        b = int(m.group(3)) + int(m.group(4)) / 60
        h = b - a if b > a else b + 24 - a
        return round(h, 2) if 0 < h <= 24 else None
    m = LIGHT_HOURS.search(v)
    return float(m.group(1)) if m and 0 < float(m.group(1)) <= 24 else None


def _text(v) -> str | None:
    if isinstance(v, str):
        s = re.sub(r"\s+", " ", v).strip()
        return s if s and not s.startswith("#") else None
    return None


def _feed_rows(ws, wsf) -> list[dict]:
    """사양관리 시트 → 기록이 있는 날만 [{row, date, values, typed_h}]."""
    out = []
    for r in range(3, ws.max_row + 1):
        d = _date(ws[f"A{r}"].value)
        if not d:
            continue
        feed = _num(ws[f"Q{r}"].value)
        typed = any(_typed(wsf[f"{c}{r}"]) for c in ("E", "F", "I", "J", "K", "S")) or bool(feed)
        if not typed:
            continue
        v: dict = {}
        h = _num(ws[f"H{r}"].value)
        if h is not None:
            v["bird_count"] = int(round(h))
        for col, key in (("E", "cull"), ("F", "mortality")):
            x = _num(ws[f"{col}{r}"].value)
            if x is not None and _typed(wsf[f"{col}{r}"]):
                v[key] = int(round(x))
        for col, key in (("I", "temp_max"), ("J", "temp_min"), ("K", "humidity"), ("L", "out_temp_max"), ("M", "out_temp_min")):
            x = _num(ws[f"{col}{r}"].value)
            if x is not None and _typed(wsf[f"{col}{r}"]):
                v[key] = x
        fin = _num(ws[f"N{r}"].value)
        if fin and fin > 0 and _typed(wsf[f"N{r}"]):
            v["feed_in_kg"] = fin
        ft = _text(ws[f"P{r}"].value)
        if ft:
            v["feed_type"] = ft[:40]
        if feed and feed > 0:
            v["feed_kg"] = feed
        w = _num(ws[f"S{r}"].value)
        if w and w > 0:
            v["water_l"] = w
        lh = _light(ws[f"U{r}"].value)
        if lh:
            v["light_hours"] = lh
        health = _text(ws[f"Y{r}"].value)
        if health:
            m = BW_RE.search(health)
            if m:
                v["body_weight"] = float(m.group(1).replace(",", "") + (m.group(2) or ""))
                if m.group(3) and 30 <= float(m.group(3)) <= 100:
                    v["uniformity"] = float(m.group(3))
        memo = []
        for col, lab in (("V", "기록"), ("X", "약품"), ("Y", "건강"), ("W", "환기")):
            t = _text(ws[f"{col}{r}"].value)
            if t:
                memo.append(f"[{lab}] {t}")
        if memo:
            v["memo"] = " ".join(memo)[:1000]
        out.append({"row": r, "date": d, "values": v, "typed_h": _typed(wsf[f"H{r}"]) and h is not None, "h": h})
    return out


def _transfer_start(rows: list[dict]) -> dt.date | None:
    """수수를 손으로 다시 적으며 30% 넘게 줄어든 마지막 날 = 이 동으로 옮겨 온 날."""
    last = None
    prev = None
    for x in rows:
        h = x["h"]
        if h is not None and prev and x["typed_h"] and h < prev * 0.7:
            last = x["date"]
        if h is not None:
            prev = h
    return last


def parse_workbook(path: str) -> tuple[list[DayRow], Report]:
    wb = openpyxl.load_workbook(path, data_only=True, keep_vba=False)
    wf = openpyxl.load_workbook(path, data_only=False, keep_vba=False)
    rep = Report()
    feed_sheets: dict[str, list[tuple[dt.date, str]]] = defaultdict(list)
    prod_sheets: dict[str, str] = {}
    for name in wb.sheetnames:
        n = name.strip()
        m = FEED_SHEET.match(n)
        if m and _placed(m.group(2)):
            feed_sheets[f"{m.group(1)}동"].append((_placed(m.group(2)), name))
            continue
        m = PROD_SHEET.match(n)
        if m:
            prod_sheets[f"{m.group(1)}동"] = name
    if not feed_sheets:
        raise ValueError("'N동 사양관리YYMMDD' 시트가 없습니다")

    by_house: dict[str, dict[dt.date, dict]] = defaultdict(dict)  # 동 → 날짜 → values
    rearing_batches: dict[dt.date, tuple[str, list[dict]]] = {}  # 입식일 → (복사본을 가져온 동, 행)
    for house, sheets in feed_sheets.items():
        sheets.sort()
        for placed, name in sheets:
            rows = _feed_rows(wb[name], wf[name])
            if not rows:
                continue
            if house == REARING_HOUSE:
                rearing_batches[placed] = (house, rows)
                continue
            start = _transfer_start(rows)
            own = [x for x in rows if start is None or x["date"] >= start]
            before = [x for x in rows if start is not None and x["date"] < start]
            if before and placed not in rearing_batches:
                rearing_batches[placed] = (house, before)
            # 산란동은 현재(가장 최근 입식) 시트만 그 동의 기록
            if (placed, name) != sheets[-1]:
                continue
            for x in own:
                by_house[house][x["date"]] = dict(x["values"])
            rep.flocks.append({"house": house, "placed_on": placed.isoformat(), "from": own[0]["date"].isoformat() if own else None,
                               "start_count": own[0]["values"].get("bird_count") if own else None, "kind": "laying",
                               "last": own[-1]["date"].isoformat() if own else None, "sheet": name})
    # 1동 육성 기록: 1동 시트가 있으면 그것, 없으면 산란동 시트 앞부분(복사본)을 한 번만
    for placed, (src, rows) in sorted(rearing_batches.items()):
        if rows and src != REARING_HOUSE:
            rep.notes.append(f"{placed:%y%m%d} 계군 육성 기록은 1동 시트가 없어 {src} 시트의 이동 전 기록으로 1동에 넣었습니다 ({len(rows)}일)")
        for x in rows:
            if x["date"] not in by_house[REARING_HOUSE]:
                by_house[REARING_HOUSE][x["date"]] = dict(x["values"])
        if rows:
            rep.flocks.append({"house": REARING_HOUSE, "placed_on": placed.isoformat(), "from": rows[0]["date"].isoformat(),
                               "start_count": rows[0]["values"].get("bird_count"), "kind": "rearing", "last": rows[-1]["date"].isoformat()})

    # 생산 시트: 날짜로 합친다. 연도가 어긋난 시트는 1년 더해 맞춘다.
    current = {f["house"]: f for f in rep.flocks if f["kind"] == "laying"}
    for house, name in prod_sheets.items():
        ws, wsf = wb[name], wf[name]
        flock = current.get(house)
        prod = []
        for r in range(4, ws.max_row + 1):
            d = _date(ws[f"A{r}"].value)
            total = _num(ws[f"H{r}"].value) or 0
            if not d or total <= 0:
                continue
            prod.append((d, r, total))
        if not prod or not flock:
            continue
        placed = dt.date.fromisoformat(flock["placed_on"])
        shift = 0
        if prod[0][0] < placed + dt.timedelta(weeks=14):
            if placed + dt.timedelta(weeks=14) <= prod[0][0].replace(year=prod[0][0].year + 1) <= placed + dt.timedelta(weeks=30):
                shift = 1
                rep.notes.append(f"{name}: 날짜 연도가 계군 입식보다 앞서 1년을 더해 맞췄습니다 "
                                 f"({prod[0][0]:%Y-%m-%d} → {prod[0][0].replace(year=prod[0][0].year + 1):%Y-%m-%d})")
            else:
                rep.notes.append(f"{name}: 산란 날짜가 계군({flock['placed_on']} 입식)과 맞지 않아 넣지 않았습니다")
                continue
        for d, r, total in prod:
            if shift:
                try:
                    d = d.replace(year=d.year + shift)
                except ValueError:  # 2월 29일
                    d = d.replace(year=d.year + shift, day=28)
            if flock["from"] and d < dt.date.fromisoformat(flock["from"]):
                continue
            v = by_house[house].setdefault(d, {})
            for col, key in (("C", "egg_jumbo"), ("D", "egg_blood"), ("E", "egg_fertile"), ("F", "egg_smallmed"), ("G", "egg_dirty")):
                x = _num(ws[f"{col}{r}"].value)
                v[key] = int(round(x)) if x is not None else 0
            ew = _num(ws[f"I{r}"].value)
            if ew and 20 < ew < 100 and _typed(wsf[f"I{r}"]):
                v["egg_weight"] = ew
            birds = v.get("bird_count")
            if birds:
                lay = total / birds * 100
                if lay > 100:
                    rep.lay_over_100.append((d.isoformat(), house, lay))

    days: list[DayRow] = []
    months: set[str] = set()
    for house, rows in by_house.items():
        rep.houses.add(house)
        for d, v in sorted(rows.items()):
            if v:
                days.append(DayRow(date=d, house=house, values=v))
                months.add(f"{d.year}-{d.month:02d}")
    rep.rows = len(days)
    rep.months = sorted(months)
    if rep.lay_over_100:
        hs = sorted({h for _, h, _ in rep.lay_over_100}, key=lambda x: int(re.sub(r"\D", "", x) or 0))
        rep.notes.append(f"산란율 100% 초과 {len(rep.lay_over_100)}일 ({', '.join(hs)}). 산란수 집계 시점이나 수수(분모)를 확인하세요")
    days.sort(key=lambda x: (int(re.sub(r"\D", "", x.house) or 0), x.date))
    return days, rep
