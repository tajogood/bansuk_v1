"""산란실용계 사양일보(항목별 시트) 이관. 실제 농장 파일 대신 같은 구조의 가상 통합문서를 만든다."""
import datetime as dt

import openpyxl
import pytest

from app.importers.llcc_daily import parse_workbook

GR = ["쌍란", "왕란", "특란", "대란", "중란", "소란", "경란", "등외란", "파란", "합계"]
START = dt.date(2025, 3, 1)


def _base(ws, n_days, recorded):
    ws.cell(3, 1, "날자")
    for i in range(n_days):
        r = 6 + i
        ws.cell(r, 1, dt.datetime.combine(START + dt.timedelta(days=i), dt.time()))
        ws.cell(r, 4, 200 + i)  # 일령
    return recorded


@pytest.fixture()
def book(tmp_path):
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    days, rec = 20, 15  # 뒤 5일은 날짜만 채운 앞날짜 줄
    # 산란: 동별 10칸 묶음(6열부터) + 합계 묶음
    ws = wb.create_sheet("산란")
    _base(ws, days, rec)
    for k, hn in enumerate(["1동", "2동", None]):
        b = 6 + k * 10
        if hn:
            ws.cell(4, b + 4, hn)
        for j, g in enumerate(GR):
            ws.cell(5, b + j, g)
        for i in range(rec):
            if hn:
                ws.cell(6 + i, b + 2, 9000 + k)  # 특란
                ws.cell(6 + i, b + 7, 100)  # 등외란
                ws.cell(6 + i, b + 9, 9100 + k)
    # 도폐: 암탉 (폐사, 도태) 쌍, 현재수수
    ws = wb.create_sheet("도폐")
    _base(ws, days, rec)
    ws.cell(3, 6, "도폐사 현황(암탉)")
    ws.cell(3, 12, "도폐사 현황(수탉)")
    for k, hn in enumerate(["1동", "2동", "합계"]):
        ws.cell(4, 6 + k * 2, hn)
        ws.cell(5, 6 + k * 2, "폐사")
        ws.cell(5, 7 + k * 2, "도태")
    for k, (hn, c) in enumerate([("1동", 22), ("2동", 30)]):
        ws.cell(3, c - 1, hn)
        ws.cell(4, c - 1, "일폐사율")
        ws.cell(3, c, "암 탉 도폐사현황")
        ws.cell(4, c, "현재수수")
        ws.cell(5, c, 10000 + k)
        for i in range(days):  # 수식으로 이어 채운 수수: 앞날짜 줄에도 값이 있다
            ws.cell(6 + i, c, 10000 + k - i)
    for i in range(rec):
        ws.cell(6 + i, 6, 3)
        ws.cell(6 + i, 8, 2)
    # 사료
    ws = wb.create_sheet("사료")
    _base(ws, days, rec)
    names = ["수당", "칠평", "총급이", "수당누적", "총량누적", "H.H개당", "회사명", "사료명", "전일재고", "금일입고", "재고조정", "금일재고"]
    for k, hn in enumerate(["1동", "2동"]):
        b = 6 + k * 12
        ws.cell(4, b + 5, hn)
        for j, nm in enumerate(names):
            ws.cell(5, b + j, nm)
        for i in range(days):
            ws.cell(6 + i, b + 2, 1100 if i < rec else None)
            ws.cell(6 + i, b + 6, "가사료")
            ws.cell(6 + i, b + 7, "산란1호")
    # 난중
    ws = wb.create_sheet("난에체점")
    _base(ws, days, rec)
    ws.cell(3, 6, "난 중 현 황")
    ws.cell(4, 6, "1동")
    ws.cell(4, 8, "2동")
    for i in range(rec):
        ws.cell(6 + i, 6, 62.5)
        ws.cell(6 + i, 8, 63.0)
    p = tmp_path / "llcc.xlsx"
    wb.save(p)
    return str(p)


def test_reads_houses_grades_mortality_feed(book):
    days, rep = parse_workbook(book)
    assert rep.houses == {"1동", "2동"}
    assert len(days) == 30  # 기록한 15일 × 2동, 앞날짜 줄은 버림
    d0 = next(d for d in days if d.house == "1동")
    v = d0.values
    assert v["egg_xl"] == 9000 and v["egg_mudae"] == 100 and v["mortality"] == 3
    assert v["bird_count"] == 10000 and v["feed_kg"] == 1100 and v["egg_weight"] == 62.5
    assert d0.feed_brand == "가사료" and d0.feed_stage == "산란1호"
    d2 = next(d for d in days if d.house == "2동")
    assert d2.values["mortality"] == 2 and d2.values["egg_xl"] == 9001
    # 입추일 = 첫날 - (일령-1), 편입 수수 = 머리글 아래 값
    fl = {f["house"]: f for f in rep.flocks}
    assert fl["1동"]["placed_on"] == (START - dt.timedelta(days=199)).isoformat()
    assert fl["2동"]["hens"] == 10001
    assert max(d.date for d in days) == START + dt.timedelta(days=14)


def test_rejects_other_formats(tmp_path):
    wb = openpyxl.Workbook()
    p = tmp_path / "x.xlsx"
    wb.save(p)
    with pytest.raises(ValueError):
        parse_workbook(str(p))
