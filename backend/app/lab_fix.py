"""가져온 예전 성적서의 접수를 바로잡는다 (검수 중 찾은 원본 엑셀의 실수).

  # 한 접수에서 계사별로 낸 성적서가 여러 접수로 나뉘어 들어간 것을 하나로 합친다
  python -m app.lab_fix merge --consultancy 반석 --report-no BS26-PCR-0049 --received 2026-12-09

  # 다른 접수에 같은 접수번호를 잘못 쓴 것: 그 날 접수의 번호를 바꾸고 접수 메모에 남긴다
  python -m app.lab_fix renumber --consultancy 반석 --report-no BS26-PCR-0040 --received 2026-08-31 \\
      --to BS26-PCR-0040-B --note "원본 엑셀에서 다른 접수와 번호가 겹침"

- 고치는 것은 엑셀에서 가져온 접수(source=import)뿐이다. 발행한 성적서는 건드리지 않는다.
- --dry-run 이면 무엇이 바뀔지만 보여 준다. 다시 돌려도 이미 고친 것은 그대로 둔다.
"""
from __future__ import annotations

import argparse
import datetime as dt
import sys

from .audit import audit
from .db import SessionLocal
from .models import Consultancy, LabOrder, LabSubmission
from .security import consultancy_scope


def _orders(db, cid: int, report_no: str, received: dt.date) -> tuple[list[LabOrder], list[LabSubmission]]:
    subs = (db.query(LabSubmission).join(LabOrder, LabSubmission.order_id == LabOrder.id)
            .filter(LabSubmission.consultancy_id == cid, LabSubmission.source == "import",
                    LabSubmission.report_no == report_no, LabOrder.received_on == received)
            .order_by(LabSubmission.id).all())
    ids = sorted({s.order_id for s in subs})
    return [db.get(LabOrder, i) for i in ids], subs


def _who(o: LabOrder) -> tuple:
    return (o.farm_id, o.client_id)


def merge(db, cid: int, report_no: str, received: dt.date, dry: bool) -> int:
    orders, subs = _orders(db, cid, report_no, received)
    if len(orders) < 2:
        print(f"  = {report_no} ({received}): 접수가 {len(orders)}건이라 합칠 것이 없습니다")
        return 0
    if len({_who(o) for o in orders}) != 1 or len({o.sampled_on for o in orders}) != 1:
        print(f"  ✕ {report_no} ({received}): 의뢰처나 채취일이 다른 접수라 합치지 않습니다")
        return 1
    if any(s.status == "issued" for o in orders for s in db.query(LabSubmission).filter(LabSubmission.order_id == o.id)):
        print(f"  ✕ {report_no} ({received}): 발행한 성적서가 있어 합치지 않습니다")
        return 1
    keep, rest = orders[0], orders[1:]
    labels = [v.strip() for o in orders for v in (o.house_label or "").split(",") if v.strip()]
    labels = list(dict.fromkeys(labels))
    moved = [s for o in rest for s in db.query(LabSubmission).filter(LabSubmission.order_id == o.id)]
    print(f"  · {report_no} ({received}): 접수 {', '.join(o.order_no or str(o.id) for o in orders)} → {keep.order_no} 하나로"
          f" (성적서 {len(moved)}장 옮김, 계사 {', '.join(labels) or '-'})")
    if dry:
        return 0
    for s in moved:
        s.order_id = keep.id
    if keep.house_id is None:
        keep.house_label = ", ".join(labels)[:120] or None
    ages = {o.age_days for o in orders}
    keep.age_days = next(iter(ages)) if len(ages) == 1 else None
    counts = [sum(int(x.get("count") or 0) for x in (o.samples or [])) for o in orders]
    if any(counts):
        keep.samples = [{"kind": "시료", "count": sum(counts)}]
    dues = [o.due_on for o in orders if o.due_on]
    if dues:
        keep.due_on = max(dues)
    keep.note = "\n".join([keep.note or "", *[o.note or "" for o in rest],
                           f"접수 합침: 같은 접수번호({report_no})로 계사별로 낸 성적서라 한 접수로 합침"
                           f" (예전 접수 {', '.join(o.order_no or str(o.id) for o in rest)})"]).strip()[:4000]
    db.flush()
    for o in rest:
        db.delete(o)
    audit(db, None, "lab_orders_merged", detail={"report_no": report_no, "received": str(received), "into": keep.id})
    return 0


def renumber(db, cid: int, report_no: str, received: dt.date, to: str, note: str | None, dry: bool) -> int:
    orders, subs = _orders(db, cid, report_no, received)
    if not subs:
        done, _ = _orders(db, cid, to, received)
        print(f"  = {report_no} ({received}): {'이미 ' + to + '(으)로 바꿨습니다' if done else '해당 성적서가 없습니다'}")
        return 0 if done else 1
    if any(s.status == "issued" for s in subs):
        print(f"  ✕ {report_no} ({received}): 발행한 성적서라 번호를 바꾸지 않습니다")
        return 1
    clash = (db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.report_no == to).count())
    if clash:
        print(f"  ✕ {to}: 이미 쓰는 번호입니다")
        return 1
    print(f"  · {report_no} ({received}) → {to}: 성적서 {len(subs)}장 ({', '.join(s.target or '?' for s in subs)})")
    if dry:
        return 0
    for s in subs:
        s.report_no = to
    memo = f"접수번호 정정: 원본 엑셀의 {report_no} → {to}" + (f". {note}" if note else "")
    for o in orders:
        o.note = "\n".join([o.note or "", memo]).strip()[:4000]
    audit(db, None, "lab_report_renumbered", detail={"from": report_no, "to": to, "received": str(received)})
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="가져온 예전 성적서의 접수 바로잡기")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("merge", "renumber"):
        p = sub.add_parser(name)
        p.add_argument("--consultancy", required=True)
        p.add_argument("--report-no", required=True)
        p.add_argument("--received", required=True, type=dt.date.fromisoformat, help="접수일 (YYYY-MM-DD)")
        p.add_argument("--dry-run", action="store_true")
        if name == "renumber":
            p.add_argument("--to", required=True)
            p.add_argument("--note")
    a = ap.parse_args(argv)
    db = SessionLocal()
    try:
        cons = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
        if len(cons) != 1:
            print(f"컨설팅사를 하나로 찾지 못했습니다: {a.consultancy} ({len(cons)}곳)")
            return 2
        c = cons[0]
        with consultancy_scope(c.id):
            if a.cmd == "merge":
                rc = merge(db, c.id, a.report_no, a.received, a.dry_run)
            else:
                rc = renumber(db, c.id, a.report_no, a.received, a.to, a.note, a.dry_run)
            if rc == 0 and not a.dry_run:
                db.commit()
        return rc
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
