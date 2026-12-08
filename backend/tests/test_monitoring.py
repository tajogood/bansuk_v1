"""상태 감시: 서버 오류·요청 형식 오류·작업 상태·브라우저 보고가 묶여 기록되고, 플랫폼 관리자만 본다."""
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi import APIRouter  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from pydantic import BaseModel  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Consultancy, JobStatus, MonitorEvent  # noqa: E402
from app.services import monitor  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402


class _Body(BaseModel):
    count: int


_r = APIRouter()


@_r.get("/api/_test/boom")
def _boom():
    raise RuntimeError("일부러 낸 오류 [parameters: ('비밀값', 3)]")


@_r.post("/api/_test/form")
def _form(body: _Body):
    return {"ok": body.count}



def _h(c, phone):
    r = c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture(scope="module")
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        cons = Consultancy(name="감시컨설팅")
        db.add(cons)
        db.flush()
        a = make_user("감시관리자", "01055500001", "admin")
        a.consultancy_id = cons.id
        db.add_all([make_user("플랫폼", "01055500000", "platform_admin"), a])
        db.commit()
    app.router.routes[0:0] = _r.routes  # 시험용 경로를 화면 파일(맨 끝 '/')보다 앞에, 이 파일에서만
    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            yield client
    finally:
        for r in _r.routes:
            app.router.routes.remove(r)


def test_server_errors_grouped(c):
    ha = _h(c, "01055500001")
    for _ in range(3):
        assert c.get("/api/_test/boom", headers=ha).status_code == 500
    assert c.post("/api/_test/form", headers=ha, json={"count": "많이"}).status_code == 422
    hp = _h(c, "01055500000")
    assert c.get("/api/platform/monitor", headers=ha).status_code == 403
    d = c.get("/api/platform/monitor", headers=hp).json()
    srv = [e for e in d["events"] if e["kind"] == "server"]
    assert len(srv) == 1 and srv[0]["count"] == 3 and srv[0]["where"] == "GET /api/_test/boom"
    assert "비밀값" not in str(srv[0]) and "parameters 생략" in srv[0]["title"]
    assert "test_monitoring.py" in srv[0]["detail"] and srv[0]["consultancies"] == [{"name": "감시컨설팅", "scope": "consultancy", "count": 3}]
    assert srv[0]["last_user"]["name"] == "감시관리자" and srv[0]["today"] == 3
    req = next(e for e in d["events"] if e["kind"] == "request")
    assert "body.count" in req["title"] and "많이" not in str(req)
    assert d["summary"]["server"]["today"] == 3 and d["health"] == "problem"

    # 해결로 표시하면 목록에서 빠지고, 다시 나면 돌아온다
    assert c.post(f"/api/platform/monitor/{srv[0]['id']}/resolve", headers=hp).status_code == 200
    assert not [e for e in c.get("/api/platform/monitor?kind=server", headers=hp).json()["events"]]
    c.get("/api/_test/boom", headers=ha)
    again = c.get("/api/platform/monitor?kind=server", headers=hp).json()["events"]
    assert again[0]["count"] == 4 and again[0]["resolved_at"] is None


def test_browser_reports(c):
    ha = _h(c, "01055500001")
    ev = [{"kind": "network", "api": "/api/flocks/12/daily?x=1", "method": "post", "reason": "offline", "screen": "/daily/"},
          {"kind": "network", "api": "/api/flocks/99/daily", "method": "POST", "reason": "offline"},
          {"kind": "client", "message": "TypeError: x is undefined", "screen": "/flocks/3", "stack": "TypeError\n at f (app.js:1:2)"}]
    assert c.post("/api/monitor/report", headers={**ha, "User-Agent": "Mozilla/5.0 (Linux; Android 14) SamsungBrowser/25 Chrome/120"},
                  json={"events": ev}).status_code == 204
    assert c.post("/api/monitor/report", json={"events": [{"kind": "client", "message": "로그인 전 오류"}]}).status_code == 204
    assert c.post("/api/monitor/report", json={"events": [{"kind": "evil", "message": "x"}]}).status_code == 422
    hp = _h(c, "01055500000")
    d = c.get("/api/platform/monitor", headers=hp).json()
    net = [e for e in d["events"] if e["kind"] == "network"]
    assert len(net) == 1 and net[0]["count"] == 2 and net[0]["where"] == "POST /api/flocks/{id}/daily"
    assert net[0]["context"]["device"] == "Android 삼성 인터넷" and net[0]["users"][0]["name"] == "감시관리자"
    cl = [e for e in d["events"] if e["kind"] == "client"]
    assert {e["title"] for e in cl} == {"TypeError: x is undefined", "로그인 전 오류"}
    assert next(e for e in cl if e["title"] == "로그인 전 오류")["consultancies"] == [{"name": None, "scope": "none", "count": 1}]


def test_jobs(c):
    with pytest.raises(ValueError):
        with monitor.track("reminders"):
            raise ValueError("알림 보내다 실패")
    hp = _h(c, "01055500000")
    d = c.get("/api/platform/monitor", headers=hp).json()
    jobs = {j["name"]: j for j in d["jobs"]}
    assert jobs["startup"]["state"] == "ok" and jobs["references"]["state"] == "ok"  # 시험 DB는 시작할 때 바로 계산
    assert jobs["reminders"]["state"] == "off"  # 시험에서는 알림 반복을 꺼 둔다
    with SessionLocal() as db:
        assert db.get(JobStatus, "reminders").failures == 1
    job_ev = [e for e in d["events"] if e["kind"] == "job"]
    assert len(job_ev) == 1 and "알림 보내다 실패" in job_ev[0]["title"]  # 로그와 작업 추적이 두 번 세지 않는다
    with monitor.track("reminders"):
        pass
    assert {j["name"]: j for j in c.get("/api/platform/monitor", headers=hp).json()["jobs"]}["reminders"]["failures"] == 1


def test_prune_and_clean():
    import datetime as dt

    with SessionLocal() as db:
        old = MonitorEvent(kind="client", fingerprint="old", title="옛 오류", count=1, first_at=dt.datetime(2020, 1, 1),
                           last_at=dt.datetime(2020, 1, 1))
        db.add(old)
        db.commit()
        assert monitor.prune(db) == 1
    assert monitor.norm_path("/api/flocks/12/daily?d=1") == "/api/flocks/{id}/daily"
    assert "x" not in monitor.clean("(psycopg.errors.X) bad\n[SQL: select]\n[parameters: {'p': 'x'}]")
