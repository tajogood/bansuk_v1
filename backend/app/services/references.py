"""비교 기준(기준 곡선).

화면의 '기준 대비'는 모두 여기서 나온다. 기준값은 DB의 ReferenceSet 에만 있고, 출처가 셋 중 하나다.
  official  품종사 기준표를 등록한 것 (문서명·발행월)
  data      우리 계군 기록에서 계산한 것 (계군 수·기간)  → services/reference_data.py
  model     예측 모델 결과 (모델 버전)
기준이 없으면 None 을 돌려주고, 화면은 비교를 하지 않는다. 코드에 기준 숫자를 적지 않는다.

계군 하나의 기준은 이 순서로 고른다:
  1) 계군에 직접 고른 기준  2) 계군이 있는 계사의 기준 사양 (동마다 품종이 다를 수 있어서)  3) 농장 기본 기준
  4) 이 농장 예측 모델 (검증을 통과한 것, services/farm_model.py)
  5) 계군 품종과 맞는 품종사 기준표 (가장 최근 발행)  6) 같은 품종의 자체 데이터 기준  7) 품종 구분 없는 자체 데이터 기준
  농장끼리 줄 세우는 화면(농장 비교·그룹)은 모든 농장이 같은 잣대를 쓰도록 3)을 건너뛴다 (farm_model=False).
"""
from __future__ import annotations

import re
from bisect import bisect_left
from dataclasses import dataclass, field

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..models import Farm, FarmEconomics, Flock, FlockLocation, House, ReferencePoint, ReferenceSet
from ..security import cid_eq

KINDS = {"official": "품종사 기준표", "data": "자체 데이터", "model": "예측 모델"}
METRICS = {
    "lay": ("산란율", "%"), "hh_eggs_cum": ("누적 산란수(입식수 기준)", "개"), "mort_cum": ("누적 폐사율", "%"),
    "mort_week": ("주간 폐사율", "%"), "egg_weight": ("난중", "g"), "feed_g": ("수당 사료", "g"), "water_ml": ("수당 급수", "ml"), "body_weight": ("체중", "g"),
}


def norm(name: str | None) -> str:
    """품종 이름 비교용: 대소문자·띄어쓰기·하이픈 무시."""
    return re.sub(r"[\s\-_·.]", "", (name or "").lower())


@dataclass
class Curve:
    id: int
    kind: str
    name: str
    breed: str | None
    source: str  # 화면에 보일 출처 한 줄
    points: dict[str, list[tuple[float, float, float | None, float | None, int | None]]] = field(default_factory=dict)
    how: str = ""  # 왜 이 기준을 골랐는지 (계군 직접·농장 기본·품종 일치·자체 데이터)
    detail: dict = field(default_factory=dict)  # 화면 '이 기준은?' 설명에 쓸 출처 항목

    def meta(self) -> dict:
        return {"id": self.id, "kind": self.kind, "kind_label": KINDS.get(self.kind, self.kind), "name": self.name,
                "breed": self.breed, "source": self.source, "how": self.how, "detail": self.detail}


def detail_of(s: ReferenceSet) -> dict:
    """보는 사람이 '이 비교값은 뭐지?' 할 때 보여 줄 항목 (종류별로 다름)."""
    d: dict = {"breed": s.breed}
    if s.kind == "official":
        d.update(source_title=s.source_title, source_date=s.source_date, source_url=s.source_url, source_note=s.source_note,
                 retrieved_on=s.retrieved_on.isoformat() if s.retrieved_on else None, shared=s.consultancy_id is None)
    elif s.kind == "data":
        d.update(method=s.method, sample_flocks=s.sample_flocks,
                 computed_at=s.computed_at.date().isoformat() if s.computed_at else None)
    else:
        st = s.model_stats or {}
        lay = (st.get("metrics") or {}).get("lay") or {}
        d.update(model_version=s.model_version, cycles=st.get("cycles"), mae=lay.get("mae"), mae_base=lay.get("mae_base"),
                 computed_at=s.computed_at.date().isoformat() if s.computed_at else None)
    return d


def source_line(s: ReferenceSet) -> str:
    if s.kind == "official":
        bits = [s.source_title or s.name, f"{s.source_date} 발행" if s.source_date else None,
                f"{s.retrieved_on:%Y-%m-%d} 받음" if s.retrieved_on else None]
        return " · ".join(b for b in bits if b)
    if s.kind == "data":
        bits = [s.method, f"계군 {s.sample_flocks}개" if s.sample_flocks else None]
        return " · ".join(b for b in bits if b)
    st = s.model_stats or {}
    lay = (st.get("metrics") or {}).get("lay") or {}
    bits = [s.model_version, f"끝난 사이클 {st['cycles']}개로 학습" if st.get("cycles") else None,
            f"검증 오차 산란율 ±{lay['mae']:.1f}%p (바탕 곡선 ±{lay['mae_base']:.1f}%p)" if lay.get("mae") is not None else None]
    return " · ".join(b for b in bits if b)


def visible(db: Session):
    """지금 컨설팅사가 쓸 수 있는 기준: 자기 것 + 플랫폼 공용(품종사 기준표)."""
    return db.query(ReferenceSet).filter(ReferenceSet.active.is_(True),
                                         or_(cid_eq(ReferenceSet.consultancy_id), ReferenceSet.consultancy_id.is_(None)))


def load(db: Session, set_id: int | None, how: str = "", _cache: dict | None = None) -> Curve | None:
    if not set_id:
        return None
    if _cache is not None and set_id in _cache:
        c = _cache[set_id]
        return Curve(**{**c.__dict__, "how": how}) if c else None
    s = visible(db).filter(ReferenceSet.id == set_id).one_or_none()
    c = None
    if s:
        c = Curve(id=s.id, kind=s.kind, name=s.name, breed=s.breed, source=source_line(s), how=how, detail=detail_of(s))
        for p in db.query(ReferencePoint).filter(ReferencePoint.set_id == s.id).order_by(ReferencePoint.metric, ReferencePoint.week):
            c.points.setdefault(p.metric, []).append((p.week, p.value, p.low, p.high, p.n))
    if _cache is not None:
        _cache[set_id] = c
    return c


def _interp(pts, week: float, idx: int) -> float | None:
    """주령 사이는 앞뒤 점을 잇는 직선. 기준표 범위 밖은 값을 만들지 않는다.
    다만 각 점은 그 주(한 주 폭)를 대표하므로, 첫 점·끝 점에서 반 주 안쪽은 그 점의 값을 쓴다."""
    vals = [(p[0], p[idx]) for p in pts if p[idx] is not None]
    if not vals or week < vals[0][0] - 0.5 or week > vals[-1][0] + 0.5:
        return None
    if week <= vals[0][0]:
        return vals[0][1]
    if week >= vals[-1][0]:
        return vals[-1][1]
    ws = [w for w, _ in vals]
    i = bisect_left(ws, week)
    if ws[i] == week:
        return vals[i][1]
    (w0, v0), (w1, v1) = vals[i - 1], vals[i]
    return round(v0 + (v1 - v0) * (week - w0) / (w1 - w0), 2)


def standard(curve: Curve | None, metric: str, week: float) -> float | None:
    """기준값 (기준이 없거나 그 주령·지표가 기준표에 없으면 None)."""
    if curve is None or metric not in curve.points:
        return None
    return _interp(curve.points[metric], week, 1)


def band(curve: Curve | None, metric: str, week: float) -> tuple[float | None, float | None]:
    """기준의 하위·상위 범위 (데이터 기준: 25%·75% / 품종사: 기준표의 범위). 없으면 (None, None)."""
    if curve is None or metric not in curve.points:
        return None, None
    return _interp(curve.points[metric], week, 2), _interp(curve.points[metric], week, 3)


class Resolver:
    """농장 하나의 계군별 기준 고르기 (한 요청 안에서 다시 읽지 않게 기억)."""

    def __init__(self, db: Session, farm: Farm | int, farm_model: bool = True, override: int | None = None):
        self.db = db
        self.override = override  # 화면에서 잠깐 고른 기준 (저장하지 않음): 모든 계군에 이 기준
        self.use_farm_model = farm_model
        self.farm_id = farm if isinstance(farm, int) else farm.id
        e = db.get(FarmEconomics, self.farm_id)
        self.farm_default = e.reference_set_id if e else None
        self.house_ref = {hid: rid for hid, rid in db.query(House.id, House.reference_set_id).filter(House.farm_id == self.farm_id)
                          if rid}
        self._cache: dict = {}
        self._house_cache: dict[int, int | None] = {}
        self._sets = None
        self.used: dict[int, dict] = {}  # 이 요청에서 실제로 쓴 기준 (화면에 출처를 보이려고)

    def _all(self) -> list[ReferenceSet]:
        if self._sets is None:
            self._sets = visible(self.db).all()
        return self._sets

    def _covers(self, set_id: int, week: float | None) -> bool:
        """이 기준이 계군의 지금 주령에 산란율(육성기면 사료) 값을 갖고 있는지. 주령을 모르면 그냥 쓴다."""
        if week is None:
            return True
        c = load(self.db, set_id, "", self._cache)
        if c is None:
            return False
        return any(standard(c, m, week) is not None for m in ("lay", "feed_g"))

    def _pick(self, breed: str | None, week: float | None = None) -> tuple[int | None, str]:
        """품종이 맞고 지금 주령을 덮는 기준을 고른다 (덮지 못하면 다음 순서로)."""
        sets = self._all()
        b = norm(breed)
        if b:
            def matches(s):
                return b in {norm(s.breed), *[norm(a) for a in (s.breed_aliases or [])]}
            off = sorted([s for s in sets if s.kind == "official" and matches(s)], key=lambda s: s.source_date or "", reverse=True)
            for s in off:
                if self._covers(s.id, week):
                    return s.id, "품종 일치 품종사 기준표"
            for s in sets:
                if s.kind == "data" and s.breed and matches(s) and self._covers(s.id, week):
                    return s.id, "같은 품종 자체 데이터"
        dat_all = [s for s in sets if s.kind == "data" and not s.breed]
        if dat_all:
            return dat_all[0].id, "자체 데이터 (품종 구분 없음)"
        return None, ""

    def _house_of(self, flock: Flock) -> int | None:
        """계군이 지금(마지막으로) 있는 계사."""
        if flock.id in self._house_cache:
            return self._house_cache[flock.id]
        loc = (self.db.query(FlockLocation.house_id).filter(FlockLocation.flock_id == flock.id)
               .order_by(FlockLocation.to_date.isnot(None), FlockLocation.from_date.desc()).first())
        self._house_cache[flock.id] = loc[0] if loc else None
        return self._house_cache[flock.id]

    def of(self, flock: Flock | None, house_id: int | None = None) -> Curve | None:
        """계군의 기준. house_id 를 주면 그 계사의 기준 사양을, 없으면 계군이 지금 있는 계사의 것을 본다."""
        if self.override:
            c = load(self.db, self.override, "화면에서 고른 기준", self._cache)
            if c is not None:
                self.used.setdefault(c.id, c.meta())
            return c
        c = None
        if flock is not None and flock.reference_set_id:
            c = load(self.db, flock.reference_set_id, "계군에 고른 기준", self._cache)
        if c is None and self.house_ref:
            hid = house_id if house_id is not None else (self._house_of(flock) if flock is not None else None)
            if hid in self.house_ref:
                c = load(self.db, self.house_ref[hid], "계사 기준 사양", self._cache)
        if c is None and self.farm_default:
            c = load(self.db, self.farm_default, "농장 기본 기준", self._cache)
        week = None
        if c is None:
            if flock is not None and flock.placed_on:
                # 계군의 마지막 기록 날 주령 (기록이 없으면 출하일·오늘)
                from sqlalchemy import func

                from ..models import DailyRecord
                from .flocks import age_days
                from .vaccines import local_today

                last = self.db.query(func.max(DailyRecord.date)).filter(DailyRecord.flock_id == flock.id).scalar()
                week = age_days(flock, last or flock.closed_on or local_today()) / 7
            if self.use_farm_model:
                for s in self._all():
                    if s.kind == "model" and s.farm_id == self.farm_id and self._covers(s.id, week):
                        c = load(self.db, s.id, "이 농장 예측 모델", self._cache)
                        break
        if c is None:
            sid, how = self._pick(flock.breed if flock is not None else None, week)
            c = load(self.db, sid, how, self._cache)
        if c is not None:
            self.used.setdefault(c.id, c.meta())
        return c

    def farm_curve(self) -> Curve | None:
        """농장 전체에 하나로 보일 기준 (농장 기본값, 없으면 품종 구분 없는 자체 데이터)."""
        return self.of(None)


def resolver(db: Session, farm: Farm | int, farm_model: bool = True, override: int | None = None) -> Resolver:
    return Resolver(db, farm, farm_model, override)


def used(*resolvers: Resolver) -> list[dict]:
    """여러 Resolver 가 쓴 기준 목록 (중복 없이). 화면의 '기준: …' 출처 표시에 쓴다."""
    out: dict[int, dict] = {}
    for r in resolvers:
        for k, v in r.used.items():
            out.setdefault(k, {kk: vv for kk, vv in v.items() if kk != "how"})
    return list(out.values())


def options(db: Session, farm_id: int | None = None) -> list[dict]:
    """설정 화면에서 고를 수 있는 기준 목록 (예측 모델은 그 농장 것만)."""
    return [{"id": s.id, "kind": s.kind, "kind_label": KINDS.get(s.kind, s.kind), "name": s.name, "breed": s.breed,
             "source": source_line(s), "shared": s.consultancy_id is None}
            for s in visible(db).order_by(ReferenceSet.kind, ReferenceSet.name)
            if s.kind != "model" or (farm_id is not None and s.farm_id == farm_id)]


def judge(value: float | None, mid: float | None, low: float | None, high: float | None, higher_is_better: bool = True) -> str | None:
    """기준 범위로 판정한다 (고정 폭을 쓰지 않는다).

    범위(데이터: 하위·상위 25%, 품종사: 기준표 범위) 밖이면 'watch',
    가운데에서 범위 폭의 두 배보다 더 벗어나면 'bad' (사분위 범위로 벗어난 값을 가리는 통계 관례).
    범위가 없으면 None (판정하지 않음)."""
    if value is None or mid is None:
        return None
    if higher_is_better:
        if low is None:
            return None
        if value < mid - 2 * (mid - low):
            return "bad"
        return "watch" if value < low else None
    if high is None:
        return None
    if value > mid + 2 * (high - mid):
        return "bad"
    return "watch" if value > high else None
