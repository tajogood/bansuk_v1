"""사양관리기록부 양식 (동별 시트 한 장에 입식부터 하루 한 줄).

시트 '1동', '2동' … 이 계사별 기록이다. 열 위치는 원본 양식 그대로 (3·4행 머리글로 확인):
  C 날짜 · G 이동(전출 수) · H/I 암 폐사/생존 · J/K 수 폐사/생존
  M 합격란 · N 경란 · O 쌍란 · P 오란 · Q 파란 · R 방란(바닥란, 총산란에 포함되지 않는 위치 분류) · S 총산란(=M~Q)
  V 난중 · Z/AB 암/수 급이 kg · AC 사료 합산 · AD/AE 암/수 음수 · AG 체중(수식이면 보간값이라 버림)
  AJ/AK 온도 최저/최고 · AM/AN 습도 최저/최고 · AP 비고(투약·백신 메모)
변형 양식(동일피에스 등): 합격란 자리에 '대/특란'·'중란' 두 칸이 있고 그 뒤 칸이 모두 밀린다.
  M 대/특란(합격란) · N 중란 · O 경란 · P 쌍란 · Q 오란 · R 파란 · S 방란 · T 총산란 · X 난중
  AE 사료 합산 · AF/AG 암/수 음수 · AI 체중 · AL/AM 온도 · AO/AP 습도 · AR 비고
  시트 3행 머리글로 어느 쪽인지 가려 칸 위치를 고른다 (_layout).
'종합' 시트는 동별 시트를 다시 더한 것이라 실적으로 읽지 않고, 계란 출고(AG)만 따로 읽는다.
매크로·수식은 실행하지 않는다. 저장된 값만 읽고, 체중처럼 수식으로 채운 칸은 수식 통합문서로 구별한다.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field

import openpyxl

from .sayang import DayRow

HOUSE_SHEET = re.compile(r"^(\d+)동$")

# 칸 위치: 기본 양식(논산 등)
BASE = {
    "expect": {"M3": "합격란", "N3": "경란", "O3": "쌍란", "P3": "오란", "Q3": "파란", "R3": "방란", "S3": "총산란", "C4": "날짜"},
    "grades": {"M": "egg_pass", "N": "egg_light", "O": "egg_double", "P": "egg_dirty", "Q": "egg_broken"},
    "floor": "R", "total": "S", "egg_weight": "V", "feed": "AC", "water": ("AD", "AE"), "body": "AG",
    "temp": ("AJ", "AK"), "hum": ("AM", "AN"), "memo": ("L", "AI", "AL", "AO", "AP"),
}
# 대/특란·중란 변형 양식(동일피에스 등): 3행 머리글이 이 값이면 이 칸 위치를 쓴다
WIDE = {
    "expect": {"M3": "대/특란", "N3": "중란", "O3": "경란", "P3": "쌍란", "Q3": "오란", "R3": "파란", "S3": "방란", "T3": "총산란",
               "X3": "난중", "C4": "날짜"},
    "grades": {"M": "egg_pass", "N": "egg_m", "O": "egg_light", "P": "egg_double", "Q": "egg_dirty", "R": "egg_broken"},
    "floor": "S", "total": "T", "egg_weight": "X", "feed": "AE", "water": ("AF", "AG"), "body": "AI",
    "temp": ("AL", "AM"), "hum": ("AO", "AP"), "memo": ("L", "AH", "AK", "AN", "AQ", "AR"),
}
LAYOUTS = (BASE, WIDE)
# 예전 이름 (다른 곳에서 읽을 수 있어 남겨 둔다)
GRADE_COLS = BASE["grades"]
EXPECT = BASE["expect"]


def _head(ws, k: str) -> str:
    return re.sub(r"\s+", "", str(ws[k].value or ""))


def _layout(ws) -> tuple[dict | None, list[str]]:
    """3행 머리글로 양식을 고른다. 맞는 게 없으면 (None, 기본 양식과 다른 칸)."""
    for lay in LAYOUTS:
        if all(_head(ws, k) == re.sub(r"\s+", "", lab) for k, lab in lay["expect"].items()):
            return lay, []
    return None, [k for k, lab in BASE["expect"].items() if _head(ws, k) != lab]


@dataclass
class Report:
    houses: set[str] = field(default_factory=set)
    rows: int = 0
    months: list[str] = field(default_factory=list)
    flocks: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    lay_over_100: list[tuple[str, str, float]] = field(default_factory=list)
    shipments: list[dict] = field(default_factory=list)  # [{date, eggs}] 종합 시트 출고
    skipped_sheets: list[str] = field(default_factory=list)


def _num(v):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip().replace(",", "")
        try:
            return float(s)
        except ValueError:
            return None
    return None


def _typed(cell_f) -> bool:
    """사람이 직접 친 값인지 (수식이 아닌지)."""
    v = cell_f.value
    return v is not None and not (isinstance(v, str) and v.startswith("="))


def _is_err(v) -> bool:
    return isinstance(v, str) and v.startswith("#")


def parse_workbook(path: str) -> tuple[list[DayRow], Report]:
    wb = openpyxl.load_workbook(path, data_only=True, read_only=False)
    wf = openpyxl.load_workbook(path, data_only=False, read_only=False)
    rep = Report()
    days: list[DayRow] = []
    months: set[str] = set()
    found = False
    for ws in wb.worksheets:
        m = HOUSE_SHEET.match(ws.title.strip())
        if not m:
            continue
        L, bad = _layout(ws)
        if L is None:
            rep.skipped_sheets.append(ws.title)
            rep.notes.append(f"{ws.title}: 머리글이 양식과 달라 건너뜀 ({', '.join(bad)})")
            continue
        found = True
        house = ws.title.strip()
        wsf = wf[ws.title]
        rep.houses.add(house)
        # 계군 정보: C2 '250822 하이라인브라운', B3 암 입식, E3 수 입식
        title = str(ws["C2"].value or "").strip()
        tm = re.match(r"(\d{8}|\d{6})\s*(.*)", title)  # '250822 …' 또는 '20260428 …'
        placed = None
        if tm:
            try:
                placed = dt.datetime.strptime(tm.group(1), "%Y%m%d" if len(tm.group(1)) == 8 else "%y%m%d").date()
            except ValueError:
                placed = None
        hens0, males0 = _num(ws["B3"].value), _num(ws["E3"].value)
        if hens0 and hens0 != int(hens0):
            rep.notes.append(f"{house}: 입식 암탉 수가 정수가 아님 ({hens0}). 원본을 확인하세요")
        first_date = last_date = None
        decimal_days = 0
        for r in range(6, ws.max_row + 1):
            d = ws[f"C{r}"].value
            if not isinstance(d, (dt.datetime, dt.date)):
                continue
            d = d.date() if isinstance(d, dt.datetime) else d
            total = _num(ws[f"{L['total']}{r}"].value) or 0
            # 그날 기록이 있는지: 총산란, 직접 친 폐사·물·온도 중 하나라도
            typed = any(_typed(wsf[f"{c}{r}"]) for c in ("H", "J", L["water"][0], *L["temp"], "M", "G"))
            if not total and not typed:
                continue
            v: dict = {}
            hens = _num(ws[f"I{r}"].value)
            if hens is not None:
                if hens != int(hens):
                    decimal_days += 1
                v["bird_count"] = int(round(hens))
            for col, key in (("H", "mortality"), ("J", "male_mortality"), ("G", "shipped")):
                x = _num(ws[f"{col}{r}"].value)
                if x is not None and _typed(wsf[f"{col}{r}"]):
                    v[key] = int(round(x))
            males = _num(ws[f"K{r}"].value)
            if males is not None:
                v["male_count"] = int(round(males))
            if total > 0:
                for col, key in L["grades"].items():
                    x = _num(ws[f"{col}{r}"].value)
                    v[key] = int(round(x)) if x is not None else 0
                fl = _num(ws[f"{L['floor']}{r}"].value)
                if fl is not None:
                    v["egg_floor"] = int(round(fl))
                if hens:
                    lay = total / hens * 100
                    if lay > 100:
                        rep.lay_over_100.append((d.isoformat(), house, lay))
            ew = _num(ws[f"{L['egg_weight']}{r}"].value)
            if ew and 20 < ew < 100:
                v["egg_weight"] = ew
            feed = _num(ws[f"{L['feed']}{r}"].value)
            if feed and feed > 0 and (total > 0 or typed):
                v["feed_kg"] = feed
            wc, mc = L["water"]
            wa, wm = _num(ws[f"{wc}{r}"].value), _num(ws[f"{mc}{r}"].value)
            if wa and _typed(wsf[f"{wc}{r}"]):
                v["water_l"] = wa + (wm or 0)
            bc = L["body"]
            bw = _num(ws[f"{bc}{r}"].value)
            if bw and _typed(wsf[f"{bc}{r}"]) and bw > 30:
                v["body_weight"] = bw
            for col, key in zip(L["temp"], ("temp_min", "temp_max")):
                x = _num(ws[f"{col}{r}"].value)
                if x is not None and _typed(wsf[f"{col}{r}"]):
                    v[key] = x
            hmin, hmax = (_num(ws[f"{c}{r}"].value) for c in L["hum"])
            hs = [x for x in (hmin, hmax) if x is not None]
            if hs:
                v["humidity"] = round(sum(hs) / len(hs), 1)
            memo = [str(ws[f"{c}{r}"].value).strip() for c in L["memo"]
                    if isinstance(ws[f"{c}{r}"].value, str) and ws[f"{c}{r}"].value.strip() and not _is_err(ws[f"{c}{r}"].value)]
            if memo:
                v["memo"] = " / ".join(memo)[:1000]
            age = _num(ws[f"B{r}"].value)
            days.append(DayRow(date=d, house=house, values=v, age_days=int(age) if age else None))
            months.add(f"{d.year}-{d.month:02d}")
            first_date = first_date or d
            last_date = d
            rep.rows += 1
        if decimal_days:
            rep.notes.append(f"{house}: 생존 수수가 소수인 날 {decimal_days}일 (반올림해 저장). 원본 입식 수수를 확인하세요")
        rep.flocks.append({"house": house, "placed_on": placed.isoformat() if placed else None, "breed": tm.group(2).strip() if tm else None,
                           "hens": int(hens0) if hens0 else None, "males": int(males0) if males0 else None,
                           "first": first_date.isoformat() if first_date else None, "last": last_date.isoformat() if last_date else None,
                           "kind": "laying"})
    if not found:
        raise ValueError("'1동' 같은 계사 시트가 없습니다")
    # 종합 시트: 계란 출고 (머리글 '출고' 열, 개). 파일마다 열 위치가 달라 머리글로 찾는다.
    if "종합" in wb.sheetnames:
        ws = wb["종합"]
        col = next((c.column_letter for c in ws[4] if str(c.value or "").strip() == "출고"), None)
        if col:
            for r in range(5, ws.max_row + 1):
                d = ws[f"C{r}"].value
                out = _num(ws[f"{col}{r}"].value)
                if isinstance(d, (dt.datetime, dt.date)) and out and out > 0:
                    d = d.date() if isinstance(d, dt.datetime) else d
                    rep.shipments.append({"date": d.isoformat(), "eggs": int(out)})
    rep.months = sorted(months)
    days.sort(key=lambda x: (x.house, x.date))
    return days, rep
