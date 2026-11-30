"""성적서 엑셀 견본 만들기 (테스트·시연용).

실제 반석 성적서(엑셀) 화면을 보고 같은 모양으로 만든다: 띄어 쓴 라벨(의 뢰 자), 병합 셀, 가운데 붙여 넣은 그림,
ELISA 역가 범위표·판정 기준·분포·시료표. 인식기(report.py)가 이런 모양을 읽는지 확인하는 데 쓴다.
"""
from __future__ import annotations

import io

from openpyxl import Workbook
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Alignment, Font


def _img(data: bytes) -> XLImage:
    x = XLImage(io.BytesIO(data))
    return x


def _head(ws, title: str, rows: list[tuple]):
    ws.column_dimensions["A"].width = 6
    for c in "BCDEFGH":
        ws.column_dimensions[c].width = 16
    ws["A1"] = title
    ws["A1"].font = Font(size=20, bold=True)
    ws.merge_cells("A1:H1")
    r = 3
    for row in rows:
        if row is None:
            r += 1
            continue
        c = 1
        for i, v in enumerate(row):
            cell = ws.cell(row=r, column=c, value=v)
            cell.alignment = Alignment(horizontal="center")
            span = 1 if i % 2 == 0 else 3  # 라벨 1칸, 값 3칸 병합
            if span > 1:
                ws.merge_cells(start_row=r, start_column=c, end_row=r, end_column=c + span - 1)
            c += span
            if c > 8:
                break
        r += 1
    return r


def gel_pcr(title="APV PCR", head=None, samples=None, image: bytes | None = None, opinion=None) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "APV"
    head = head or [
        ("접수번호", "BS26 - PCR - 0040", "발행일자", "2026.10.06."),
        None,
        ("의 뢰 자", "손영호", "입 추 일", "2026.04.23."),
        ("농 장 명", "동일농장(공주)"),
        ("계 사 명", "4동", "일    령", "163일령"),
        ("의 뢰 일", "2026.10.02.", "시료채취일", "2026.10.02."),
        None,
        ("검사방법", "RT-PCR", "검사질병", "APV(115 bp)"),
    ]
    r = _head(ws, title, head) + 1
    ws.cell(row=r, column=1, value="검사결과")
    ws.merge_cells(start_row=r, start_column=1, end_row=r + 18, end_column=1)
    if image:
        ws.add_image(_img(image), f"C{r + 1}")
    t = r + 12
    for c, v in zip(range(2, 8), ["No.", "sample", "결과", "No.", "sample", "결과"]):
        ws.cell(row=t, column=c, value=v)
    samples = samples or [("APV 양성 대조", "양성"), ("APV 음성 대조", "음성"), ("기관, 맹장편도 등", "음성")]
    for i, (s, res) in enumerate(samples):
        ws.cell(row=t + 1 + i, column=3, value=s)
        ws.cell(row=t + 1 + i, column=4, value=res)
    o = r + 20
    ws.cell(row=o, column=1, value="검사소견")
    ws.cell(row=o, column=2, value=opinion or "의뢰하신 가검물에서 APV가 음성으로 확인되었습니다.")
    ws.merge_cells(start_row=o, start_column=2, end_row=o, end_column=8)
    ws.cell(row=o + 2, column=2, value="㈜반석엘티씨/반석가금진료연구소")
    ws.cell(row=o + 4, column=2, value="TEL : 043-535-6426~8 / FAX : 043-535-6429")
    return wb


def qpcr(image: bytes | None = None, positive=False) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "AIV"
    head = [
        ("접수번호", "BS26 - PCR - 0039" if positive else "BS26 - PCR - 0044", "발행일자", "2026.10.06." if positive else "2026.10.15."),
        None,
        ("의 뢰 자", "손영호", "입 추 일", "2026.08.10." if positive else "2026.04.23."),
        ("농 장 명", "장연양계 평택농장" if positive else "동일농장(공주)"),
        ("계 사 명", "육성1동" if positive else "4동", "일    령", "57일령" if positive else "175일령"),
        ("의 뢰 일", "2026.10.05." if positive else "2026.10.14.", "시료채취일", "2026.10.05." if positive else "2026.10.14."),
        None,
        ("검사방법", "Real time PCR", "검사질병", "AIV"),
    ]
    r = _head(ws, "AIV qPCR", head) + 1
    ws.cell(row=r, column=1, value="검사결과")
    if image:
        ws.add_image(_img(image), f"C{r}")
    t = r + 12
    for c, v in zip(range(2, 8), ["", "sample", "CT", "", "sample", "CT"]):
        ws.cell(row=t, column=c, value=v or None)
    ws.cell(row=t + 1, column=3, value="양성대조")
    ws.cell(row=t + 1, column=4, value=22.421 if positive else 22.468)
    ws.cell(row=t + 2, column=3, value="기관, 맹장편도 등")
    ws.cell(row=t + 2, column=4, value=22.419 if positive else "음성")
    o = r + 20
    ws.cell(row=o, column=1, value="검사소견")
    ws.cell(row=o, column=2, value=f"의뢰하신 가검물에서 AIV M gene이 {'양성' if positive else '음성'}으로 확인되었습니다.")
    return wb


def elisa(antigen="MS", label="MS  (마이코플라즈마 시노비애 감염증)", rows=None, cutoff=(0.5, 1076), ranges=None) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = antigen
    head = [
        ("접수번호", f"BS26 - {antigen} - E0017", "발 행 일 자", "2026.08.31."),
        None,
        ("의 뢰 자", "손영호", "입 추 일", "2026.08.25"),
        ("농 장 명", "장연양계 평택농장", "사 육 두 수", None),
        ("계 사 명", "3동-1호차(봉산부화장)", "일    령", "1일령"),
        ("의 뢰 일", "2026.08.25", "시료채취일", "2026.08.25"),
        ("현    황", None),
        None,
        ("검 사 방 법", "ELISA", "검사내역", label),
    ]
    r = _head(ws, f"{antigen} ELISA 검 사 결 과 서", head) + 1
    ranges = ranges or [(0, 1, 1076), (1, 1077, 1499), (2, 1500, 1999), (3, 2000, 2999), (4, 3000, 3999), (5, 4000, 4999),
                        (6, 5000, 5999), (7, 6000, 7999), (8, 8000, 9999), (9, 10000, 11999), (10, 12000, 13999),
                        (11, 14000, 15999), (12, 16000, 17999), (13, 18000, 19999), (14, 20000, 21999), (15, 22000, 23999),
                        (16, 24000, 27999), (17, 28000, 31999), (18, 32000, None)]
    # 역가 범위표 (G | Titer) × 3 열 묶음, 오른쪽에
    ws.cell(row=r, column=5, value="G")
    ws.cell(row=r, column=6, value="Titer")
    for i, (g, lo, hi) in enumerate(ranges):
        col = [5, 7, 9][i // 7]
        rr = r + 1 + i % 7
        ws.cell(row=rr, column=col, value=g)
        ws.cell(row=rr, column=col + 1, value=f"{lo} ~ {hi}" if hi else f"{lo} ~")
    sp, ti = cutoff
    ws.cell(row=r + 9, column=5, value="ELISA Titer")
    ws.cell(row=r + 9, column=7, value="판    정")
    ws.cell(row=r + 10, column=5, value=f"S/P > {sp} (Titer {ti})")
    ws.cell(row=r + 10, column=7, value="양    성")
    ws.cell(row=r + 11, column=5, value=f"S/P ≤ {sp} (Titer {ti})")
    ws.cell(row=r + 11, column=7, value="음    성")
    rows = rows or [(1, 0.847, 1.365, 3217, 4, "양성"), (2, 1.224, 2.047, 5002, 6, "양성"), (3, 1.248, 2.090, 5117, 6, "양성"),
                    (4, 1.596, 2.720, 6818, 7, "양성"), (5, 1.078, 1.783, 4303, 5, "양성"), (6, 1.337, 2.251, 5548, 6, "양성"),
                    (7, 0.515, 0.765, 1711, 2, "양성"), (8, 1.365, 2.302, 5685, 6, "양성")]
    # 분포 (ELISA검사질병 | 혈청 시료수 | 0..18 | 평균)
    d = r + 13
    ws.cell(row=d, column=1, value="ELISA검사질병")
    ws.cell(row=d, column=2, value="혈 청 시료수")
    ws.cell(row=d, column=3, value="ELISA Titer 범위")
    ws.cell(row=d, column=22, value="평 균")
    for g in range(19):
        ws.cell(row=d + 1, column=3 + g, value=g)
    counts = [0] * 19
    for x in rows:
        counts[x[4]] += 1
    ws.cell(row=d + 2, column=1, value=antigen)
    ws.cell(row=d + 2, column=2, value=len(rows))
    for g, n in enumerate(counts):
        if n:
            ws.cell(row=d + 2, column=3 + g, value=n)
    ws.cell(row=d + 2, column=22, value=round(sum(g * n for g, n in enumerate(counts)) / len(rows), 1))
    t = d + 4
    for c, v in zip(range(1, 7), ["Sample", "O.D.", "S/P ratio", "Titer", "G", "Result"]):
        ws.cell(row=t, column=c, value=v)
    for i, x in enumerate(rows):
        for c, v in enumerate(x, start=1):
            ws.cell(row=t + 1 + i, column=c, value=v)
    o = t + len(rows) + 3
    ws.cell(row=o, column=1, value="검사소견")
    return wb


def to_bytes(wb: Workbook) -> bytes:
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
