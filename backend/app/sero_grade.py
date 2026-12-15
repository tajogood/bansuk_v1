"""혈청검사 분포 등급: 평균이 아니라 '얼마나 모여 있나'로 좋음·보통·나쁨을 매긴다.

계군의 항체가는 한 덩어리로 모여 있어야 고르게 접종·방어된 것이다. 0~3군과 11~14군처럼
낮은 쪽과 높은 쪽으로 갈라지거나 넓게 흩어지면 접종이 고르지 않았거나 일부만 감염된 신호다.

- 흩어짐 = 역가군의 표준편차 (군 단위). 층·앞뒤 줄을 합쳐 검사(성적서 × 항원) 하나로 본다.
- 등급은 고정 기준값 없이, 같은 항원의 다른 검사들(이 컨설팅사에 쌓인 것)과 견준 순위로 정한다:
  흩어짐이 작은 쪽 GOOD_PCT% 안이면 좋음, 큰 쪽 (100-BAD_PCT)%면 나쁨, 그 사이는 보통.
- 두 무리로 갈린 검사(가운데가 비고 양쪽에 각각 SPLIT_SHARE 이상)는 순위와 상관없이 나쁨.
- 음성이어야 정상인 검사(SG 응집, ALV·REV·SE ELISA)는 분포 등급 대신 양성 수만 본다.
- 비교할 검사가 MIN_REF건 미만이거나 시료가 MIN_N수 미만이면 등급을 매기지 않는다.
"""
from __future__ import annotations

import bisect
import math
from typing import Iterable

from sqlalchemy.orm import Session

from .models import LabSubmission, SeroResult

EXPECT_NEG = frozenset({"sg_agg", "alv_elisa", "rev_elisa", "se_elisa"})
MIN_N = 6          # 이보다 적은 시료는 흩어짐을 믿기 어렵다
MIN_REF = 15       # 같은 항원 검사가 이만큼은 쌓여야 순위를 낸다
GOOD_PCT = 40      # 흩어짐이 작은 쪽 40% → 좋음
BAD_PCT = 80       # 흩어짐이 큰 쪽 20% → 나쁨
CORE_W = 5         # '모인 구간' 폭 (가운데 ±2군)
SPLIT_GAP = 4      # 이만큼 군이 벌어지면 (가운데 3군 이상 빔) 두 무리
SPLIT_SHARE = 0.2  # 양쪽 무리가 각각 이 비율 이상


def pool(rows: Iterable) -> list[int]:
    total: list[int] = []
    for r in rows:
        for i, c in enumerate(getattr(r, "counts", None) or []):
            while len(total) <= i:
                total.append(0)
            total[i] += int(c or 0)
    return total


def spread(counts: list[int]) -> float | None:
    n = sum(counts)
    if not n:
        return None
    m = sum(i * c for i, c in enumerate(counts)) / n
    return math.sqrt(sum(c * (i - m) ** 2 for i, c in enumerate(counts)) / n)


def core(counts: list[int]) -> dict | None:
    """시료가 가장 많이 모인 CORE_W군 폭의 구간."""
    n = sum(counts)
    if not n:
        return None
    occ = [i for i, c in enumerate(counts) if c]
    lo_min, hi_max = occ[0], occ[-1]
    best = None
    for lo in range(max(0, lo_min - CORE_W + 1), hi_max + 1):
        hi = lo + CORE_W - 1
        k = sum(counts[i] for i in range(lo, min(hi, len(counts) - 1) + 1))
        if best is None or k > best[2]:
            best = (lo, hi, k)
    lo, hi, k = best
    # 표시는 실제 시료가 있는 군까지로 좁힌다
    occ_in = [i for i in occ if lo <= i <= hi]
    return {"lo": occ_in[0], "hi": occ_in[-1], "k": k, "n": n, "share": round(k / n, 3)}


def split(counts: list[int]) -> dict | None:
    """가운데가 비고 양쪽에 무리가 있으면 {lo:[a,b], hi:[c,d]}."""
    n = sum(counts)
    occ = [i for i, c in enumerate(counts) if c]
    if n < MIN_N or len(occ) < 2:
        return None
    best = None
    for a, b in zip(occ, occ[1:]):
        if b - a < SPLIT_GAP:
            continue
        left = sum(counts[i] for i in occ if i <= a)
        if left / n >= SPLIT_SHARE and (n - left) / n >= SPLIT_SHARE and (best is None or b - a > best[1] - best[0]):
            best = (a, b)
    if not best:
        return None
    a, b = best
    return {"lo": [occ[0], a], "hi": [b, occ[-1]]}


def reference(db: Session, cid: int | None, antigens: Iterable[str] | None = None) -> dict[str, list[float]]:
    """항원별로 이 컨설팅사 검사들의 흩어짐 (오름차순)."""
    q = db.query(SeroResult.submission_id, SeroResult.antigen, SeroResult.counts).join(
        LabSubmission, LabSubmission.id == SeroResult.submission_id).filter(LabSubmission.consultancy_id == cid)
    if antigens is not None:
        ags = [a for a in set(antigens) if a not in EXPECT_NEG]
        if not ags:
            return {}
        q = q.filter(SeroResult.antigen.in_(ags))
    acc: dict[tuple[int, str], list[int]] = {}
    for sid, ag, counts in q:
        if ag in EXPECT_NEG:
            continue
        tot = acc.setdefault((sid, ag), [])
        for i, c in enumerate(counts or []):
            while len(tot) <= i:
                tot.append(0)
            tot[i] += int(c or 0)
    out: dict[str, list[float]] = {}
    for (_, ag), counts in acc.items():
        if sum(counts) >= MIN_N:
            out.setdefault(ag, []).append(spread(counts))
    for v in out.values():
        v.sort()
    return out


def grade(antigen: str, counts: list[int], ref: dict[str, list[float]]) -> dict:
    n = sum(counts)
    out: dict = {"antigen": antigen, "n": n, "grade": None, "why": None, "sd": None, "pct": None,
                 "ref_n": len(ref.get(antigen, [])), "core": core(counts), "split": None, "expect_neg": antigen in EXPECT_NEG,
                 "cut": [GOOD_PCT, BAD_PCT]}
    if antigen in EXPECT_NEG:
        pos = n - (counts[0] if counts else 0)
        out.update(positive=pos, grade="good" if n and pos == 0 else ("bad" if pos else None), why="positive" if pos else None)
        return out
    if n < MIN_N:
        out["why"] = "few_samples"
        return out
    sd = spread(counts)
    out["sd"] = round(sd, 2)
    sp = split(counts)
    out["split"] = sp
    refs = ref.get(antigen, [])
    if len(refs) >= MIN_REF:
        below = bisect.bisect_left(refs, sd - 1e-9)
        ties = bisect.bisect_right(refs, sd + 1e-9) - below
        out["pct"] = round((below + ties / 2) / len(refs) * 100)
    if sp:
        out.update(grade="bad", why="split")
    elif out["pct"] is None:
        out["why"] = "few_ref"
    elif out["pct"] <= GOOD_PCT:
        out["grade"] = "good"
    elif out["pct"] > BAD_PCT:
        out.update(grade="bad", why="spread")
    else:
        out["grade"] = "normal"
    return out


def grades_for(db: Session, s: LabSubmission, rows: list[SeroResult]) -> list[dict]:
    """성적서 하나의 항원별 등급 (표에 나온 순서대로)."""
    by: dict[str, list[SeroResult]] = {}
    for r in rows:
        by.setdefault(r.antigen, []).append(r)
    if not by:
        return []
    ref = reference(db, s.consultancy_id, by.keys())
    return [grade(ag, pool(rs), ref) for ag, rs in by.items()]


MIN_ROW_N = 4      # 줄 하나(층·앞뒤)의 시료가 이만큼은 있어야 줄 흩어짐을 기준에 넣는다
MIN_ROW_REF = 30   # 같은 항원 줄이 이만큼 쌓여야 줄 색 기준을 낸다


def row_cuts(db: Session, cid: int | None, antigens: Iterable[str]) -> dict[str, dict]:
    """성적서 표 한 줄(층·앞뒤)의 흩어짐 기준: 같은 항원의 모든 줄 가운데 GOOD_PCT·BAD_PCT 지점.

    줄은 4~5마리라 검사 전체(8~20마리)보다 흩어짐이 작게 나오므로 줄끼리 따로 견준다."""
    ags = [a for a in set(antigens) if a not in EXPECT_NEG]
    if not ags:
        return {}
    acc: dict[str, list[float]] = {}
    q = db.query(SeroResult.antigen, SeroResult.counts).join(
        LabSubmission, LabSubmission.id == SeroResult.submission_id).filter(
        LabSubmission.consultancy_id == cid, SeroResult.antigen.in_(ags))
    for ag, counts in q:
        c = [int(x or 0) for x in (counts or [])]
        if sum(c) >= MIN_ROW_N:
            acc.setdefault(ag, []).append(spread(c))
    out: dict[str, dict] = {}
    for ag, v in acc.items():
        if len(v) < MIN_ROW_REF:
            continue
        v.sort()
        at = lambda p: round(v[min(len(v) - 1, int(len(v) * p / 100))], 2)  # noqa: E731
        out[ag] = {"lo": at(GOOD_PCT), "hi": at(BAD_PCT), "rows": len(v)}
    return out


RULES = {"min_n": MIN_N, "min_ref": MIN_REF, "good_pct": GOOD_PCT, "bad_pct": BAD_PCT,
         "core_w": CORE_W, "split_gap": SPLIT_GAP, "split_share": SPLIT_SHARE}
