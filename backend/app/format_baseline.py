"""양식 점검 기준이 아직 없는 농장에 기준을 만든다: 마지막으로 반영한 엑셀 원본을 지금 파서로 다시 읽어 남긴다.

  python -m app.format_baseline

여러 번 돌려도 된다 (기준이 있는 농장·양식은 건너뜀). 일일 기록은 바꾸지 않는다.
"""
from __future__ import annotations

from .db import SessionLocal
from .models import Farm, FormatCheck, ImportBatch
from .services import format_check as fc


def main() -> int:
    with SessionLocal() as db:
        for f in db.query(Farm).filter(Farm.importer.isnot(None)).order_by(Farm.id):
            if fc.baseline(db, f.id, f.importer):
                continue
            b = (db.query(ImportBatch).filter(ImportBatch.farm_id == f.id, ImportBatch.importer == f.importer,
                                              ImportBatch.status == "applied").order_by(ImportBatch.id.desc()).first())
            if not b:
                print(f"  {f.name}: 반영한 엑셀이 없어 건너뜀 (첫 업로드가 기준이 됩니다)")
                continue
            seed = FormatCheck(farm_id=f.id, importer=f.importer, filename=b.filename, file_key=b.file_key, level="new",
                               created_at=fc._now())
            try:
                c = fc.recheck(db, seed, None)
            except Exception as e:  # noqa: BLE001
                print(f"  {f.name}: 원본을 읽지 못함 ({e})")
                db.rollback()
                continue
            c.batch_id = b.id
            if not c.accepted and c.level != "error":
                c.accepted = True  # 기준이 없을 때 마지막 반영본은 기준으로 삼는다
                c.level, c.resolved_at, c.resolution = "new", c.created_at, "auto"
            db.commit()
            print(f"  {f.name}: 양식 기준 만듦 ({b.filename}, 시트 {(c.fingerprint or {}).get('n_sheets')}개, 이름표 {len((c.fingerprint or {}).get('labels') or {})}개)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
