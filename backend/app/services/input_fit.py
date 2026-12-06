"""농장 입력 화면을 그 농장 일보에 맞춘다.

농장마다 종이·엑셀 일보에 적는 칸이 다르다 (규격 이름, 외기온도, 사료 입고, 수탉 등).
올린 일보에서 실제로 채워 온 칸을 보고, 휴대폰 입력 화면이 같은 칸을 같은 순서로 묻게 한다.
처음 일보를 올렸을 때 한 번 자동으로 맞추고(fitted_at), 그 뒤에는 관리자가 화면에서 '일보에 맞추기'를 눌러야 바뀐다.
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy.orm import Session

from ..models import DailyRecord, Farm, FarmInputConfig, House
from ..settings import EGG_GRADES

SHARE = 0.2  # 기록의 20% 이상에 값이 있으면 그 농장이 적는 칸으로 본다
RECENT_DAYS = 365


def suggest(db: Session, farm_id: int) -> dict | None:
    """최근 1년 일보 기준 입력 설정 제안. 기록이 적으면 None."""
    last = db.query(DailyRecord.date).filter(DailyRecord.farm_id == farm_id).order_by(DailyRecord.date.desc()).first()
    if not last:
        return None
    since = last[0] - dt.timedelta(days=RECENT_DAYS)
    laying = {i for (i,) in db.query(House.id).filter(House.farm_id == farm_id, House.kind == "laying")}
    rows = db.query(DailyRecord).filter(DailyRecord.farm_id == farm_id, DailyRecord.date >= since).all()
    lay_rows = [r for r in rows if r.house_id in laying] or rows
    if len(rows) < 14:
        return None

    def share(col: str, rs, positive: bool = False) -> float:
        vals = [getattr(r, col) for r in rs]
        hit = sum(1 for v in vals if v is not None and (not positive or v > 0))
        return hit / len(rs)

    used = lambda col, rs=rows, positive=False: share(col, rs, positive) >= SHARE  # noqa: E731
    # 규격: 일보에 칸이 있으면(0이라도 적혀 있으면) 묻는다. 순서는 지금 설정 순서를 지키고 새 칸은 뒤에
    have = [g for g in EGG_GRADES if g != "floor" and used(f"egg_{g}", lay_rows)]
    cur = db.get(FarmInputConfig, farm_id)
    cur_order = list(cur.grades or []) if cur else []
    grades = [g for g in cur_order if g in have] + [g for g in have if g not in cur_order]
    return {
        "grades": grades,
        "show_feed": used("feed_kg"),
        "show_water": used("water_l"),
        "show_temp": used("temp_min") or used("temp_max"),
        "show_humidity": used("humidity"),
        "show_light": used("light_hours"),
        "show_egg_weight": used("egg_weight", lay_rows),
        "show_out_temp": used("out_temp_min") or used("out_temp_max"),
        "show_feed_in": share("feed_in_kg", rows) > 0.02,  # 입고는 며칠에 한 번이라 드물게 적힌다
        "show_male": used("male_count") or used("male_mortality"),
        "show_floor": used("egg_floor", lay_rows, True),
    }


def fit(db: Session, farm: Farm, *, force: bool = False) -> bool:
    """제안대로 입력 설정을 바꾼다. 이미 맞췄거나 관리자가 고친 농장은 force일 때만."""
    db.flush()
    cfg: FarmInputConfig | None = db.get(FarmInputConfig, farm.id)  # farm.config는 방금 만든 설정을 못 볼 수 있다
    if cfg and cfg.fitted_at and not force:
        return False
    s = suggest(db, farm.id)
    if not s:
        return False
    if not cfg:
        cfg = FarmInputConfig(farm_id=farm.id, egg_unit="egg", eggs_per_tray=30)
        db.add(cfg)
    if s["grades"]:
        cfg.grades = s["grades"]
    for k, v in s.items():
        if k != "grades":
            setattr(cfg, k, v)
    cfg.show_cull = True  # 도태는 일보에 칸이 없어도 생기는 일이라 늘 (빈칸 허용)
    cfg.fitted_at = dt.datetime.utcnow()
    return True


def fit_all(db: Session) -> list[str]:
    """아직 맞추지 않은 농장을 모두 맞춘다 (서버 시작·일보 올린 뒤)."""
    out = []
    # 일보를 올린 농장만 (휴대폰으로만 적는 농장은 지금 화면 그대로 둔다)
    uploaded = {i for (i,) in db.query(DailyRecord.farm_id).filter(DailyRecord.source == "upload").distinct()}
    for f in db.query(Farm).filter(Farm.active.is_(True), Farm.id.in_(uploaded or [0])):
        if fit(db, f):
            out.append(f.name)
    if out:
        db.commit()
    return out
