"""소견 엔진 명령.

  python -m app.opinion_engine build --consultancy 반석 <폴더·파일…>
      이 시스템의 성적서 소견 + 엑셀(모든 해) 소견을 모은다. 성적서는 만들지 않는다. 다시 돌려도 이미 있는 소견은 건너뛴다.
      1) 결과까지 읽을 수 있는 시트: 결과 특징과 함께 (혈청 결과지·PCR 성적서 읽기 그대로)
      2) 결과를 못 읽는 시트도 '소견' 칸을 찾아 글만 (같은 시트에서 읽은 결과가 있으면 그 특징을 붙인다)
  python -m app.opinion_engine eval --consultancy 반석
      한 건씩 빼고 맞혀 보기 (적중률)
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import unicodedata

from ..db import SessionLocal
from ..models import Consultancy, LabOpinionCase, LabSubmission
from ..security import consultancy_scope
from . import evaluate
from .harvest import files, harvest, kind_of
from .store import _day, add_case, add_items, add_report
from .text import norm


def _parse(path: str, kind: str) -> list[dict]:
    """결과까지 읽기 (못 읽으면 빈 목록)."""
    try:
        if kind == "serology":
            from ..lab_importers.serology import parse as sero_parse

            items = sero_parse(path)
            if items:
                return items
        from ..lab_importers.report import parse as report_parse

        return report_parse(path)
    except Exception:  # noqa: BLE001
        return []


def build(db, cid: int, paths: list[str]) -> None:
    # 예전에 '기타'로 들어간 세균 검사 소견을 세균으로
    fixed = 0
    for c in db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == "other"):
        if "세균" in unicodedata.normalize("NFC", c.file_name or ""):
            c.kind = "culture"
            fixed += 1
    if fixed:
        print(f"▶ 세균 검사 소견 {fixed}건을 '세균'으로 고침")
    # 문장 나누기 규칙이 나아지면 이미 모은 소견도 다시 나눈다
    from .text import segments as _segments
    re_n = 0
    for c in db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == "serology"):
        seg = _segments(c.opinion)
        if seg != (c.segments or []):
            c.segments = seg
            re_n += 1
    if re_n:
        print(f"▶ 혈청 소견 {re_n}건을 새 규칙으로 다시 나눔")
    n_rep = 0
    for s in db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.opinion.isnot(None)):
        if (s.opinion or "").strip() and not db.query(LabOpinionCase.id).filter(LabOpinionCase.submission_id == s.id).first():
            if add_report(db, s) is not None:
                db.flush()
                n_rep += 1
    db.commit()
    print(f"▶ 이 시스템의 성적서 소견 {n_rep}건 추가")
    seen = {norm(o) for (o,) in db.query(LabOpinionCase.opinion).filter(LabOpinionCase.consultancy_id == cid)}
    added = {"parsed": 0, "harvested": 0}
    fl = files(paths)
    print(f"▶ 엑셀 {len(fl)}개 살펴봄")
    for f in fl:
        base = os.path.basename(f)
        kind = kind_of(f)
        items = _parse(f, kind) if not f.lower().endswith(".xls") else []
        for it in items:
            it["_file"] = f
        k1 = add_items(db, cid, items, kind) if items else 0
        for it in items:
            if (it.get("opinion") or "").strip():
                seen.add(norm(it["opinion"]))
        try:
            hs = harvest(f)
        except Exception as e:  # noqa: BLE001
            print(f"  ✕ 읽지 못함: {base} ({e})")
            hs = []
        k2 = 0
        for h in hs:
            if norm(h["opinion"]) in seen:
                continue
            # 같은 시트에서 읽은 결과가 있으면 가장 늦은 채혈의 특징을 붙인다
            same = [it for it in items if it.get("sheet") == h["sheet"]]
            same.sort(key=lambda it: str(it.get("sampled_on") or ""))
            it = same[-1] if same else {}
            c = add_case(db, cid, kind=kind if kind != "pcr" else (it.get("kind") or "pcr"), opinion=h["opinion"], source="file",
                         file_name=f, sheet=h["sheet"], farm_label=it.get("farm") or h["farm_hint"], house_label=it.get("house"),
                         sampled_on=_day(it.get("sampled_on") or it.get("requested_on") or it.get("issued_on")),
                         age_days=it.get("age_days"), target=it.get("title") or it.get("target"), disease=it.get("disease"),
                         sero_rows=it.get("sero") or [])
            if c is not None:
                db.flush()
                seen.add(norm(h["opinion"]))
                k2 += 1
        db.commit()
        added["parsed"] += k1
        added["harvested"] += k2
        if k1 or k2:
            print(f"  · {base}: 결과와 함께 {k1}건, 소견 칸에서 {k2}건")
    by: dict[str, int] = {}
    for (kind,) in db.query(LabOpinionCase.kind).filter(LabOpinionCase.consultancy_id == cid):
        by[kind] = by.get(kind, 0) + 1
    print(f"▶ 엑셀에서 결과와 함께 {added['parsed']}건, 소견 칸에서만 {added['harvested']}건 추가")
    print(f"▶ 모은 소견 모두 {sum(by.values())}건: " + ", ".join(f"{ {'serology': '혈청', 'pcr': 'PCR', 'culture': '세균'}.get(k, k)} {v}" for k, v in sorted(by.items())))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="소견 엔진")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="소견 모으기")
    b.add_argument("paths", nargs="*")
    b.add_argument("--consultancy", required=True)
    e = sub.add_parser("eval", help="적중률")
    e.add_argument("--consultancy", required=True)
    a = ap.parse_args(argv)
    db = SessionLocal()
    try:
        cons = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
        if len(cons) != 1:
            print(f"컨설팅사를 하나로 찾지 못했습니다: {a.consultancy}")
            return 2
        cid = cons[0].id
        with consultancy_scope(cid):
            if a.cmd == "build":
                build(db, cid, a.paths)
            r = evaluate.run(db, cid)
            s, p = r["serology"], r["pcr"]
            print(f"▶ 적중률 (한 건씩 빼고 맞혀 보기) — 혈청 문장 {s.get('units', 0)}개: 상위 3개 안에 {s.get('hit3', '—')}% "
                  f"(늘 많이 쓴 문장을 낼 때 {s.get('baseline3', '—')}%) · PCR {p.get('units', 0)}건: 첫 제안 {p.get('hit1', '—')}% · "
                  f"세균 {r['culture'].get('units', 0)}건: 첫 제안 {r['culture'].get('hit1', '—')}%")
            if a.cmd == "eval":
                print(json.dumps(r, ensure_ascii=False, indent=1))
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
