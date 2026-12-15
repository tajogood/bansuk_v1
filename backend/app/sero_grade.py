"""혈청검사 분포 등급: 평균이 아니라 '얼마나 모여 있나'로 좋음·보통·나쁨을 매긴다.

계군의 항체가는 한 덩어리로 모여 있어야 고르게 접종·방어된 것이다. 0~3군과 11~14군처럼
낮은 쪽과 높은 쪽으로 갈라지거나 넓게 흩어지면 접종이 고르지 않았거나 일부만 감염된 신호다.

- 흩어짐 = 역가군의 표준편차 (군 단위).
- 등급은 고정 기준값 없이, 같은 항원의 다른 검사들과 견준 순위로 정한다:
  흩어짐이 작은 쪽 GOOD_PCT% 안이면 좋음, 큰 쪽 (100-BAD_PCT)%면 나쁨, 그 사이는 보통.
- 두 무리로 갈린 검사(가운데가 비고 양쪽에 각각 SPLIT_SHARE 이상)는 순위와 상관없이 나쁨.
- 음성이어야 정상인 검사(SG 응집, ALV·REV·SE ELISA)는 분포 등급 대신 양성 수만 본다.

비교 기준 (SeroBaseline)
- 단위 둘: test = 성적서×항원 (층·앞뒤 합침, 등급용), row = 표 한 줄 (흩어짐 칸 색용; 4~5수라 따로 견준다).
- 일령대: 0~4주 / 5~16주 / 17주~ 따로. 그 일령대 자료가 모자라면 전체 일령 기준을 쓴다.
- 기간: 최근 WINDOW_DAYS(2년). 그 안에 모자라면 전체 기간. 그래도 모자라면 기준 없음(등급 없음).
- 검수 전 결과도 포함한다.
- 데이터(줄 수·마지막 id·시료 합)가 바뀌거나 날짜가 바뀌면 처음 부를 때 다시 계산한다.
  기준값이 바뀐 것만 새로 저장하고 예전 것은 current=False로 남긴다 (기준 흐름 보기).
- 발행한 성적서는 발행할 때 등급·줄 색 기준을 sero_snapshot에 고정한다.
"""
from __future__ import annotations

import bisect
import datetime as dt
import math
from typing import Iterable

from sqlalchemy import func
from sqlalchemy.orm import Session

from .models import LabSubmission, SeroBaseline, SeroResult

EXPECT_NEG = frozenset({"sg_agg", "alv_elisa", "rev_elisa", "se_elisa"})
MIN_N = 6          # 검사 하나 시료가 이보다 적으면 등급을 매기지 않는다
MIN_REF = 15       # 같은 항원 검사가 이만큼은 있어야 등급 기준을 낸다
MIN_ROW_N = 4      # 줄 하나 시료가 이만큼은 있어야 줄 기준에 넣는다
MIN_ROW_REF = 30   # 같은 항원 줄이 이만큼은 있어야 줄 색 기준을 낸다
GOOD_PCT = 40      # 흩어짐이 작은 쪽 40% → 좋음
BAD_PCT = 80       # 흩어짐이 큰 쪽 20% → 나쁨
CORE_W = 5         # '모인 구간' 폭 (가운데 ±2군)
SPLIT_GAP = 4      # 이만큼 군이 벌어지면 (가운데 3군 이상 빔) 두 무리
SPLIT_SHARE = 0.2  # 양쪽 무리가 각각 이 비율 이상
WINDOW_DAYS = 730  # 비교 기준 기간 (최근 2년)
BANDS = (("w0_4", 0, 28), ("w5_16", 29, 112), ("w17", 113, 100000))


# ---------- 분포 계산 ----------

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
    best = None
    for lo in range(max(0, occ[0] - CORE_W + 1), occ[-1] + 1):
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


def band_of(age_days: int | None) -> str | None:
    if age_days is None:
        return None
    for code, lo, hi in BANDS:
        if lo <= age_days <= hi:
            return code
    return None


def _at(values: list[float], pct: int) -> float:
    return round(values[min(len(values) - 1, int(len(values) * pct / 100))], 2)


# ---------- 비교 기준 ----------

def build(items: list[tuple], today: dt.date) -> dict[tuple[str, str, str], dict]:
    """items: (level, antigen, band|None, date|None, sd) → {(level, antigen, band): 기준}.

    band 'all'은 모든 일령, 일령대는 그 일령대만. 기간은 최근 WINDOW_DAYS, 모자라면 전체."""
    since = today - dt.timedelta(days=WINDOW_DAYS)
    groups: dict[tuple[str, str, str], list[tuple]] = {}
    for level, ag, band, day, sd in items:
        groups.setdefault((level, ag, "all"), []).append((day, sd))
        if band:
            groups.setdefault((level, ag, band), []).append((day, sd))
    out: dict[tuple[str, str, str], dict] = {}
    for key, xs in groups.items():
        need = MIN_REF if key[0] == "test" else MIN_ROW_REF
        recent = [x for x in xs if x[0] is not None and x[0] >= since]
        use, frm = (recent, since) if len(recent) >= need else (xs, None)
        if len(use) < need:
            continue
        days = [d for d, _ in use if d is not None]
        vals = sorted(round(sd, 3) for _, sd in use)
        out[key] = {"values": vals, "n": len(vals), "lo": _at(vals, GOOD_PCT), "hi": _at(vals, BAD_PCT),
                    "period_from": frm or (min(days) if days else None), "period_to": max(days) if days else None}
    return out


def _mark(db: Session, cid: int | None, today: dt.date) -> str:
    cnt, mx, tot = db.query(func.count(SeroResult.id), func.max(SeroResult.id), func.coalesce(func.sum(SeroResult.n), 0)).join(
        LabSubmission, LabSubmission.id == SeroResult.submission_id).filter(LabSubmission.consultancy_id == cid).one()
    return f"{today.isoformat()}:{cnt}:{mx or 0}:{tot}"


def _items(db: Session, cid: int | None) -> list[tuple]:
    rows = db.query(SeroResult.submission_id, SeroResult.antigen, SeroResult.counts, LabSubmission.age_days,
                    LabSubmission.sampled_on, LabSubmission.requested_on).join(
        LabSubmission, LabSubmission.id == SeroResult.submission_id).filter(LabSubmission.consultancy_id == cid)
    tests: dict[tuple[int, str], list] = {}
    items: list[tuple] = []
    for sid, ag, counts, age, sampled, requested in rows:
        if ag in EXPECT_NEG:
            continue
        c = [int(x or 0) for x in (counts or [])]
        day, band = sampled or requested, band_of(age)
        if sum(c) >= MIN_ROW_N:
            items.append(("row", ag, band, day, spread(c)))
        t = tests.setdefault((sid, ag), [[], band, day])
        for i, v in enumerate(c):
            while len(t[0]) <= i:
                t[0].append(0)
            t[0][i] += v
    for (_, ag), (c, band, day) in tests.items():
        if sum(c) >= MIN_N:
            items.append(("test", ag, band, day, spread(c)))
    return items


def ensure(db: Session, cid: int | None, today: dt.date | None = None) -> dict[tuple[str, str, str], SeroBaseline]:
    """지금 쓰는 비교 기준. 데이터나 날짜가 바뀌었으면 다시 계산해 저장한다."""
    today = today or dt.date.today()
    cur = {(b.level, b.antigen, b.band): b for b in
           db.query(SeroBaseline).filter(SeroBaseline.consultancy_id == cid, SeroBaseline.current.is_(True))}
    mark = _mark(db, cid, today)
    if cur and all(b.data_mark == mark for b in cur.values()):
        return cur
    fresh = build(_items(db, cid), today)
    now = dt.datetime.now()
    for key, b in list(cur.items()):
        f = fresh.get(key)
        if f and f["values"] == b.values and f["period_from"] == b.period_from and f["period_to"] == b.period_to:
            b.data_mark = mark
            continue
        b.current = False
        del cur[key]
    for key, f in fresh.items():
        if key in cur:
            continue
        b = SeroBaseline(consultancy_id=cid, level=key[0], antigen=key[1], band=key[2], computed_at=now,
                         current=True, data_mark=mark, **f)
        db.add(b)
        cur[key] = b
    db.flush()
    return cur


def pick(base: dict, level: str, antigen: str, age_days: int | None):
    band = band_of(age_days)
    return (band and base.get((level, antigen, band))) or base.get((level, antigen, "all"))


def basis(b: SeroBaseline | None) -> dict | None:
    if b is None:
        return None
    return {"band": b.band, "n": b.n, "from": b.period_from.isoformat() if b.period_from else None,
            "to": b.period_to.isoformat() if b.period_to else None,
            "computed_at": b.computed_at.isoformat(timespec="minutes") if b.computed_at else None}


# ---------- 등급 ----------

def grade(antigen: str, counts: list[int], ref: SeroBaseline | list[float] | None) -> dict:
    """ref: 같은 항원(·일령대) 검사들의 흩어짐 기준. 목록을 바로 줘도 된다 (시험용)."""
    vals = list(ref.values) if isinstance(ref, SeroBaseline) else list(ref or [])
    n = sum(counts)
    out: dict = {"antigen": antigen, "n": n, "grade": None, "why": None, "sd": None, "pct": None,
                 "ref_n": len(vals), "core": core(counts), "split": None, "expect_neg": antigen in EXPECT_NEG,
                 "cut": [GOOD_PCT, BAD_PCT], "basis": basis(ref) if isinstance(ref, SeroBaseline) else None}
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
    if len(vals) >= MIN_REF:
        below = bisect.bisect_left(vals, sd - 1e-9)
        ties = bisect.bisect_right(vals, sd + 1e-9) - below
        out["pct"] = round((below + ties / 2) / len(vals) * 100)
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


def evaluate(db: Session, s: LabSubmission, rows: list[SeroResult]) -> dict:
    """성적서 하나: 항원별 등급과 줄 색 기준 (지금 기준으로)."""
    by: dict[str, list[SeroResult]] = {}
    for r in rows:
        by.setdefault(r.antigen, []).append(r)
    if not by:
        return {"grades": [], "cuts": {}}
    base = ensure(db, s.consultancy_id)
    grades = [grade(ag, pool(rs), pick(base, "test", ag, s.age_days)) for ag, rs in by.items()]
    cuts = {}
    for ag in by:
        if ag in EXPECT_NEG:
            continue
        b = pick(base, "row", ag, s.age_days)
        if b is not None:
            cuts[ag] = {"lo": b.lo, "hi": b.hi, "rows": b.n, "basis": basis(b)}
    return {"grades": grades, "cuts": cuts}


def for_detail(db: Session, s: LabSubmission, rows: list[SeroResult]) -> dict:
    """화면용: 발행한 성적서는 발행 때 고정한 값, 아니면 지금 기준."""
    if s.status == "issued":
        if not s.sero_snapshot and rows:
            freeze(db, s, rows)
        if s.sero_snapshot:
            return {**s.sero_snapshot, "frozen": True}
    return {**evaluate(db, s, rows), "frozen": False}


def freeze(db: Session, s: LabSubmission, rows: list[SeroResult] | None = None) -> None:
    """발행할 때(또는 발행본을 고칠 때) 그 시점 기준으로 등급을 고정한다."""
    if s.kind != "serology":
        return
    if rows is None:
        rows = db.query(SeroResult).filter(SeroResult.submission_id == s.id).order_by(SeroResult.sort_order, SeroResult.id).all()
    s.sero_snapshot = {**evaluate(db, s, rows), "frozen_on": dt.date.today().isoformat()} if rows else None


BAND_ORDER = ["all"] + [b[0] for b in BANDS]
RULES = {"min_n": MIN_N, "min_ref": MIN_REF, "min_row_n": MIN_ROW_N, "min_row_ref": MIN_ROW_REF,
         "good_pct": GOOD_PCT, "bad_pct": BAD_PCT, "core_w": CORE_W, "split_gap": SPLIT_GAP,
         "split_share": SPLIT_SHARE, "window_days": WINDOW_DAYS, "bands": [[c, lo, hi] for c, lo, hi in BANDS]}
