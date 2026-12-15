"""검사 결과 → 소견과 견줄 특징 (혈청: 항원별 평균·흩어짐·낮은 개체·두 무리·앞뒤 차이, PCR: 양성 여부)."""
from __future__ import annotations

import math

from .. import sero_grade


def _pool(rows) -> list[int]:
    out: list[int] = []
    for r in rows:
        for i, c in enumerate((r.get("counts") if isinstance(r, dict) else r.counts) or []):
            while len(out) <= i:
                out.append(0)
            out[i] += int(c or 0)
    return out

def _mean(c: list[int]) -> float | None:
    n = sum(c)
    return sum(i * v for i, v in enumerate(c)) / n if n else None

def features(rows, age_days: int | None) -> dict[str, dict]:
    """혈청 줄들(항원·counts·position) → 항원별 특징."""
    by: dict[str, list] = {}
    for r in rows:
        ag = r.get("antigen") if isinstance(r, dict) else r.antigen
        if ag:
            by.setdefault(ag, []).append(r)
    out: dict[str, dict] = {}
    for ag, rs in by.items():
        c = _pool(rs)
        n = sum(c)
        if not n:
            continue
        m = _mean(c)
        sd = sero_grade.spread(c) or 0.0
        pos = lambda r: (r.get("position") if isinstance(r, dict) else r.position)  # noqa: E731
        fr = _mean(_pool([r for r in rs if pos(r) == "front"]))
        bk = _mean(_pool([r for r in rs if pos(r) == "back"]))
        low_cut = max(0, math.floor(m) - 3)
        low = sum(v for i, v in enumerate(c) if i <= low_cut) if m >= 4 else 0
        sp = sero_grade.split(c)
        out[ag] = {"n": n, "mean": round(m, 2), "sd": round(sd, 2), "low": round(low / n, 3), "low_k": low,
                   "zero": round((c[0] if c else 0) / n, 3), "pos": n - (c[0] if c else 0),
                   "split": sp, "gap": round(bk - fr, 2) if fr is not None and bk is not None else None,
                   "band": sero_grade.band_of(age_days), "counts": c}
    return out

def _positive(samples) -> tuple[bool | None, int, int]:
    xs = [s for s in samples if not (s.get("control") if isinstance(s, dict) else s.control)]
    res = [(s.get("result") if isinstance(s, dict) else s.result) for s in xs]
    res = [r for r in res if r in ("positive", "negative")]
    if not res:
        return None, 0, 0
    k = sum(1 for r in res if r == "positive")
    return k > 0, k, len(res)
