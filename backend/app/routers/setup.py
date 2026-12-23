"""농장 설정: 농장 정보, 계사, 직원, 거래처, 사료, 약품.

- 보기: 농장에 속한 모든 계정과 반석
- 농장 정보·계사·거래처·사료·약품 바꾸기: 농장주, 관리인, 반석
- 직원 계정: 농장주만
"""
from __future__ import annotations

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import DailyRecord, Farm, FarmEconomics, FarmInputConfig, FeedProduct, House, Medicine, Partner, User, UserFarm, UserHouse
from ..services.references import options as ref_options
from ..security import (FARM_STAFF_ROLES, ROLE_LABELS, current_user, require_farm, require_manage,
                        require_owner, revoke_tokens, set_contact, set_temp_pin)

router = APIRouter(prefix="/api/farms", tags=["setup"])

HOUSING = {"cage": "케이지", "aviary": "개선 케이지·다단", "floor": "평사", "free": "방사"}
PARTNER_KINDS = {"egg": "계란 거래처", "bird": "노계 상인", "feed": "사료 회사", "medicine": "약품 공급처",
                 "chick": "병아리·중추 공급처", "other": "기타"}
FEED_STAGES = {"chick": "육추", "grower": "육성", "prelay": "산란 전기", "peak": "피크", "mid": "산란 중기", "late": "산란 후기"}
MED_KINDS = {"drug": "약품", "disinfectant": "소독제", "insecticide": "살충제", "supplement": "영양제"}


def _farm(db: Session, farm_id: int) -> Farm:
    f = db.get(Farm, farm_id)
    if not f:
        raise HTTPException(404, "농장이 없습니다")
    return f


def _house_dict(db: Session, h: House) -> dict:
    has = db.query(DailyRecord.id).filter(DailyRecord.house_id == h.id).first() is not None
    return {"id": h.id, "name": h.name, "kind": h.kind, "sort_order": h.sort_order, "active": h.active,
            "capacity": h.capacity, "area_m2": h.area_m2, "housing": h.housing, "tiers": h.tiers,
            "silo_count": h.silo_count, "silo_t": h.silo_t, "reference_set_id": h.reference_set_id, "has_records": has}


def _staff(db: Session, farm_id: int) -> list[dict]:
    rows = (db.query(User).join(UserFarm, UserFarm.user_id == User.id).filter(UserFarm.farm_id == farm_id)
            .order_by(User.role, User.name).all())
    out = []
    for u in rows:
        houses = [r.house_id for r in db.query(UserHouse).filter(UserHouse.user_id == u.id)]
        phone = u.phone
        out.append({"id": u.id, "name": u.name, "role": u.role, "role_label": ROLE_LABELS.get(u.role, u.role),
                    "email": u.email or None,
                    "phone": f"{phone[:3]}-****-{phone[-4:]}" if phone and len(phone) >= 7 else None,
                    "active": u.active, "house_ids": houses, "must_change_pin": u.must_change_pin,
                    "last_login_at": u.last_login_at.isoformat() if getattr(u, "last_login_at", None) else None})
    return out


def _row(o) -> dict:
    return {c.name: (getattr(o, c.name).isoformat() if isinstance(getattr(o, c.name), (dt.date, dt.datetime)) else getattr(o, c.name))
            for c in o.__table__.columns}


@router.get("/{farm_id}/setup")
def get_setup(farm_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_farm(db, user, farm_id)
    f = _farm(db, farm_id)
    houses = db.query(House).filter(House.farm_id == farm_id).order_by(House.sort_order, House.id).all()
    out = {
        "farm": {"id": f.id, "name": f.name, "region": f.region, "farm_no": f.farm_no, "egg_code": f.egg_code,
                 "housing_env": f.housing_env, "licensed_birds": f.licensed_birds, "address": f.address,
                 "owner_name": f.owner_name, "phone": f.phone},
        "houses": [_house_dict(db, h) for h in houses],
        # 기준 사양 (동마다 품종이 다를 수 있어 계사마다 고르고, 농장 기본값도 둔다)
        "standards": {"options": ref_options(db, farm_id),
                      "farm_default": (db.get(FarmEconomics, farm_id).reference_set_id if db.get(FarmEconomics, farm_id) else None)},
        "partners": [_row(p) for p in db.query(Partner).filter(Partner.farm_id == farm_id).order_by(Partner.kind, Partner.name)],
        "feeds": [_row(p) for p in db.query(FeedProduct).filter(FeedProduct.farm_id == farm_id).order_by(FeedProduct.name)],
        "medicines": [_row(p) for p in db.query(Medicine).filter(Medicine.farm_id == farm_id).order_by(Medicine.kind, Medicine.name)],
        "labels": {"housing": HOUSING, "partner_kinds": PARTNER_KINDS, "feed_stages": FEED_STAGES, "med_kinds": MED_KINDS,
                   "staff_roles": {r: ROLE_LABELS[r] for r in ("farm_manager", "farm_worker", "farm_viewer")}},
        "me": {"role": user.role, "can_manage": user.role in ("farm_owner", "farm_manager") or user.role in ("admin", "bansuk_staff", "bansuk_vet"),
               "is_owner": user.role == "farm_owner"},
    }
    if user.role == "farm_owner":
        out["staff"] = _staff(db, farm_id)
    return out


class FarmInfoIn(BaseModel):
    farm_no: str | None = Field(default=None, max_length=30)
    egg_code: str | None = Field(default=None, max_length=10)
    housing_env: int | None = Field(default=None, ge=1, le=4)
    licensed_birds: int | None = Field(default=None, ge=0, le=10_000_000)
    address: str | None = Field(default=None, max_length=200)
    owner_name: str | None = Field(default=None, max_length=50)
    phone: str | None = Field(default=None, max_length=30)


@router.put("/{farm_id}/info")
def put_info(farm_id: int, body: FarmInfoIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    f = _farm(db, farm_id)
    # 보낸 칸만 바꾼다 (보내지 않은 칸을 비우지 않도록)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(f, k, v.strip() or None if isinstance(v, str) else v)
    audit(db, user.id, "farm_info_updated", target_farm_id=farm_id)
    db.commit()
    return {"ok": True}


class HouseIn(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    kind: Literal["laying", "rearing"] = "laying"
    active: bool = True
    capacity: int | None = Field(default=None, ge=0, le=2_000_000)
    area_m2: float | None = Field(default=None, ge=0, le=1_000_000)
    housing: Literal["cage", "aviary", "floor", "free"] | None = None
    tiers: int | None = Field(default=None, ge=1, le=20)
    silo_count: int | None = Field(default=None, ge=0, le=50)
    silo_t: float | None = Field(default=None, ge=0, le=5000)
    reference_set_id: int | None = None  # 기준 사양 (보내지 않으면 그대로 둔다)


def _check_ref(db: Session, farm_id: int, ref_id: int | None) -> None:
    if ref_id and ref_id not in {o["id"] for o in ref_options(db, farm_id)}:
        raise HTTPException(400, "고를 수 없는 기준입니다")


@router.post("/{farm_id}/houses")
def add_house(farm_id: int, body: HouseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    _farm(db, farm_id)
    if db.query(House.id).filter(House.farm_id == farm_id, House.name == body.name.strip()).first():
        raise HTTPException(409, "같은 이름의 계사가 있습니다")
    _check_ref(db, farm_id, body.reference_set_id)
    last = db.query(House).filter(House.farm_id == farm_id).order_by(House.sort_order.desc()).first()
    h = House(farm_id=farm_id, sort_order=(last.sort_order + 1) if last else 0, **{**body.model_dump(), "name": body.name.strip()})
    db.add(h)
    audit(db, user.id, "house_added", target_farm_id=farm_id, detail={"name": h.name})
    db.commit()
    return _house_dict(db, h)


@router.put("/{farm_id}/houses/{house_id}")
def put_house(farm_id: int, house_id: int, body: HouseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    h = db.get(House, house_id)
    if not h or h.farm_id != farm_id:
        raise HTTPException(404, "계사가 없습니다")
    dup = db.query(House.id).filter(House.farm_id == farm_id, House.name == body.name.strip(), House.id != h.id).first()
    if dup:
        raise HTTPException(409, "같은 이름의 계사가 있습니다")
    data = body.model_dump()
    if "reference_set_id" not in body.model_fields_set:
        data.pop("reference_set_id")
    else:
        _check_ref(db, farm_id, body.reference_set_id)
    for k, v in data.items():
        setattr(h, k, v.strip() if isinstance(v, str) and k == "name" else v)
    audit(db, user.id, "house_updated", target_farm_id=farm_id, detail={"house_id": h.id})
    db.commit()
    return _house_dict(db, h)


class StandardIn(BaseModel):
    farm_default: int | None = None  # 농장 기본 기준 (없으면 계군 품종에 맞춰 자동)
    houses: dict[int, int | None] = Field(default_factory=dict)  # 계사 id → 기준 (없으면 농장 기본값)


@router.put("/{farm_id}/standards")
def put_standards(farm_id: int, body: StandardIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """기준 사양: 농장 기본값과 계사별 값을 한 번에 저장한다."""
    require_manage(db, user, farm_id)
    _farm(db, farm_id)
    ok = {o["id"] for o in ref_options(db, farm_id)}
    for rid in [body.farm_default, *body.houses.values()]:
        if rid and rid not in ok:
            raise HTTPException(400, "고를 수 없는 기준입니다")
    if "farm_default" in body.model_fields_set:
        e = db.get(FarmEconomics, farm_id)
        if e is None:
            e = FarmEconomics(farm_id=farm_id)
            db.add(e)
        e.reference_set_id = body.farm_default
    for hid, rid in body.houses.items():
        h = db.get(House, hid)
        if not h or h.farm_id != farm_id:
            raise HTTPException(404, "계사가 없습니다")
        h.reference_set_id = rid
    audit(db, user.id, "standards_updated", target_farm_id=farm_id,
          detail={"farm_default": body.farm_default, "houses": {str(k): v for k, v in body.houses.items()}})
    db.commit()
    return {"ok": True}


class OrderIn(BaseModel):
    house_ids: list[int]


@router.put("/{farm_id}/house-order")
def put_order(farm_id: int, body: OrderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    for i, hid in enumerate(body.house_ids):
        h = db.get(House, hid)
        if h and h.farm_id == farm_id:
            h.sort_order = i
    db.commit()
    return {"ok": True}


# ---------- 직원 (농장주만) ----------

class StaffIn(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    email: str = Field(min_length=3, max_length=254)  # 로그인 아이디
    phone: str | None = Field(default=None, max_length=30)  # 연락처 (선택)
    role: Literal["farm_manager", "farm_worker", "farm_viewer"]
    house_ids: list[int] = Field(default_factory=list)


class StaffPatch(BaseModel):
    name: str | None = Field(default=None, max_length=50)
    role: Literal["farm_manager", "farm_worker", "farm_viewer"] | None = None
    house_ids: list[int] | None = None
    active: bool | None = None


def _set_houses(db: Session, farm_id: int, user_id: int, house_ids: list[int]) -> None:
    valid = {h.id for h in db.query(House).filter(House.farm_id == farm_id, House.id.in_(house_ids or [0]))}
    db.query(UserHouse).filter(UserHouse.user_id == user_id).delete()
    for hid in valid:
        db.add(UserHouse(user_id=user_id, house_id=hid))


def _staff_user(db: Session, farm_id: int, user_id: int) -> User:
    u = db.get(User, user_id)
    link = db.query(UserFarm).filter_by(user_id=user_id, farm_id=farm_id).first() if u else None
    if not u or not link or u.role not in FARM_STAFF_ROLES:
        raise HTTPException(404, "이 농장 직원이 아닙니다")
    return u


@router.post("/{farm_id}/staff")
def add_staff(farm_id: int, body: StaffIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_owner(db, user, farm_id)
    if body.role == "farm_worker" and not body.house_ids:
        raise HTTPException(400, "동 담당은 맡을 계사를 하나 이상 골라 주세요")
    u = User(name=body.name.strip(), role=body.role, created_by=user.id)
    set_contact(db, u, body.email, body.phone)
    temp = set_temp_pin(u)
    db.add(u)
    db.flush()
    db.add(UserFarm(user_id=u.id, farm_id=farm_id))
    _set_houses(db, farm_id, u.id, body.house_ids if body.role == "farm_worker" else [])
    audit(db, user.id, "staff_created", target_user_id=u.id, target_farm_id=farm_id, detail={"role": body.role})
    db.commit()
    return {"staff": next(s for s in _staff(db, farm_id) if s["id"] == u.id), "temp_pin": temp}


@router.patch("/{farm_id}/staff/{user_id}")
def edit_staff(farm_id: int, user_id: int, body: StaffPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_owner(db, user, farm_id)
    u = _staff_user(db, farm_id, user_id)
    if body.name is not None:
        u.name = body.name.strip()
    if body.role is not None:
        u.role = body.role
    if body.active is not None:
        u.active = body.active
        if not body.active:
            revoke_tokens(db, u.id)
    if body.house_ids is not None or body.role is not None:
        ids = body.house_ids if body.house_ids is not None else [r.house_id for r in db.query(UserHouse).filter_by(user_id=u.id)]
        if u.role == "farm_worker" and not ids:
            raise HTTPException(400, "동 담당은 맡을 계사를 하나 이상 골라 주세요")
        _set_houses(db, farm_id, u.id, ids if u.role == "farm_worker" else [])
    audit(db, user.id, "staff_updated", target_user_id=u.id, target_farm_id=farm_id)
    db.commit()
    return {"staff": next(s for s in _staff(db, farm_id) if s["id"] == u.id)}


@router.post("/{farm_id}/staff/{user_id}/reset-pin")
def staff_reset(farm_id: int, user_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_owner(db, user, farm_id)
    u = _staff_user(db, farm_id, user_id)
    temp = set_temp_pin(u)
    u.locked_until = None
    u.failed_count = 0
    revoke_tokens(db, u.id)
    audit(db, user.id, "staff_pin_reset", target_user_id=u.id, target_farm_id=farm_id)
    db.commit()
    return {"temp_pin": temp}


# ---------- 거래처·사료·약품 ----------

class PartnerIn(BaseModel):
    kind: Literal["egg", "bird", "feed", "medicine", "chick", "other"]
    name: str = Field(min_length=1, max_length=100)
    biz_no: str | None = Field(default=None, max_length=20)
    contact: str | None = Field(default=None, max_length=50)
    phone: str | None = Field(default=None, max_length=30)
    prices: dict[str, float] = Field(default_factory=dict)
    note: str | None = Field(default=None, max_length=300)
    active: bool = True


class FeedIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    partner_id: int | None = None
    stage: Literal["chick", "grower", "prelay", "peak", "mid", "late"] | None = None
    price_per_kg: float | None = Field(default=None, ge=0, lt=100_000)
    active: bool = True


class MedIn(BaseModel):
    kind: Literal["drug", "disinfectant", "insecticide", "supplement"] = "drug"
    name: str = Field(min_length=1, max_length=100)
    ingredient: str | None = Field(default=None, max_length=100)
    withdrawal_days: int | None = Field(default=None, ge=0, le=365)
    unit: str | None = Field(default=None, max_length=20)
    active: bool = True


MASTERS = {"partners": (Partner, PartnerIn), "feeds": (FeedProduct, FeedIn), "medicines": (Medicine, MedIn)}


def _clean(model: BaseModel, farm_id: int, db: Session) -> dict:
    d = model.model_dump()
    for k, v in list(d.items()):
        if isinstance(v, str):
            d[k] = v.strip() or (None if k != "name" else v.strip())
    if "prices" in d:
        d["prices"] = {k: float(v) for k, v in d["prices"].items() if v is not None and 0 <= v < 1_000_000}
    if d.get("partner_id"):
        p = db.get(Partner, d["partner_id"])
        if not p or p.farm_id != farm_id:
            d["partner_id"] = None
    return d


def _parse(schema, body: dict):
    try:
        return schema(**body)
    except ValidationError as e:
        err = e.errors()[0]
        raise HTTPException(422, f"입력값을 확인해 주세요: {'.'.join(str(x) for x in err['loc'])}")


def _master(kind: str):
    if kind not in MASTERS:
        raise HTTPException(404, "없는 목록입니다")
    return MASTERS[kind]


@router.post("/{farm_id}/masters/{kind}")
def add_master(farm_id: int, kind: Literal["partners", "feeds", "medicines"], body: dict,
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    model, schema = _master(kind)
    data = _clean(_parse(schema, body), farm_id, db)
    o = model(farm_id=farm_id, **data)
    db.add(o)
    audit(db, user.id, f"{kind}_added", target_farm_id=farm_id, detail={"name": data["name"]})
    db.commit()
    return _row(o)


@router.put("/{farm_id}/masters/{kind}/{item_id}")
def put_master(farm_id: int, kind: Literal["partners", "feeds", "medicines"], item_id: int, body: dict,
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_manage(db, user, farm_id)
    model, schema = _master(kind)
    o = db.get(model, item_id)
    if not o or o.farm_id != farm_id:
        raise HTTPException(404, "항목이 없습니다")
    for k, v in _clean(_parse(schema, body), farm_id, db).items():
        setattr(o, k, v)
    db.commit()
    return _row(o)
