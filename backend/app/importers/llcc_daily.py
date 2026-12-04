"""산란실용계 사양일보 양식 (계군 하나 = 통합문서 하나, 항목별 시트에 하루 한 줄).

시트마다 5행(0부터 셈)부터 날짜가 한 줄씩이고, 열은 '동별 묶음 → 합계 묶음' 순서다.
동 이름(1동, 2동 …)은 머리글 행에서 찾으므로 동 수가 달라도 읽힌다.
  도폐     동별 (폐사, 도태) 쌍 · 수탉 (폐사, 도태) 쌍 · 동별 '현재수수' (4행 = 편입 수수)
  산란     동별 10칸: 쌍란 왕란 특란 대란 중란 소란 경란 등외란 파란 합계
  사료     동별 12칸: 수당 칠평 총급이 수당누적 총량누적 H.H개당 회사명 사료명 전일재고 금일입고 재고조정 금일재고
  난에체점 난중(동, 칠평 쌍) · 체중 · 균일도 (동별 열)
  집음온   동별 음수(금일음수) · 실외온도 최저/최고 · 실내온도 동별 최저/최고
수식으로 채워 둔 앞날짜 줄(아직 기록 안 한 날)은 산란·폐사 값이 없으므로 버린다.
계산 열(산란율, 칠평, 누적, 표준)은 읽지 않는다. 등외란은 '무대(규격 외)'로 넣는다.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field

from .sayang import DayRow

GRADES = ["egg_double", "egg_jumbo", "egg_xl", "egg_l", "egg_m", "egg_s", "egg_light", "egg_mudae", "egg_broken"]
GRADE_LABELS = ["쌍란", "왕란", "특란", "대란", "중란", "소란", "경란", "등외란", "파란"]
HOUSE = re.compile(r"^(\d+)동")
FIRST_ROW = 5
XLS_OK = True  # 예전 엑셀(.xls)도 그대로 올릴 수 있다


@dataclass
class Report:
    houses: set[str] = field(default_factory=set)
    rows: int = 0
    months: list[str] = field(default_factory=list)
    flocks: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    lay_over_100: list[tuple[str, str, float]] = field(default_factory=list)
    skipped_sheets: list[str] = field(default_factory=list)

    def text(self) -> str:
        return f"동 {sorted(self.houses)} · {self.rows}줄 · 월 {len(self.months)}개"


class _Book:
    """xls(xlrd)·xlsx(openpyxl) 모두 같은 방식으로 읽는다: cell(sheet, r, c) 0부터."""

    def __init__(self, path: str):
        self.xls = path.lower().endswith(".xls")
        if self.xls:
            import xlrd

            self.wb = xlrd.open_workbook(path, on_demand=True)
            self.names = self.wb.sheet_names()
        else:
            import openpyxl

            self.wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
            self.names = self.wb.sheetnames
        self._cache: dict[str, list[list]] = {}

    def rows(self, name: str) -> list[list]:
        if name in self._cache:
            return self._cache[name]
        out: list[list] = []
        if self.xls:
            import xlrd

            sh = self.wb.sheet_by_name(name)
            for r in range(sh.nrows):
                row = []
                for c in range(sh.ncols):
                    v = sh.cell_value(r, c)
                    if sh.cell_type(r, c) == xlrd.XL_CELL_DATE:
                        try:
                            v = xlrd.xldate_as_datetime(v, self.wb.datemode)
                        except Exception:  # noqa: BLE001
                            v = None
                    elif sh.cell_type(r, c) in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK, xlrd.XL_CELL_ERROR):
                        v = None
                    row.append(v)
                out.append(row)
            self.wb.unload_sheet(name)
        else:
            for row in self.wb[name].iter_rows(values_only=True):
                out.append(list(row))
        self._cache[name] = out
        return out


def _norm(v) -> str:
    return re.sub(r"\s+", "", str(v)) if v is not None else ""


def _num(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    try:
        return float(s)
    except ValueError:
        return None


def _date(v):
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    return None


def _at(row: list, c: int):
    return row[c] if c < len(row) else None


def _house_cols(head: list, start: int = 0, stop: int | None = None) -> list[tuple[str, int]]:
    """머리글 한 줄에서 'N동' 이 처음 나오는 열들."""
    out = []
    for c in range(start, stop if stop is not None else len(head)):
        m = HOUSE.match(_norm(_at(head, c)))
        if m:
            out.append((f"{m.group(1)}동", c))
    return out


def parse_workbook(path: str) -> tuple[list[DayRow], Report]:
    bk = _Book(path)
    rep = Report()
    need = {"도폐", "산란"}
    if not need <= set(bk.names):
        raise ValueError("'도폐'·'산란' 시트가 있는 산란실용계 사양일보 양식이 아닙니다")

    # --- 산란: 동별 10칸 묶음. 4행에 품목 이름, 3행에 동 이름 (묶음 가운데쯤)
    egg = bk.rows("산란")
    g4 = [_norm(x) for x in egg[4]]
    blocks: list[int] = [c for c in range(len(g4)) if g4[c] == "쌍란" and g4[c + 1: c + 10] == GRADE_LABELS[1:] + ["합계"]]
    egg_houses: list[tuple[str, int]] = []
    for b in blocks:
        hs = _house_cols(egg[3], b, b + 10)
        if hs:  # 합계 묶음은 동 이름이 없다
            egg_houses.append((hs[0][0], b))
    if not egg_houses:
        raise ValueError("'산란' 시트에서 동별 품목 열을 찾지 못했습니다")

    # --- 도폐: 3행에 동 이름(폐사 열 위), 4행 폐사/도태. 암탉 묶음이 먼저, 수탉 묶음이 뒤
    mort = bk.rows("도폐")
    m2, m3, m4 = mort[2], mort[3], mort[4]
    hen_start = next((c for c in range(len(m2)) if "암탉" in _norm(_at(m2, c))), 5)
    cock_start = next((c for c in range(len(m2)) if "수탉" in _norm(_at(m2, c)) and "도폐사현황" in _norm(_at(m2, c))), None)
    mort_cols: dict[str, dict] = {}
    for hn, c in _house_cols(m3, hen_start, cock_start):
        if _norm(_at(m4, c)) == "폐사":
            mort_cols.setdefault(hn, {})["mortality"] = c
            if _norm(_at(m4, c + 1)) == "도태":
                mort_cols[hn]["cull"] = c + 1
    if cock_start is not None:
        for hn, c in _house_cols(m3, cock_start, cock_start + 12):
            if _norm(_at(m4, c)) == "폐사" and hn in mort_cols:
                mort_cols[hn]["male_mortality"] = c
    # 현재수수: 3행 '현재수수', 그 왼쪽 가까이에 동 이름. 4행 값 = 편입 수수
    birds_col: dict[str, int] = {}
    start_count: dict[str, float] = {}
    for c in range(len(m3)):
        if _norm(_at(m3, c)) == "현재수수" and "암탉" in _norm(_at(m2, c)):
            left = _house_cols(m3, max(0, c - 4), c) or _house_cols(m2, max(0, c - 4), c)
            if left:
                hn = left[-1][0]
                birds_col[hn] = c
                if _num(_at(m4, c)):
                    start_count[hn] = _num(_at(m4, c))

    # --- 사료: 3행 동 이름(묶음의 6번째쯤), 4행 '수당'으로 묶음 시작
    feed = bk.rows("사료") if "사료" in bk.names else []
    feed_cols: dict[str, dict] = {}
    if feed:
        f4 = [_norm(x) for x in feed[4]]
        starts = [c for c in range(len(f4)) if f4[c] == "수당" and _at(f4, c + 2) == "총급이"]
        for s in starts:
            hs = _house_cols(feed[3], s, s + 12)
            if not hs:
                continue
            cols = {}
            for c in range(s, min(s + 12, len(f4))):
                key = {"총급이": "feed_kg", "회사명": "feed_brand", "사료명": "feed_type", "금일입고": "feed_in_kg"}.get(f4[c])
                if key:
                    cols[key] = c
            feed_cols[hs[0][0]] = cols

    # --- 난에체점: 2행 구역 이름(난중/체중/균일도), 3행 동 이름
    ew = bk.rows("난에체점") if "난에체점" in bk.names else []
    ew_cols: dict[str, dict] = {}
    if ew:
        sec = ""
        for c in range(5, len(ew[3])):
            s2 = _norm(_at(ew[2], c))
            if s2:
                sec = "egg_weight" if s2.startswith("난중") else "body_weight" if s2.startswith("체중") else \
                    "uniformity" if s2.startswith("균일도") else ""
            m = HOUSE.match(_norm(_at(ew[3], c)))
            if sec and m:
                ew_cols.setdefault(f"{m.group(1)}동", {}).setdefault(sec, c)

    # --- 집음온: 음수(동 이름은 2행), 실외온도, 실내온도(동 이름 3행)
    wt = bk.rows("집음온") if "집음온" in bk.names else []
    wt_cols: dict[str, dict] = {}
    out_cols: dict[str, int] = {}
    if wt:
        w2, w3 = wt[2], wt[3]
        cur = None
        water_zone = False
        for c in range(5, len(w3)):
            s2, s3 = _norm(_at(w2, c)), _norm(_at(w3, c))
            m2_ = HOUSE.match(s2)
            if m2_:
                cur = f"{m2_.group(1)}동"
            if "음수" in s2:
                water_zone = True
            if s3 == "금일음수" and cur and water_zone:
                wt_cols.setdefault(cur, {})["water_l"] = c
            if s2.startswith("실외온도"):
                out_cols = {"out_temp_min": c, "out_temp_max": c + 1}
        # 실내온도: 3행 'N동' 아래 4행 '최저', 다음 칸 '최고'
        inside = next((c for c in range(len(w2)) if _norm(_at(w2, c)).startswith("실내온도")), None)
        if inside is not None:
            for hn, c in _house_cols(w3, inside, inside + 12):
                if _norm(_at(wt[4], c)) == "최저" or _norm(_at(w3, c)) != "":
                    wt_cols.setdefault(hn, {})["temp_min"] = c
                    wt_cols[hn]["temp_max"] = c + 1

    def take(sheet: list, r: int, c: int | None, positive: bool = True):
        if c is None or r >= len(sheet):
            return None
        v = _num(_at(sheet[r], c))
        if v is None or (positive and v <= 0):
            return None
        return v

    # 시간 열이 날짜로 읽히는 1899-12-31 같은 값은 버린다
    days: list[DayRow] = []
    placed: dict[str, dt.date] = {}
    first_last: dict[str, list] = {}
    for r in range(FIRST_ROW, len(egg)):
        d = _date(_at(egg[r], 0))
        if not d or d.year < 1990:
            continue
        age = _num(_at(egg[r], 3))
        for hn, b in egg_houses:
            vals: dict = {}
            for k, key in enumerate(GRADES):
                v = take(egg, r, b + k)
                if v is not None:
                    vals[key] = v
            mc = mort_cols.get(hn, {})
            for key in ("mortality", "cull", "male_mortality"):
                v = take(mort, r, mc.get(key), positive=False)
                if v is not None:
                    vals[key] = v
            has_record = any(k.startswith("egg_") for k in vals) or "mortality" in vals or "cull" in vals
            if not has_record:
                continue  # 아직 안 적은 날(수식만 채운 앞날짜 줄)
            bc = take(mort, r, birds_col.get(hn))
            if bc:
                vals["bird_count"] = bc
            fc = feed_cols.get(hn, {})
            for key in ("feed_kg", "feed_in_kg"):
                v = take(feed, r, fc.get(key))
                if v is not None:
                    vals[key] = v
            brand = _at(feed[r], fc["feed_brand"]) if feed and "feed_brand" in fc and r < len(feed) else None
            stage = _at(feed[r], fc["feed_type"]) if feed and "feed_type" in fc and r < len(feed) else None
            ec = ew_cols.get(hn, {})
            for key in ("egg_weight", "body_weight", "uniformity"):
                v = take(ew, r, ec.get(key))
                if v is not None and not (key == "egg_weight" and not 30 <= v <= 90):
                    vals[key] = v
            wc = wt_cols.get(hn, {})
            for key in ("water_l", "temp_min", "temp_max"):
                v = take(wt, r, wc.get(key), positive=key == "water_l")
                if v is not None and (key == "water_l" or -30 < v < 50) and not (key != "water_l" and v == 0):
                    vals[key] = v
            for key, c in out_cols.items():
                v = take(wt, r, c, positive=False)
                if v is not None and -30 < v < 50:
                    vals[key] = v
            if isinstance(brand, str) and brand.strip():
                vals["feed_brand"] = brand.strip()
            if isinstance(stage, str) and stage.strip():
                vals["feed_type"] = stage.strip()
            row = DayRow(date=d, house=hn, values=vals, age_days=int(age) if age else None,
                         feed_brand=vals.get("feed_brand"), feed_stage=vals.get("feed_type"))
            days.append(row)
            rep.houses.add(hn)
            if age and hn not in placed:
                placed[hn] = d - dt.timedelta(days=int(age) - 1)
            fl = first_last.setdefault(hn, [d, d])
            fl[1] = d
    rep.rows = len(days)
    rep.months = sorted({f"{d.date:%Y-%m}" for d in days})
    for hn in sorted(rep.houses, key=lambda h: int(re.sub(r"\D", "", h) or 99)):
        f, l = first_last[hn]
        rep.flocks.append({"house": hn, "placed_on": placed[hn].isoformat() if hn in placed else None,
                           "breed": "LLCC", "hens": int(start_count[hn]) if hn in start_count else None,
                           "first": f.isoformat(), "last": l.isoformat(), "kind": "laying"})
    return days, rep
