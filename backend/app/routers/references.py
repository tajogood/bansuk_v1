"""비교 기준(기준 곡선) 관리.

- 컨설팅사 직원: 쓸 수 있는 기준 목록·곡선 보기, 자체 데이터 기준 다시 계산
- 컨설팅사 관리자: 자기 컨설팅사 전용 품종사 기준표 등록 (품종사 지역 기준표 등)
- 플랫폼 관리자: 모든 컨설팅사가 같이 쓰는 품종사 기준표 등록 (/api/platform/references)

품종사 기준표은 출처(문서명·발행월)가 없으면 등록할 수 없다. 값은 엑셀 양식으로 받는다 (주령 × 지표).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import io

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Farm, ReferencePoint, ReferenceSet, User
from ..security import BANSUK_ROLES, PLATFORM_ROLE, cid_eq, current_cid, current_user
from ..services import reference_data
from ..services.references import KINDS, METRICS, source_line, visible
from ..services.vaccines import local_today

router = APIRouter(tags=["references"])

# 엑셀 양식 머리글 → (지표, 칸: value|low|high)
COLUMNS = [
    ("주령", None, None),
    ("산란율(%)", "lay", "value"), ("산란율 하한(%)", "lay", "low"), ("산란율 상한(%)", "lay", "high"),
    ("누적 산란수(입식수 기준, 개)", "hh_eggs_cum", "value"),
    ("누적 폐사율(%)", "mort_cum", "value"),
    ("난중(g)", "egg_weight", "value"), ("난중 하한(g)", "egg_weight", "low"), ("난중 상한(g)", "egg_weight", "high"),
    ("수당 사료(g/일)", "feed_g", "value"), ("수당 사료 하한(g/일)", "feed_g", "low"), ("수당 사료 상한(g/일)", "feed_g", "high"),
    ("수당 급수(ml/일)", "water_ml", "value"), ("수당 급수 하한(ml/일)", "water_ml", "low"), ("수당 급수 상한(ml/일)", "water_ml", "high"),
    ("체중(g)", "body_weight", "value"), ("체중 하한(g)", "body_weight", "low"), ("체중 상한(g)", "body_weight", "high"),
]


def _staff(user: User = Depends(current_user)) -> User:
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 직원만 쓸 수 있습니다")
    return user


def _platform(user: User = Depends(current_user)) -> User:
    if user.role != PLATFORM_ROLE:
        raise HTTPException(403, "플랫폼 관리자만 쓸 수 있습니다")
    return user


def _set_dict(db: Session, s: ReferenceSet, points: bool = False) -> dict:
    pts = db.query(ReferencePoint).filter(ReferencePoint.set_id == s.id).order_by(ReferencePoint.metric, ReferencePoint.week).all()
    d = {"id": s.id, "kind": s.kind, "kind_label": KINDS.get(s.kind, s.kind), "name": s.name, "breed": s.breed,
         "breed_aliases": s.breed_aliases or [], "source": source_line(s), "source_title": s.source_title, "source_url": s.source_url,
         "source_date": s.source_date, "source_note": s.source_note, "method": s.method, "sample_flocks": s.sample_flocks,
         "retrieved_on": s.retrieved_on.isoformat() if s.retrieved_on else None, "source_file": s.source_file,
         "source_sha256": s.source_sha256, "model_version": s.model_version, "farm_id": s.farm_id, "model_stats": s.model_stats,
         "created_at": s.created_at.isoformat() if s.created_at else None,
         "shared": s.consultancy_id is None, "active": s.active,
         "computed_at": s.computed_at.isoformat() if s.computed_at else None,
         "metrics": sorted({p.metric for p in pts}),
         "weeks": [min(p.week for p in pts), max(p.week for p in pts)] if pts else None}
    if points:
        d["points"] = [{"metric": p.metric, "week": p.week, "value": p.value, "low": p.low, "high": p.high, "n": p.n} for p in pts]
    return d


# ---------- 보기 (컨설팅사 직원) ----------
@router.get("/api/references")
def list_refs(_: User = Depends(_staff), db: Session = Depends(get_db)):
    sets = visible(db).order_by(ReferenceSet.kind, ReferenceSet.name).all()
    # 농장별 예측 모델: 농장마다 가장 최근 학습 결과 (쓰지 않기로 한 것도, 왜인지 보이게)
    evals = []
    seen = set()
    for m in (db.query(ReferenceSet).filter(ReferenceSet.kind == "model", cid_eq(ReferenceSet.consultancy_id))
              .order_by(ReferenceSet.id.desc())):
        if m.farm_id in seen:
            continue
        seen.add(m.farm_id)
        f = db.get(Farm, m.farm_id)
        evals.append({"id": m.id, "farm_id": m.farm_id, "farm": f.name if f else None, "active": m.active,
                      "model_version": m.model_version, "computed_at": m.computed_at.isoformat() if m.computed_at else None,
                      "method": m.method, "stats": m.model_stats})
    return {"references": [_set_dict(db, s) for s in sets], "metrics": {k: {"label": v[0], "unit": v[1]} for k, v in METRICS.items()},
            "kinds": KINDS, "model_evals": sorted(evals, key=lambda e: (not e["active"], e["farm"] or ""))}


@router.get("/api/references/{set_id}")
def get_ref(set_id: int, _: User = Depends(_staff), db: Session = Depends(get_db)):
    s = visible(db).filter(ReferenceSet.id == set_id).one_or_none()
    if not s:
        raise HTTPException(404, "비교 기준을 찾을 수 없습니다")
    return _set_dict(db, s, points=True)


@router.post("/api/references/recompute")
def recompute(user: User = Depends(_staff), db: Session = Depends(get_db)):
    made = reference_data.compute(db, current_cid())
    audit(db, user.id, "references_recomputed", detail={"sets": made})
    db.commit()
    return {"made": made}


# ---------- 품종사 기준표 등록 ----------
class OfficialIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    breed: str = Field(min_length=1, max_length=80)
    breed_aliases: list[str] = []
    source_title: str = Field(min_length=2, max_length=300)  # 출처 필수
    source_date: str = Field(min_length=4, max_length=20)  # 발행월 필수 (예: 2024-01)
    source_url: str | None = Field(default=None, max_length=500)
    source_note: str | None = Field(default=None, max_length=300)
    retrieved_on: dt.date | None = None  # 문서를 받은 날 (없으면 등록하는 날)
    source_file: str | None = Field(default=None, max_length=200)
    source_sha256: str | None = Field(default=None, max_length=64)
    points: list[dict]


class RefPatch(BaseModel):
    active: bool | None = None
    name: str | None = Field(default=None, max_length=160)
    breed_aliases: list[str] | None = None
    source_note: str | None = Field(default=None, max_length=300)


def _clean_points(raw: list[dict]) -> list[dict]:
    out, seen = [], set()
    for p in raw:
        m, w = p.get("metric"), p.get("week")
        if m not in METRICS or not isinstance(w, (int, float)) or not 0 <= w <= 120:
            raise HTTPException(400, f"잘못된 기준점: {p}")
        v = p.get("value")
        if not isinstance(v, (int, float)):
            raise HTTPException(400, f"{w}주령 {METRICS[m][0]}: 값이 숫자가 아닙니다")
        if (m, w) in seen:
            raise HTTPException(400, f"{w}주령 {METRICS[m][0]}이 두 번 들어 있습니다")
        seen.add((m, w))
        lo, hi = p.get("low"), p.get("high")
        out.append({"metric": m, "week": float(w), "value": float(v),
                    "low": float(lo) if isinstance(lo, (int, float)) else None,
                    "high": float(hi) if isinstance(hi, (int, float)) else None})
    if not out:
        raise HTTPException(400, "기준값이 없습니다")
    return out


def _create_official(db: Session, user: User, body: OfficialIn, cid: int | None) -> ReferenceSet:
    pts = _clean_points(body.points)
    s = ReferenceSet(kind="official", consultancy_id=cid, name=body.name.strip(), breed=body.breed.strip(),
                     breed_aliases=[a.strip() for a in body.breed_aliases if a.strip()] or None,
                     source_title=body.source_title.strip(), source_date=body.source_date.strip(),
                     source_url=(body.source_url or "").strip() or None, source_note=(body.source_note or "").strip() or None,
                     retrieved_on=body.retrieved_on or local_today(), source_file=body.source_file, source_sha256=body.source_sha256,
                     created_by=user.id, active=True)
    db.add(s)
    db.flush()
    for p in pts:
        db.add(ReferencePoint(set_id=s.id, **p))
    audit(db, user.id, "reference_created", detail={"set": s.id, "name": s.name, "source": s.source_title, "points": len(pts),
                                                    "retrieved_on": s.retrieved_on.isoformat(), "sha256": s.source_sha256})
    db.commit()
    return s


def parse_template(data: bytes) -> dict:
    """엑셀 양식(주령 × 지표)을 읽는다. 첫 줄은 머리글."""
    import openpyxl

    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    except Exception:
        raise HTTPException(400, "엑셀 파일을 열 수 없습니다 (양식 파일 .xlsx 를 써 주세요)")
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        raise HTTPException(400, "빈 파일입니다")
    head = [str(c or "").strip() for c in rows[0]]
    known = {name: (m, part) for name, m, part in COLUMNS}
    if "주령" not in head:
        raise HTTPException(400, "첫 줄에 '주령' 머리글이 없습니다 (양식 파일을 내려받아 쓰세요)")
    cols = {i: known[h] for i, h in enumerate(head) if h in known and known[h][0]}
    unknown = [h for h in head if h and h not in known]
    wi = head.index("주령")
    pts: dict[tuple[str, float], dict] = {}
    for r in rows[1:]:
        w = r[wi] if wi < len(r) else None
        if not isinstance(w, (int, float)):
            continue
        for i, (m, part) in cols.items():
            v = r[i] if i < len(r) else None
            if isinstance(v, (int, float)):
                # 기준표의 N주령 = N번째 주 → 이 시스템 주령으로 그 주 가운데 (N - 0.5) (reference_pdf 와 같은 규칙)
                wk = float(w) - 0.5
                pts.setdefault((m, wk), {"metric": m, "week": wk, "value": None, "low": None, "high": None})[part] = float(v)
    points = [p for p in pts.values() if p["value"] is not None]
    if not points:
        raise HTTPException(400, "읽을 수 있는 값이 없습니다")
    return {"points": sorted(points, key=lambda p: (p["metric"], p["week"])), "ignored_columns": unknown,
            "metrics": sorted({p["metric"] for p in points})}


@router.get("/api/references-template.xlsx")
def template(_: User = Depends(current_user)):
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "기준표"
    ws.append([c[0] for c in COLUMNS])
    ws.append([18] + [None] * (len(COLUMNS) - 1))
    note = wb.create_sheet("안내")
    for line in ("품종사 기준표(관리 가이드)의 주령별 값을 그대로 옮겨 적습니다.",
                 "기준표에 범위(예: 94.0–95.9)로 나오면 가운데 값은 '값' 칸에, 양 끝은 하한·상한 칸에 적습니다.",
                 "없는 지표 칸은 비워 둡니다. 주령은 기준표의 주령 숫자 그대로 (예: 18, 19 …). 기준표의 N주령은 N번째 주로 읽습니다.",
                 "등록할 때 출처(문서명·발행월·쪽)를 반드시 적습니다. 출처 없는 기준은 등록되지 않습니다."):
        note.append([line])
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": "attachment; filename=reference-template.xlsx"})


def read_upload(data: bytes, filename: str) -> dict:
    """엑셀 양식 또는 품종사 가이드 PDF."""
    if data[:5] == b"%PDF-":
        from ..services.reference_pdf import parse_pdf

        r = parse_pdf(data, filename)
        if r["errors"]:
            raise HTTPException(400, " / ".join(r["errors"]))
        return r
    r = parse_template(data)
    r["source_file"] = filename[:200] or None
    r["source_sha256"] = hashlib.sha256(data).hexdigest()
    return r


@router.post("/api/references/preview")
async def preview(file: UploadFile = File(...), user: User = Depends(current_user)):
    if user.role not in ("admin", PLATFORM_ROLE):
        raise HTTPException(403, "관리자만 기준을 등록할 수 있습니다")
    return read_upload(await file.read(), file.filename or "")


@router.post("/api/references")
def create_own(body: OfficialIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """컨설팅사 전용 품종사 기준표 (예: 품종사 지역 기준표)."""
    if user.role != "admin":
        raise HTTPException(403, "관리자만 기준을 등록할 수 있습니다")
    return _set_dict(db, _create_official(db, user, body, current_cid()))


@router.patch("/api/references/{set_id}")
def patch_own(set_id: int, body: RefPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role != "admin":
        raise HTTPException(403, "관리자만 고칠 수 있습니다")
    s = db.get(ReferenceSet, set_id)
    if not s or s.consultancy_id is None or s.consultancy_id != current_cid():
        raise HTTPException(404, "고칠 수 있는 비교 기준이 아닙니다")
    return _set_dict(db, _patch(db, user, s, body))


def _patch(db: Session, user: User, s: ReferenceSet, body: RefPatch) -> ReferenceSet:
    if body.active is not None:
        s.active = body.active
    if s.kind == "official":  # 자체 데이터 기준은 계산이 정하므로 켜고 끄기만
        if body.name:
            s.name = body.name.strip()
        if body.breed_aliases is not None:
            s.breed_aliases = [a.strip() for a in body.breed_aliases if a.strip()] or None
        if body.source_note is not None:
            s.source_note = body.source_note.strip() or None
    audit(db, user.id, "reference_updated", detail={"set": s.id, "active": s.active})
    db.commit()
    return s


# ---------- 플랫폼 공용 품종사 기준표 ----------
@router.get("/api/platform/references")
def platform_list(_: User = Depends(_platform), db: Session = Depends(get_db)):
    sets = db.query(ReferenceSet).filter(ReferenceSet.consultancy_id.is_(None)).order_by(ReferenceSet.name).all()
    return {"references": [_set_dict(db, s) for s in sets], "metrics": {k: {"label": v[0], "unit": v[1]} for k, v in METRICS.items()}}


@router.get("/api/platform/references/{set_id}")
def platform_get(set_id: int, _: User = Depends(_platform), db: Session = Depends(get_db)):
    s = db.get(ReferenceSet, set_id)
    if not s or s.consultancy_id is not None:
        raise HTTPException(404, "비교 기준을 찾을 수 없습니다")
    return _set_dict(db, s, points=True)


@router.post("/api/platform/references/preview")
async def platform_preview(file: UploadFile = File(...), _: User = Depends(_platform)):
    return read_upload(await file.read(), file.filename or "")


@router.post("/api/platform/references")
def platform_create(body: OfficialIn, user: User = Depends(_platform), db: Session = Depends(get_db)):
    return _set_dict(db, _create_official(db, user, body, None))


@router.patch("/api/platform/references/{set_id}")
def platform_patch(set_id: int, body: RefPatch, user: User = Depends(_platform), db: Session = Depends(get_db)):
    s = db.get(ReferenceSet, set_id)
    if not s or s.consultancy_id is not None:
        raise HTTPException(404, "비교 기준을 찾을 수 없습니다")
    return _set_dict(db, _patch(db, user, s, body))
