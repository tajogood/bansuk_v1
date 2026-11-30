"""반석 검사 성적서 엑셀 인식기 (ELISA · 겔 PCR · 실시간 PCR).

성적서는 칸 위치가 양식마다 조금씩 다르므로 위치가 아니라 '라벨'로 찾는다.
- 머리 정보: 접수번호·발행일자·의뢰자·농장명·계사명·입추일·일령·의뢰일·시료채취일·사육두수·현황·검사방법·검사질병(검사내역)·검사소견
  라벨 칸의 오른쪽에서 처음 나오는 값 (다른 라벨이면 빈 값). 라벨의 띄어쓰기는 무시 (의 뢰 자 = 의뢰자).
- 시료 표:
  · ELISA: 'Sample | O.D. | S/P ratio | Titer | G | Result' 머리줄 아래
  · PCR: 'sample | 결과' 또는 'sample | CT' 머리줄 (좌우 두 묶음일 수 있음) 아래
- ELISA 역가 범위표(G | Titer '1077 ~ 1499'), 판정 기준(S/P > 0.5 (Titer 1076)), 분포(0~18 머리줄 아래 항원 줄)
- 붙여 넣은 그림 (겔 사진·증폭 곡선): openpyxl이 읽는 PNG·JPEG·GIF·BMP. EMF 같은 윈도 그림은 꺼내지 못한다.
한 파일에 시트가 여러 개면 '접수번호'가 있는 시트마다 성적서 한 장으로 본다.

parse(path) -> list[dict]  (공통 형태는 __init__.py, 여기서는 아래 키가 더 붙는다)
  title, form(elisa|gel|qpcr), issued_on, placed_on, head_count, status_note, farm_label, house_label,
  elisa{cutoff_sp, cutoff_titer, op, ranges}, images[{data, kind, row}], sheet, warnings[]
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any

from ..lab_catalog import ANTIGEN_ALIASES, RESULTS

LABELS = {
    "접수번호": "report_no", "발행일자": "issued_on", "발행일": "issued_on", "의뢰자": "requester", "농장명": "farm",
    "계사명": "house", "계사": "house", "입추일": "placed_on", "일령": "age", "의뢰일": "requested_on",
    "시료채취일": "sampled_on", "채혈일": "sampled_on", "채취일": "sampled_on", "사육두수": "head_count", "현황": "status_note",
    "검사방법": "method", "검사질병": "target", "검사내역": "target", "검사항목": "target", "검사소견": "opinion", "소견": "opinion",
    "검사결과": "_result",
}
DATE_KEYS = {"issued_on", "placed_on", "requested_on", "sampled_on"}

# 검사 대상 글자 → 집계용 질병 코드 (앞에 있는 것이 먼저)
DISEASE_WORDS = [
    (r"\bhpai\b|고병원성", "hpai"), (r"\bh9|lpai|저병원성", "lpai"), (r"\baiv?\b|조류\s*인플루엔자|m\s*gene", "aiv"),
    (r"\bapv\b|메타뉴모", "apv"), (r"\bciav\b|\bcav\b|전염성\s*빈혈", "ciav"), (r"\bmd\b|marek|마렉", "marek"),
    (r"\bsg\b|가금\s*티푸스|gallinarum", "fowl_typhoid"), (r"sal\.?\s*spp|salmonella|살모넬라", "salmonella"),
    (r"\bms\b|\bmg\b|마이코|mycoplasma", "mg_ms"), (r"fadv|아데노", "fadv"), (r"\bibd\b|감보로|f낭", "ibd"),
    (r"\bib\b|기관지염", "ib"), (r"\bnd\b|뉴캐슬", "nd"), (r"\bilt\b|후두기관염", "ilt"), (r"\beds\b|산란저하", "eds"),
    (r"\bae\b|뇌척수염", "ae"), (r"\breo\b|레오", "reo"), (r"coryza|코라이자", "coryza"), (r"e\.?\s*coli|대장균", "colibacillosis"),
]


def norm(v: Any) -> str:
    return re.sub(r"[\s 　]+", "", str(v)) if v is not None else ""


def tidy(v: Any) -> str | None:
    """'검 사 결 과 서' 같은 글자 사이 띄어쓰기를 붙이고 공백을 하나로."""
    if v is None:
        return None
    s = re.sub(r"[ 　]", " ", str(v)).strip()
    # 한 글자씩 띄어 쓴 묶음(3글자 이상)만 붙인다: '검 사 결 과 서' → '검사결과서', '맹장편도 등'은 그대로
    s = re.sub(r"(?<!\S)[가-힣](?: [가-힣]){2,}(?!\S)", lambda m: m.group().replace(" ", ""), s)
    s = re.sub(r"\s{2,}", " ", s)
    return s or None


def to_date(v: Any) -> dt.date | None:
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    m = re.search(r"(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})", str(v))
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    return None


def to_int(v: Any) -> int | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return int(v)
    m = re.search(r"-?\d[\d,]*", str(v))
    return int(m.group().replace(",", "")) if m else None


def to_float(v: Any) -> float | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"-?\d+(?:\.\d+)?", str(v).replace(",", ""))
    return float(m.group()) if m else None


def guess_disease(*texts: str | None) -> str | None:
    t = " ".join(x for x in texts if x).lower()
    for pat, code in DISEASE_WORDS:
        if re.search(pat, t):
            return code
    return None


def guess_antigen(*texts: str | None) -> str | None:
    for t in texts:
        if not t:
            continue
        first = re.split(r"[\s(]", t.strip())[0].lower()
        for cand in (first + "_elisa", first):  # ELISA 성적서는 *_elisa 항원을 먼저
            if cand in ANTIGEN_ALIASES:
                return ANTIGEN_ALIASES[cand]
    return None


def is_control(name: str) -> bool:
    n = norm(name).lower()
    return "대조" in n or "control" in n or n in ("pos", "neg", "nc", "pc") or bool(re.search(r"\(\s*[+\-]\s*\)", name))


def qual(v: Any) -> tuple[str, str | None]:
    """결과 칸 값 → (positive|negative|suspect|na, 값). 숫자(Ct)는 양성으로 보고 값에 둔다."""
    if v is None or v == "":
        return "na", None
    if isinstance(v, (int, float)):
        return "positive", f"{v:g}" if isinstance(v, float) else str(v)
    s = str(v).strip()
    k = norm(s).lower()
    if k in RESULTS:
        return RESULTS[k], None
    for word, code in (("양성", "positive"), ("음성", "negative"), ("의심", "suspect"), ("undetermined", "negative"), ("n/a", "negative")):
        if word in k:
            return code, None
    f = to_float(s)
    if f is not None:
        return "positive", s
    return "na", s


class Grid:
    def __init__(self, cells: dict[tuple[int, int], Any], max_row: int, max_col: int):
        self.c = cells
        self.max_row, self.max_col = max_row, max_col

    def v(self, r: int, c: int):
        return self.c.get((r, c))

    def row(self, r: int):
        return [(c, self.c[(r, c)]) for c in range(1, self.max_col + 1) if (r, c) in self.c]

    def find(self, pred) -> list[tuple[int, int]]:
        return [(r, c) for (r, c), v in sorted(self.c.items()) if pred(v)]


def label_key(v: Any) -> str | None:
    n = norm(v)
    return LABELS.get(n) if isinstance(v, str) and len(n) <= 8 else None


def value_right(g: Grid, r: int, c: int):
    for cc in range(c + 1, min(g.max_col, c + 12) + 1):
        v = g.v(r, cc)
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        return None if label_key(v) else v
    return None


def parse_sheet(g: Grid, sheet: str, images: list[dict]) -> dict | None:
    head: dict[str, Any] = {}
    label_rows: dict[str, int] = {}
    for (r, c), v in sorted(g.c.items()):
        k = label_key(v)
        if not k or k in head or k == "_result":
            continue
        head[k] = value_right(g, r, c)
        label_rows[k] = r
    if not head.get("report_no"):
        return None
    warnings: list[str] = []

    title = None
    for r in range(1, min(4, g.max_row) + 1):
        for _, v in g.row(r):
            if isinstance(v, str) and v.strip() and not label_key(v):
                title = tidy(v)
                break
        if title:
            break

    out: dict[str, Any] = {
        "sheet": sheet, "title": title, "report_no": re.sub(r"\s*-\s*", "-", str(head["report_no"]).strip()),
        "requester": tidy(head.get("requester")), "farm": tidy(head.get("farm")), "house": tidy(head.get("house")),
        "method": tidy(head.get("method")), "target": tidy(head.get("target")), "opinion": tidy(head.get("opinion")),
        "status_note": tidy(head.get("status_note")), "head_count": to_int(head.get("head_count")),
        "age_days": to_int(head.get("age")),
    }
    out["farm_label"], out["house_label"] = out["farm"], out["house"]
    for k in DATE_KEYS:
        out[k] = to_date(head.get(k))
        if head.get(k) and not out[k]:
            warnings.append(f"{k}:{head.get(k)}")

    # ---------- ELISA 시료표 ----------
    samples: list[dict] = []
    sero: list[dict] = []
    elisa_hdr = None
    for (r, c), v in sorted(g.c.items()):
        if norm(v).lower() == "sample" and any(norm(x).lower() in ("o.d.", "od", "o.d") for _, x in g.row(r)):
            elisa_hdr = r
            break
    form = None
    if elisa_hdr:
        form = "elisa"
        cols: dict[str, int] = {}
        for c, x in g.row(elisa_hdr):
            n = norm(x).lower()
            key = {"sample": "sample", "o.d.": "od", "od": "od", "o.d": "od", "s/pratio": "sp", "s/p": "sp", "titer": "titer",
                   "g": "g", "result": "result", "판정": "result"}.get(n)
            if key:
                cols.setdefault(key, c)
        r = elisa_hdr + 1
        while r <= g.max_row:
            name = g.v(r, cols.get("sample", 1))
            vals = [g.v(r, cols[k]) for k in ("od", "sp", "titer") if k in cols]
            if name in (None, "") and all(x in (None, "") for x in vals):
                break
            if label_key(name):
                break
            res, _ = qual(g.v(r, cols["result"])) if "result" in cols else ("na", None)
            samples.append({
                "sample": str(name if name not in (None, "") else len(samples) + 1).strip(), "result": res, "value": None, "control": False,
                "od": to_float(g.v(r, cols["od"])) if "od" in cols else None,
                "sp": to_float(g.v(r, cols["sp"])) if "sp" in cols else None,
                "titer": to_int(g.v(r, cols["titer"])) if "titer" in cols else None,
                "titer_group": to_int(g.v(r, cols["g"])) if "g" in cols else None,
            })
            r += 1

        # 역가 범위표
        ranges = []
        for (r, c), v in sorted(g.c.items()):
            if isinstance(v, str) and re.match(r"^\s*\d[\d,]*\s*~\s*(\d[\d,]*)?\s*$", v):
                gv = g.v(r, c - 1)
                if isinstance(gv, (int, float)) or (isinstance(gv, str) and gv.strip().isdigit()):
                    lo, _, hi = v.partition("~")
                    ranges.append([int(gv), to_int(lo), to_int(hi) if hi.strip() else None])
        ranges.sort()
        cutoff = None
        for v in g.c.values():
            if isinstance(v, str):
                m = re.search(r"S\s*/\s*P\s*(>=|≥|>)\s*([\d.]+)\s*\(\s*Titer\s*([\d,]+)\s*\)", v, re.I)
                if m:
                    cutoff = {"op": ">=" if m.group(1) in (">=", "≥") else ">", "cutoff_sp": float(m.group(2)), "cutoff_titer": to_int(m.group(3))}
                    break
        out["elisa"] = {**(cutoff or {}), "ranges": ranges} if (cutoff or ranges) else None

        # 분포: 0..18 이 가로로 놓인 줄 아래의 항원 줄
        antigen_label = None
        dist_counts = None
        for r in range(1, g.max_row + 1):
            row = dict(g.row(r))
            gcols = {int(v): c for c, v in row.items() if isinstance(v, (int, float)) and float(v).is_integer() and 0 <= v <= 18}
            if len(gcols) >= 15 and 0 in gcols and 18 in gcols and len(set(gcols.values())) == len(gcols):
                nxt = dict(g.row(r + 1))
                lab = next((v for c, v in sorted(nxt.items()) if isinstance(v, str) and v.strip()), None)
                if lab:
                    antigen_label = tidy(lab)
                    dist_counts = [to_int(nxt.get(gcols[i])) or 0 for i in range(19)]
                break
        if not dist_counts and samples:
            dist_counts = [0] * 19
            for s in samples:
                if s["titer_group"] is not None and 0 <= s["titer_group"] <= 18:
                    dist_counts[s["titer_group"]] += 1
        code = guess_antigen(antigen_label, out["target"], title)
        if code and dist_counts:
            sero.append({"antigen": code, "group_label": None, "counts": dist_counts})
        elif dist_counts:
            warnings.append(f"antigen:{antigen_label or out['target']}")
        out["antigen_label"] = antigen_label
        out["kind"] = "serology"
    else:
        # ---------- PCR 시료표 ----------
        hdr = None
        pairs: list[tuple[int, int]] = []
        for r in range(1, g.max_row + 1):
            row = g.row(r)
            scol = [c for c, v in row if norm(v).lower() == "sample"]
            if not scol:
                continue
            rcol = [c for c, v in row if norm(v).lower() in ("결과", "result", "ct", "ct값", "판정")]
            if rcol:
                hdr = r
                for sc in scol:
                    after = [c for c in rcol if c > sc]
                    if after:
                        pairs.append((sc, min(after)))
                is_ct = any(norm(v).lower().startswith("ct") for _, v in row)
                form = "qpcr" if is_ct else "gel"
                break
        if hdr:
            for sc, rc in pairs:
                r = hdr + 1
                blank = 0
                while r <= g.max_row and blank < 2:
                    name, res = g.v(r, sc), g.v(r, rc)
                    if any(label_key(v) for _, v in g.row(r)):
                        break
                    if name in (None, "") and res in (None, ""):
                        blank += 1
                        r += 1
                        continue
                    blank = 0
                    if name not in (None, ""):
                        q, val = qual(res)
                        samples.append({"sample": tidy(name) or str(name), "result": q, "value": val, "control": is_control(str(name))})
                    r += 1
        else:
            form = "other"
            warnings.append("no_table")
        out["kind"] = "pcr" if form in ("gel", "qpcr") else "other"
        out["elisa"] = None

    out["form"] = form
    out["samples"] = samples
    out["sero"] = sero
    out["disease"] = guess_disease(out["target"], title)
    kind_img = {"qpcr": "amp", "gel": "gel", "elisa": "chart"}.get(form or "", "other")
    out["images"] = [{**im, "kind": kind_img} for im in images]
    out["warnings"] = warnings
    return out


def _openpyxl_grid(ws) -> Grid:
    cells = {}
    for row in ws.iter_rows():
        for cell in row:
            v = cell.value
            if v is not None and not (isinstance(v, str) and not v.strip()):
                cells[(cell.row, cell.column)] = v
    return Grid(cells, ws.max_row, ws.max_column)


def _images(ws) -> list[dict]:
    out = []
    for im in getattr(ws, "_images", []):
        try:
            data = im._data()
        except Exception:  # noqa: BLE001
            continue
        try:
            row = im.anchor._from.row + 1
        except AttributeError:
            row = 0
        out.append({"data": data, "row": row})
    out.sort(key=lambda x: x["row"])
    return out


def parse(path: str) -> list[dict]:
    if path.lower().endswith(".xls"):
        return _parse_xls(path)
    from openpyxl import load_workbook

    wb = load_workbook(path, data_only=True)
    out = []
    for ws in wb.worksheets:
        grid = _openpyxl_grid(ws)
        if not any(norm(v) == "접수번호" for v in grid.c.values()) and is_sero_sheet(grid):
            out.extend(parse_sero_sheet(grid, ws, ws.title))
            continue
        item = parse_sheet(grid, ws.title, _images(ws))
        if item:
            out.append(item)
    if not out:
        raise ValueError("성적서를 찾지 못했습니다. 검사 성적서 엑셀인지 확인해 주세요")
    return out


def _parse_xls(path: str) -> list[dict]:
    """옛 엑셀(.xls): 글자는 읽지만 붙여 넣은 그림은 꺼낼 수 없다."""
    import xlrd

    book = xlrd.open_workbook(path)
    out = []
    for sh in book.sheets():
        cells = {}
        for r in range(sh.nrows):
            for c in range(sh.ncols):
                cell = sh.cell(r, c)
                v = cell.value
                if cell.ctype == xlrd.XL_CELL_DATE:
                    v = xlrd.xldate.xldate_as_datetime(v, book.datemode)
                elif cell.ctype == xlrd.XL_CELL_EMPTY or v == "":
                    continue
                cells[(r + 1, c + 1)] = v
        grid = Grid(cells, sh.nrows, sh.ncols)
        if not any(norm(v) == "접수번호" for v in cells.values()) and is_sero_sheet(grid):
            for it in parse_sero_sheet(grid, None, sh.name):  # .xls는 칸 색을 못 읽어 앞·뒤 구분이 없다
                it["warnings"].append("xls_no_color")
                out.append(it)
            continue
        item = parse_sheet(grid, sh.name, [])
        if item:
            item["warnings"].append("xls_no_images")
            out.append(item)
    if not out:
        raise ValueError("성적서를 찾지 못했습니다. '접수번호' 칸이 있는 검사 성적서 엑셀인지 확인해 주세요")
    return out


# ---------------------------------------------------------------------------
# 혈청검사실험결과서 (누적): 항원별 표 × 채혈일 × 층(1층·2층·1호차…) × 앞(흰 줄)·뒤(분홍 줄)
#   표 머리줄: 채혈일 | 일령 | 시료수 | 0 … 18 | 평균  (HI는 0…12, 응집은 0…6일 수 있다)
#   표 위 줄: 항원 이름 (LPAI (HI), IB (ELISA), ND (뉴캐슬병) HI, SG (가금티푸스)응집반응 …)
#   층 이름: 표 오른쪽(평균 옆) 또는 왼쪽(채혈일 앞) 칸, 두 줄 병합
#   앞·뒤: 같은 채혈일 안에서 색칠한 줄(분홍) = 계사 뒤쪽, 안 칠한 줄 = 앞쪽 (표에 색칠한 줄이 하나도 없으면 구분 없음)
#   한 시트에 여러 채혈일 → 채혈일마다 결과 한 건
# ---------------------------------------------------------------------------

def sero_antigen(title: str | None) -> str | None:
    if not title:
        return None
    t = title.lower()
    first = re.split(r"[\s(]", t.strip())[0]
    if "응집" in t or first in ("sg", "sp", "pullorum"):
        return "sg_agg"
    for kind in (("elisa", "_elisa"), ("hi", "_hi")):
        if kind[0] in t.replace(first, "", 1) or kind[0] == first:
            code = first + kind[1]
            if code in ANTIGEN_ALIASES:
                return ANTIGEN_ALIASES[code]
    return ANTIGEN_ALIASES.get(first)


def _colored(cell) -> bool:
    """칸이 색칠(분홍 등)되어 있는지. 흰색·회색·채움 없음은 아니다."""
    try:
        f = cell.fill
    except AttributeError:
        return False
    if not f or f.fill_type in (None, "none"):
        return False
    col = f.fgColor if f.fill_type == "solid" else f.start_color
    rgb = None
    if col is None:
        return False
    if col.type == "rgb" and isinstance(col.rgb, str):
        rgb = col.rgb[-6:]
    elif col.type == "indexed" and col.indexed is not None:
        from openpyxl.styles.colors import COLOR_INDEX

        if col.indexed < len(COLOR_INDEX):
            rgb = COLOR_INDEX[col.indexed][-6:]
    elif col.type == "theme":
        return not (col.theme in (0, 1) and not col.tint)  # 바탕(흰·검정) 테마가 아니면 색칠로 본다
    if not rgb:
        return False
    try:
        r, g, b = int(rgb[0:2], 16), int(rgb[2:4], 16), int(rgb[4:6], 16)
    except ValueError:
        return False
    return max(r, g, b) - min(r, g, b) > 24  # 흰색·회색(무채색)이 아니면 색칠


def _md(v) -> tuple[int, int] | None:
    if isinstance(v, (dt.datetime, dt.date)):
        return (v.month, v.day)
    m = re.match(r"^\s*(\d{1,2})\s*[/.\-월]\s*(\d{1,2})", str(v or ""))
    return (int(m.group(1)), int(m.group(2))) if m else None


def _age_days(v) -> int | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return int(v)
    s = str(v)
    n = to_int(s)
    if n is None:
        return None
    return n * 7 if "주" in s else n


def is_sero_sheet(g: Grid) -> bool:
    return any(norm(v) == "채혈일" and any(norm(x) == "시료수" for _, x in g.row(r)) for (r, c), v in g.c.items())


def parse_sero_sheet(g: Grid, ws, sheet: str, today: dt.date | None = None) -> list[dict]:
    today = today or dt.date.today()
    warnings: list[str] = []
    head = {}
    for (r, c), v in sorted(g.c.items()):
        k = label_key(v)
        if k in ("farm", "house") and k not in head:
            head[k] = value_right(g, r, c)
    title = None
    for r in range(1, 4):
        for _, v in g.row(r):
            if isinstance(v, str) and "결과" in v:
                title = tidy(v)
                break
        if title:
            break
    farm, house = tidy(head.get("farm")), tidy(head.get("house"))
    placed_on = None
    m = re.search(r"\((\d{6})\)", house or "")
    if m:  # 육성1동(260810) → 입추 2026-08-10
        try:
            placed_on = dt.date(2000 + int(m.group(1)[:2]), int(m.group(1)[2:4]), int(m.group(1)[4:6]))
        except ValueError:
            placed_on = None
    anchor = None  # 시트에 연도가 적힌 날짜 (예: 채혈일 2026.10.21)
    for v in g.c.values():
        d = to_date(v) if isinstance(v, str) else (v.date() if isinstance(v, dt.datetime) else None)
        if d and (anchor is None or d > anchor):
            anchor = d

    panels = []
    for (r, c), v in sorted(g.c.items()):
        if norm(v) != "채혈일":
            continue
        row = dict(g.row(r))
        cols: dict[str, int] = {}
        for cc, x in sorted(row.items()):  # 옆에 붙은 다음 표의 머리줄은 보지 않는다
            if cc <= c:
                continue
            if norm(x) == "채혈일":
                break
            cols.setdefault(norm(x), cc)
        if "시료수" not in cols or "평균" not in cols:
            continue
        c_age, c_n, c_avg = cols.get("일령"), cols["시료수"], cols["평균"]
        gcols = {}
        for cc in range(c_n + 1, c_avg):
            x = row.get(cc)
            gi = to_int(x) if x is not None else None
            if gi is not None and 0 <= gi <= 18:
                gcols[gi] = cc
        ptitle = None
        for rr in (r - 1, r - 2):
            for cc in range(c - 1, c_avg + 1):
                x = g.v(rr, cc)
                if isinstance(x, str) and x.strip() and not label_key(x) and "결과" not in x:
                    ptitle = tidy(x)
                    break
            if ptitle:
                break
        antigen = sero_antigen(ptitle)
        if not antigen:
            warnings.append(f"antigen:{ptitle}")
            continue
        rows = []
        cur_date = cur_age = cur_layer = None
        rr = r + 1
        while rr <= g.max_row:
            n = g.v(rr, c_n)
            counts = {gi: to_int(g.v(rr, cc)) or 0 for gi, cc in gcols.items()}
            dv = g.v(rr, c)
            if n in (None, "") and not any(counts.values()):
                break
            if dv not in (None, ""):
                cur_date, cur_age, cur_layer = dv, g.v(rr, c_age) if c_age else None, None
            elif c_age and g.v(rr, c_age) not in (None, ""):
                cur_age = g.v(rr, c_age)
            lay = None
            for lc in (c_avg + 1, c - 1):
                x = g.v(rr, lc)
                if isinstance(x, str) and re.search(r"\d+\s*(층|호차|동|열|단|칸)|앞|뒤", x):
                    lay = tidy(x)
                    break
            if lay:
                cur_layer = lay
            colored = bool(ws is not None) and any(_colored(ws.cell(row=rr, column=cc)) for cc in [c_n, *gcols.values()])
            rows.append({"date": cur_date, "age": cur_age, "layer": cur_layer, "colored": colored,
                         "n": to_int(n), "counts": [counts.get(i, 0) for i in range(max(gcols) + 1 if gcols else 0)],
                         "mean": to_float(g.v(rr, c_avg)), "row": rr})
            rr += 1
        # 층 이름은 그 채혈일 묶음 안에서만 이어진다 (합계 줄에 앞 층 이름이 붙지 않게)
        by_date: dict[Any, list[dict]] = {}
        for x in rows:
            by_date.setdefault(str(x["date"]), []).append(x)
        for blk in by_date.values():
            any_colored = any(x["colored"] for x in blk)  # 색칠한 줄이 있는 채혈일만 앞·뒤를 나눈다
            if len(blk) == 1:
                blk[0]["layer"] = blk[0]["layer"] if any(norm(g.v(blk[0]["row"], lc) or "") for lc in (c_avg + 1, c - 1)) else None
            for x in blk:
                x["position"] = ("back" if x["colored"] else "front") if any_colored and len(blk) > 1 else None
        panels.append({"title": ptitle, "antigen": antigen, "rows": rows})

    if not panels:
        return []
    # 채혈일의 연도: 시트에 적힌 연도 있는 날짜(없으면 오늘)를 마지막 채혈일로 보고 거꾸로 맞춘다
    order: list[tuple[int, int]] = []
    for p in panels:
        for x in p["rows"]:
            md = _md(x["date"])
            if md and md not in order:
                order.append(md)
    years: dict[tuple[int, int], int] = {}
    ref = anchor or today
    y = ref.year if order and order[-1] <= (ref.month, ref.day) else ref.year - 1
    for i in range(len(order) - 1, -1, -1):
        if i < len(order) - 1 and order[i] > order[i + 1]:
            y -= 1
        years[order[i]] = y
    items: dict[dt.date, dict] = {}
    for p in panels:
        for x in p["rows"]:
            md = _md(x["date"])
            if not md:
                continue
            d = x["date"].date() if isinstance(x["date"], dt.datetime) else dt.date(years[md], *md)
            it = items.setdefault(d, {
                "sheet": sheet, "title": title or "혈청검사결과서", "report_no": None, "kind": "serology", "form": "sero_table",
                "farm": farm, "house": house, "farm_label": farm, "house_label": house, "sampled_on": d, "issued_on": None,
                "requested_on": None, "placed_on": placed_on, "age_days": _age_days(x["age"]), "method": None, "target": None,
                "opinion": None, "status_note": None, "head_count": None, "elisa": None, "samples": [], "sero": [], "images": [],
                "warnings": list(warnings), "disease": None,
            })
            if it["age_days"] is None:
                it["age_days"] = _age_days(x["age"])
            counts = x["counts"]
            while counts and counts[-1] == 0:
                counts = counts[:-1]
            n = sum(counts)
            if x["n"] is not None and n and x["n"] != n:
                it["warnings"].append(f"n:{p['title']} {d:%m/%d} {x['layer'] or ''} {x['n']}≠{n}")
            if x["mean"] is not None and n:
                calc = sum(i * c for i, c in enumerate(counts)) / n
                if abs(calc - x["mean"]) > 0.15:
                    it["warnings"].append(f"mean:{p['title']} {d:%m/%d} {x['layer'] or ''} {x['mean']}≠{calc:.1f}")
            it["sero"].append({"antigen": p["antigen"], "layer": x["layer"], "position": x["position"], "counts": counts, "group_label": None})
    out = [items[d] for d in sorted(items)]
    names = sorted({p["title"] for p in panels})
    for it in out:
        it["target"] = ", ".join(names)[:120]
    return out
