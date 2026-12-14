"""반석 혈청검사 엑셀 (농장별 '혈청검사결과지' 모음) 파서.

한 시트 안에 두 가지 모양이 있다.

1) 누적판 (혈청검사실험결과서, 계사 하나에 채혈일이 아래로 쌓인다)
   항원마다 '채혈일 · 일령 · 시료수 · 역가군 0…18 · 평균' 칸이 있고, 왼쪽·오른쪽 두 칸씩 놓인다.
   - 채혈일 하나에 줄이 여러 개일 수 있다.
     · 분홍 줄은 계사 뒤쪽, 흰 줄은 앞쪽 시료 (같은 채혈일에 분홍 줄이 있을 때만).
     · 가운데 칸(평균 오른쪽)의 '1층·3층', '1호차·3호차', '조인·봉산' 같은 글은 그 줄의 구분 (층·차량·부화장).
       층마다 흰 줄·분홍 줄이 짝으로 있으면 '1층 앞 4수 / 1층 뒤 4수' 처럼 된다.
   - 계사명 칸의 '1동(260325)' 의 괄호 숫자는 입추일 (YYMMDD 또는 YYYYMMDD).
2) 성적서판 (혈 청 검 사 결 과 서, 한 장이 한 번의 채혈)
   머리에 의뢰자·농장명·계사명·채취일·입추일·사육수수·일령·의뢰일, 아래에 '구분 · 시료수 · 역가군 · 평균' 표.
   - 구분이 빈 다음 줄(분홍)은 같은 항원의 계사 뒤쪽 시료.
   - '응집여부' 표는 평판응집 (시료마다 X/O): 항원별로 몇 수 중 몇 수 양성인지만 남긴다.
   - 한 시트에 여러 장이 위아래로 이어질 수 있다 (제목 줄마다 한 장).

인쇄 영역 밖(회색으로 보이는 곳)은 복사해 붙이기용으로 남겨 둔 칸이라 읽지 않는다.
"""
from __future__ import annotations

import datetime as dt
import re

from openpyxl import load_workbook
from openpyxl.utils import range_boundaries

from ..lab_catalog import ANTIGENS, MAX_GROUP

ANTIGEN_NAMES = {k: v[0] for k, v in ANTIGENS.items()}

TITLE = re.compile(r"혈\s*청\s*검\s*사.*결\s*과\s*서")


def _norm(v) -> str:
    return re.sub(r"\s+", "", str(v)) if v is not None else ""


# ---------- 항원 이름 ----------

def antigen_code(text: str) -> str | None:
    """'LPAI (HI)', ' IB (ELISA)', 'ND (뉴캣슬병) HI', 'IBD-XR', 'CAV', 'SG (가금티푸스)응집반응' → 코드"""
    s = _norm(text).upper()
    if not s:
        return None
    elisa = "ELISA" in s
    head = re.match(r"[A-Z][A-Z0-9\-]*", s)
    k = head.group(0) if head else s
    table = [
        (("LPAI", "AI", "H9", "AIV"), "ai_elisa" if elisa else "lpai_hi"),
        (("ND", "NDV"), "nd_elisa" if elisa else "nd_hi"),
        (("EDS",), "eds_hi"),
        (("SG",), "sg_agg"),
        (("IBD", "IBD-XR", "IBDXR"), "ibd_elisa"),
        (("IB", "IBV"), "ib_elisa"),
        (("MG",), "mg_elisa"),
        (("MS",), "ms_elisa"),
        (("APV", "AMPV", "TRT"), "apv_elisa"),
        (("CAV", "CIAV"), "ciav_elisa"),
        (("AE",), "ae_elisa"),
        (("REO",), "reo_elisa"),
        (("REV", "RE"), "rev_elisa"),
        (("ALV",), "alv_elisa"),
        (("FADV", "FAV"), "fadv_elisa"),
        (("ILT",), "ilt_elisa"),
        (("SE",), "se_elisa"),
    ]
    k2 = k.rstrip("-")
    for names, code in table:
        if k2 in names:
            return code
    for names, code in table:  # 'IBD-XR(ELISA)' 처럼 붙어 있는 경우
        if any(k2.startswith(n) for n in sorted(names, key=len, reverse=True)):
            return code
    return None


# ---------- 시트 읽기 도우미 ----------

class Sheet:
    def __init__(self, ws):
        self.ws = ws
        pa = ws.print_area
        if isinstance(pa, (list, tuple)):
            pa = pa[0] if pa else None
        if pa:
            ref = pa.split("!")[-1].replace("$", "")
            self.c1, self.r1, self.c2, self.r2 = range_boundaries(ref)
        else:
            self.c1, self.r1, self.c2, self.r2 = 1, 1, ws.max_column, ws.max_row
        self.r2 = min(self.r2, ws.max_row)
        self.merged: dict[tuple[int, int], tuple[int, int]] = {}
        for m in ws.merged_cells.ranges:
            for r in range(m.min_row, m.max_row + 1):
                for c in range(m.min_col, m.max_col + 1):
                    self.merged[(r, c)] = (m.min_row, m.min_col)

    def v(self, r: int, c: int):
        r0, c0 = self.merged.get((r, c), (r, c))
        return self.ws.cell(r0, c0).value

    def own(self, r: int, c: int):
        return self.ws.cell(r, c).value

    def pink(self, r: int, c: int) -> bool:
        f = self.ws.cell(r, c).fill
        if not f or not f.fill_type:
            return False
        fg = f.fgColor
        if fg.type == "rgb" and isinstance(fg.rgb, str) and len(fg.rgb) >= 6:
            h = fg.rgb[-6:]
            try:
                rr, gg, bb = int(h[:2], 16), int(h[2:4], 16), int(h[4:], 16)
            except ValueError:
                return False
            return rr >= 0xF0 and bb >= 0xD0 and gg <= 0xD8 and rr - gg >= 0x20
        if fg.type == "indexed":
            return fg.indexed in (45, 7, 14, 33)  # 연분홍·분홍 계열 색 번호
        return False


def _pink_row(sh: "Sheet", r: int, cols: list[int], mean_col: int | None) -> bool:
    """분홍 줄: 평균 칸이 분홍이거나, 줄의 칸 셋 이상이 분홍 (칸마다 색을 칠한 정도가 시트마다 다르다)"""
    if mean_col and sh.pink(r, mean_col):
        return True
    return sum(1 for c in cols if sh.pink(r, c)) >= 3


def _int(v) -> int | None:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return int(round(v)) if abs(v - round(v)) < 1e-6 else None
    s = str(v).strip()
    return int(s) if re.fullmatch(r"\d{1,4}", s) else None


def _num(v) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    try:
        return float(str(v).strip())
    except (TypeError, ValueError):
        return None


def _date(v, year_hint: int | None = None) -> dt.date | None:
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if isinstance(v, (int, float)) and 30000 < v < 60000:  # 엑셀 날짜 숫자
        return dt.date(1899, 12, 30) + dt.timedelta(days=int(v))
    s = str(v or "").strip()
    m = re.fullmatch(r"(\d{4})[.\-/년 ]+(\d{1,2})[.\-/월 ]+(\d{1,2})\.?일?", s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    m = re.fullmatch(r"(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})", s)
    if m:
        try:
            return dt.date(2000 + int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    m = re.fullmatch(r"(\d{1,2})[./](\d{1,2})", s)
    if m and year_hint:
        try:
            return dt.date(year_hint, int(m.group(1)), int(m.group(2)))
        except ValueError:
            return None
    return None


def _yymmdd(s: str) -> dt.date | None:
    """'1동(260325)' · '육성1동(20260410)' 의 괄호 속 입추일 (괄호 없이 숫자만 있어도)"""
    m = re.search(r"\((\d{6}|\d{8})\)", s or "") or re.fullmatch(r"\s*(\d{6}|\d{8})\s*", s or "")
    if not m:
        return None
    t = m.group(1)
    try:
        if len(t) == 6:
            return dt.date(2000 + int(t[:2]), int(t[2:4]), int(t[4:]))
        return dt.date(int(t[:4]), int(t[4:6]), int(t[6:]))
    except ValueError:
        return None


def _age(v) -> tuple[int | None, str | None]:
    """'53일령' → 53, '9주령' → 63, 142 → 142"""
    if v is None:
        return None, None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v), None
    s = str(v).strip()
    m = re.search(r"(\d+)\s*주", s)
    if m:
        return int(m.group(1)) * 7, s
    m = re.search(r"(\d+)", s)
    return (int(m.group(1)), s) if m else (None, s or None)


def _house_of(label: str) -> str:
    t = re.sub(r"\s*\((\d{6}|\d{8})\)\s*", "", label or "").strip(" -")
    return "" if re.fullmatch(r"\d{6}|\d{8}", t) else t


def _house_from_title(title: str) -> str:
    """시트 이름에서 계사만: '자연알로-부여 3동' → '3동', '봉화농장5동(250819)' → '5동' (없으면 빈 글)"""
    t = re.sub(r"\(.*?\)", " ", title or "")
    m = [x.group(0) for x in re.finditer(r"(?:(?:육성|중추|성계|산란|병아리)\s*)?(?:\d+(?:-\d+)?|[A-Za-z]|(?<![가-힣])[가-힣])동", t)]
    if m:
        return m[-1].replace(" ", "")
    m = re.search(r"(육성사|육성동|육성|병아리동)", t)
    return m.group(1) if m else ""


def _group_cols(sh: Sheet, r: int, c_from: int, c_to: int) -> dict[int, int]:
    """한 줄에서 0,1,2,… 로 이어지는 역가군 머리 칸 → {열: 역가군}"""
    cols: dict[int, int] = {}
    expect = 0
    for c in range(c_from, c_to + 1):
        n = _int(sh.own(r, c))
        if n == expect:
            cols[c] = n
            expect += 1
        elif cols and n is not None:
            break
    return cols if len(cols) >= 4 and min(cols.values()) == 0 else {}


def _counts(sh: Sheet, r: int, gcols: dict[int, int]) -> list[int]:
    top = max(gcols.values())
    out = [0] * (min(top, MAX_GROUP) + 1)
    for c, g in gcols.items():
        n = _int(sh.own(r, c))
        if n and g <= MAX_GROUP:
            out[g] = n
    while len(out) > 1 and out[-1] == 0:
        out.pop()
    return out


def _label_ok(s) -> str | None:
    t = re.sub(r"\s+", " ", str(s or "")).strip()
    if not t or len(t) > 20 or _num(t) is not None or isinstance(s, (dt.date, dt.datetime)):
        return None
    return t


def _header(sh: Sheet, r1: int, r2: int) -> dict:
    """머리 칸: 라벨 오른쪽 첫 값 (병합 칸 고려)"""
    keys = {
        "의뢰자": "requester", "농장명": "farm", "계사명": "house", "채취일": "sampled_on", "시료채취일": "sampled_on",
        "채혈일": "sampled_on", "입추일": "placed_on", "사육수수": "head_count", "사육종": "breed", "일령": "age",
        "의뢰일": "requested_on", "신청일": "requested_on", "검사방법": "method", "접수번호": "report_no",
    }
    out: dict = {}
    for r in range(r1, r2 + 1):
        c = sh.c1
        while c <= sh.c2:
            k = keys.get(_norm(sh.own(r, c)))
            if k and k not in out:
                # 같은 줄 오른쪽에서 라벨이 아닌 첫 값
                for c2 in range(c + 1, min(sh.c2, c + 12) + 1):
                    if (r, c2) in sh.merged and sh.merged[(r, c2)] != (r, c2) and sh.merged[(r, c2)][1] <= c:
                        continue
                    val = sh.own(r, c2)
                    if val is None or str(val).strip() == "":
                        continue
                    if keys.get(_norm(val)):
                        break
                    out[k] = val
                    break
            c += 1
    return out


# ---------- 1) 누적판 ----------

def _panels(sh: Sheet) -> list[dict]:
    """'채혈일 · 일령 · 시료수 · 0…' 머리 줄 → 칸 하나"""
    out = []
    for r in range(sh.r1, sh.r2 + 1):
        for c in range(sh.c1, sh.c2 + 1):
            if _norm(sh.own(r, c)) != "채혈일":
                continue
            row: dict = {}
            for x in range(c, min(sh.c2, c + 30) + 1):
                k = _norm(sh.own(r, x))
                if k and k not in row:
                    row[k] = x
                if x > c and k == "채혈일":
                    break  # 오른쪽 칸의 머리
            if "시료수" not in row:
                continue
            ncol = row["시료수"]
            gcols = _group_cols(sh, r, ncol + 1, min(sh.c2, ncol + 22))
            if not gcols:
                continue
            mcol = next((x for x in range(max(gcols) + 1, min(sh.c2, max(gcols) + 3) + 1) if _norm(sh.own(r, x)) == "평균"), None)
            # 항원 이름: 머리 줄 바로 위 (칸 범위 안 글)
            title = ""
            for rr in (r - 1, r - 2):
                if rr < sh.r1:
                    continue
                t = " ".join(str(sh.own(rr, x)).strip() for x in range(c, (mcol or max(gcols)) + 1) if sh.own(rr, x) not in (None, ""))
                if t and antigen_code(t):
                    title = t
                    break
            out.append({"row": r, "date": c, "age": row.get("일령"), "n": ncol, "g": gcols, "mean": mcol,
                        "title": title, "antigen": antigen_code(title)})
    return out


def _panel_rows(sh: Sheet, p: dict, stop: int, year_hint: int | None) -> list[dict]:
    rows = []
    cur_d = cur_a = None
    end_col = p["mean"] or max(p["g"])
    for r in range(p["row"] + 1, stop):
        if _norm(sh.own(r, p["date"])) == "채혈일":
            break
        # 소견서·백신내역 칸이나 다른 항원 이름이 나오면 이 칸은 끝
        words = [str(sh.own(r, c)) for c in range(p["date"], end_col + 1) if isinstance(sh.own(r, c), str) and sh.own(r, c).strip()]
        if any(re.search(r"소견|백신|임상|통보서|결과서", w) for w in words) or any(antigen_code(w) and "(" in w for w in words):
            break
        d_raw = sh.v(r, p["date"])
        d = _date(d_raw, year_hint)
        a = _int(sh.v(r, p["age"])) if p["age"] else None
        if d:
            if d != cur_d:
                cur_a = None
            cur_d = d
        if a is not None:
            cur_a = a
        n = _int(sh.own(r, p["n"]))
        counts = _counts(sh, r, p["g"])
        if not n and not sum(counts):
            continue
        if cur_d is None:
            continue
        # 구분 글: 평균 칸 오른쪽 또는 채혈일 칸 왼쪽 (두 칸 사이 가운데 칸)
        label = None
        for c in ([p["mean"] + 1] if p["mean"] else []) + [p["date"] - 1]:
            if sh.c1 <= c <= sh.c2:
                label = _label_ok(sh.v(r, c))
                if label:
                    break
        pink = _pink_row(sh, r, [p["n"], *p["g"], *([p["mean"]] if p["mean"] else [])], p["mean"])
        rows.append({"date": cur_d, "age": cur_a, "n": n or sum(counts), "counts": counts, "label": label, "pink": pink,
                     "mean": _num(sh.own(r, p["mean"])) if p["mean"] else None, "row": r})
    return rows


def _split_label(label: str | None) -> tuple[str | None, str | None]:
    """'1-앞' · '2층 뒤' → (구분, 위치)"""
    if not label:
        return None, None
    m = re.match(r"^(.*?)[\s\-_/]*(앞|뒤)$", label)
    if m:
        return (m.group(1).strip() or None), ("front" if m.group(2) == "앞" else "back")
    return label, None


def _assign_positions(rows: list[dict]) -> list[dict]:
    """같은 채혈일·같은 구분 안에서 분홍 줄이 있으면 분홍=뒤, 흰=앞.
    구분 글이 없는데 흰·분홍 짝이 여러 번 나오면 (층 이름을 빠뜨린 경우) 차례대로 '구분1', '구분2'."""
    for x in rows:
        x["label"], x["fixed_pos"] = _split_label(x["label"])
    by: dict = {}
    for x in rows:
        by.setdefault((x["date"], x["label"], x.get("antigen")), []).append(x)
    for (d, label, _ag), grp in by.items():
        has_pink = any(x["pink"] for x in grp)
        whites = [x for x in grp if not x["pink"]]
        if label is None and has_pink and len(whites) > 1:
            k = 0
            for x in grp:
                if not x["pink"]:
                    k += 1
                x["label"] = f"구분{k or 1}"
        for x in grp:
            x["position"] = x["fixed_pos"] or (("back" if x["pink"] else "front") if has_pink else None)
    return rows


def parse_cumulative(sh: Sheet, title: str, head: dict) -> list[dict]:
    panels = _panels(sh)
    if not panels:
        return []
    house_raw = str(head.get("house") or "").strip()
    placed = _yymmdd(house_raw) or _yymmdd(title)
    house = _house_of(house_raw) or _house_from_title(title)
    year_hint = placed.year if placed else None
    by_date: dict[dt.date, dict] = {}
    warns: list[str] = []
    # 칸마다 줄을 먼저 읽고, 채혈일·일령 짝이 다른 칸과 어긋나면 (복사하다 채혈일만 바뀐 경우) 일령을 믿는다
    panel_rows = []
    for p in panels:
        if not p["antigen"]:
            continue
        nxt = [q["row"] for q in panels if q["date"] == p["date"] and q["row"] > p["row"]]
        panel_rows.append((p, _panel_rows(sh, p, min(nxt) if nxt else sh.r2 + 1, year_hint)))
    from collections import Counter

    dwarn: dict[dt.date, list[str]] = {}
    pairs = Counter((x["date"], x["age"]) for _, rows in panel_rows for x in rows if x["age"] is not None)
    age_date: dict[int, dt.date] = {}
    date_age: dict[dt.date, int] = {}
    for (d, a), _n in pairs.most_common():
        age_date.setdefault(a, d)
        date_age.setdefault(d, a)
    for p, rows in panel_rows:
        for x in rows:
            a, d = x["age"], x["date"]
            if a is None or date_age.get(d) == a:
                continue
            good = age_date.get(a)
            if good and good != d:
                msg = f"{ANTIGEN_NAMES.get(p['antigen'], p['antigen'])} 칸의 채혈일이 {d:%m/%d}로 적혀 있지만 {a}일령은 다른 칸에서 {good:%m/%d}이라 {good:%m/%d}로 맞춤"
                if msg not in dwarn.setdefault(good, []):
                    dwarn[good].append(msg)
                x["date"] = good
    for i, p in enumerate(panels):
        if not p["antigen"]:
            nxt0 = [q["row"] for q in panels if q["date"] == p["date"] and q["row"] > p["row"]]
            if _panel_rows(sh, p, min(nxt0) if nxt0 else sh.r2 + 1, year_hint):
                warns.append(f"항원 이름을 못 읽은 칸: '{p['title'] or '?'}' ({p['row']}행)")
            continue
        # 같은 열에서 다음 칸 머리 줄 전까지
        rows = _assign_positions(next(r for q, r in panel_rows if q is p))
        for x in rows:
            it = by_date.setdefault(x["date"], {"ages": [], "sero": [], "rows": []})
            if x["age"] is not None:
                it["ages"].append(x["age"])
            it["sero"].append({"antigen": p["antigen"], "group_label": x["label"], "layer": x["label"],
                               "position": x["position"], "counts": x["counts"], "n": x["n"], "mean_xlsx": x["mean"]})
    items = []
    for d, it in sorted(by_date.items()):
        ages = sorted(set(it["ages"]))
        age = ages[0] if ages else ((d - placed).days if placed else None)
        w = list(warns) + dwarn.get(d, [])
        if len(ages) > 1:
            w.append(f"같은 채혈일에 일령이 여러 개: {', '.join(map(str, ages))}")
        items.append({
            "layout": "cumulative", "kind": "serology", "form": "sero_table", "sheet": title,
            "farm": str(head.get("farm") or "").strip() or None, "house": house or None, "house_raw": house_raw or None,
            "placed_on": placed, "sampled_on": d, "requested_on": d, "age_days": age,
            "sero": _dedupe(it["sero"], w), "samples": [], "warnings": w,
        })
    return items


def _dedupe(sero: list[dict], warns: list[str]) -> list[dict]:
    if any(re.fullmatch(r"구분\d+", s.get("layer") or "") for s in sero):
        w = "같은 채혈일에 흰 줄·분홍 줄 짝이 여러 번인데 층 이름이 없어 위에서부터 '구분1', '구분2'로 둠"
        if w not in warns:
            warns.append(w)
    """같은 항원·구분·위치가 두 번 나오면 (같은 날 줄을 둘로 나눈 경우) 구분에 번호를 붙여 둘 다 남긴다"""
    seen: dict = {}
    out = []
    for s in sero:
        k = (s["antigen"], s["layer"], s["position"])
        seen[k] = seen.get(k, 0) + 1
        if seen[k] > 1:
            s = {**s, "layer": f"{s['layer'] or ''}#{seen[k]}".lstrip(), "group_label": f"{s['group_label'] or ''}#{seen[k]}".lstrip()}
            warns.append(f"{s['antigen']} 같은 구분의 줄이 여러 개 ({k[1] or '구분 없음'})")
        out.append(s)
    return out


# ---------- 2) 성적서판 ----------

def _pages(sh: Sheet) -> list[tuple[int, int]]:
    starts = [r for r in range(sh.r1, sh.r2 + 1)
              if any(isinstance(sh.own(r, c), str) and TITLE.search(sh.own(r, c)) for c in range(sh.c1, min(sh.c2, sh.c1 + 6) + 1))]
    if not starts:
        return [(sh.r1, sh.r2)]
    return [(s, (starts[i + 1] - 1) if i + 1 < len(starts) else sh.r2) for i, s in enumerate(starts)]


def _report_tables(sh: Sheet, r1: int, r2: int) -> tuple[list[dict], list[dict], list[str]]:
    sero, samples, warns = [], [], []
    r = r1
    while r <= r2:
        hit = None
        for c in range(sh.c1, sh.c2 + 1):
            if _norm(sh.own(r, c)) == "구분":
                hit = c
                break
        if hit is None:
            r += 1
            continue
        row: dict = {}
        for x in range(hit, sh.c2 + 1):
            k = _norm(sh.own(r, x))
            if k and k not in row:
                row[k] = x
        ncol = row.get("시료수")
        if ncol is None:
            r += 1
            continue
        if "응집여부" in row:  # 평판응집: 시료마다 X/O
            rr = r + 2
            while rr <= r2:
                name = sh.v(rr, hit)
                if _norm(name) in ("구분", "") and _int(sh.own(rr, ncol)) is None:
                    break
                n = _int(sh.own(rr, ncol))
                if name and n:
                    marks = []
                    for k in range(rr, min(rr + 4, r2 + 1)):
                        if k > rr and (_norm(sh.v(k, hit)) not in ("", _norm(name)) or _int(sh.own(k, ncol))):
                            break
                        for c in range(ncol + 1, sh.c2 + 1):
                            m = _norm(sh.own(k, c)).upper()
                            if m in ("X", "×", "-", "O", "○", "+", "◯"):
                                marks.append(m)
                    result_txt = next((str(sh.own(rr, c)).strip() for c in range(sh.c2, ncol, -1)
                                       if isinstance(sh.own(rr, c), str) and re.search(r"양성|음성|의심", sh.own(rr, c))), None)
                    pos = sum(1 for m in marks if m in ("O", "○", "+", "◯"))
                    nm = re.sub(r"\s+", " ", str(name)).replace("( ", "(").strip()
                    res = "positive" if pos or (result_txt and "양성" in result_txt) else "negative" if marks or result_txt else "na"
                    samples.append({"sample": nm, "result": res, "value": f"{pos}/{len(marks) or n}수 양성",
                                    "control": False})
                rr += 1
            r = rr
            continue
        # 역가군 표
        grow = next((k for k in (r, r + 1) if _group_cols(sh, k, ncol, sh.c2)), None)
        if grow is None:
            r += 1
            continue
        gcols = _group_cols(sh, grow, ncol, sh.c2)
        mcol = next((x for x in range(max(gcols) + 1, sh.c2 + 1) if _norm(sh.own(r, x)).startswith("평균")), None)
        rr = grow + 1
        cur = None
        group_rows: list[dict] = []
        while rr <= r2:
            nm = sh.own(rr, hit)
            if _norm(nm) in ("구분", "소견", "임상증상"):
                break
            n = _int(sh.own(rr, ncol))
            counts = _counts(sh, rr, gcols)
            if nm not in (None, ""):
                code = antigen_code(str(nm))
                label = None
                if code:
                    rest = re.sub(r"^\s*[A-Za-z][A-Za-z0-9\-]*\s*(\([^)]*\))?", "", str(nm)).strip(" -()")
                    label = rest or None
                cur = (code, label, str(nm).strip())
            elif not n and not sum(counts):
                if cur is None and rr > grow + 2:
                    break
                rr += 1
                continue
            if (n or sum(counts)) and cur:
                if not cur[0]:
                    warns.append(f"항원 이름을 못 읽은 줄: '{cur[2]}' ({rr}행)")
                else:
                    group_rows.append({"antigen": cur[0], "label": cur[1], "n": n or sum(counts), "counts": counts,
                                       "pink": _pink_row(sh, rr, [ncol, *gcols, *([mcol] if mcol else [])], mcol),
                                       "mean": _num(sh.own(rr, mcol)) if mcol else None})
            rr += 1
        for x in group_rows:
            x["date"] = None
        by: dict = {}
        for x in _assign_positions(group_rows):
            sero.append({"antigen": x["antigen"], "group_label": x["label"], "layer": x["label"], "position": x["position"],
                         "counts": x["counts"], "n": x["n"], "mean_xlsx": x["mean"]})
        r = rr
    return sero, samples, warns


def parse_reports(sh: Sheet, title: str) -> list[dict]:
    items = []
    for p1, p2 in _pages(sh):
        head = _header(sh, p1, min(p2, p1 + 14))
        sero, samples, warns = _report_tables(sh, p1, p2)
        if not sero and not samples:
            continue
        sampled = _date(head.get("sampled_on"))
        requested = _date(head.get("requested_on"))
        placed = _date(head.get("placed_on"))
        if sampled is None and requested:
            sampled = requested
            warns.append("채취일이 비어 있어 의뢰일을 채혈일로 둠")
        age, age_text = _age(head.get("age"))
        if age is None and sampled and placed:
            age = (sampled - placed).days
        opinion = None
        for r in range(p1, p2 + 1):
            for c in range(sh.c1, sh.c2 + 1):
                if _norm(sh.own(r, c)) in ("소견", "소견서"):
                    txt = [str(sh.own(r, x)).strip() for x in range(c + 1, sh.c2 + 1) if isinstance(sh.own(r, x), str) and sh.own(r, x).strip()]
                    if txt:
                        opinion = "\n".join(txt)[:2000]
        hc = head.get("head_count")
        hc = _int(re.sub(r"[^\d]", "", str(hc))) if hc not in (None, "") else None
        items.append({
            "layout": "report", "kind": "serology", "form": "sero_table", "sheet": title,
            "farm": str(head.get("farm") or "").strip() or None, "house": _house_of(str(head.get("house") or "")) or None,
            "house_raw": str(head.get("house") or "").strip() or None,
            "requester": str(head.get("requester") or "").strip() or None,
            "placed_on": placed, "sampled_on": sampled, "requested_on": requested or sampled,
            "age_days": age, "age_text": age_text, "head_count": hc,
            "method": str(head.get("method") or "").strip() or None, "opinion": opinion,
            "sero": _dedupe(sero, warns), "samples": samples, "warnings": warns, "page_row": p1,
        })
    return items


# ---------- 파일 ----------

def parse(path: str) -> list[dict]:
    wb = load_workbook(path, data_only=True)
    out: list[dict] = []
    for ws in wb.worksheets:
        if ws.sheet_state != "visible":
            continue
        sh = Sheet(ws)
        texts = [str(sh.own(r, c)) for r in range(sh.r1, min(sh.r2, sh.r1 + 3) + 1) for c in range(sh.c1, min(sh.c2, sh.c1 + 8) + 1)
                 if sh.own(r, c)]
        if any(re.search(r"PCR", t, re.I) for t in texts) and not any(TITLE.search(t) for t in texts):
            continue  # 혈청 파일 안의 PCR 성적서는 PCR 가져오기에서
        if _panels(sh):
            head = _header(sh, sh.r1, min(sh.r2, sh.r1 + 12))
            items = parse_cumulative(sh, ws.title, head)
        else:
            items = parse_reports(sh, ws.title)
        for it in items:
            it["_file"] = path
        out += items
    return out
