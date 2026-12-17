"""지난 노트 일괄 이관: 기존 농장·새 농장으로 옮기고, 못 옮긴 노트에는 사유를 남기며, 다시 돌려도 겹치지 않는다.
이관으로 만든 농장은 기존 농장으로 합칠 수 있다."""
import json
import os

import pytest

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

from sqlalchemy import text  # noqa: E402

from app import consult_import  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.models import Consultancy, ConsultationVisit, Farm, User  # noqa: E402
from app.routers.consultations import Merge, merge_farm, office  # noqa: E402
from app.security import consultancy_scope  # noqa: E402


@pytest.fixture(autouse=True)
def drop_note_tables():
    yield
    with engine.begin() as conn:  # 같은 시험 DB를 쓰는 다른 시험에 표가 남지 않게
        conn.execute(text("DROP TABLE IF EXISTS ev26_document"))
        conn.execute(text("DROP TABLE IF EXISTS ev26_note"))


def setup():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    c = Consultancy(name="컨설팅A")
    db.add(c); db.flush()
    admin = User(name="관리자", role="admin", pin_hash="x", consultancy_id=c.id)
    old = Farm(name="기존농장", consultancy_id=c.id, contract_type="program")
    db.add_all([admin, old]); db.flush()
    db.execute(text("DROP TABLE IF EXISTS ev26_note"))
    db.execute(text("CREATE TABLE ev26_note (note_id TEXT PRIMARY KEY, consultancy_id INT, farm_id INT, title TEXT, date_hint TEXT, category TEXT, body TEXT)"))
    db.execute(text("DROP TABLE IF EXISTS ev26_document"))
    db.execute(text("CREATE TABLE ev26_document (document_id TEXT PRIMARY KEY, note_id TEXT, kind TEXT, sha256 TEXT, transcription TEXT)"))
    for nid, fid, day in [("abc-20261215-0001", old.id, "2026-11-01"), ("abc-20261215-0002", None, "2025-05-02"), ("abc-20261215-0003", None, None)]:
        db.execute(text("INSERT INTO ev26_note VALUES (:n, :c, :f, 't', :d, '농장메모', '본문')"), {"n": nid, "c": c.id, "f": fid, "d": day})
    db.commit()
    return db, c, admin, old


def test_import_and_merge(tmp_path):
    db, c, admin, old = setup()
    plan = {"advisor": "수의사", "shared": True, "visits": [
        {"note_id": "abc-20261215-0001", "farm_id": old.id, "visited": "2026-11-01", "issue": "disease", "observation": "관찰", "action": "조치"},
        {"note_id": "abc-20261215-0002", "farm_id": None, "new_farm": "새이름농장", "visited": "2025-05-02", "issue": "environment", "observation": "환기", "action": "점검"},
    ], "left": [{"note_id": "abc-20261215-0003", "farm_id": None, "date": None, "reasons": ["방문 날짜 없음"]}]}
    p = tmp_path / "plan.json"
    p.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    assert consult_import.run(str(p), apply=False) == 0
    assert db.query(ConsultationVisit).count() == 0
    assert consult_import.run(str(p), apply=True) == 0
    assert consult_import.run(str(p), apply=True) == 0          # 다시 돌려도 겹치지 않음
    db.expire_all()
    vs = db.query(ConsultationVisit).all()
    assert len(vs) == 2 and all(v.shared and v.advisor == "수의사" for v in vs)
    new = db.query(Farm).filter_by(name="새이름농장").one()
    assert new.contract_type == "test_only" and new.note.startswith("컨설팅")
    with consultancy_scope(None):
        o = office(db, admin)
    reasons = {n["note_id"]: n["reason"] for n in o["notes"]}
    assert reasons["abc-20261215-0003"] == "방문 날짜 없음" and reasons["abc-20261215-0001"] is None
    assert [f for f in o["farms"] if f["id"] == new.id][0]["auto"]
    # 새로 만든 농장을 기존 농장으로 합치기 (기존 농장끼리는 안 됨)
    with consultancy_scope(None):
        r = merge_farm(new.id, Merge(into=old.id), db, admin)
    assert r["visits"] == 1
    db.expire_all()
    assert not db.get(Farm, new.id).active
    assert db.query(ConsultationVisit).filter_by(farm_id=old.id).count() == 2
    assert db.execute(text("SELECT farm_id FROM ev26_note WHERE note_id='abc-20261215-0002'")).scalar() == old.id
