"""성능 검사: 지난 사례를 한 건씩 빼고, 나머지만으로 가이드가 그 소견을 맞히는지 본다 (leave-one-out).

- 혈청: (사례, 항원) 문장마다 — 특징이 비슷한 순으로 고른 상위 3개 안에, 실제 문장과 글이 비슷한(≥ HIT) 문장이 있으면 적중.
  비교 기준선: 그 항원에서 가장 많이 쓴 문장 3개를 늘 내놓았을 때의 적중률 (특징을 보는 게 얼마나 나은지).
- PCR·세균: 같은 검사·같은 판정의 지난 소견 중 가장 많이 쓴 것이 실제와 같으면 적중 (상위 1개·3개).
같은 농장·같은 날 사례(같은 성적서가 두 번 들어온 것)는 답을 베끼지 않게 후보에서 뺀다.
"""
from __future__ import annotations

import difflib
import re
from collections import Counter

from sqlalchemy.orm import Session

from .. import sero_grade
from ..models import LabOpinionCase
from .guide import _sim, scales
from .library import shape
from .text import norm

HIT = 0.6


def _same(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, shape(a), shape(b)).ratio()


def serology(db: Session, cid) -> dict:
    cases = [c for c in db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == "serology") if c.features]
    sc = scales(cases)
    by_ag_units: dict[str, list] = {}
    for c in cases:
        for seg in c.segments or []:
            for ag in seg.get("ags") or []:
                if ag in (c.features or {}) and len(seg.get("text", "")) >= 4:
                    by_ag_units.setdefault(ag, []).append((c, seg["text"]))
    hits = base_hits = n = 0
    top1: list[float] = []
    by_ag: dict[str, list[int]] = {}
    for ag, units in by_ag_units.items():
        neg = ag in sero_grade.EXPECT_NEG
        # 문장 묶음은 한 번만 (가이드와 같은 기준: 숫자를 뺀 글이 80% 이상 같으면 한 묶음)
        reps: list[str] = []
        cl: list[int] = []
        for _, text in units:
            sh = shape(text)
            k = next((i for i, r in enumerate(reps) if r == sh or difflib.SequenceMatcher(None, r, sh).ratio() >= 0.8), None)
            if k is None:
                reps.append(sh)
                k = len(reps) - 1
            cl.append(k)
        for i, (c, truth) in enumerate(units):
            f = c.features[ag]
            score: dict[int, float] = {}
            freq: Counter = Counter()
            for j, (o, _) in enumerate(units):
                if j == i or o.id == c.id or (o.farm_label == c.farm_label and o.sampled_on == c.sampled_on):
                    continue
                sim = _sim(f, o.features[ag], neg, sc.get(ag)) / 100
                score[cl[j]] = score.get(cl[j], 0) + sim * sim
                freq[cl[j]] += 1
            if not score:
                continue
            n += 1
            truth_sh = shape(truth)
            top = sorted(score, key=lambda k: -score[k])[:3]
            hit = any(difflib.SequenceMatcher(None, reps[k], truth_sh).ratio() >= HIT for k in top)
            top1.append(difflib.SequenceMatcher(None, reps[top[0]], truth_sh).ratio())
            hits += hit
            by_ag.setdefault(ag, [0, 0])
            by_ag[ag][0] += hit
            by_ag[ag][1] += 1
            base_hits += any(difflib.SequenceMatcher(None, reps[k], truth_sh).ratio() >= HIT for k, _ in freq.most_common(3))
    return {"units": n, "hit3": round(100 * hits / n) if n else None, "baseline3": round(100 * base_hits / n) if n else None,
            "top1_similarity": round(100 * sum(top1) / n) if n else None,
            "by_antigen": {ag: {"hit3": round(100 * h / t), "n": t} for ag, (h, t) in sorted(by_ag.items(), key=lambda x: -x[1][1])}}


def _words(t: str | None) -> set[str]:
    return {w for w in re.findall(r"[A-Za-z0-9가-힣]+", (t or "").upper()) if len(w) >= 2 and w not in {"PCR", "QPCR", "RT"}}


def simple(db: Session, cid, kind: str) -> dict:
    cases = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == kind).all()
    if len(cases) < 2:
        return {"units": len(cases)}
    h1 = h3 = n = 0
    shapes = {c.id: shape(c.opinion) for c in cases}
    words = {c.id: _words(c.target) for c in cases}
    for c in cases:
        freq = Counter()
        for o in cases:
            if o.id == c.id or (o.farm_label == c.farm_label and o.sampled_on == c.sampled_on and o.sheet == c.sheet):
                continue
            same = (c.disease and o.disease == c.disease) or (words[c.id] & words[o.id])
            if not same or (c.positive is not None and o.positive is not None and o.positive != c.positive):
                continue
            freq[shapes[o.id]] += 1
        if not freq:
            continue
        n += 1
        top = [s for s, _ in freq.most_common(3)]
        truth = shapes[c.id]
        h1 += difflib.SequenceMatcher(None, top[0], truth).ratio() >= 0.9
        h3 += any(difflib.SequenceMatcher(None, s, truth).ratio() >= 0.9 for s in top)
    return {"units": n, "hit1": round(100 * h1 / n) if n else None, "hit3": round(100 * h3 / n) if n else None}


def run(db: Session, cid) -> dict:
    return {"serology": serology(db, cid), "pcr": simple(db, cid, "pcr"), "culture": simple(db, cid, "culture"),
            "rule": {"hit": HIT}}


__all__ = ["run", "norm"]
