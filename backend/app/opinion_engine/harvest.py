"""소견 수집기: 결과 표를 읽을 수 있든 없든 엑셀 시트에서 '소견' 글을 찾는다.

찾는 순서 (시트마다 소견 하나)
1) 이름표: '소견', '검사소견', '종합소견', '소견서' 칸 → 같은 칸의 ':' 뒤 글, 그 오른쪽·아래 줄의 문장
   (결과 표 머리글·숫자·발행 기관 글은 빼고, 멈춤 이름표(백신내역·비고·발행·본 통보서 …)가 나오면 멈춘다)
2) 이름표가 없거나 비었으면: 항원 줄('ND : …', '* SG/SP : …'), '의뢰하신 가검물 …' 문장,
   소견 낱말(항체·역가·균일·검출·확인·필요 …)이 둘 이상 든 긴 문장
여러 칸에 나뉜 글은 읽는 순서(행→열)로 이어 붙이고, 같은 글이 되풀이되면 한 번만 둔다.
"""
from __future__ import annotations

import os
import re
import unicodedata

from .text import TOKENS, norm

LABEL = re.compile(r"^\s*(?:검\s*사\s*|종\s*합\s*)?소\s*견\s*(?:서)?\s*[:：]?\s*(.*)$", re.S)
STOP = re.compile(r"(백\s*신\s*내\s*역|비\s*고|발\s*행\s*(일|기관)|본\s*통보서|결과서는|이 결과서|반석엘티씨|BANSUK|대금로|TEL\s*[:.]|FAX|"
                  r"검사목적|사용할 수 없|소송|채\s*혈\s*일|시\s*료\s*수|접\s*수\s*번\s*호|의\s*뢰\s*자|농\s*장\s*명)")
NOISE = re.compile(r"(검사결과\s*\(|미검출,|S/P\s*[<>≦≧]|Titer\s*\d|ELISA\s*Titer|양성대조|음성대조|^\(?[A-Za-z가-힣 ]{0,12}\)?\s*ELISA$|^\(.*\)\s*(HI|ELISA)$)")
KW = re.compile(r"(항체|역가|균일|양성|음성|검출|감염|접종|백신|관찰|확인|요망|필요|의심|추정|판단|형성|양호|주의|분리|동정)")
_tok = "|".join(sorted((re.escape(t) for t in TOKENS), key=len, reverse=True))
AG_LINE = re.compile(rf"^\s*[*•·\-]?\s*(?:{_tok})(?:\s*[,/·]\s*(?:{_tok}))*\s*[:：]\s*\S", re.I)
REQ = re.compile(r"의뢰하신\s*가검물|가검물\s*\d+\s*점\s*중|에서\s*.+(검출|분리)")


def _sentence(t: str) -> bool:
    t = t.strip()
    if len(t) < 6 or not re.search(r"[가-힣]", t) or NOISE.search(t) or STOP.search(t):
        return False
    return bool(AG_LINE.match(t) or REQ.search(t) or KW.search(t))


def _grids(path: str):
    """(시트 이름, {(행, 열): 글}) — xlsx는 openpyxl, xls는 xlrd."""
    if path.lower().endswith(".xls"):
        import xlrd

        wb = xlrd.open_workbook(path)
        for s in wb.sheets():
            g = {}
            for r in range(s.nrows):
                for c, v in enumerate(s.row_values(r)):
                    if isinstance(v, str) and v.strip():
                        g[(r, c)] = v
            yield s.name, g
        return
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    for ws in wb.worksheets:
        g = {}
        for r, row in enumerate(ws.iter_rows(values_only=True)):
            for c, v in enumerate(row):
                if isinstance(v, str) and v.strip():
                    g[(r, c)] = v
        yield ws.title, g


def _join(texts: list[str]) -> str:
    out: list[str] = []
    seen: set[str] = set()
    for t in texts:
        for line in str(t).replace("\r", "").split("\n"):
            k = norm(line)
            if not k or k in seen:
                continue
            seen.add(k)
            out.append(line.rstrip())
    return "\n".join(out).strip()


def sheet_opinions(g: dict) -> list[tuple[int, str]]:
    """[(행, 소견)] — 성적서판처럼 한 시트에 성적서가 여러 장이면 장마다."""
    cells = sorted(g.items())
    found: list[tuple[int, str]] = []
    # 1) 이름표 (나오는 곳마다)
    for (r, c), v in cells:
        m = LABEL.match(v)
        if not m or len(norm(v)) > 400:
            continue
        got: list[str] = []
        if norm(m.group(1)) and _sentence(m.group(1)):
            got.append(m.group(1))
        blank = 0
        for rr in range(r, r + 18):
            row = [(cc, t) for (r2, cc), t in cells if r2 == rr and cc >= c and (rr, cc) != (r, c)]
            if rr > r and any(STOP.search(t) for _, t in row):
                break
            texts = [t for _, t in sorted(row) if _sentence(t)]
            if texts:
                got += texts
                blank = 0
            elif got:
                blank += 1
                if blank >= 3:
                    break
        op = _join(got)
        if len(norm(op)) >= 6 and all(norm(op) != norm(x) for _, x in found):
            found.append((r, op))
    if found:
        return found
    # 2) 문장 모양으로
    got = [v for (_, _), v in cells if (AG_LINE.match(v) or REQ.search(v) or (len(norm(v)) >= 25 and len(KW.findall(v)) >= 2))
           and not NOISE.search(v) and not STOP.search(v)]
    op = _join(got)
    return [(0, op)] if len(norm(op)) >= 6 else []


def _farm_hint(sheet: str) -> str | None:
    m = re.search(r";\s*([^;()]+?)\s*\(", sheet) or re.search(r"^\s*(?:[A-Za-z]+[-\s]?\d+\s*)?([가-힣][^()]{1,30}?)\s*\(", sheet)
    return norm(m.group(1)) if m else None


def harvest(path: str) -> list[dict]:
    """[{sheet, row, opinion, farm_hint, file}] — 시트(또는 시트 안 성적서 한 장)마다 소견 하나."""
    out = []
    for sheet, g in _grids(path):
        for row, op in sheet_opinions(g):
            out.append({"sheet": sheet, "row": row, "opinion": op, "farm_hint": _farm_hint(sheet), "file": path})
    return out


def kind_of(path: str) -> str:
    p = unicodedata.normalize("NFC", path).replace("\\", "/")
    if "세균" in p or "배양" in p:
        return "culture"
    if "혈청" in p or "ELISA" in p.upper():
        return "serology"
    return "pcr"


def files(paths: list[str]) -> list[str]:
    out = []
    for p in paths:
        if os.path.isdir(p):
            for root, _, names in os.walk(p):
                out += [os.path.join(root, n) for n in names
                        if n.lower().endswith((".xlsx", ".xlsm", ".xls")) and not n.startswith("~$")]
        elif os.path.isfile(p):
            out.append(p)
    return sorted(out)
