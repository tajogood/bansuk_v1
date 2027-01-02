"""생산 지표 계산. 산식은 설계서 5-1절. 저장 직후 확인은 services/advice.entry_warnings (기준은 DB 규칙)."""
from __future__ import annotations

from ..models import DailyRecord
from ..settings import EGG_GRADES


def total_eggs(r: DailyRecord) -> int | None:
    vals = [r.egg(g) for g in EGG_GRADES]
    if all(v is None for v in vals):
        return None
    return sum(v or 0 for v in vals)


def compute(r: DailyRecord) -> dict:
    """한 기록의 계산 지표. 값이 없으면 None."""
    eggs = total_eggs(r)
    n = r.bird_count or None
    out: dict = {
        "total_eggs": eggs,
        "lay_rate": round(eggs / n * 100, 1) if eggs is not None and n else None,
        "feed_per_bird_g": round(r.feed_kg * 1000 / n, 1) if r.feed_kg and n else None,
        "water_feed_ratio": round(r.water_l / r.feed_kg, 2) if r.water_l and r.feed_kg else None,
        "feed_per_egg_g": round(r.feed_kg * 1000 / eggs, 1) if r.feed_kg and eggs else None,
        "mortality_per_10k": round((r.mortality or 0) / n * 10000, 1)
        if n and r.mortality is not None
        else None,
        "water_per_bird_ml": round(r.water_l * 1000 / n, 1) if r.water_l and n else None,
    }
    # 산란 중량: 계란 수 × 평균 난중. 사료요구율 = 사료 kg ÷ 계란 kg
    if eggs and r.egg_weight:
        mass = eggs * r.egg_weight / 1000
        out["egg_mass_kg"] = round(mass, 1)
        out["egg_mass_per_bird_g"] = round(mass * 1000 / n, 1) if n else None
        out["fcr"] = round(r.feed_kg / mass, 2) if r.feed_kg and mass else None
    if eggs:
        out["grade_share"] = {
            g: round((r.egg(g) or 0) / eggs * 100, 1) for g in EGG_GRADES if r.egg(g)
        }
    return out
