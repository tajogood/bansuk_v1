"""성적서 머리의 계사명·입추일·일령을 계사별 줄로 나눈다 (여러 줄이어도 빠뜨리지 않는다).

실제 성적서에 나오는 꼴:
  계사명  '4,6,7동' · '7,9,10,12동' · '육성A,B동' · '1,4동'
  입추일  '4,6동 : 2024.09.09' + 다음 줄(또는 다음 칸) '7동 : 2024.05.13'
          '7, 12동 : 2023.01.13\\n9, 10동 : 2022.11.02'
          '2023.03.03\\n2023.02.07'            (계사 이름 없이 계사명 순서대로)
          '1농장 : 2022.07.13\\n2농장 : 2022.06.29'  (계사명 칸이 비고 농장 단위)
  일령    '276일령, 395일령' (입추일 묶음 또는 계사 순서대로) · '2동 : 46일령\\n5동 : 42일령' · '72일령\\n75일령'

결과 줄: {"label": "4동", "placed_on": "2024-09-09", "age_days": 276}
짝을 맞출 수 없으면 맞춘 것까지만 채우고 ok=False — 원문(placed_text·age_text)은 따로 그대로 남긴다.
"""
from __future__ import annotations

import datetime as dt
import re

SEP = r"[,，/·、]"
DATE_RE = re.compile(r"(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})")


def _key(s: str) -> str:
    return re.sub(r"[\s\-]", "", s or "")


def expand(text: str | None) -> list[str]:
    """'4,6,7동' → ['4동', '6동', '7동'], '육성A,B동' → ['육성A동', '육성B동'], '1~6동' → 1동…6동, '3동-1호차' → 그대로."""
    if not text:
        return []
    toks = [t.strip() for t in re.split(SEP, str(text)) if t.strip()]
    if not toks:
        return []
    last = re.sub(r"\s+", "", toks[-1])
    m = re.search(r"([가-힣]+)$", last)
    suffix = m.group(1) if m and re.search(r"[0-9A-Za-z]", last) else ""
    first = re.sub(r"\s+", "", toks[0])
    pm = re.match(r"^([가-힣]+)(?=[0-9A-Za-z])", first)
    prefix = pm.group(1) if pm else ""
    out: list[str] = []
    for i, t in enumerate(toks):
        t = re.sub(r"\s+", "", t)
        rg = re.fullmatch(r"([가-힣]*)(\d+)~(\d+)([가-힣]*)", t)  # 1~6동
        if rg and int(rg.group(2)) < int(rg.group(3)) <= int(rg.group(2)) + 40:
            sfx = rg.group(4) or suffix
            out.extend(f"{rg.group(1) or (prefix if i else '')}{n}{sfx}" for n in range(int(rg.group(2)), int(rg.group(3)) + 1))
            continue
        if len(toks) == 1:
            out.append(t)
            continue
        if i > 0 and prefix and re.fullmatch(r"[0-9A-Za-z]+[가-힣]*", t):
            t = prefix + t
        if suffix and not t.endswith(suffix) and re.search(r"[0-9A-Za-z]$", t):
            t = t + suffix
        out.append(t)
    return out


def _lines(text: str | None) -> list[str]:
    return [ln.strip() for ln in re.split(r"[\r\n]+", str(text or "")) if ln.strip()]


def _date(s: str) -> str | None:
    m = DATE_RE.search(s)
    if not m:
        return None
    try:
        return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
    except ValueError:
        return None


def _age(seg: str) -> int | None:
    m = re.search(r"(\d{1,4})\s*주\s*령", seg)
    if m:
        return int(m.group(1)) * 7  # 주령 → 일령 (원문은 age_text에 그대로)
    m = re.search(r"(\d{1,4})\s*일\s*령", seg) or re.fullmatch(r"\s*(\d{1,4})\s*", seg)
    return int(m.group(1)) if m else None


def _groups(text: str | None, kind: str) -> list[tuple[list[str] | None, object]]:
    """[(계사들 또는 None, 값)] — 값은 입추일(iso) 또는 일령(int)."""
    out: list[tuple[list[str] | None, object]] = []
    segs: list[str] = []
    lines: list[str] = []
    for ln in _lines(text):
        # '2동 : 33주령      3동 : 22주령' 처럼 한 줄에 띄어쓰기로 이어 쓴 경우
        lines += [x for x in re.split(r"\s{3,}", ln) if x.strip()] if len(re.findall(r"[:：]", ln)) > 1 else [ln]
    for ln in lines:
        if kind == "placed":
            segs += [x for x in re.split(r"\s+/\s+|;", ln) if x.strip()]
        elif re.search(r"[:：]", ln):
            segs += [x for x in re.split(r"\s+/\s+|;", ln) if x.strip()]
        else:
            segs += [x for x in re.split(SEP, ln) if x.strip()]  # '276일령, 395일령' · '362일령 / 229일령'
    for seg in segs:
        if kind == "placed":
            m = DATE_RE.search(seg)
            if not m:
                continue
            v: object = _date(seg)
            if v is None:
                continue
            left = seg[:m.start()]
        else:
            parts = re.split(r"[:：]", seg, maxsplit=1)
            left, right = (parts[0], parts[1]) if len(parts) == 2 else ("", seg)
            v = _age(right)
            if v is None:
                continue
        left = left.strip(" :：-\t")
        labels = expand(left) if left else None
        out.append((labels or None, v))
    return out


def split_houses(house_text: str | None, placed_text: str | None, age_text: str | None) -> tuple[list[dict], bool]:
    houses = expand(house_text)
    placed = _groups(placed_text, "placed")
    ages = _groups(age_text, "age")
    # 계사명이 비었으면 입추일·일령에 적힌 이름으로 (예: 1농장, 2농장)
    for groups in (placed, ages):
        for labels, _ in groups:
            for lb in labels or []:
                if _key(lb) not in {_key(h) for h in houses}:
                    houses.append(lb)
    if not houses:
        houses = [""]
    rows = [{"label": h, "placed_on": None, "age_days": None} for h in houses]
    by_key = {_key(r["label"]): r for r in rows}
    ok = True

    def fill(groups: list, field: str, ref_groups: list | None) -> bool:
        if not groups:
            return True
        if all(lb for lb, _ in groups):
            for labels, v in groups:
                for lb in labels:
                    r = by_key.get(_key(lb))
                    if r is not None:
                        r[field] = v
            return all(r[field] is not None for r in rows if r["label"])
        vals = [v for _, v in groups]
        if len(vals) == 1:
            for r in rows:
                r[field] = vals[0]
            return True
        # 이름 없는 값 여러 개: 다른 칸의 묶음(예: 입추일 '4,6동' / '7동') 순서 → 계사 순서
        if ref_groups and all(lb for lb, _ in ref_groups) and len(ref_groups) == len(vals):
            for (labels, _), v in zip(ref_groups, vals):
                for lb in labels:
                    r = by_key.get(_key(lb))
                    if r is not None:
                        r[field] = v
            return all(r[field] is not None for r in rows)
        if len(vals) == len(rows):
            for r, v in zip(rows, vals):
                r[field] = v
            return True
        for r, v in zip(rows, vals):  # 맞출 수 있는 데까지만
            r[field] = v
        return False

    ok &= fill(placed, "placed_on", ages)
    ok &= fill(ages, "age_days", placed)
    if (placed_text and not placed) or (age_text and not ages and re.search(r"\d", str(age_text))):
        ok = False  # 글자는 있는데 하나도 못 읽음
    return rows, ok


def sample_house(name: str | None, rows: list[dict]) -> str | None:
    """시료 이름 '4동-기관, 맹장편도 등' · ' 1농장 - 간' · '육성A동' → 그 계사. 못 찾으면 None."""
    if not name or len(rows) < 1:
        return None
    k = _key(name)
    best = None
    for r in rows:
        lk = _key(r["label"])
        if lk and k.startswith(lk) and (best is None or len(lk) > len(_key(best))):
            # '1동'이 '10동-…'의 앞부분으로 잘못 맞지 않게: 이름 뒤가 숫자로 이어지면 아니다
            rest = k[len(lk):]
            if rest and rest[0].isdigit():
                continue
            best = r["label"]
    return best
