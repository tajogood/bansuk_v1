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
    ref = sorted([0.5 + i * 0.1 for i in range(30)])  # 0.5 ~ 3.4
    tight = g.grade("ib_elisa", c(6, 6, 6, 7, 7, 7, 6, 7), ref)
    assert tight["grade"] == "good" and tight["pct"] <= 40
    wide = g.grade("ib_elisa", c(1, 3, 5, 7, 9, 11, 13, 15), ref)
    assert wide["grade"] == "bad" and wide["why"] == "spread"
    split = g.grade("ib_elisa", c(0, 0, 1, 1, 12, 12, 13, 13), ref)
    assert split["grade"] == "bad" and split["why"] == "split"


def test_no_grade_without_enough():
    assert g.grade("ib_elisa", c(6, 6, 7), [1.0] * 30)["why"] == "few_samples"
    assert g.grade("ib_elisa", c(6, 6, 7, 7, 6, 6), [1.0] * 3)["why"] == "few_ref"


def test_expect_negative():
    assert g.grade("se_elisa", c(0, 0, 0, 0, 0, 0), None)["grade"] == "good"
    r = g.grade("se_elisa", c(0, 0, 0, 0, 3, 0), None)
    assert r["grade"] == "bad" and r["positive"] == 1


def test_baseline_window_band_and_fallback():
    import datetime as dt
    today = dt.date(2026, 12, 15)
    recent, old = dt.date(2026, 6, 1), dt.date(2020, 1, 1)
    items = [("test", "ib_elisa", "w17", recent, 1.0 + i / 10) for i in range(20)]  # 최근 20건 (17주~)
    items += [("test", "ib_elisa", "w0_4", old, 3.0)] * 5                            # 옛날 1~4주 5건
    items += [("test", "nd_hi", None, old, 1.0)] * 16                                 # 옛날만 16건
    b = g.build(items, today)
    ib = b[("test", "ib_elisa", "all")]
    assert ib["n"] == 20 and ib["period_from"] == today - dt.timedelta(days=g.WINDOW_DAYS)  # 최근 2년으로 충분
    assert ("test", "ib_elisa", "w17") in b and ("test", "ib_elisa", "w0_4") not in b    # 5건은 모자람
    nd = b[("test", "nd_hi", "all")]
    assert nd["n"] == 16 and nd["period_from"] == old                                     # 최근이 없어 전체 기간으로
    assert g.band_of(20) == "w0_4" and g.band_of(60) == "w5_16" and g.band_of(200) == "w17" and g.band_of(None) is None
