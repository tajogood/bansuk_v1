"""품종사 관리 가이드 PDF에서 산란기 성적표(주령별 표)를 읽는다.

지금 읽는 형식: 하이라인(Hy-Line) 상업용 산란계 가이드의 'Production Period Performance Table'.
  한 줄 = 주령 + 칸 9개. 칸은 하나의 값(예: 0.2) 또는 범위(예: 93.6–98.5).
  칸 순서: % HEN-DAY Current, HEN-DAY EGGS Cumulative, HEN-HOUSED EGGS Cumulative, MORTALITY Cumulative (%),
           BODY WEIGHT (g), WATER INTAKE (ml/bird/day), FEED INTAKE (g/bird/day), HH EGG MASS Cumulative (kg), AVG. EGG WT. (g/egg)

읽은 표는 그대로 믿지 않고 스스로 검산한다: 주마다 '누적 산란수 증가 = 그 주 산란율 × 7일'이 맞아야 한다.
검산이 맞지 않으면(칸 순서가 다르거나 줄이 잘못 읽힘) 저장하지 않고 이유를 돌려준다.

주령 맞추기: 가이드의 'N주령'은 N번째 주(일령 7N-6 ~ 7N)다. 이 시스템의 주령은 지난 주 수(일령 ÷ 7, 버림)라서
가이드 N주령 = 이 시스템 N-1주령. 점은 그 주의 가운데(N - 0.5)에 둔다 (자체 데이터 기준도 주 가운데에 둔다).
"""
from __future__ import annotations

import hashlib
import io
import re

MONTHS = {m: i + 1 for i, m in enumerate(["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
                                          "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"])}
# 칸 이름 → 이 시스템 지표 (None 이면 저장하지 않음)
HYLINE_PRODUCTION = ["lay", "hd_eggs_cum", "hh_eggs_cum", "mort_cum", "body_weight", "water_ml", "feed_g", "hh_mass_cum", "egg_weight"]
KEEP = {"lay", "hh_eggs_cum", "mort_cum", "body_weight", "water_ml", "feed_g", "egg_weight"}
NUM = r"\d+(?:[.,]\d+)?"
CELL = re.compile(rf"^({NUM})(?:\s*[–—-]\s*({NUM}))?$")


def _cell(tok: str) -> tuple[float, float | None, float | None] | None:
    """'93.6–98.5' → (가운데, 아래, 위). '0.2' → (0.2, None, None)."""
    m = CELL.match(tok)
    if not m:
        return None
    a = float(m.group(1).replace(",", ""))
    if m.group(2) is None:
        return a, None, None
    b = float(m.group(2).replace(",", ""))
    lo, hi = min(a, b), max(a, b)
    return round((lo + hi) / 2, 3), lo, hi


def _tokens(line: str) -> list[str]:
    # 범위 사이 띄어쓰기를 붙인다: '93.6 – 98.5' → '93.6–98.5'
    line = re.sub(rf"({NUM})\s*[–—]\s*({NUM})", r"\1–\2", line)
    line = re.sub(rf"({NUM})\s+-\s+({NUM})", r"\1–\2", line)
    return line.split()


def _edition(text: str) -> str | None:
    m = re.search(r"\b(" + "|".join(MONTHS) + r")\s+(20\d{2})\b", text)
    return f"{m.group(2)}-{MONTHS[m.group(1)]:02d}" if m else None


def _title(text: str) -> str | None:
    for line in text.splitlines():
        s = line.strip()
        if "COMMERCIAL" in s.upper() and "LAYERS" in s.upper() and len(s) < 140:
            return s
    return None


def parse_pdf(data: bytes, filename: str = "") -> dict:
    """PDF → {points, suggest, checks, errors}. points 는 엑셀 양식과 같은 모양 (metric, week, value, low, high)."""
    import pdfplumber

    try:
        pdf = pdfplumber.open(io.BytesIO(data))
        pages = [p.extract_text() or "" for p in pdf.pages]
    except Exception:
        pages = None
    out = parse_pages(pages or [], filename)
    out["source_sha256"] = hashlib.sha256(data).hexdigest()
    if pages is None:
        out["errors"] = ["PDF 파일을 열 수 없습니다"]
    return out


def parse_pages(pages: list[str], filename: str = "") -> dict:
    """쪽마다 뽑은 글자 → 성적표. (PDF 읽기와 나눠 두어 시험하기 쉽게)"""
    out: dict = {"points": [], "errors": [], "checks": {}, "ignored_columns": [], "metrics": [],
                 "source_sha256": None, "source_file": filename[:200] or None}
    text = "\n".join(pages)
    rows: dict[int, list] = {}
    table_pages = set()
    for pi, pt in enumerate(pages):
        if "HEN" not in pt.upper() or "AGE" not in pt.upper():
            continue
        for line in pt.splitlines():
            toks = _tokens(line.strip())
            if len(toks) != 1 + len(HYLINE_PRODUCTION) or not toks[0].isdigit():
                continue
            week = int(toks[0])
            cells = [_cell(t) for t in toks[1:]]
            if any(c is None for c in cells) or not 1 <= week <= 120:
                continue
            rows.setdefault(week, cells)  # 같은 주령이 두 번 나오면 처음 것
            table_pages.add(pi + 1)
    if len(rows) < 10:
        out["errors"].append("산란기 성적표를 찾지 못했습니다 (주령마다 칸 10개짜리 줄이 10줄 이상 있어야 합니다)")
        return out

    # 검산 1: 누적 산란수(헨데이) 증가분 = 그 주 산란율(가운데) × 7 / 100
    weeks = sorted(rows)
    bad = []
    for a, b in zip(weeks, weeks[1:]):
        if b != a + 1:
            continue
        lay = rows[b][0][0]
        inc = rows[b][1][0] - rows[a][1][0]
        if abs(inc - lay * 7 / 100) > 0.35:  # 표의 반올림(소수 한 자리 범위 양끝) 오차 안
            bad.append(b)
    ok_pairs = sum(1 for a, b in zip(weeks, weeks[1:]) if b == a + 1)
    out["checks"] = {"rows": len(rows), "weeks": [weeks[0], weeks[-1]], "pages": sorted(table_pages),
                     "hen_day_sum_ok": ok_pairs - len(bad), "hen_day_sum_total": ok_pairs, "mismatch_weeks": bad[:10]}
    if ok_pairs and len(bad) > ok_pairs * 0.05:
        out["errors"].append(f"검산이 맞지 않습니다: {len(bad)}개 주령에서 누적 산란수 증가가 산란율과 다릅니다 "
                             f"(예: {', '.join(map(str, bad[:5]))}주령). 칸 순서가 다른 양식일 수 있어 저장하지 않습니다")
        return out
    # 검산 2: 누적 값은 줄지 않는다
    for i, key in enumerate(HYLINE_PRODUCTION):
        if key.endswith("_cum"):
            vals = [rows[w][i][0] for w in weeks]
            if any(y < x - 1e-6 for x, y in zip(vals, vals[1:])):
                out["errors"].append(f"{key} 칸의 누적 값이 줄어드는 곳이 있어 저장하지 않습니다")
                return out

    pts = []
    for w in weeks:
        for i, key in enumerate(HYLINE_PRODUCTION):
            if key not in KEEP:
                continue
            v, lo, hi = rows[w][i]
            pts.append({"metric": key, "week": w - 0.5, "value": v, "low": lo, "high": hi})
    out["points"] = pts
    out["metrics"] = sorted({p["metric"] for p in pts})
    ed = _edition(text)
    title = _title(text)
    breed = "하이라인브라운" if title and "BROWN" in title.upper() and "HY-LINE" in title.upper() else None
    out["suggest"] = {
        "name": title or "",
        "breed": breed or "",
        "breed_aliases": ["Hy-Line Brown", "하이라인 브라운", "하이라인"] if breed else [],
        "source_title": title or filename,
        "source_date": ed or "",
        "source_note": f"Production Period Performance Table, {table_pages and min(table_pages)}~{table_pages and max(table_pages)}쪽."
                       f" 가이드 N주령 = 이 시스템 N-1주령(주 가운데 N-0.5에 둠). 범위는 가이드 표의 양끝",
    }
    return out
