"""농장별 예측 모델: 그 농장의 지난 사이클(입추~노계 출하)로 '이 농장이라면 이 주령에 이 정도'를 배운다.

방식 (가볍게, 설명할 수 있게):
  1) 바탕 곡선 B(w): 컨설팅사 전체 계군의 주령별 중앙값 (자체 데이터 기준)
  2) 농장의 끝난 사이클마다 주령별 차이 d = 실제 − B(w)
  3) 농장 효과 e(w) = 주변 주령까지 묶은 차이의 중앙값 × n/(n+k)   (n: 그 주령 사이클 수, k: 덜 믿는 정도)
     묶는 폭을 아주 넓게 잡으면 '이 농장은 늘 몇 %p 높다/낮다' 하나의 값이 된다
     사이클이 적을수록 바탕 곡선 쪽으로 당겨지고(줄여 잡기), 쌓일수록 그 농장 곡선이 된다
  4) 예측 = B(w) + e(w).  범위 = 예측 + 검증 잔차의 하위·상위 25% (자체 데이터 기준과 같은 뜻의 범위)

  묶는 폭과 k 는 정하지 않고, 사이클을 하나씩 빼고 학습해 그 사이클을 맞혀 보는 검증(leave-one-cycle-out)으로
  농장마다 가장 잘 맞힌 것을 고른다. 검증 오차가 바탕 곡선만 쓸 때보다 작을 때만 쓴다 (산란율 기준).
  지표마다 바탕보다 못하면 그 지표는 농장 효과 없이 바탕 곡선 그대로 둔다.
  검증을 통과하지 못한 농장도 결과(사이클 수·오차)를 꺼진 기록으로 남겨 화면에서 왜 안 쓰는지 보인다.

계산량: 농장마다 (사이클 수 × 후보 설정 수 × 주령 수) 정도의 덧셈이라 서버에 부담이 거의 없다. 매일 한 번, 끝난 사이클이
달라졌을 때만 새 버전을 만든다 (이전 버전은 꺼서 남겨 둔다).
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from statistics import mean, median, quantiles

from sqlalchemy.orm import Session

from ..models import Farm, Flock, ReferencePoint, ReferenceSet

METRICS = ("lay", "egg_weight", "feed_g", "mort_cum", "hh_eggs_cum", "mort_week")
PRIMARY = "lay"
WINDOWS = (0, 1, 2, 3, 5, 8, 120)  # 앞뒤 몇 주까지 묶을지 (120: 평생을 하나로 = 농장 수준 차이 하나). 검증으로 고른다
SHRINK = (0.0, 1.0, 2.0, 4.0, 8.0, 16.0)  # k: 사이클 몇 개 몫만큼 바탕 곡선을 믿을지. 검증으로 고른다
VERSION = "farm-eb-1"

Cycles = dict[int, dict[int, dict[str, float]]]  # flock_id → 주령 → 지표 → 값


def _base(db: Session, base_set: ReferenceSet) -> dict[str, dict[int, float]]:
    """자체 데이터 기준의 점(w+0.5)을 정수 주령 w 로."""
    out: dict[str, dict[int, float]] = defaultdict(dict)
    for p in db.query(ReferencePoint).filter(ReferencePoint.set_id == base_set.id):
        out[p.metric][int(p.week - 0.5)] = p.value
    return out


def _devs(cycles: Cycles, base: dict[int, float], metric: str) -> dict[int, dict[int, float]]:
    """사이클별 주령별 차이 (바탕 곡선이 있는 주령만)."""
    out: dict[int, dict[int, float]] = {}
    for fid, weeks in cycles.items():
        d = {w: row[metric] - base[w] for w, row in weeks.items() if metric in row and w in base}
        if d:
            out[fid] = d
    return out


def _effect(devs: dict[int, dict[int, float]], window: int, k: float) -> dict[int, float]:
    """주령별 농장 효과 = 주변 주령까지 묶은 차이의 중앙값 × n/(n+k). (중앙값: 잘못 적힌 사이클 하나에 끌려가지 않게)"""
    by: dict[int, list[float]] = defaultdict(list)
    for d in devs.values():
        for w, v in d.items():
            by[w].append(v)
    out = {}
    for w in by:
        xs = [v for ww in range(w - window, w + window + 1) for v in by.get(ww, [])]
        n = len(by[w])  # 그 주령에 실제로 있는 사이클 수
        out[w] = median(xs) * (n / (n + k)) if xs else 0.0
    return out


def _loco(devs: dict[int, dict[int, float]], window: int, k: float) -> list[float]:
    """사이클 하나씩 빼고 학습해서 뺀 사이클을 맞힌 잔차 (실제 − 예측). 바탕 곡선은 같다."""
    res = []
    for fid, d in devs.items():
        rest = {f: x for f, x in devs.items() if f != fid}
        e = _effect(rest, window, k)
        res += [v - e.get(w, 0.0) for w, v in d.items()]
    return res


def _fit_metric(devs: dict[int, dict[int, float]]) -> dict | None:
    if len(devs) < 2:  # 하나를 빼고도 배울 사이클이 있어야 검증할 수 있다
        return None
    base_res = [v for d in devs.values() for v in d.values()]  # 바탕 곡선만 쓸 때의 잔차
    best = None
    for window in WINDOWS:
        for k in SHRINK:
            res = _loco(devs, window, k)
            mae = mean(abs(r) for r in res)
            if best is None or mae < best["mae"]:
                best = {"window": window, "k": k, "mae": mae, "res": res}
    best["mae_base"] = mean(abs(r) for r in base_res)
    best["better"] = best["mae"] < best["mae_base"]
    q = quantiles(best["res"], n=4, method="inclusive")
    best["q1"], best["q3"] = q[0], q[2]
    inside = sum(1 for r in best["res"] if best["q1"] <= r <= best["q3"])
    best["coverage"] = inside / len(best["res"])
    best["points"] = len(best["res"])
    return best


def _cycles_of(db: Session, farm: Farm, weeks: dict[int, dict]) -> Cycles:
    """끝난 사이클 (출하 끝난 계군) 중 산란 기록이 있는 것."""
    out: Cycles = {}
    for fl in db.query(Flock).filter(Flock.farm_id == farm.id, Flock.status == "closed"):
        w = weeks.get(fl.id)
        if w and any(PRIMARY in row for row in w.values()):
            out[fl.id] = w
    return out


def train_farm(db: Session, farm: Farm, cid: int | None, weeks: dict[int, dict], base_set: ReferenceSet,
               base: dict[str, dict[int, float]]) -> ReferenceSet | None:
    """농장 하나의 모델을 (필요하면) 새로 만든다. 쓸 수 없으면 기존 모델을 끈다."""
    cycles = _cycles_of(db, farm, weeks)
    q = db.query(ReferenceSet).filter(ReferenceSet.kind == "model", ReferenceSet.farm_id == farm.id)
    current = q.filter(ReferenceSet.active.is_(True)).order_by(ReferenceSet.id.desc()).first()
    latest = q.order_by(ReferenceSet.id.desc()).first()
    signature = f"{base_set.id}:{base_set.computed_at:%Y%m%d}:" + ",".join(str(i) for i in sorted(cycles))
    if latest and (latest.model_stats or {}).get("signature") == signature:
        return current  # 끝난 사이클이 그대로면 다시 만들지 않는다
    if not cycles:
        return current

    fits = {m: _fit_metric(_devs(cycles, base.get(m, {}), m)) for m in METRICS}
    prim = fits.get(PRIMARY)
    n = len(cycles)
    ver = q.count() + 1
    summary = {m: ({"used": bool(f["better"]), "window": f["window"], "k": f["k"], "mae": round(f["mae"], 3),
                    "mae_base": round(f["mae_base"], 3), "coverage": round(f["coverage"], 2), "points": f["points"]}
                   if f else {"used": False}) for m, f in fits.items()}
    if not prim or not prim["better"]:
        # 쓰지 않는다. 왜 안 쓰는지 꺼진 기록으로 남긴다 (점 없음)
        why = ("끝난 사이클이 2개 미만이라 검증할 수 없음" if not prim
               else f"검증 오차 산란율 {prim['mae']:.2f}%p 가 바탕 곡선 {prim['mae_base']:.2f}%p 보다 작지 않음")
        db.add(ReferenceSet(kind="model", consultancy_id=cid, farm_id=farm.id, name=f"예측 모델 · {farm.name}", active=False,
                            model_version=f"v{ver} · {dt.date.today():%Y-%m-%d}", sample_flocks=n, computed_at=dt.datetime.utcnow(),
                            method=f"이 농장 끝난 사이클 {n}개로 학습했지만 쓰지 않음: {why}",
                            model_stats={"signature": signature, "cycles": n, "base_set": base_set.id, "adopted": False,
                                         "why": why, "metrics": summary}))
        if current:
            current.active = False
        return None

    stats = {"signature": signature, "cycles": n, "base_set": base_set.id, "adopted": True, "metrics": summary}
    s = ReferenceSet(kind="model", consultancy_id=cid, farm_id=farm.id, name=f"예측 모델 · {farm.name}", breed=None,
                     model_version=f"v{ver} · {dt.date.today():%Y-%m-%d}", sample_flocks=n, active=True,
                     computed_at=dt.datetime.utcnow(),
                     method=(f"이 농장 끝난 사이클 {n}개로 학습 (바탕: 전체 계군 주령별 중앙값 + 이 농장 차이, 사이클이 적으면 바탕 쪽으로 줄여 잡음)."
                             f" 검증: 사이클 하나씩 빼고 맞히기, 산란율 평균 오차 {prim['mae']:.2f}%p (바탕만 {prim['mae_base']:.2f}%p)"))
    db.add(s)
    db.flush()
    for m in METRICS:
        f = fits.get(m)
        b = base.get(m, {})
        devs = _devs(cycles, b, m)
        if not devs:
            continue
        use = bool(f and f["better"])
        eff = _effect(devs, f["window"], f["k"]) if use else {}
        # 범위: 쓰는 쪽(모델/바탕)의 검증 잔차 사분위
        res = f["res"] if use else [v for d in devs.values() for v in d.values()]
        q1, q3 = (quantiles(res, n=4, method="inclusive")[0], quantiles(res, n=4, method="inclusive")[2]) if len(res) >= 4 else (None, None)
        cnt: dict[int, int] = defaultdict(int)
        for d in devs.values():
            for w in d:
                cnt[w] += 1
        for w in sorted(cnt):
            pred = b[w] + eff.get(w, 0.0)
            db.add(ReferencePoint(set_id=s.id, metric=m, week=w + 0.5, value=round(pred, 3),
                                  low=round(pred + q1, 3) if q1 is not None else None,
                                  high=round(pred + q3, 3) if q3 is not None else None, n=cnt[w]))
    s.model_stats = stats
    if current:
        current.active = False
    return s


def train_all(db: Session, cid: int | None, farm_ids: list[int], weeks: dict[int, dict]) -> list[str]:
    """컨설팅사의 모든 농장 모델 (reference_data.compute 가 계군 성적을 계산한 뒤 부른다)."""
    from ..security import cid_eq

    base_set = (db.query(ReferenceSet).filter(ReferenceSet.kind == "data", ReferenceSet.breed.is_(None), ReferenceSet.active.is_(True),
                                              cid_eq(ReferenceSet.consultancy_id, cid)).one_or_none())
    if not base_set:
        return []
    base = _base(db, base_set)
    made = []
    for farm in db.query(Farm).filter(Farm.id.in_(farm_ids or [0])):
        s = train_farm(db, farm, cid, weeks, base_set, base)
        if s:
            made.append(s.name)
    return made
