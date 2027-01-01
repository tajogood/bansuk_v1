"""잰 값 반영: 조건이 다른 가상 계사를 만들어, 그 계사에서 잰 값만 주고 나머지 자리를 맞히는지 본다."""
import math

import numpy as np
import pytest

from app.routers.ventilation import EXAMPLE
from app.services import assimilate as A
from app.services import ventilation as V

SP = {**EXAMPLE, "tiers": 3, "birds": 40000, "height": 3.5}
WX = [{"at": f"2027-01-{1 + h // 24:02d}T{h % 24:02d}:00", "t": -4 + 5 * math.sin((h - 9) / 24 * 2 * math.pi), "rh": 60, "sun": 0, "wind": 2} for h in range(60)]
SENS = {"a": {"x": 15, "y": 1.4, "z": 8}, "b": {"x": 50, "y": 1.4, "z": 8}, "c": {"x": 85, "y": 1.4, "z": 8}}


def _steps(spec):
    return V.building(spec, WX, None, band=False)[0]["steps"]


def _read(steps, ids, hours, add=0.0, rh=None):
    at = lambda i: A.cell_of(SP, **SENS[i])  # noqa: E731
    return [{"sensor": i, "at": WX[h]["at"], "temp": steps[h * 4]["cells"][at(i)[0] * 6 + at(i)[1]] + add, "rh": rh, "co2": None} for h in hours for i in ids]


def _after(obs, control=None):
    got = A.fit(SP, WX, control, SENS, obs)
    st = V.building(got["spec"], WX, control, band=False)[0]["steps"]
    A.correct(SP, st, got)
    return st, A.public(got, st)


def _err(a, b, lo, hi):
    return float(np.mean([np.abs(np.array(a[i]["cells"]) - b[i]["cells"]).mean() for i in range(lo, hi)]))


def test_no_reading_changes_nothing():
    assert A.fit(SP, WX, None, SENS, []) is None
    assert A.fit(SP, WX, None, SENS, [{"sensor": "gone", "at": WX[30]["at"], "temp": 20, "rh": None, "co2": None}]) is None


@pytest.mark.parametrize("ids", ["b", "abc"])
def test_rest_of_house_follows(ids):
    """센서가 하나여도 재지 않은 자리와 그 뒤 몇 시간이 진짜에 가까워지고, 센서 자리는 잰 값과 같다."""
    true, base = _steps({**SP, "target": 25, "heat_adj": 88, "leak_k": 0.6}), _steps(SP)
    st, pub = _after(_read(true, ids, [33], add=2.0))
    want = [{"cells": [c + 2.0 for c in s["cells"]]} for s in true]
    assert _err(st, want, 132, 133) < 0.5 * _err(base, want, 132, 133)
    assert _err(st, want, 133, 145) < _err(base, want, 133, 145)
    for r in pub["sensors"]:
        assert abs(r["after"] - r["temp"]) < 0.6 < abs(r["before"] - r["temp"])
        assert r["w"][132] == 1 and r["w"][-1] < 0.1 and r["t"][-1] is None
    assert (pub["blind"] is None) == (ids == "b")


def test_near_changes_more_than_far():
    """한쪽만 다르면 그쪽이 더 바뀐다. 습도는 온도를 고친 뒤 물의 양을 지킨다."""
    base = _steps(SP)
    obs = _read(base, "abc", [33])
    obs[0]["temp"] -= 4
    st, _ = _after(obs)
    d = np.array(st[132]["cells"]).reshape(12, 6).mean(1) - np.array(base[132]["cells"]).reshape(12, 6).mean(1)
    assert d[1] < d[6] - 1 and d[1] < d[10] - 1 and d[1] < -1.5


def test_far_off_reading_is_kept():
    """혼자 크게 달라도 실측은 버리지 않는다. 그 자리는 잰 값을 따르고 다른 센서 자리는 제 값을 지킨다."""
    obs = _read(_steps(SP), "abc", [33])
    obs[0]["temp"] -= 12
    st, pub = _after(obs)
    assert pub["apart"] == ["a"] and {r["id"] for r in pub["sensors"]} == {"a", "b", "c"}
    for r in pub["sensors"]:
        assert abs(r["after"] - r["temp"]) < 1.5
    one = _after(obs[:1])[1]
    assert one["apart"] == [] and abs(one["sensors"][0]["after"] - obs[0]["temp"]) < 1


def test_humidity_and_manual_fans():
    hand = {"fans": 3, "speed": 100, "opening": 30, "night_fans": None, "night_from": 20, "night_to": 7}
    base = V.building(SP, WX, hand, band=False)[0]["steps"]
    st, pub = _after(_read(base, "b", [33], rh=85), hand)
    k = A.cell_of(SP, **SENS["b"])
    assert abs(st[132]["cells_rh"][k[0] * 6 + k[1]] - 85) < 6 and "target" not in pub["params"] and "co2_max" not in pub["params"]


def test_daily_record_only():
    """자리 없는 일일기록(계사 평균)은 조건만 맞추고 자리별로 나누지 않는다."""
    got = A.fit(SP, WX, None, SENS, [], {"lo": 20, "hi": 26, "date": "2027-01-01", "at": None})
    assert got["params"] and not got["sensors"]
