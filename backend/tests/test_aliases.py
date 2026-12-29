"""시연용 계정의 표시 이름 가리기: 응답은 바꾸고, 요청은 거꾸로 바꿔 실제 데이터를 지킨다."""
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, FarmGroup, UserFarm  # noqa: E402
from app.services import aliases  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

AL = {"replace": {"가나그룹": "XX그룹", "논산농장": "S농장", "충남 논산": "", "논산": "S", "nonsan": "S"},
      "mask": ["address", "owner_name"]}


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    aliases._cache.clear()
    db = SessionLocal()
    g = FarmGroup(name="가나그룹")
    db.add(g)
    db.flush()
    f = Farm(name="논산농장", region="충남 논산", group_id=g.id, address="충남 논산시 어딘가 1", owner_name="홍길동")
    db.add(f)
    demo = make_user("시연", "01011111111", "farm_owner")
    demo.display_aliases = AL
    real = make_user("주인", "01022223333", "farm_owner")
    db.add_all([demo, real])
    db.flush()
    db.add_all([UserFarm(user_id=demo.id, farm_id=f.id), UserFarm(user_id=real.id, farm_id=f.id)])
    db.commit()
    db.close()
    with TestClient(app) as c:
        c.farm_id = f.id
        yield c


def _login(c, phone):
    r = c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()
    return r, {"Authorization": "Bearer " + r["token"]}


def test_demo_account_sees_aliases_and_cannot_change_real_data(client):
    r, h = _login(client, "01011111111")
    f = r["farms"][0]
    assert f["name"] == "S농장" and f["region"] == "" and f["group"]["name"] == "XX그룹"
    me = client.get("/api/me", headers=h).json()
    assert "논산" not in str(me) and "가나그룹" not in str(me)
    info = client.get(f"/api/farms/{client.farm_id}/setup", headers=h).json()
    assert "논산" not in str(info)
    # 화면에 보인 '비공개'를 그대로 저장해도 실제 주소·대표자는 지켜진다
    farm_info = info.get("farm") or info
    body = {"address": farm_info.get("address", aliases.MASKED), "owner_name": aliases.MASKED, "licensed_birds": 50000}
    assert client.put(f"/api/farms/{client.farm_id}/info", json=body, headers=h).status_code == 200
    db = SessionLocal()
    farm = db.get(Farm, client.farm_id)
    assert farm.address == "충남 논산시 어딘가 1" and farm.owner_name == "홍길동" and farm.licensed_birds == 50000
    assert farm.name == "논산농장"
    db.close()

    # 다른 계정에는 실제 이름
    r2, _ = _login(client, "01022223333")
    assert r2["farms"][0]["name"] == "논산농장" and r2["farms"][0]["region"] == "충남 논산"


def test_incoming_restores_full_names_only():
    al = aliases._normalize(AL)
    assert aliases.incoming({"memo": "S농장 S사료 H"}, al) == {"memo": "논산농장 S사료 H"}
    assert aliases.outgoing({"filename": "nonsan12.xlsx", "lat": 36.1, "address": "x"},
                            aliases._normalize({**AL, "mask": ["lat", "address"]})) == {"filename": "S12.xlsx", "lat": None, "address": "비공개"}


def test_flock_code_hides_farm_short_name(client):
    import datetime as dt

    from app.models import Flock, FlockLocation, House

    db = SessionLocal()
    h = House(farm_id=client.farm_id, name="1동")
    db.add(h)
    db.flush()
    fl = Flock(farm_id=client.farm_id, placed_on=dt.date(2026, 6, 8), placed_count=100)
    db.add(fl)
    db.flush()
    db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on))
    db.commit()
    assert fl.code == "논산-260608-1L"
    db.close()
    _, demo = _login(client, "01011111111")
    _, real = _login(client, "01022223333")
    url = f"/api/farms/{client.farm_id}/flock-board"
    assert client.get(url, headers=demo).json()["active"][0]["code"] == "S-260608-1L"
    assert client.get(url, headers=real).json()["active"][0]["code"] == "논산-260608-1L"
