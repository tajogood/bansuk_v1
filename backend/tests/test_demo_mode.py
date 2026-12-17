"""'농장 데모 둘러보기': 데모 요청은 따로 된 데모 DB만 쓰고, 실제 자료와 섞이지 않으며, 저장은 막힌다."""
import os
import subprocess
import sys
from pathlib import Path

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import db as dbmod  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, UserFarm  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402

DEMO_FILE = Path("./test_farm_demo.db")


@pytest.fixture(scope="module")
def demo_db(tmp_path_factory):
    DEMO_FILE.unlink(missing_ok=True)
    env = {**os.environ, "DEMO_DATABASE_URL": f"sqlite:///./{DEMO_FILE.name}",
           "DEMO_STORAGE_DIR": str(tmp_path_factory.mktemp("demo-uploads"))}
    r = subprocess.run([sys.executable, "-m", "app.demo_rebuild"], env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    old = {k: os.environ.get(k) for k in ("DEMO_DATABASE_URL", "DEMO_STORAGE_DIR")}
    os.environ.update({k: env[k] for k in old})
    dbmod._demo_maker = None
    yield
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    dbmod._demo_maker = None
    DEMO_FILE.unlink(missing_ok=True)


@pytest.fixture()
def client(demo_db):
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="실제농장")
    db.add(farm)
    db.flush()
    owner = make_user("실제 농장주", "01000000300", "farm_owner")
    db.add(owner)
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    db.close()
    with TestClient(app) as c:
        yield c


def login(c, phone):
    return c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]


def test_demo_is_separate_and_read_only(client):
    assert client.get("/api/demo").json() == {"available": True}
    s = client.post("/api/demo/start").json()
    tok = s["token"]
    assert tok.startswith("demo_") and s["user"]["role"] == "farm_owner"
    demo_farms = {f["name"] for f in s["farms"]}
    assert demo_farms and "실제농장" not in demo_farms
    h = {"Authorization": f"Bearer {tok}"}
    me = client.get("/api/me", headers=h).json()
    assert me["user"]["name"] != "실제 농장주"
    fid = s["farms"][0]["id"]
    assert client.get(f"/api/farms/{fid}/briefing", headers=h).status_code == 200
    # 저장은 막힌다
    r = client.put(f"/api/farms/{fid}/daily", headers=h, json={})
    assert r.status_code == 403
    # 실제 계정에는 데모 농장이 보이지 않는다
    real = client.get("/api/me", headers={"Authorization": f"Bearer {login(client, '01000000300')}"}).json()
    assert {f["name"] for f in real["farms"]} == {"실제농장"}
    # 데모처럼 보이는 가짜 토큰은 통하지 않고, 실제 토큰으로 데모 DB에 갈 수 없다
    assert client.get("/api/me", headers={"Authorization": "Bearer demo_fake"}).status_code == 401
    assert client.get("/api/me", headers={"Authorization": f"Bearer {tok[5:]}"}).status_code == 401
