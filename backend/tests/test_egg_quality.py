"""정란(합격란)·방란 현황: 농장 칸에 따라 세는 방법이 달라지고, 그 방법을 함께 돌려준다."""
import datetime as dt
from types import SimpleNamespace

from app.services.eggquality import basis, summarize

D = dt.date(2026, 12, 1)


def rec(**kw):
    base = {f"egg_{g}": None for g in ("jumbo", "xl", "l", "m", "s", "double", "mudae", "muzung", "crack", "broken", "pass",
                                       "light", "dirty", "fertile", "smallmed", "blood")}
    base.update(egg_floor=None, date=D)
    base.update({f"egg_{k}" if k != "date" else k: v for k, v in kw.items()})
    r = SimpleNamespace(**base)
    r.egg = lambda g, r=r: getattr(r, f"egg_{g}")
    return r


def test_recorded_pass_column_and_floor():
    # 동일피에스: 대/특란=합격란, 중란은 따로 (불합격으로 셈), 방란은 총산란에 안 더함
    rs = [rec(**{"pass": 900, "m": 50, "dirty": 30, "broken": 20, "floor": 600})]
    b = basis(rs)
    assert b["method"] == "recorded" and b["pass_grades"] == ["pass"] and b["other_grades"] == ["m"] and b["has_floor"]
    s = summarize(rs, b)
    assert s["total"] == 1000 and s["pass_rate"] == 90.0 and s["floor_rate"] == 60.0
    assert {p["grade"]: p["rate"] for p in s["parts"]} == {"dirty": 3.0, "broken": 2.0, "m": 5.0}


def test_derived_when_no_pass_column():
    # 의성: 합격란 칸이 없으면 불량 칸(오란·혈란)을 뺀 나머지(왕란·유정란·중소란)가 합격란
    rs = [rec(jumbo=30, fertile=5640, smallmed=0, dirty=30, blood=30), rec(jumbo=0, fertile=5600, smallmed=30, dirty=60, blood=0)]
    b = basis(rs)
    assert b["method"] == "derived" and set(b["pass_grades"]) == {"jumbo", "fertile", "smallmed"}
    assert set(b["defect_grades"]) == {"dirty", "blood"} and not b["has_floor"]
    s = summarize(rs, b)
    assert s["total"] == 11420 and s["pass"] == 11300 and s["pass_rate"] == round(11300 / 11420 * 100, 1)
    assert s["floor_rate"] is None and "합격란" in b["how"] and "÷ 총산란" in b["formula"]


def test_no_grades():
    b = basis([rec()])
    assert b["method"] == "none" and summarize([rec()], b)["pass_rate"] is None
