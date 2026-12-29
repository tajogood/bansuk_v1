"""계군 고유번호: 농장(약칭)-입추일-동번호+종류. 예) 다라-260608-1L (다라농장 26년 6월 8일 입추 1동 산란), 다라-260608-2B (육성 2동)

- 종류: 육성사 B, 산란동 L (계사 종류로 정한다)
- 계군 번호는 계사를 옮길 때마다 하나씩 생기고(육성 B → 산란 L), 같은 계군이면 예전 번호로도 찾고 이어서 본다.
  번호는 FlockLocation.code에 둔다. 계군의 지금 번호는 마지막 계사의 번호.
- 농장 약칭은 Farm.code. 비어 있으면 농장 이름에서 만들고(같은 컨설팅사 안에서 겹치지 않게), 관리 화면에서 바꿀 수 있다.
- 성적서·접수의 번호(flock_code): 등록된 계군이 있으면 그 번호, 없으면(검사만 하는 농장) 성적서의 입추일·계사 이름으로 같은 규칙으로 만든다.
  계사가 여럿이면 ', '로 이어 적는다.
- 입추일·계사 이름·약칭이 바뀌면 저장할 때 자동으로 다시 맞춘다 (세션 이벤트라 어느 화면·가져오기에서 바꿔도 같다).
"""
from __future__ import annotations

import datetime as dt
import re

from sqlalchemy import event
from sqlalchemy.orm import Session

from ..models import Farm, Flock, FlockLocation, House, LabOrder, LabSubmission
from ..settings import AGE_DAY_BASE

SEP = ", "
_SUFFIX = re.compile(r"(농업회사법인|영농조합법인|농업회사|영농조합|유한회사|주식회사|종계장|양계장|부화장|농장|농가|양계|축산|팜)+$")
_REAR = re.compile(r"육성|중추|육추")
_HOUSE_WORDS = re.compile(r"육성사|산란사|성계사|중추사|육추사|육성동|산란동|성계동|중추동|육추동|육성|산란|성계|중추|육추|계사")


# ---------- 이름 → 번호 조각 ----------

def short_farm(name: str) -> str:
    """'가나양계 다라농장' → '다라', '가나축산 1농장' → '가나1'"""
    n = re.sub(r"\(.*?\)|㈜|농업회사법인|영농조합법인|영농조합|농업회사", "", name or "")
    words = [w for w in re.split(r"[\s;·,/_-]+", n) if w]
    tail = ""
    for w in reversed(words):
        core = _SUFFIX.sub("", w)
        if not core:
            continue
        if core.isdigit() and not tail:
            tail = core
            continue
        return (core + tail)[:14]
    return (tail or "".join(words) or "농장")[:14]


def house_part(name: str | None, kind: str | None = None) -> str:
    """'육성 2동' → '2B', '1동' → '1L', '육성사' → 'B', '나동' → '나L'"""
    raw = re.sub(r"\(.*?\)", "", name or "")
    raw = re.split(r"[;/]|(?<=동)-|-(?=\D)", raw)[0]
    letter = "B" if (kind == "rearing" or (kind is None and _REAR.search(raw))) else "L"
    s = _HOUSE_WORDS.sub("", re.sub(r"\s+", "", raw))
    if len(s) > 1:
        s = re.sub(r"(동|호사|호)$", "", s)
    return f"{s[:12]}{letter}"


def make(farm_code: str, placed_on: dt.date, house_name: str | None, kind: str | None = None) -> str:
    h = house_part(house_name, kind)
    # 계사를 모르면 종류도 알 수 없다: 농장-입추일 까지만
    return f"{farm_code}-{placed_on:%y%m%d}" + (f"-{h}" if (house_name or "").strip() else "")


def split_houses(label: str | None) -> list[str]:
    """'1,4동' → ['1동', '4동'], '1~3동' → ['1동','2동','3동']"""
    s = re.sub(r"\(.*?\)", "", label or "").strip()
    if not s:
        return []
    m = re.fullmatch(r"(\D*?)\s*(\d+)\s*~\s*(\d+)\s*동", s)
    if m and 0 < int(m[3]) - int(m[2]) < 20:
        return [f"{m[1]}{i}동" for i in range(int(m[2]), int(m[3]) + 1)]
    parts = [p.strip() for p in s.split(",") if p.strip()]
    if len(parts) > 1:
        end = "동" if parts[-1].endswith("동") else ""
        head = re.match(r"\D*", parts[0])[0] if end else ""
        return [(f"{head}{p}" if head and p[0].isdigit() else p) + (end if end and not p.endswith("동") else "") for p in parts]
    return [s]


def split(codes: str | None) -> list[str]:
    return [c for c in (codes or "").split(SEP) if c]


# ---------- 농장 약칭 ----------

def ensure_farm_code(db: Session, farm: Farm) -> str:
    if farm.code:
        return farm.code
    used = {c.casefold() for (c,) in db.query(Farm.code).filter(Farm.consultancy_id == farm.consultancy_id, Farm.id != farm.id,
                                                               Farm.code.isnot(None))}
    short = short_farm(farm.name)
    full = _SUFFIX.sub("", re.sub(r"[\s;·,/_()\-]+", "", farm.name or ""))[:18] or short
    cand = next((c for c in (short, full) if c.casefold() not in used), None)
    i = 2
    while cand is None:
        cand = f"{short}{i}" if f"{short}{i}".casefold() not in used else None
        i += 1
    farm.code = cand
    return cand


# ---------- 계군(계사 이력) 번호 ----------

def sync_locations(db: Session, farm: Farm) -> None:
    code = ensure_farm_code(db, farm)
    houses = {h.id: h for h in db.query(House).filter(House.farm_id == farm.id)}
    rows = (db.query(FlockLocation, Flock).join(Flock, Flock.id == FlockLocation.flock_id)
            .filter(Flock.farm_id == farm.id).order_by(FlockLocation.id).all())
    owner: dict[str, int] = {}
    for loc, fl in rows:
        h = houses.get(loc.house_id)
        base = make(code, fl.placed_on, h.name if h else None, h.kind if h else None)
        c, i = base, 2
        while owner.get(c, fl.id) != fl.id:  # 같은 날 같은 동에 두 번 등록한 계군 (거의 없음)
            c, i = f"{base}{i}", i + 1
        owner[c] = fl.id
        if loc.code != c:
            loc.code = c


def codes_of(db: Session, flock_id: int) -> list[str]:
    """계군이 써 온 번호들 (육성 → 산란 순)."""
    rows = db.query(FlockLocation.code).filter(FlockLocation.flock_id == flock_id).order_by(FlockLocation.from_date, FlockLocation.id)
    out: list[str] = []
    for (c,) in rows:
        if c and c not in out:
            out.append(c)
    return out


def current(db: Session, flock_id: int | None) -> str | None:
    c = codes_of(db, flock_id) if flock_id else []
    return c[-1] if c else None


def current_map(db: Session, flock_ids) -> dict[int, str]:
    ids = {i for i in flock_ids if i}
    if not ids:
        return {}
    return {fid: c for fid, c in db.query(FlockLocation.flock_id, FlockLocation.code).filter(FlockLocation.flock_id.in_(ids))
            .order_by(FlockLocation.from_date, FlockLocation.id) if c}


def _at(db: Session, flock_id: int, day: dt.date | None) -> str | None:
    locs = db.query(FlockLocation).filter(FlockLocation.flock_id == flock_id).order_by(FlockLocation.from_date, FlockLocation.id).all()
    if not locs:
        return None
    hit = [x for x in locs if day and x.from_date <= day and (x.to_date is None or x.to_date >= day)]
    return (hit[-1] if hit else locs[0] if day and day < locs[0].from_date else locs[-1]).code


# ---------- 성적서·접수 번호 ----------

def _placed(placed_on: dt.date | None, day: dt.date | None, age: int | None) -> dt.date | None:
    if placed_on:
        return placed_on
    return day - dt.timedelta(days=age - AGE_DAY_BASE) if day and age is not None else None


def _one(db: Session, farm: Farm, house: House | None, label: str | None, day, placed_on, age) -> str | None:
    from .flocks import flock_location_at

    if house and day:
        loc = flock_location_at(db, house.id, day)
        if loc and loc.code:
            return loc.code
    p = _placed(placed_on, day, age)
    if not p:
        return None
    return make(farm.code, p, house.name if house else label, house.kind if house else None)


def _date(v) -> dt.date | None:
    if isinstance(v, str):
        try:
            return dt.date.fromisoformat(v[:10])
        except ValueError:
            return None
    return v


def resolve(db: Session, farm: Farm | None, *, flock_id=None, house_id=None, label=None, day=None, placed_on=None, age=None,
            rows: list | None = None) -> str | None:
    """성적서·접수 한 건의 계군번호. 입추일을 알 수 없으면 None."""
    if farm is None:
        return None
    ensure_farm_code(db, farm)
    if flock_id:
        c = _at(db, flock_id, day)
        if c:
            return c
    houses = {h.id: h for h in db.query(House).filter(House.farm_id == farm.id)}
    out: list[str] = []
    if rows and len(rows) > 1:
        for r in rows:
            c = _one(db, farm, houses.get(r.get("house_id")), r.get("label"), day, _date(r.get("placed_on")) or placed_on,
                     r.get("age_days") if r.get("age_days") is not None else age)
            if c and c not in out:
                out.append(c)
    elif houses.get(house_id):
        out = [c for c in [_one(db, farm, houses[house_id], label, day, placed_on, age)] if c]
    else:
        by_name = {re.sub(r"\s+", "", h.name): h for h in houses.values()}
        for lb in split_houses(label) or [None]:
            h = by_name.get(re.sub(r"\s+", "", lb)) if lb else None
            c = _one(db, farm, h, lb, day, placed_on, age)
            if c and c not in out:
                out.append(c)
    text = ""
    for c in out:  # 칸 길이(400)를 넘지 않게
        if len(text) + len(c) + 2 > 400:
            break
        text = f"{text}{SEP}{c}" if text else c
    return text or None


def sync_lab(db: Session, x: LabSubmission | LabOrder, farm: Farm | None) -> None:
    day = x.sampled_on or (x.requested_on if isinstance(x, LabSubmission) else x.received_on)
    c = resolve(db, farm, flock_id=x.flock_id, house_id=x.house_id, label=x.house_label, day=day, placed_on=x.placed_on, age=x.age_days,
                rows=x.house_rows if isinstance(x, LabSubmission) else None)
    if x.flock_code != c:
        x.flock_code = c


def sync_farm(db: Session, farm_id: int) -> None:
    farm = db.get(Farm, farm_id)
    if farm is None:
        return
    sync_locations(db, farm)
    db.flush()
    for model in (LabSubmission, LabOrder):
        for x in db.query(model).filter(model.farm_id == farm_id):
            sync_lab(db, x, farm)
    db.flush()


def ensure_all(db: Session) -> int:
    """서버를 켤 때: 아직 번호가 없는 농장·계군·성적서를 채운다 (처음 한 번만 할 일이 있다)."""
    ids = {i for (i,) in db.query(Farm.id).filter(Farm.code.is_(None))}
    ids |= {i for (i,) in db.query(Flock.farm_id).join(FlockLocation, FlockLocation.flock_id == Flock.id).filter(FlockLocation.code.is_(None))}
    for i in sorted(ids):
        sync_farm(db, i)
    db.commit()
    return len(ids)


# ---------- 자동으로 맞추기 ----------

KEY = "flockcode"


@event.listens_for(Session, "after_flush")
def _collect(session: Session, _ctx) -> None:
    if session.info.get("flockcode_busy"):
        return
    farms, flocks, labs = session.info.setdefault(KEY, (set(), set(), set()))
    for o in [*session.new, *session.dirty, *session.deleted]:
        if isinstance(o, Farm):
            farms.add(o.id)
        elif isinstance(o, (House, Flock)):
            farms.add(o.farm_id)
        elif isinstance(o, FlockLocation):
            flocks.add(o.flock_id)
        elif isinstance(o, (LabSubmission, LabOrder)) and o not in session.deleted:
            labs.add(o)


@event.listens_for(Session, "before_commit")
def _apply(session: Session) -> None:
    if session.info.get("flockcode_busy"):
        return
    session.flush()
    farms, flocks, labs = session.info.pop(KEY, (set(), set(), set()))
    if not (farms or flocks or labs):
        return
    session.info["flockcode_busy"] = True
    try:
        if flocks:
            farms |= {i for (i,) in session.query(Flock.farm_id).filter(Flock.id.in_(flocks))}
        for i in {f for f in farms if f}:
            sync_farm(session, i)
        for x in labs:
            if x in session and x.farm_id not in farms:
                sync_lab(session, x, session.get(Farm, x.farm_id) if x.farm_id else None)
        session.flush()
    finally:
        session.info["flockcode_busy"] = False


@event.listens_for(Session, "after_rollback")
def _forget(session: Session) -> None:
    session.info.pop(KEY, None)
