"""품종사 가이드 PDF(또는 엑셀 양식)를 읽어 모든 컨설팅사가 같이 쓰는 품종사 기준표로 등록한다.

  cd backend && .venv/bin/python -m app.reference_import <파일> [--retrieved 2026-12-07] [--url https://...] [--dry-run]

검산이 맞지 않으면 등록하지 않는다. 같은 파일(지문이 같은 것)이 이미 있으면 다시 등록하지 않는다.
"""
from __future__ import annotations

import argparse
import datetime as dt
import sys
from pathlib import Path

from .db import SessionLocal
from .models import ReferencePoint, ReferenceSet
from .services.reference_pdf import parse_pdf
from .services.vaccines import local_today


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--retrieved", help="문서를 받은 날 (YYYY-MM-DD, 없으면 오늘)")
    ap.add_argument("--url", help="문서를 받은 주소")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    p = Path(a.file)
    data = p.read_bytes()
    if data[:5] != b"%PDF-":
        print("PDF 파일만 받습니다 (엑셀 양식은 화면에서 올리세요)")
        return 2
    r = parse_pdf(data, p.name)
    if r["errors"]:
        print("등록하지 않았습니다:", " / ".join(r["errors"]))
        return 1
    sug, chk = r["suggest"], r["checks"]
    print(f"{sug['name']} · {sug['source_date']} 발행 · {chk['weeks'][0]}~{chk['weeks'][-1]}주령 {chk['rows']}줄 · "
          f"검산 {chk['hen_day_sum_ok']}/{chk['hen_day_sum_total']} · 지표 {', '.join(r['metrics'])}")
    if a.dry_run:
        return 0
    db = SessionLocal()
    try:
        if db.query(ReferenceSet).filter(ReferenceSet.source_sha256 == r["source_sha256"]).first():
            print("같은 파일로 등록한 기준표가 이미 있습니다")
            return 0
        s = ReferenceSet(kind="official", consultancy_id=None, name=sug["name"], breed=sug["breed"] or None,
                         breed_aliases=sug["breed_aliases"] or None, source_title=sug["source_title"],
                         source_date=sug["source_date"] or None, source_url=a.url, source_note=sug["source_note"],
                         retrieved_on=dt.date.fromisoformat(a.retrieved) if a.retrieved else local_today(),
                         source_file=r["source_file"], source_sha256=r["source_sha256"], active=True)
        db.add(s)
        db.flush()
        for pt in r["points"]:
            db.add(ReferencePoint(set_id=s.id, **pt))
        db.commit()
        print(f"등록했습니다: #{s.id} (받은 날 {s.retrieved_on})")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
