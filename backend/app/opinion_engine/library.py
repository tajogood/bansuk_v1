"""문장 사전: 지난 소견 문장을 종류·항원별로 비슷한 것끼리 묶어 쓴 횟수와 그때의 수치 범위를 보여 준다.
쓰지 않을 문장(OpinionExclude)은 가이드에서 빠진다."""
from __future__ import annotations

import difflib
import re

from sqlalchemy.orm import Session

from .. import sero_grade
from ..models import LabOpinionCase, OpinionExclude
from .text import norm

SAME = 0.8  # 이 정도로 비슷하면 같은 문장 묶음


def shape(text: str) -> str:
    """묶을 때 비교용: 숫자·날짜를 #로."""
    return re.sub(r"\d+([.,]\d+)?", "#", norm(text))


def units(db: Session, cid, kind: str | None = None):
    """(사례, 항원|None, 문장) — 혈청은 항원 문장마다, 나머지는 소견 전체."""
    q = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid)
    if kind:
        q = q.filter(LabOpinionCase.kind == kind)
    for c in q:
        if c.kind == "serology":
            for seg in c.segments or []:
                ags = seg.get("ags") or [None]
                for ag in ags:
                    yield c, ag, seg.get("text") or ""
        else:
            yield c, None, norm(c.opinion)


def excluded(db: Session, cid) -> list[OpinionExclude]:
    return db.query(OpinionExclude).filter(OpinionExclude.consultancy_id == cid).all()


def is_excluded(rules: list[OpinionExclude], kind: str, antigen: str | None, text: str) -> bool:
    s = shape(text)
    for r in rules:
        if r.kind != kind or (r.antigen and antigen and r.antigen != antigen):
            continue
        if difflib.SequenceMatcher(None, shape(r.text), s).ratio() >= 0.9:
            return True
    return False


def phrases(db: Session, cid, kind: str, antigen: str | None = None, q: str | None = None, limit: int = 200) -> list[dict]:
    rules = excluded(db, cid)
    groups: list[dict] = []
    for c, ag, text in units(db, cid, kind):
        if antigen and ag != antigen:
            continue
        if not text or (q and q.lower() not in text.lower()):
            continue
        sh = shape(text)
        g = next((g for g in groups if g["ag"] == ag and (g["shape"] == sh or difflib.SequenceMatcher(None, g["shape"], sh).ratio() >= SAME)), None)
        if g is None:
            g = {"ag": ag, "shape": sh, "text": text, "count": 0, "means": [], "sds": [], "last": None, "examples": [], "sources": set()}
            groups.append(g)
        g["count"] += 1
        f = (c.features or {}).get(ag) if ag and ag not in sero_grade.EXPECT_NEG else None
        if f:
            g["means"].append(f.get("mean"))
            g["sds"].append(f.get("sd"))
        d = c.sampled_on.isoformat() if c.sampled_on else None
        if d and (g["last"] is None or d > g["last"]):
            g["last"] = d
        g["sources"].add(c.source)
        if len(g["examples"]) < 4:
            g["examples"].append({"case_id": c.id, "farm": c.farm_label, "house": c.house_label, "date": d, "file": c.file_name, "sheet": c.sheet, "text": text})
    out = []
    for g in sorted(groups, key=lambda g: (-g["count"], g["text"]))[:limit]:
        ms = [m for m in g["means"] if m is not None]
        ss = [s for s in g["sds"] if s is not None]
        out.append({"antigen": g["ag"], "text": g["text"], "count": g["count"], "last": g["last"], "sources": sorted(g["sources"]),
                    "mean": [round(min(ms), 1), round(max(ms), 1)] if ms else None,
                    "sd": [round(min(ss), 1), round(max(ss), 1)] if ss else None,
                    "examples": g["examples"], "excluded": is_excluded(rules, kind, g["ag"], g["text"])})
    return out


def summary(db: Session, cid) -> dict:
    cases = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid).all()
    kinds: dict[str, dict] = {}
    for c in cases:
        k = kinds.setdefault(c.kind, {"cases": 0, "report": 0, "file": 0, "with_features": 0, "years": {}, "antigens": {}})
        k["cases"] += 1
        k[c.source if c.source in ("report", "file") else "file"] += 1
        if c.features:
            k["with_features"] += 1
        y = str(c.sampled_on.year) if c.sampled_on else "모름"
        k["years"][y] = k["years"].get(y, 0) + 1
        if c.kind == "serology":
            for seg in c.segments or []:
                for ag in seg.get("ags") or []:
                    k["antigens"][ag] = k["antigens"].get(ag, 0) + 1
    return {"kinds": kinds, "total": len(cases), "excluded": len(excluded(db, cid))}
