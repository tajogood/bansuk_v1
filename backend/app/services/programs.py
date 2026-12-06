"""백신프로그램 편집 엔진: 항목 저장, 저장 이력(리비전), 이름 바꾸기(계보 전체), 복제, 확정.

원칙
- 저장할 때마다 ProgramRevision을 남긴다 (그때의 일정 전체 + 이전과 바뀐 것 + 이유 + 누가·언제).
- 초안(draft)은 마음대로 고치고, 확정(published)하면 계군에 적용할 수 있다.
- 계군에 적용된 확정 버전의 일정은 그대로 고칠 수 없다 → 새 버전(초안 또는 바로 확정).
- 프로그램 계보는 이름으로 묶는다. 이름을 바꾸면 같은 계보의 모든 버전 이름을 같이 바꾼다.
"""
from __future__ import annotations

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..security import cid_eq

from ..models import ProgramItem, ProgramRevision, Vaccine, VaccineProgram
from . import vaccine_rules as rules

ITEM_FIELDS = ("age_days", "vaccine_id", "route", "note", "dose", "mix_group", "optional", "condition", "window_days")
META_FIELDS = ("name", "description", "active", "farm_id", "status")


def clean_item(d: dict) -> dict:
    out = {k: d.get(k) for k in ITEM_FIELDS}
    for k in ("route", "note", "dose", "mix_group", "condition"):
        v = out.get(k)
        out[k] = (v.strip() if isinstance(v, str) else v) or None
    out["optional"] = bool(out.get("optional"))
    if out["mix_group"]:
        out["mix_group"] = out["mix_group"].upper()[:8]
    return out


def set_items(db: Session, p: VaccineProgram, items: list[dict]) -> None:
    db.query(ProgramItem).filter(ProgramItem.program_id == p.id).delete()
    for i, it in enumerate(sorted((clean_item(x) for x in items), key=lambda x: x["age_days"])):
        db.add(ProgramItem(program_id=p.id, sort_order=i, **it))
    db.flush()


def raw_items(db: Session, program_id: int) -> list[dict]:
    return [
        {k: getattr(it, k) for k in ITEM_FIELDS}
        for it in db.query(ProgramItem).filter(ProgramItem.program_id == program_id).order_by(ProgramItem.age_days, ProgramItem.sort_order)
    ]


def same_schedule(a: list[dict], b: list[dict]) -> bool:
    def key(lst):
        return sorted(tuple(clean_item(x).get(k) for k in ITEM_FIELDS) for x in lst)

    return key(a) == key(b)


def snapshot(db: Session, items: list[dict]) -> list[dict]:
    """이력에 남길 일정: 저장 당시 백신 이름·종류·성분까지 같이 적어 둔다 (나중에 백신 이름이 바뀌어도 그대로)."""
    vac = {v.id: v for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id))}
    out = []
    for x in sorted((clean_item(i) for i in items), key=lambda i: i["age_days"]):
        d = rules.item_dict(vac.get(x["vaccine_id"]), x["age_days"], x["route"], x["note"], x["vaccine_id"])
        d.update({k: x[k] for k in ("dose", "mix_group", "optional", "condition", "window_days")})
        out.append(d)
    return out


def meta_of(p: VaccineProgram) -> dict:
    return {k: getattr(p, k) for k in META_FIELDS}


def _last_rev(db: Session, program_id: int) -> ProgramRevision | None:
    return db.query(ProgramRevision).filter(ProgramRevision.program_id == program_id).order_by(ProgramRevision.id.desc()).first()


def record(db: Session, p: VaccineProgram, action: str, user_id: int | None, reason: str | None = None,
           source: VaccineProgram | None = None, force: bool = False) -> ProgramRevision | None:
    """지금 상태로 이력 한 줄. 이전 이력(없으면 원본 프로그램)과 비교해 바뀐 것을 적는다. 바뀐 게 없으면 남기지 않는다."""
    items = snapshot(db, raw_items(db, p.id))
    meta = meta_of(p)
    last = _last_rev(db, p.id)
    if last:
        before_items, before_meta = last.items or [], last.meta or {}
    elif source is not None:
        before_items, before_meta = snapshot(db, raw_items(db, source.id)), {}
    else:
        before_items, before_meta = [], {}
    d = rules.diff(before_items, items) if (last or source is not None) else []
    mc = [{"field": k, "from": before_meta.get(k), "to": meta.get(k)} for k in META_FIELDS if last and before_meta.get(k) != meta.get(k)]
    if last and not d and not mc and not force and not reason:
        return None
    rev = ProgramRevision(program_id=p.id, family=p.name, action=action, status=p.status, items=items, meta=meta, diff=d,
                          meta_changes=mc or None, source_program_id=source.id if source is not None else None,
                          reason=(reason or "").strip() or None, created_by=user_id)
    db.add(rev)
    db.flush()
    return rev


def family(db: Session, name: str) -> list[VaccineProgram]:
    return (db.query(VaccineProgram).filter(VaccineProgram.name == name, cid_eq(VaccineProgram.consultancy_id))
            .order_by(VaccineProgram.version, VaccineProgram.id).all())


def next_version(db: Session, name: str) -> int:
    return (db.query(func.max(VaccineProgram.version)).filter(VaccineProgram.name == name, cid_eq(VaccineProgram.consultancy_id)).scalar() or 0) + 1


def rename_family(db: Session, old: str, new: str) -> None:
    vs = family(db, old)
    for v in vs:
        v.name = new
    db.query(ProgramRevision).filter(ProgramRevision.family == old, ProgramRevision.program_id.in_([v.id for v in vs] or [0])).update(
        {ProgramRevision.family: new}, synchronize_session=False)
    db.flush()


def ensure_baseline(db: Session, p: VaccineProgram) -> None:
    """이력이 생기기 전에 만든 프로그램: 지금 모습을 첫 이력으로 남겨 두고 시작한다."""
    if not _last_rev(db, p.id):
        db.add(ProgramRevision(program_id=p.id, family=p.name, action="baseline", status=p.status,
                               items=snapshot(db, raw_items(db, p.id)), meta=meta_of(p), diff=[], created_by=None,
                               created_at=p.created_at))
        db.flush()
