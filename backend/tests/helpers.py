from app.models import User
from app.security import hash_pin


def em(phone: str) -> str:
    """시험 계정의 로그인 이메일 (번호에서 만든다)."""
    return "".join(ch for ch in phone if ch.isdigit()) + "@test.kr"


def make_user(name: str, phone: str, role: str, pin: str = "1234", must_change: bool = False,
              email: str | None = "auto") -> User:
    """email=None 이면 이메일 없는 예전(휴대폰 번호) 계정."""
    u = User(name=name, role=role, pin_hash=hash_pin(pin), must_change_pin=must_change)
    u.set_phone(phone)
    if email:
        u.set_email(em(phone) if email == "auto" else email)
    return u


def add_reference(db, farms=(), breed: str | None = None, lay: float = 92.0, feed_g: float = 112.0, egg_weight: float = 62.0,
                  mort_cum: tuple = ((18, 0.0), (100, 8.0)), weeks: tuple = (18, 100)):
    """시험용 공식 기준 (출처 '시험용 기준표'). 화면 비교는 DB에 등록된 기준이 있을 때만 나온다."""
    from app.models import ReferencePoint, ReferenceSet

    s = ReferenceSet(kind="official", name="시험용 기준표", breed=breed, source_title="시험용 기준표", source_date="2026-01",
                     consultancy_id=None, active=True)
    db.add(s)
    db.flush()
    for w in weeks:
        db.add(ReferencePoint(set_id=s.id, metric="lay", week=w, value=lay, low=lay - 3, high=lay + 3))
        db.add(ReferencePoint(set_id=s.id, metric="feed_g", week=w, value=feed_g, low=feed_g - 10, high=feed_g + 10))
        db.add(ReferencePoint(set_id=s.id, metric="egg_weight", week=w, value=egg_weight))
    for w, v in mort_cum:
        db.add(ReferencePoint(set_id=s.id, metric="mort_cum", week=w, value=v))
    db.flush()
    from app.models import FarmEconomics

    for f in farms:  # 이 농장들의 기본 비교 기준으로
        e = db.get(FarmEconomics, f.id) or FarmEconomics(farm_id=f.id, egg_prices={}, feed_alert_days=1)
        e.reference_set_id = s.id
        db.add(e)
    db.flush()
    return s


def set_prices(db, farm, egg: int = 5000, feed_price: float = 600, other_cost: float = 45):
    """농장이 단가를 넣은 상태로 (시험용 값). 단가가 없으면 수익을 계산하지 않는다."""
    from app.models import FarmEconomics
    from app.services.farmops import GRADES

    e = db.get(FarmEconomics, farm.id) or FarmEconomics(farm_id=farm.id, feed_alert_days=1)
    e.egg_prices = {g: egg for g in GRADES}
    e.feed_price, e.other_cost = feed_price, other_cost
    db.add(e)
    db.flush()
    return e
