"""농장 엑셀 양식 점검: 지난 기준과 달라진 양식을 감지해 플랫폼 관리자 콘솔에 남긴다."""
import io
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import openpyxl  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Farm, FarmInputConfig, FormatCheck, House, UserFarm  # noqa: E402
from app.services import format_check as F  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402
from tests.test_import_sayang import _sheet  # noqa: E402


def wb_bytes(months=((2025, 10), (2025, 11)), rename_last=None) -> bytes:
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for i, (y, m) in enumerate(months):
        ws = _sheet(wb, f"{y % 100}.{m:02d}", y, m, 300 + i * 30, lambda a: f"{a // 7}-{a}")
        if rename_last and i == len(months) - 1:
            for row in ws.iter_rows():
                for c in row:
                    if isinstance(c.value, str) and c.value.strip().replace(" ", "") == rename_last[0]:
                        c.value = rename_last[1]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


@pytest.fixture()
def c():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    farm = Farm(name="점검농장", importer="sayang_monthly")
    db.add(farm)
    db.flush()
    db.add(FarmInputConfig(farm_id=farm.id))
    db.add_all([House(farm_id=farm.id, name="1동", sort_order=1), House(farm_id=farm.id, name="2동", sort_order=2)])
    owner = make_user("농장주", "01000000000", "farm_owner")
    db.add_all([owner, make_user("플랫폼", "01055500000", "platform_admin"), make_user("관리자", "01022222222", "admin")])
    db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=farm.id))
    db.commit()
    fid = farm.id
    db.close()
    with TestClient(app) as cl:
        cl.fid = fid
        yield cl


def H(c, phone):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em(phone), "pin": "1234"}).json()["token"]}


def up(c, h, data, name="사양관리.xlsx"):
    return c.post(f"/api/farms/{c.fid}/imports", headers=h, files={"file": (name, data, "application/octet-stream")},
                  data={"overwrite_manual": "false"})


def test_compare_rules():
    base = {"rows": 100, "metrics": {"feed_kg": 0.9, "mortality": 0.9, "egg_l": 0.8}, "houses": ["1동", "2동"],
            "labels": {"사료소비": 1.0, "폐사": 1.0, "#동": 1.0, "비고": 0.1}, "recent": ["사료소비", "폐사", "#동"], "sheets": {"#.#": 3}}
    assert F.compare(base, dict(base)) == ("ok", [])
    cur = dict(base, metrics={"mortality": 0.9, "egg_l": 0.3}, labels={"사료량": 1.0, "폐사": 1.0, "#동": 1.0},
               recent=["사료량", "폐사", "#동"])
    level, fs = F.compare(base, cur)
    codes = {f["code"]: f for f in fs}
    assert level == "warn"
    assert codes["metric_lost"]["items"] == ["사료 섭취"] and "대란" in codes["metric_drop"]["items"][0]
    assert codes["label_gone"]["items"] == ["사료소비"] and codes["label_new"]["items"] == ["사료량"]
    assert F.compare(None, base)[0] == "new"
    assert F.compare(base, dict(base, rows=0, metrics={}), error="KeyError: x")[0] == "error"
    # 계사 이름·엑셀 오류값은 이름표로 보지 않는다
    assert F._norm("#DIV/0!") is None and F._norm("2025.10") is None and F._HOUSE.match("#동(대한)")


def test_upload_detects_changed_format(c):
    h, hp = H(c, "01000000000"), H(c, "01055500000")
    assert up(c, h, wb_bytes()).status_code == 200  # 첫 업로드: 기준
    r = up(c, h, wb_bytes(months=((2025, 10), (2025, 11), (2025, 12))))
    assert r.status_code == 200 and "format" not in r.json()["summary"]  # 달만 늘어남: 문제 없음
    with SessionLocal() as db:
        assert [x.level for x in db.query(FormatCheck).order_by(FormatCheck.id)] == ["new", "ok"]
    # 마지막 달 시트에서 '사료소비' 이름표를 바꿈 → 사료를 못 읽고 이름표가 바뀐 것을 감지
    r = up(c, h, wb_bytes(months=((2025, 10), (2025, 11), (2025, 12)), rename_last=("사료소비", "사료량")))
    assert r.status_code == 200
    assert r.json()["summary"]["format"]["level"] == "warn"  # 업로드한 사람에게도 짧게 알림
    assert c.get("/api/platform/formats", headers=H(c, "01022222222")).status_code == 403
    d = c.get("/api/platform/formats", headers=hp).json()
    assert d["open"] == 1 and d["farms"][0]["open"] == 1
    chk = d["checks"][0]
    codes = {f["code"]: f["items"] for f in chk["findings"]}
    assert codes["label_gone"] == ["사료소비"] and "사료량" in codes["label_new"]
    assert chk["shape"]["rows"] and chk["can_recheck"] and chk["base"]
    assert c.get("/api/platform/monitor", headers=hp).json()["formats"] == {"open": 1, "errors": 0}
    # 다시 점검 (파서는 그대로라 여전히 warn) → 새 기준으로 받아들이기
    assert c.post(f"/api/platform/formats/{chk['id']}/recheck", headers=hp).json()["level"] == "warn"
    assert c.post(f"/api/platform/formats/{chk['id']}/resolve", headers=hp, json={"resolution": "accepted"}).status_code == 200
    d = c.get("/api/platform/formats", headers=hp).json()
    assert d["open"] == 1  # 다시 점검이 남긴 것 하나
    c.post(f"/api/platform/formats/{d['checks'][0]['id']}/resolve", headers=hp, json={"resolution": "ignored"})
    assert c.get("/api/platform/formats", headers=hp).json()["open"] == 0
    # 받아들인 양식이 기준이 되어 같은 파일은 이제 문제 없음
    up(c, h, wb_bytes(months=((2025, 10), (2025, 11), (2025, 12)), rename_last=("사료소비", "사료량")))
    with SessionLocal() as db:
        assert db.query(FormatCheck).order_by(FormatCheck.id.desc()).first().level == "ok"


def test_unreadable_file_is_recorded(c):
    h, hp = H(c, "01000000000"), H(c, "01055500000")
    assert up(c, h, b"not excel").status_code == 400
    d = c.get("/api/platform/formats", headers=hp).json()
    assert d["errors"] == 1 and d["checks"][0]["level"] == "error" and d["checks"][0]["error"]
    # 읽지 못한 파일은 기준으로 삼을 수 없다
    assert c.post(f"/api/platform/formats/{d['checks'][0]['id']}/resolve", headers=hp, json={"resolution": "accepted"}).status_code == 400
    assert c.get("/api/platform/monitor", headers=hp).json()["health"] == "problem"
