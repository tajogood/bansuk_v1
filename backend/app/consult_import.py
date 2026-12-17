"""지난 컨설팅 노트(ev26_note)를 방문 기록으로 한꺼번에 옮긴다.

    python -m app.consult_import 계획.json [--apply]

계획 파일(고객 자료라 저장소에 넣지 않는다):
    {"advisor": "담당 수의사", "shared": true,
     "visits": [{"note_id", "farm_id" | null, "new_farm": "이름"?, "visited": "YYYY-MM-DD",
                 "issue", "observation", "action"}],
     "left":   [{"note_id", "farm_id" | null, "date": "YYYY-MM-DD" | null, "reasons": ["방문 날짜 없음", ...]}]}

- 농장이 없으면 그 컨설팅사의 같은 이름 농장을 쓰고, 그래도 없으면 의뢰처 농장으로 새로 만든다
  (Farm.note 가 '컨설팅'으로 시작 — 나중에 컨설팅 관리에서 기존 농장으로 합칠 수 있다).
- 이미 옮긴 노트(같은 원본 표시가 있는 기록)는 건너뛴다. 여러 번 실행해도 안전하다.
- 옮기지 못한 노트에는 사유(ev26_note.move_note)를 남겨 화면에서 사람이 마저 옮기게 한다.
- --apply 가 없으면 바꾸지 않고 무엇을 할지만 보여 준다.
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from datetime import date

from sqlalchemy import func, inspect, select, text

from .audit import audit
from .db import SessionLocal
from .models import Consultancy, ConsultationVisit as Visit, Farm, User
from .routers.consultations import AUTO_FARM, ISSUES


def run(path: str, apply: bool) -> int:
    plan = json.load(open(path, encoding="utf-8"))
    db = SessionLocal()
    try:
        if not inspect(db.connection()).has_table("ev26_note"):
            print("ev26_note 표가 없습니다")
            return 1
        notes = {r["note_id"]: r for r in db.execute(text("SELECT note_id, consultancy_id, farm_id, date_hint FROM ev26_note")).mappings()}
        done = {k.split(":")[0] for k in db.scalars(select(Visit.source_key).where(Visit.source_key.is_not(None)))}
        if "move_note" not in {c["name"] for c in inspect(db.connection()).get_columns("ev26_note")}:
            db.execute(text("ALTER TABLE ev26_note ADD COLUMN move_note TEXT"))
        made, counts, created = {}, Counter(), Counter()

        mismatched = set()

        def farm_for(item, cid):
            if item.get("farm_id"):
                # 번호와 이름이 둘 다 맞아야 그 농장 (다른 서버에서 번호가 다를 수 있다)
                f = db.get(Farm, item["farm_id"])
                if f and f.consultancy_id == cid and f.name == item.get("farm_name", f.name):
                    return f
                f = db.scalar(select(Farm).where(Farm.consultancy_id == cid, Farm.name == item.get("farm_name")))
                if f is None:
                    mismatched.add(f"#{item['farm_id']} {item.get('farm_name')}")
                return f
            name = (item.get("new_farm") or "").strip()
            if not name:
                return None
            key = (cid, name.lower())
            if key in made:
                return made[key]
            f = db.scalar(select(Farm).where(Farm.consultancy_id == cid, func.lower(Farm.name) == name.lower()))
            if f is None:
                f = Farm(name=name[:100], consultancy_id=cid, contract_type="test_only",
                         note=AUTO_FARM + " 노트 이관으로 등록")
                db.add(f)
                db.flush()
                created[name] += 1
            made[key] = f
            return f

        authors = {}
        for item in plan["visits"]:
            n = notes.get(item["note_id"])
            if n is None:
                counts["노트 없음"] += 1
                continue
            if item["note_id"] in done:
                counts["이미 옮김"] += 1
                continue
            cid = n["consultancy_id"]
            if item["issue"] not in ISSUES:
                raise SystemExit(f"알 수 없는 원인 {item['issue']} ({item['note_id']})")
            f = farm_for(item, cid)
            if f is None:
                counts["농장 없음"] += 1
                continue
            if cid not in authors:
                authors[cid] = db.scalar(select(User.id).where(User.consultancy_id == cid, User.role == "admin").order_by(User.id))
                if authors[cid] is None:
                    raise SystemExit(f"컨설팅사 {cid}에 관리자 계정이 없습니다")
            provider = db.get(Consultancy, cid).name
            db.add(Visit(farm_id=f.id, house_id=None, consultancy_id=cid, author_id=authors[cid], provider=provider,
                         advisor=plan["advisor"], visited=date.fromisoformat(item["visited"]), issue=item["issue"],
                         observation=item["observation"][:5000], action=item["action"][:3000], private_note="",
                         source_key=item["note_id"], shared=bool(plan.get("shared")), external=False))
            db.execute(text("UPDATE ev26_note SET farm_id=:f, date_hint=COALESCE(date_hint, :d), move_note=NULL WHERE note_id=:n"),
                       {"f": f.id, "d": item["visited"], "n": item["note_id"]})
            done.add(item["note_id"])
            counts["옮김"] += 1
        for item in plan.get("left", []):
            n = notes.get(item["note_id"])
            if n is None or item["note_id"] in done:
                continue
            f = farm_for(item, n["consultancy_id"]) if item.get("new_farm") or item.get("farm_id") else None
            db.execute(text("UPDATE ev26_note SET move_note=:r, farm_id=COALESCE(farm_id, :f), date_hint=COALESCE(date_hint, :d) WHERE note_id=:n"),
                       {"r": " · ".join(item["reasons"]), "f": f.id if f else item.get("farm_id"), "d": item.get("date"), "n": item["note_id"]})
            counts["남김 (" + " · ".join(item["reasons"]) + ")"] += 1
        print("결과:", dict(counts))
        print(f"새로 만든 농장 {sum(created.values())}곳")
        if mismatched:
            print("번호·이름이 맞는 농장을 찾지 못함:", ", ".join(sorted(mismatched)))
            apply = False
        if apply:
            if authors:
                audit(db, next(iter(authors.values())), "consultation_import", detail={"counts": dict(counts), "farms": len(created)})
            db.commit()
            print("적용했습니다")
        else:
            db.rollback()
            print("미리보기만 했습니다 (--apply 로 적용)")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    raise SystemExit(run(sys.argv[1], "--apply" in sys.argv[2:]))
