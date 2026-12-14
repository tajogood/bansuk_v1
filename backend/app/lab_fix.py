"""가져온 예전 성적서의 접수를 바로잡는다 (검수 중 찾은 원본 엑셀의 실수).

  # 한 접수에서 계사별로 낸 성적서가 여러 접수로 나뉘어 들어간 것을 하나로 합친다
  python -m app.lab_fix merge --consultancy 반석 --report-no BS26-PCR-0049 --received 2026-12-09

  # 다른 접수에 같은 접수번호를 잘못 쓴 것: 그 날 접수의 번호를 바꾸고 접수 메모에 남긴다
  python -m app.lab_fix renumber --consultancy 반석 --report-no BS26-PCR-0040 --received 2026-08-31 \\
      --to BS26-PCR-0040-B --note "원본 엑셀에서 다른 접수와 번호가 겹침"

  # 원본 엑셀에서 사진을 다시 꺼낸다 (겔 사진 위 레인 이름·밴드 크기 글상자를 함께 그려서)
  python -m app.lab_fix images --consultancy 반석

- 메모에는 원래 번호와 원본 파일·시트 이름을 남긴다.
- 고치는 것은 엑셀에서 가져온 접수(source=import)뿐이다. 발행한 성적서는 건드리지 않는다.
- --dry-run 이면 무엇이 바뀔지만 보여 준다. 다시 돌려도 이미 고친 것은 그대로 둔다.
"""
from __future__ import annotations

import argparse
import datetime as dt
import sys

from .audit import audit
from .db import SessionLocal
from .models import Consultancy, Farm, LabClient, LabImage, LabOrder, LabSubmission
from .security import consultancy_scope


def _who_name(db, o: LabOrder) -> str:
    if o.farm_id:
        f = db.get(Farm, o.farm_id)
        return f.name if f else ""
    c = db.get(LabClient, o.client_id) if o.client_id else None
    return (c.name if c else "") + " " + " ".join((c.aliases or []) if c else [])


def _orders(db, cid: int, report_no: str, received, who: str | None = None) -> tuple[list[LabOrder], list[LabSubmission]]:
    days = received if isinstance(received, (list, tuple)) else [received]
    subs = (db.query(LabSubmission).join(LabOrder, LabSubmission.order_id == LabOrder.id)
            .filter(LabSubmission.consultancy_id == cid, LabSubmission.source == "import",
                    LabSubmission.report_no == report_no, LabOrder.received_on.in_(days))
            .order_by(LabSubmission.id).all())
    if who:
        key = who.replace(" ", "")
        subs = [x for x in subs if key in _who_name(db, db.get(LabOrder, x.order_id)).replace(" ", "")]
    ids = sorted({s.order_id for s in subs})
    return [db.get(LabOrder, i) for i in ids], subs


def _sources(subs) -> str:
    return "; ".join(dict.fromkeys(f"{x.file_name} · {x.sheet}" for x in subs if x.file_name or x.sheet))


def _who(o: LabOrder) -> tuple:
    return (o.farm_id, o.client_id)


def merge(db, cid: int, report_no: str, received: list[dt.date], dry: bool, who: str | None = None) -> int:
    """received 를 여러 날 주면 날짜가 조금 다르게 적힌 같은 접수도 합친다 (의뢰처는 같아야 한다)."""
    orders, subs = _orders(db, cid, report_no, received, who)
    received = ", ".join(str(d) for d in received)
    if len(orders) < 2:
        print(f"  = {report_no} ({received}): 접수가 {len(orders)}건이라 합칠 것이 없습니다")
        return 0
    if len({_who(o) for o in orders}) != 1 or (len(received.split(",")) == 1 and len({o.sampled_on for o in orders}) != 1):
        print(f"  ✕ {report_no} ({received}): 의뢰처나 채취일이 다른 접수라 합치지 않습니다")
        return 1
    if any(s.status == "issued" for o in orders for s in db.query(LabSubmission).filter(LabSubmission.order_id == o.id)):
        print(f"  ✕ {report_no} ({received}): 발행한 성적서가 있어 합치지 않습니다")
        return 1
    orders.sort(key=lambda o: (o.received_on, o.id))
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
                           f"접수 합침: 같은 접수번호({report_no})의 성적서라 한 접수로 합침"
                           f" (예전 접수 {', '.join(o.order_no or str(o.id) for o in rest)}). 원본: {_sources(subs)}"]).strip()[:4000]
    db.flush()
    for o in rest:
        db.delete(o)
    audit(db, None, "lab_orders_merged", detail={"report_no": report_no, "received": str(received), "into": keep.id})
    return 0


def renumber(db, cid: int, report_no: str, received: dt.date, to: str, note: str | None, dry: bool,
             who: str | None = None) -> int:
    orders, subs = _orders(db, cid, report_no, received, who)
    if not subs:
        done, dsubs = _orders(db, cid, to, received, who)
        print(f"  = {report_no} ({received}): {'이미 ' + to + '(으)로 바꿨습니다' if done else '해당 성적서가 없습니다'}")
        # 예전에 고친 것에 원본 파일 이름이 메모에 없으면 덧붙인다
        tag = f"{report_no} → {to}"
        for o in done:
            if not dry and o.note and tag in o.note and f"{to} 원본:" not in o.note:
                mine = [x for x in dsubs if x.order_id == o.id]
                o.note = (o.note + f"\n{to} 원본: {_sources(mine)}")[:4000]
        return 0 if done else 1
    if any(s.status == "issued" for s in subs):
        print(f"  ✕ {report_no} ({received}): 발행한 성적서라 번호를 바꾸지 않습니다")
        return 1
    # 같은 접수 안에서 이미 쓰는 번호로 맞추는 것은 괜찮다 (복사한 시트의 번호만 안 고친 경우)
    mine = {o.id for o in orders}
    clash = [x for x in db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.report_no == to)
             if x.order_id not in mine]
    if clash:
        print(f"  ✕ {to}: 다른 접수가 이미 쓰는 번호입니다")
        return 1
    print(f"  · {report_no} ({received}) → {to}: 성적서 {len(subs)}장 ({', '.join(s.target or '?' for s in subs)})")
    if dry:
        return 0
    for s in subs:
        s.report_no = to
    for o in orders:
        mine = [x for x in subs if x.order_id == o.id]
        memo = (f"접수번호 정정: 원본 엑셀의 {report_no} → {to}" + (f". {note}" if note else "")
                + f"\n{to} 원본: {_sources(mine)}")
        o.note = "\n".join([o.note or "", memo]).strip()[:4000]
    audit(db, None, "lab_report_renumbered", detail={"from": report_no, "to": to, "received": str(received)})
    return 0


def images(db, cid: int, dry: bool, issued: bool = False) -> int:
    """보관한 원본 엑셀에서 성적서 사진을 다시 꺼낸다: 겔 사진 위 레인 이름(M·양성대조·음성대조…)과 밴드 크기 표시를 함께."""
    import os
    import tempfile

    from .lab_importers.drawing import fonts_ok
    from .lab_importers.report import parse
    from .storage import save_lab_image, storage

    if not fonts_ok():
        print("  ✕ 이 컴퓨터에서 한글 글꼴을 찾지 못해 글자를 그릴 수 없습니다")
        return 1
    q = db.query(LabSubmission).filter(LabSubmission.consultancy_id == cid, LabSubmission.source == "import",
                                       LabSubmission.file_key.isnot(None), LabSubmission.sheet.isnot(None))
    if not issued:
        q = q.filter(LabSubmission.status != "issued")
    subs = q.order_by(LabSubmission.file_key, LabSubmission.id).all()
    parsed: dict[str, list[dict]] = {}
    n_done = n_same = n_fail = 0
    for s in subs:
        if s.file_key not in parsed:
            try:
                data = storage.get(s.file_key)
                ext = os.path.splitext(s.file_name or s.file_key)[1] or ".xlsx"
                with tempfile.NamedTemporaryFile(suffix=ext) as tf:
                    tf.write(data)
                    tf.flush()
                    parsed[s.file_key] = parse(tf.name)
            except Exception as e:  # noqa: BLE001
                print(f"  ✕ 원본을 읽지 못함: {s.file_name} ({e})")
                parsed[s.file_key] = []
        cand = [it for it in parsed[s.file_key] if it.get("sheet") == s.sheet]
        if len(cand) > 1:
            cand = [it for it in cand if (it.get("report_no") or None) == s.report_no or not s.report_no] or cand
        new = cand[0]["images"] if cand else []
        if not new:
            n_fail += 1 if not cand else 0
            continue
        if not any(im.get("labeled") for im in new):
            n_same += 1
            continue
        old = db.query(LabImage).filter(LabImage.submission_id == s.id, LabImage.source == "import").all()
        n_done += 1
        if dry:
            continue
        for im in old:
            for k in (im.key, im.thumb_key):
                try:
                    storage.delete(k)
                except Exception:  # noqa: BLE001
                    pass
            db.delete(im)
        db.flush()
        for j, im in enumerate(new):
            try:
                meta = save_lab_image(s.id, im["data"])
            except ValueError:
                continue
            db.add(LabImage(submission_id=s.id, kind=im.get("kind") or "other", source="import", sort_order=j, **meta))
    print(f"  · 사진 다시 꺼냄: 레인 이름·밴드 표시를 넣은 성적서 {n_done}장, 표시가 없어 그대로 {n_same}장"
          + (f", 원본에서 시트를 못 찾음 {n_fail}장" if n_fail else ""))
    if not dry and n_done:
        audit(db, None, "lab_images_redrawn", detail={"reports": n_done})
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="가져온 예전 성적서의 접수 바로잡기")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("images", help="원본 엑셀에서 사진을 레인 이름과 함께 다시 꺼낸다")
    p.add_argument("--consultancy", required=True)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--issued", action="store_true", help="발행한 성적서도")
    for name in ("merge", "renumber"):
        p = sub.add_parser(name)
        p.add_argument("--consultancy", required=True)
        p.add_argument("--report-no", required=True)
        p.add_argument("--received", required=True, type=dt.date.fromisoformat, action="append",
                       help="접수일 (YYYY-MM-DD). merge 는 여러 번 줄 수 있다")
        p.add_argument("--who", help="의뢰처 이름 일부 (같은 날 같은 번호가 여러 의뢰처에 있을 때)")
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
            if a.cmd == "images":
                rc = images(db, c.id, a.dry_run, a.issued)
            elif a.cmd == "merge":
                rc = merge(db, c.id, a.report_no, a.received, a.dry_run, a.who)
            else:
                rc = renumber(db, c.id, a.report_no, a.received[0], a.to, a.note, a.dry_run, a.who)
            if rc == 0 and not a.dry_run:
                db.commit()
        return rc
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
