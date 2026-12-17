from .models import DailyRecord, Farm, FarmInputConfig
from .services.daily import EDITABLE_FIELDS
from .services.metrics import compute
from .settings import DEFAULT_EGGS_PER_TRAY, DEFAULT_GRADES, EGG_GRADES


def record_dict(r: DailyRecord | None) -> dict | None:
    if r is None:
        return None
    d = {f: getattr(r, f) for f in EDITABLE_FIELDS}
    d.update(
        {
            "id": r.id,
            "date": r.date.isoformat(),
            "house_id": r.house_id,
            "flock_id": r.flock_id,
            "bird_count": r.bird_count,
            "bird_count_manual": r.bird_count_manual,
            "source": r.source,
            "entered_by": _user_name(r),
            "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            "metrics": compute(r),
        }
    )
    return d


def config_dict(farm: Farm) -> dict:
    c: FarmInputConfig | None = farm.config
    grades = (c.grades if c else None) or DEFAULT_GRADES
    return {
        "egg_unit": c.egg_unit if c else "tray",
        "eggs_per_tray": c.eggs_per_tray if c else DEFAULT_EGGS_PER_TRAY,
        "grades": [{"code": g, "label": EGG_GRADES[g]} for g in grades if g in EGG_GRADES],
        "show_feed": c.show_feed if c else True,
        "show_water": c.show_water if c else True,
        "show_temp": c.show_temp if c else True,
        "show_humidity": c.show_humidity if c else True,
        "show_light": c.show_light if c else True,
        "show_egg_weight": c.show_egg_weight if c else False,
        "show_cull": c.show_cull if c else False,
        **{k: bool(getattr(c, k, False)) if c else False for k in ("show_out_temp", "show_feed_in", "show_male", "show_floor")},
    }


_names: dict[tuple[bool, int], str] = {}  # (데모 DB인지, 사용자 번호) — 데모와 실제 DB의 번호가 겹칠 수 있다


def _user_name(r: DailyRecord) -> str | None:
    """마지막으로 입력·수정한 사람 이름 (엑셀 올리기는 올린 사람)."""
    if not r.entered_by:
        return None
    from .demo_mode import is_demo

    k = (is_demo(), r.entered_by)
    if k not in _names:
        from sqlalchemy.orm import object_session

        from .models import User

        sess = object_session(r)
        u = sess.get(User, r.entered_by) if sess else None
        if not u:
            return None
        _names[k] = u.name
    return _names[k]
