"""정란(합격란)·방란 현황.

농장마다 일보 칸이 달라 '합격란'을 세는 방법도 다르다. 어떻게 셌는지를 항상 함께 돌려준다 (화면 툴팁).

- 합격란 칸이 있는 농장 (논산·동일피에스 사양관리기록부): 농장이 적은 합격란 그대로.
  동일피에스처럼 대/특란만 합격란으로 적고 중란을 따로 적는 농장은, 중란이 불합격으로 셈해진다 (농장 엑셀 계산식과 같음).
- 합격란 칸이 없는 농장 (의성: 왕란·유정란·중소란·오란·혈란/파기): 불량으로 따로 적은 칸을 뺀 나머지 전부를 합격란으로 본다.
  불량 칸 = 경란·쌍란·오란·파란·크랙·혈란/파기·무대·무중.
- 총산란 = 모든 등급 칸의 합 (방란 제외). 방란은 '어디에 낳았나'라 다른 칸과 겹친다.
- 합격란율 = 합격란 합 ÷ 총산란 합 × 100,  방란율 = 방란 합 ÷ 총산란 합 × 100 (방란을 적은 날만).
- 기간·여러 동을 묶을 때는 날마다 비율을 평균하지 않고 합계끼리 나눈다. 산란 계사 기록만 쓴다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm
from ..settings import EGG_GRADES

DEFECTS = ["light", "double", "dirty", "broken", "crack", "blood", "mudae", "muzung"]
LABEL = {**EGG_GRADES, "floor": "방란"}


def _total(r: DailyRecord) -> int:
    return sum(r.egg(g) or 0 for g in EGG_GRADES)


def basis(recs: list[DailyRecord]) -> dict:
    """이 기록들에서 합격란을 어떻게 셀지. 실제로 값이 있는 칸으로 정한다."""
    used = [g for g in EGG_GRADES if any((r.egg(g) or 0) > 0 for r in recs)]
    has_floor = any((r.egg_floor or 0) > 0 for r in recs)
    if not used:
        return {"method": "none", "pass_grades": [], "defect_grades": [], "other_grades": [], "has_floor": has_floor,
                "how": "등급 기록이 없어 합격란을 셀 수 없습니다.", "formula": ""}
    defects = [g for g in DEFECTS if g in used]
    if "pass" in used:
        others = [g for g in used if g not in ("pass", *DEFECTS)]
        how = "농장 일보의 '합격란' 칸을 그대로 셉니다."
        if others:
            how += f" {'·'.join(LABEL[g] for g in others)} 칸은 농장 엑셀 계산식처럼 합격란에 넣지 않습니다 (불합격으로 셈)."
        return {"method": "recorded", "pass_grades": ["pass"], "defect_grades": defects, "other_grades": others,
                "has_floor": has_floor, "how": how, "formula": _formula(["pass"], used, has_floor)}
    passes = [g for g in used if g not in DEFECTS]
    how = ("이 농장 일보에는 '합격란' 칸이 없어, 불량으로 따로 적은 칸"
           + (f"({'·'.join(LABEL[g] for g in defects)})" if defects else "")
           + f"을 뺀 나머지({'·'.join(LABEL[g] for g in passes)})를 합격란으로 봅니다.")
    return {"method": "derived", "pass_grades": passes, "defect_grades": defects, "other_grades": [],
            "has_floor": has_floor, "how": how, "formula": _formula(passes, used, has_floor)}


def _formula(passes: list[str], used: list[str], has_floor: bool) -> str:
    f = (f"합격란율 = ({' + '.join(LABEL[g] for g in passes)}) ÷ 총산란 × 100\n"
         f"총산란 = {' + '.join(LABEL[g] for g in used)}")
    if has_floor:
        f += "\n방란율 = 방란 ÷ 총산란 × 100 (방란은 낳은 곳 표시라 총산란에 더하지 않음)"
    f += "\n기간·여러 동은 합계끼리 나눔 (날마다 비율의 평균이 아님), 산란 계사만"
    return f


def summarize(recs: list[DailyRecord], b: dict) -> dict:
    tot = pas = flo = flo_tot = 0
    days = set()
    defects: dict[str, int] = defaultdict(int)
    other: dict[str, int] = defaultdict(int)
    for r in recs:
        t = _total(r)
        if t <= 0:
            continue
        days.add(r.date)
        tot += t
        pas += sum(r.egg(g) or 0 for g in b["pass_grades"])
        for g in b["defect_grades"]:
            defects[g] += r.egg(g) or 0
        for g in b["other_grades"]:
            other[g] += r.egg(g) or 0
        if r.egg_floor is not None:
            flo += r.egg_floor
            flo_tot += t
    rate = lambda a, d: round(a / d * 100, 1) if d else None  # noqa: E731
    return {
        "days": len(days), "total": tot, "pass": pas if b["method"] != "none" else None,
        "pass_rate": rate(pas, tot) if b["method"] != "none" else None,
        "floor": flo if b["has_floor"] else None, "floor_rate": rate(flo, flo_tot) if b["has_floor"] else None,
        "parts": [{"grade": g, "label": LABEL[g], "kind": "defect", "count": defects[g], "rate": rate(defects[g], tot)}
                  for g in b["defect_grades"]]
                 + [{"grade": g, "label": LABEL[g], "kind": "other", "count": other[g], "rate": rate(other[g], tot)}
                    for g in b["other_grades"]],
    }


def _laying_records(db: Session, farm: Farm, start: dt.date, end: dt.date) -> list[DailyRecord]:
    lay = {h.id for h in farm.houses if h.kind == "laying"}
    return [r for r in db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= start,
                                                    DailyRecord.date <= end).order_by(DailyRecord.date)
            if r.house_id in lay]


def farm_quality(db: Session, farm: Farm, weeks: int = 16) -> dict:
    last = (db.query(DailyRecord.date).filter(DailyRecord.farm_id == farm.id).order_by(DailyRecord.date.desc()).first())
    if not last:
        return {"farm_id": farm.id, "farm": farm.name, "as_of": None, "basis": basis([])}
    end = last[0]
    start = end - dt.timedelta(days=weeks * 7 - 1)
    recs = _laying_records(db, farm, min(start, end.replace(day=1) - dt.timedelta(days=150)), end)
    b = basis([r for r in recs if r.date >= end - dt.timedelta(days=180)])
    win = lambda a, z: [r for r in recs if a <= r.date <= z]  # noqa: E731
    w0 = end - dt.timedelta(days=6)
    week, prev = win(w0, end), win(w0 - dt.timedelta(days=7), w0 - dt.timedelta(days=1))
    names = {h.id: h.name for h in farm.houses}
    by_house: dict[int, list] = defaultdict(list)
    for r in week:
        by_house[r.house_id].append(r)
    houses = [{"house_id": hid, "house": names.get(hid, str(hid)), **summarize(rs, b)} for hid, rs in by_house.items()]
    houses = [h for h in houses if h["days"]]  # 아직 산란 전인 동은 뺀다
    houses.sort(key=lambda h: (len(h["house"]), h["house"]))
    trend = []  # 주별 (마지막 날 기준 7일씩 거꾸로)
    for i in range(weeks - 1, -1, -1):
        z = end - dt.timedelta(days=7 * i)
        s = summarize(win(z - dt.timedelta(days=6), z), b)
        if s["days"]:
            trend.append({"end": z.isoformat(), "start": (z - dt.timedelta(days=6)).isoformat(),
                          "pass_rate": s["pass_rate"], "floor_rate": s["floor_rate"], "total": s["total"]})
    months = []
    m = end.replace(day=1)
    for _ in range(6):
        nxt = (m + dt.timedelta(days=32)).replace(day=1)
        s = summarize(win(m, nxt - dt.timedelta(days=1)), b)
        if s["days"]:
            months.append({"month": m.strftime("%Y-%m"), **{k: s[k] for k in ("days", "total", "pass", "pass_rate", "floor", "floor_rate")}})
        m = (m - dt.timedelta(days=1)).replace(day=1)
    months.reverse()
    return {"farm_id": farm.id, "farm": farm.name, "as_of": end.isoformat(), "basis": b,
            "week": {**summarize(week, b), "start": w0.isoformat(), "end": end.isoformat()},
            "prev": summarize(prev, b), "houses": houses, "trend": trend, "months": months}
