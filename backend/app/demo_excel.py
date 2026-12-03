"""데모농장 생산 기록을 실제 사양관리현황 엑셀로 다시 채운다.

    python -m app.demo_excel 파일.xlsx [--farm 데모농장]

- 데모농장의 일일 기록·계군을 지우고 엑셀에서 다시 만든다 (계사는 이름으로 맞추고 없으면 만든다).
- 부검 건·접종·검사·보고서 등이 가리키던 예전 계군은 같은 계사의 새 현재 계군으로 옮긴다.
- 다른 농장과 계정은 건드리지 않는다.
"""
from __future__ import annotations

import argparse
import datetime as dt

from .db import SessionLocal
from .importers import sayang
from .models import (DailyRecord, Farm, FarmInputConfig, Flock, FlockLocation, FlockProgram, House, ImportBatch,
                     ImportChange, IssuedReport, LabSubmission, NecropsyCase, PlannedVaccination, Vaccination)

REFS = [NecropsyCase, Vaccination, PlannedVaccination, FlockProgram, LabSubmission, IssuedReport]


def rebuild(path: str, farm_name: str = "데모농장") -> str:
    days, rep = sayang.parse_workbook(path)
    db = SessionLocal()
    farm = db.query(Farm).filter_by(name=farm_name).one_or_none()
    if farm is None:
        farm = Farm(name=farm_name, region="충북", contract_type="program", importer="sayang_monthly")
        db.add(farm)
        db.flush()
    if farm.config is None:
        db.add(FarmInputConfig(farm_id=farm.id))
    farm.importer = "sayang_monthly"
    cfg = farm.config or db.get(FarmInputConfig, farm.id)
    if cfg is not None:
        cfg.grades = ["jumbo", "xl", "l", "m", "s", "double", "mudae", "broken"]
        cfg.show_egg_weight = True

    # 예전 계군이 어느 계사에 있었는지 (참조를 옮기려고)
    old_flocks = db.query(Flock).filter_by(farm_id=farm.id).all()
    old_house: dict[int, int] = {}
    for loc in db.query(FlockLocation).filter(FlockLocation.flock_id.in_([f.id for f in old_flocks] or [0])).order_by(FlockLocation.from_date):
        old_house[loc.flock_id] = loc.house_id

    from .models import BirdShipment
    db.query(BirdShipment).filter_by(farm_id=farm.id).delete(synchronize_session=False)
    db.query(DailyRecord).filter_by(farm_id=farm.id).delete(synchronize_session=False)
    batch_ids = [b.id for b in db.query(ImportBatch.id).filter_by(farm_id=farm.id)]
    if batch_ids:
        db.query(ImportChange).filter(ImportChange.batch_id.in_(batch_ids)).delete(synchronize_session=False)
        db.query(ImportBatch).filter(ImportBatch.id.in_(batch_ids)).delete(synchronize_session=False)
    if old_flocks:
        db.query(FlockLocation).filter(FlockLocation.flock_id.in_([f.id for f in old_flocks])).delete(synchronize_session=False)
    db.commit()

    # 새 계군·기록 (이관 도구와 같은 규칙)
    sayang.to_db(days, rep, farm_name)

    db.expire_all()
    houses = {h.id: h for h in db.query(House).filter_by(farm_id=farm.id)}
    today = dt.date.today()
    new_current: dict[int, int] = {}
    for loc in db.query(FlockLocation).join(House, House.id == FlockLocation.house_id).filter(House.farm_id == farm.id).order_by(FlockLocation.from_date):
        if loc.flock_id in {f.id for f in old_flocks}:
            continue
        if loc.to_date is None or loc.to_date >= today - dt.timedelta(days=7):
            new_current[loc.house_id] = loc.flock_id

    moved = 0
    for f in old_flocks:
        target = new_current.get(old_house.get(f.id, -1))
        for M in REFS:
            q = db.query(M).filter(M.flock_id == f.id)
            n = q.count()
            if n and target:
                q.update({M.flock_id: target}, synchronize_session=False)
                moved += n
            elif n and M.__table__.c.flock_id.nullable:
                q.update({M.flock_id: None}, synchronize_session=False)
            elif n:
                q.delete(synchronize_session=False)
    db.flush()
    for f in old_flocks:
        db.delete(f)
    # 엑셀에 없는 계사(예전 데모용)는 기록이 없으면 비활성
    for h in houses.values():
        h.active = db.query(DailyRecord.id).filter_by(house_id=h.id).first() is not None
    db.commit()
    n = db.query(DailyRecord).filter_by(farm_id=farm.id).count()
    return f"{farm_name}: 일일 기록 {n}건, 계군 {len(rep.flocks)}구간, 옮긴 참조 {moved}건"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("xlsx", nargs="?")
    ap.add_argument("--farm", default="데모농장")
    ap.add_argument("--masters", action="store_true", help="기준 정보(거래처·사료·계사 사양)만 채운다")
    a = ap.parse_args()
    if a.masters or not a.xlsx:
        print("기준 정보 (데모):", seed_masters(a.farm))
        return
    print(rebuild(a.xlsx, a.farm))
    closed = close_stopped(a.farm)
    if closed:
        print("출하 처리:", ", ".join(closed))
    print("계란 출고 (데모):", seed_shipments(a.farm), "건")
    print("기준 정보 (데모):", seed_masters(a.farm))



def close_stopped(farm_name: str = "데모농장") -> list[str]:
    """기록이 멈춘(사료·계란 0이 이어진) 산란 계군을 마지막 생산일 다음 날 노계 출하로 종료한다 (데모용)."""
    from .models import BirdShipment
    from .services.flocks import current_location, relink_records

    db = SessionLocal()
    farm = db.query(Farm).filter_by(name=farm_name).one()
    done = []
    for f in db.query(Flock).filter(Flock.farm_id == farm.id, Flock.status != "closed"):
        cur = current_location(db, f.id)
        if not cur:
            continue
        h = db.get(House, cur.house_id)
        if h.kind != "laying":
            continue
        recs = db.query(DailyRecord).filter_by(house_id=h.id).order_by(DailyRecord.date.desc()).limit(10).all()
        prod = [r for r in recs if (r.feed_kg or 0) > 0 or (r.egg_xl or 0) + (r.egg_l or 0) + (r.egg_jumbo or 0) > 0]
        if len(recs) < 3 or not prod or prod[0].date == recs[0].date:
            continue
        last = prod[0]
        day = last.date + dt.timedelta(days=1)
        db.add(BirdShipment(farm_id=farm.id, flock_id=f.id, house_id=h.id, date=day, count=last.bird_count or 0,
                            buyer="노계 유통 (데모)", price=1200, avg_weight=1.9, full=True))
        cur.to_date = day
        f.status, f.closed_on, f.close_reason, f.close_note = "closed", day, "shipped", f"출하 {last.bird_count or 0:,}수"
        db.flush()
        relink_records(db, {h.id}, day)
        done.append(f"{h.name} {day}")
    db.commit()
    return done



def seed_shipments(farm_name: str = "데모농장", days: int = 21) -> int:
    """데모용 계란 출고: 마지막 3주 생산량의 약 97%를 거래처 셋에 나눠 낸다 (이미 있으면 그대로)."""
    from collections import defaultdict

    from .models import EggShipment
    from .services.farmops import DEFAULT_EGG_PRICES, GRADES

    db = SessionLocal()
    farm = db.query(Farm).filter_by(name=farm_name).one()
    db.query(EggShipment).filter_by(farm_id=farm.id).delete()
    last = db.query(DailyRecord.date).filter(DailyRecord.farm_id == farm.id, DailyRecord.egg_xl.isnot(None)).order_by(DailyRecord.date.desc()).first()
    if not last:
        return 0
    start = last[0] - dt.timedelta(days=days - 1)
    prod: dict[dt.date, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for r in db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= start):
        for g in GRADES:
            prod[r.date][g] += (getattr(r, f"egg_{g}", None) or 0) / 30
    buyers = [("한빛유통", 0.5), ("대성마트", 0.3), ("그린에그", 0.2)]
    n = 0
    for i, day in enumerate(sorted(prod)):
        for g, trays in prod[day].items():
            if g in ("broken",) or trays < 10:
                continue
            ship = trays * (0.95 + (i % 3) * 0.02)
            for b, share in buyers if g in ("xl", "l", "jumbo") else buyers[:1]:
                t = round(ship * (share if g in ("xl", "l", "jumbo") else 1))
                if t <= 0:
                    continue
                price = DEFAULT_EGG_PRICES.get(g, 3000) + (100 if b == "그린에그" else 0)
                db.add(EggShipment(farm_id=farm.id, date=day, buyer=b, grade=g, trays=t, price=price))
                n += 1
    db.commit()
    return n



def seed_masters(farm_name: str = "데모농장") -> str:
    """데모용 기준 정보: 농장 정보, 계사 사양, 거래처, 사료. 이미 거래처가 있으면 건드리지 않는다."""
    from .models import FeedProduct, Partner

    db = SessionLocal()
    farm = db.query(Farm).filter_by(name=farm_name).one_or_none()
    if farm is None or db.query(Partner.id).filter_by(farm_id=farm.id).first():
        return "건너뜀"
    farm.farm_no = farm.farm_no or "DEMO-0431"
    farm.egg_code = farm.egg_code or "H7K2M"
    farm.housing_env = farm.housing_env or 4
    farm.licensed_birds = farm.licensed_birds or 700000
    farm.address = farm.address or "충북 음성군 (데모)"
    for h in farm.houses:
        if h.capacity:
            continue
        if h.kind == "rearing":
            h.capacity, h.area_m2, h.housing, h.tiers, h.silo_count, h.silo_t = 110000, 4400, "cage", 4, 2, 20
        else:
            h.capacity, h.area_m2, h.housing, h.tiers, h.silo_count, h.silo_t = 105000, 5250, "cage", 8, 2, 30
    egg = {"jumbo": 6000, "xl": 5500, "l": 5000, "m": 4500, "s": 3800}
    db.add_all([
        Partner(farm_id=farm.id, kind="egg", name="한빛유통", contact="김영수", phone="010-1234-5678", prices=egg),
        Partner(farm_id=farm.id, kind="egg", name="대성마트", contact="박지은", prices=egg),
        Partner(farm_id=farm.id, kind="egg", name="그린에그", contact="이수진", prices={k: v + 100 for k, v in egg.items()}),
        Partner(farm_id=farm.id, kind="bird", name="노계 유통 (데모)", prices={"bird": 1200}),
    ])
    db.flush()
    brands = [b for (b,) in db.query(DailyRecord.feed_brand).filter(DailyRecord.farm_id == farm.id, DailyRecord.feed_brand.isnot(None)).distinct()]
    stage_of = [("육추", "chick"), ("육성", "grower"), ("전기", "prelay"), ("피크", "peak"), ("중기", "mid"), ("후기", "late")]
    for b in brands[:4]:
        p = Partner(farm_id=farm.id, kind="feed", name=b)
        db.add(p)
        db.flush()
        types = [t for (t,) in db.query(DailyRecord.feed_type).filter(DailyRecord.farm_id == farm.id, DailyRecord.feed_brand == b,
                                                                     DailyRecord.feed_type.isnot(None),
                                                                     DailyRecord.date >= dt.date.today() - dt.timedelta(days=400)).distinct()]
        for t in types[:6]:
            stage = next((v for k, v in stage_of if k in t), None)
            db.add(FeedProduct(farm_id=farm.id, partner_id=p.id, name=t, stage=stage, price_per_kg=600))
    db.commit()
    return f"사료 회사 {len(brands[:4])}곳"


if __name__ == "__main__":
    main()
