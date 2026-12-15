"""혈청 분포 등급: 모임 구간, 두 무리, 순위 등급."""
from app import sero_grade as g


def c(*vals, size=19):
    out = [0] * size
    for v in vals:
        out[v] += 1
    return out


def test_core_and_spread():
    k = c(4, 5, 5, 6, 6, 6, 7, 12)
    co = g.core(k)
    assert (co["lo"], co["hi"], co["k"], co["n"]) == (4, 7, 7, 8)
    assert g.spread(c(5, 5, 5, 5)) == 0


def test_split_low_and_high():
    sp = g.split(c(0, 1, 2, 3, 11, 12, 13, 14))
    assert sp == {"lo": [0, 3], "hi": [11, 14]}
    assert g.split(c(4, 5, 5, 6, 6, 7, 8, 9)) is None
    # 한 마리만 떨어진 것은 두 무리가 아니다
    assert g.split(c(5, 5, 6, 6, 6, 7, 7, 14)) is None


def test_grade_by_rank():
    ref = {"ib_elisa": sorted([0.5 + i * 0.1 for i in range(30)])}  # 0.5 ~ 3.4
    tight = g.grade("ib_elisa", c(6, 6, 6, 7, 7, 7, 6, 7), ref)
    assert tight["grade"] == "good" and tight["pct"] <= 40
    wide = g.grade("ib_elisa", c(1, 3, 5, 7, 9, 11, 13, 15), ref)
    assert wide["grade"] == "bad" and wide["why"] == "spread"
    split = g.grade("ib_elisa", c(0, 0, 1, 1, 12, 12, 13, 13), ref)
    assert split["grade"] == "bad" and split["why"] == "split"


def test_no_grade_without_enough():
    assert g.grade("ib_elisa", c(6, 6, 7), {"ib_elisa": [1.0] * 30})["why"] == "few_samples"
    assert g.grade("ib_elisa", c(6, 6, 7, 7, 6, 6), {"ib_elisa": [1.0] * 3})["why"] == "few_ref"


def test_expect_negative():
    assert g.grade("se_elisa", c(0, 0, 0, 0, 0, 0), {})["grade"] == "good"
    r = g.grade("se_elisa", c(0, 0, 0, 0, 3, 0), {})
    assert r["grade"] == "bad" and r["positive"] == 1


def test_row_cuts_need_enough_rows(monkeypatch):
    class Q:
        def __init__(self, rows): self.rows = rows
        def join(self, *a, **k): return self
        def filter(self, *a, **k): return self
        def __iter__(self): return iter(self.rows)
    rows = [("ib_elisa", c(5, 5, 6, 6 + (i % 5))) for i in range(40)] + [("nd_hi", c(5, 5, 6, 6))] * 3
    db = type("DB", (), {"query": lambda self, *a: Q(rows)})()
    cuts = g.row_cuts(db, 1, ["ib_elisa", "nd_hi", "se_elisa"])
    assert set(cuts) == {"ib_elisa"}
    assert cuts["ib_elisa"]["lo"] <= cuts["ib_elisa"]["hi"] and cuts["ib_elisa"]["rows"] == 40
