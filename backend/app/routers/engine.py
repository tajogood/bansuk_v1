"""백신프로그램 엔진 규칙 관리 (관리자·수의사 전용): 점검 규칙·추천 규칙·엔진 기준값.

- 목록, 수정(켜기·끄기, 수준, 기준값, 제목·이유), 수의사 검토 표시, 기본값으로 되돌리기, 변경 이력
- 템플릿으로 새 점검 규칙 만들기, 저장 전 '이 규칙에 걸리는 프로그램' 미리보기
"""
from __future__ import annotations

import copy
import datetime as dt
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import CheckRule, CheckRuleChange, User, VaccineProgram
from ..security import BANSUK_ROLES, cid_eq, current_cid, current_user, owned
from ..services import check_engine as eng

router = APIRouter(prefix="/api/engine", tags=["engine"])

ROUTES = ["spray", "drinking", "eye_drop", "nasal", "injection_im", "injection_sc", "wing_web", "in_ovo", "other"]
KINDS = ["any", "live_any", "live", "inactivated", "other", "vector"]
EDITABLE = ("enabled", "level", "params", "title", "title_en", "reason", "reason_en")


def _bansuk(user: User = Depends(current_user)) -> User:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "관리자·수의사 계정만 할 수 있습니다")
    return user


def _defaults() -> dict[str, dict]:
    d = {r["code"]: r for r in eng.default_rule_dicts()}
    for code, title, params in eng.SUGGEST_RULES:
        d[code] = {"code": code, "enabled": True, "level": "info", "params": params, "title": title[0], "title_en": title[1], "reason": None, "reason_en": None}
    d["engine"] = {"code": "engine", "enabled": True, "level": "info", "params": {k: v[0] for k, v in eng.ENGINE_SETTINGS.items()},
                   "title": "엔진 기준값", "title_en": "Engine thresholds", "reason": None, "reason_en": None}
    return d


def _snap(r: CheckRule) -> dict:
    return {k: copy.deepcopy(getattr(r, k)) for k in EDITABLE}


def _row(r: CheckRule, names: dict, changes: dict, defaults: dict) -> dict:
    d = eng.rule_dict(r)
    base = defaults.get(r.code)
    differs = bool(base) and any(base.get(k) != getattr(r, k) for k in ("enabled", "level", "params", "title", "reason"))
    return {**d, "builtin": r.builtin, "reviewed_by": names.get(r.reviewed_by), "reviewed_at": r.reviewed_at.isoformat() if r.reviewed_at else None,
            "review_note": r.review_note, "updated_by": names.get(r.updated_by), "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            "changes": changes.get(r.id, 0), "customized": differs, "template_label": eng.TEMPLATES.get(r.template, {}).get("label", ("", ""))[1 if eng._en() else 0]}


@router.get("/rules")
def list_rules(user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    eng.ensure_rules(db)
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    changes = dict(db.query(CheckRuleChange.rule_id, func.count(CheckRuleChange.id)).group_by(CheckRuleChange.rule_id).all())
    defaults = _defaults()
    rows = db.query(CheckRule).filter(cid_eq(CheckRule.consultancy_id)).order_by(CheckRule.sort_order, CheckRule.id).all()
    out = {"checks": [], "suggests": [], "settings": None}
    for r in rows:
        d = _row(r, names, changes, defaults)
        if r.kind == "check":
            out["checks"].append(d)
        elif r.kind == "suggest":
            out["suggests"].append(d)
        else:
            out["settings"] = d
    out["templates"] = eng.templates_for_ui()
    out["setting_fields"] = eng.settings_for_ui()
    out["routes"] = ROUTES
    out["kinds"] = KINDS
    return out


def _clean_match(m: Any) -> dict | None:
    if not isinstance(m, dict):
        return None
    out: dict[str, Any] = {}
    if m.get("diseases"):
        out["diseases"] = [str(x)[:40] for x in m["diseases"] if x][:10]
    k = m.get("kind") or "any"
    out["kind"] = k if k in KINDS else "any"
    if m.get("keywords"):
        out["keywords"] = [str(x)[:40] for x in m["keywords"] if str(x).strip()][:20]
    for key in ("min_age", "max_age"):
        if m.get(key) not in (None, ""):
            out[key] = max(0, min(1200, int(m[key])))
    return out if (out.get("diseases") or out.get("keywords") or out["kind"] != "any" or "min_age" in out or "max_age" in out) else None


def clean_params(template: str, params: dict) -> dict:
    """템플릿 필드에 맞춰 파라미터를 정리 (모르는 키는 버리고 숫자·목록 범위를 맞춘다)."""
    t = eng.TEMPLATES.get(template)
    if not t:
        raise HTTPException(400, "모르는 규칙 종류입니다")
    out: dict[str, Any] = {}
    for key, typ, _ in t["fields"]:
        v = (params or {}).get(key)
        if typ == "match":
            m = _clean_match(v)
            if m:
                out[key] = m
        elif typ == "int":
            if v not in (None, ""):
                try:
                    out[key] = max(0, min(1200, int(v)))
                except (TypeError, ValueError):
                    raise HTTPException(400, "숫자를 확인해 주세요") from None
        elif typ == "routes":
            if v:
                out[key] = [x for x in v if x in ROUTES]
        elif typ == "diseases":
            if v:
                out[key] = [str(x)[:40] for x in v if x][:10]
        elif typ == "bool":
            out[key] = bool(v)
    return out


def _check_ready(template: str, p: dict) -> None:
    need = {"age_window": ["match"], "forbidden_window": ["match"], "required": ["match"], "min_gap": ["a", "min_days"], "before_first": ["a", "b"],
            "priming": ["diseases"], "route": ["match"], "drug_window": ["vaccine", "drug"], "nth_dose": ["match", "max_age"], "max_interval": ["match", "max_days"]}
    miss = [k for k in need.get(template, []) if k not in p]
    if miss:
        raise HTTPException(400, "규칙에 필요한 값이 비어 있습니다")
    if template == "route" and not (p.get("allowed") or p.get("forbidden")):
        raise HTTPException(400, "허용 경로나 금지 경로를 골라 주세요")
    if template in ("age_window",) and p.get("min_age") is None and p.get("max_age") is None:
        raise HTTPException(400, "최소·최대 일령 중 하나는 적어 주세요")


class RuleIn(BaseModel):
    template: str | None = None  # 새 규칙
    enabled: bool | None = None
    level: Literal["error", "warn", "info"] | None = None
    params: dict | None = None
    title: str | None = Field(default=None, max_length=120)
    title_en: str | None = Field(default=None, max_length=160)
    reason: str | None = Field(default=None, max_length=2000)
    reason_en: str | None = Field(default=None, max_length=2000)
    review: bool | None = None  # True: 검토 완료 표시, False: 검토 취소
    review_note: str | None = Field(default=None, max_length=500)
    change_reason: str | None = Field(default=None, max_length=1000)


def _log(db: Session, r: CheckRule, action: str, before: dict | None, user: User, reason: str | None) -> None:
    db.add(CheckRuleChange(rule_id=r.id, action=action, before=before, after=_snap(r), reason=(reason or "").strip() or None, created_by=user.id))


@router.post("/rules")
def create_rule(body: RuleIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    if not body.template or body.template.startswith("builtin") or body.template not in eng.TEMPLATES:
        raise HTTPException(400, "규칙 종류를 골라 주세요")
    if not (body.title or "").strip():
        raise HTTPException(400, "규칙 이름을 적어 주세요")
    p = clean_params(body.template, body.params or {})
    _check_ready(body.template, p)
    mine = cid_eq(CheckRule.consultancy_id)
    n = (db.query(func.count(CheckRule.id)).filter(CheckRule.code.like("custom_%"), mine).scalar() or 0) + 1
    code = f"custom_{n}"
    while db.query(CheckRule).filter(CheckRule.code == code, mine).first():
        n += 1
        code = f"custom_{n}"
    top = db.query(func.max(CheckRule.sort_order)).filter(CheckRule.kind == "check", mine).scalar() or 0
    r = CheckRule(code=code, consultancy_id=current_cid(), kind="check", template=body.template, source="bansuk", level=body.level or "warn", enabled=True if body.enabled is None else body.enabled,
                  title=body.title.strip(), title_en=(body.title_en or "").strip() or None, reason=(body.reason or "").strip() or None,
                  reason_en=(body.reason_en or "").strip() or None, params=p, builtin=False, sort_order=top + 1, updated_by=user.id)
    db.add(r)
    db.flush()
    _log(db, r, "create", None, user, body.change_reason)
    audit(db, user.id, "engine_rule_saved", detail={"rule": code})
    db.commit()
    return {"id": r.id, "code": code}


@router.put("/rules/{rule_id}")
def update_rule(rule_id: int, body: RuleIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    r = owned(db, CheckRule, rule_id, "규칙을 찾을 수 없습니다")
    before = _snap(r)
    if body.enabled is not None:
        r.enabled = body.enabled
    if body.level is not None and r.kind == "check":
        r.level = body.level
    if body.params is not None:
        if r.kind == "check":
            p = clean_params(r.template, body.params)
            _check_ready(r.template, p)
            r.params = p
        elif r.kind == "suggest":
            base = dict(r.params or {})
            for k in base:
                if k in body.params:
                    try:
                        base[k] = max(0, min(1200, int(body.params[k])))
                    except (TypeError, ValueError):
                        raise HTTPException(400, "숫자를 확인해 주세요") from None
            r.params = base
        else:
            base = dict(r.params or {})
            for k in eng.ENGINE_SETTINGS:
                if k in body.params:
                    try:
                        val = float(body.params[k])
                    except (TypeError, ValueError):
                        raise HTTPException(400, "숫자를 확인해 주세요") from None
                    if val < 0 or val > 10000:
                        raise HTTPException(400, "숫자를 확인해 주세요")
                    base[k] = int(val) if isinstance(eng.ENGINE_SETTINGS[k][0], int) else val
            r.params = base
    for k in ("title", "title_en", "reason", "reason_en"):
        v = getattr(body, k)
        if v is not None:
            if k == "title" and not v.strip():
                raise HTTPException(400, "규칙 이름을 적어 주세요")
            setattr(r, k, v.strip() or None)
    changed = _snap(r) != before
    action = "edit"
    if changed:
        r.updated_by = user.id
        r.reviewed_by, r.reviewed_at = None, None  # 바뀐 규칙은 다시 검토
    if body.review is True:
        r.reviewed_by, r.reviewed_at, r.review_note = user.id, dt.datetime.utcnow(), (body.review_note or "").strip() or None
        action = "edit" if changed else "review"
    elif body.review is False:
        r.reviewed_by, r.reviewed_at = None, None
        action = "edit" if changed else "review"
    if changed or body.review is not None:
        _log(db, r, action, before, user, body.change_reason or (body.review_note if action == "review" else None))
        audit(db, user.id, "engine_rule_saved", detail={"rule": r.code, "action": action})
    db.commit()
    return {"id": r.id, "changed": changed}


@router.post("/rules/{rule_id}/reset")
def reset_rule(rule_id: int, body: RuleIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    r = db.get(CheckRule, rule_id)
    if not r or not r.builtin or r.consultancy_id != current_cid():
        raise HTTPException(400, "기본 제공 규칙만 되돌릴 수 있습니다")
    base = _defaults().get(r.code)
    if not base:
        raise HTTPException(400, "기본값이 없습니다")
    before = _snap(r)
    for k in EDITABLE:
        if k in base:
            setattr(r, k, copy.deepcopy(base[k]))
    r.updated_by, r.reviewed_by, r.reviewed_at = user.id, None, None
    _log(db, r, "reset", before, user, body.change_reason or "기본값으로 되돌림")
    audit(db, user.id, "engine_rule_saved", detail={"rule": r.code, "action": "reset"})
    db.commit()
    return {"id": r.id}


@router.delete("/rules/{rule_id}")
def delete_rule(rule_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    r = owned(db, CheckRule, rule_id, "규칙을 찾을 수 없습니다")
    if r.builtin:
        raise HTTPException(400, "기본 제공 규칙은 지울 수 없습니다 (끌 수는 있습니다)")
    db.query(CheckRuleChange).filter(CheckRuleChange.rule_id == r.id).delete()
    db.delete(r)
    audit(db, user.id, "engine_rule_deleted", detail={"rule": r.code})
    db.commit()
    return {"ok": True}


@router.get("/rules/{rule_id}/history")
def rule_history(rule_id: int, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    owned(db, CheckRule, rule_id, "규칙을 찾을 수 없습니다")
    names = {u.id: u.name for u in db.query(User.id, User.name)}
    rows = db.query(CheckRuleChange).filter(CheckRuleChange.rule_id == rule_id).order_by(CheckRuleChange.id.desc()).all()
    out = []
    for c in rows:
        b, a = c.before or {}, c.after or {}
        fields = [k for k in EDITABLE if b.get(k) != a.get(k)] if c.before is not None else []
        out.append({"id": c.id, "action": c.action, "fields": fields, "before": {k: b.get(k) for k in fields}, "after": {k: a.get(k) for k in fields},
                    "reason": c.reason, "created_by": names.get(c.created_by), "created_at": c.created_at.isoformat() if c.created_at else None})
    return {"changes": out}


class PreviewIn(BaseModel):
    template: str
    params: dict = Field(default_factory=dict)
    level: Literal["error", "warn", "info"] = "warn"
    title: str | None = None
    reason: str | None = None


@router.post("/rules/preview")
def preview(body: PreviewIn, user: User = Depends(_bansuk), db: Session = Depends(get_db)):
    """저장 전 미리보기: 각 프로그램 계보의 최신 버전(버린 초안 제외)에 규칙을 돌려 걸리는 곳을 보여 준다."""
    from ..services.vaccine_rules import items_of

    p = clean_params(body.template, body.params)
    rule = {"code": "preview", "template": body.template, "params": p, "level": body.level, "title": body.title or "", "reason": body.reason,
            "reason_en": body.reason, "source": "bansuk"}
    latest: dict[str, VaccineProgram] = {}
    for v in db.query(VaccineProgram).filter(VaccineProgram.status != "discarded", cid_eq(VaccineProgram.consultancy_id)).order_by(VaccineProgram.version):
        latest[v.name] = v
    out = []
    for v in sorted(latest.values(), key=lambda x: x.name):
        hits = eng.run_rule(rule, items_of(db, v.id))
        out.append({"program_id": v.id, "label": v.label, "status": v.status, "hits": hits})
    return {"programs": out, "total": sum(len(x["hits"]) for x in out)}
