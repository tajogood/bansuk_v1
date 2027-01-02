"""한 농장 안에서만 공개 범위가 맞는 과거 방문을 현재 생산 경고와 대조한다."""
import json
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from PIL import Image, ImageOps
from fastapi.responses import Response
import re
from collections import defaultdict
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import bindparam, func, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Consultancy, ConsultationPhoto as Photo, ConsultationVisit as Visit, DailyRecord as Day, Farm, House, User
from ..security import BANSUK_ROLES, accessible_farm_ids, current_user, require_farm
from ..services.advice import entry_warnings, rules_of
from ..services.metrics import compute
from ..services.vaccines import local_today
from ..storage import check_visit_sig, save_photo, signed_visit_url, storage

router = APIRouter(tags=["consultations"])
PATH = "/api/farms/{farm_id}/consultations"
ISSUES = {"lay_drop": "산란율 하락", "water_l_drop": "급수량 감소",
          "feed_per_bird_g_drop": "사료 섭취 감소", "mortality_spike": "폐사 증가",
          "environment": "환경·시설", "growth": "체중·균일도", "disease": "질병·치료",
          "vaccine": "백신·접종", "biosecurity": "차단방역·소독", "other": "기타"}
AUTO_FARM = "컨설팅"  # 방문 기록·노트 이관 중에 만든 농장 (Farm.note 앞머리) — 기존 농장으로 합칠 수 있다
DAY = timedelta(days=1)


class Create(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    visited: date
    house_id: int | None = None
    advisor: str = Field(min_length=1, max_length=100)
    provider: str = Field(default="", max_length=100)
    issue: str
    observation: str = Field(min_length=1, max_length=5000)
    action: str = Field(min_length=1, max_length=3000)
    private_note: str = Field(default="", max_length=3000)
    source_key: str | None = Field(default=None, pattern=r"^[a-z0-9]+-\d{8}-\d{4}(:\d{4}-\d{3})?$")


class Change(BaseModel):
    op: Literal["share", "follow", "move"]
    outcome: str = Field(default="", max_length=3000)
    farm_id: int | None = None  # op=move: 옮겨 갈 농장


def access(db, user, farm_id):
    require_farm(db, user, farm_id)
    staff = user.role in BANSUK_ROLES
    if not staff and user.role not in ("farm_owner", "farm_manager", "farm_viewer"):
        raise HTTPException(403, "컨설팅 기록 권한이 없습니다")
    q = select(Visit).where(Visit.farm_id == farm_id)
    if staff:
        q = q.where(Visit.consultancy_id == user.consultancy_id, Visit.external.is_(False))
    else:
        q = q.where(Visit.shared.is_(True))
    return staff, q


def save(db, v, user, op):
    try:
        db.flush()
        audit(db, user.id, "consultation_" + op, target_farm_id=v.farm_id, detail={"visit": v.id})
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "중복 원본 또는 연결 정보를 확인하세요")
    return {"id": v.id}


@router.post(PATH)
def create(farm_id: int, data: Create, db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff, _ = access(db, user, farm_id)
    if user.role == "farm_viewer" or (not staff and (data.private_note or data.source_key)):
        raise HTTPException(403, "등록 권한이 없습니다")
    if data.visited > local_today() or data.issue not in ISSUES:
        raise HTTPException(422, "방문일과 이슈를 확인하세요")
    if data.house_id is not None:
        h = db.get(House, data.house_id)
        if not h or h.farm_id != farm_id:
            raise HTTPException(422, "이 농장의 계사를 선택하세요")
    cid = user.consultancy_id if staff else None
    provider = (db.get(Consultancy, cid).name if cid else "컨설팅사") if staff else data.provider
    if not provider:
        raise HTTPException(422, "방문 업체를 입력하세요")
    v = Visit(**data.model_dump(exclude={"provider"}), provider=provider, farm_id=farm_id,
              author_id=user.id, consultancy_id=cid, shared=not staff, external=not staff)
    db.add(v)
    return save(db, v, user, "create")


@router.patch(PATH + "/{visit_id}")
def change(farm_id: int, visit_id: int, data: Change, db: Session = Depends(get_db),
           user: User = Depends(current_user)):
    staff, q = access(db, user, farm_id)
    v = db.scalar(q.where(Visit.id == visit_id).with_for_update())
    if not v:
        raise HTTPException(404, "기록을 찾을 수 없습니다")
    if data.op == "share":
        if not staff:
            raise HTTPException(403, "공유 권한이 없습니다")
        v.shared = True
    elif data.op == "move":
        if not staff or not data.farm_id:
            raise HTTPException(403 if not staff else 422, "옮길 농장을 확인하세요")
        target = own_farm(db, user, data.farm_id)
        v.farm_id, v.house_id = target.id, None
        if v.source_key:
            move_note(db, v.source_key.split(":")[0], target.id)
    else:
        if user.role == "farm_viewer" or not data.outcome.strip():
            raise HTTPException(403 if user.role == "farm_viewer" else 422, "조치 결과를 확인하세요")
        if v.outcome:
            raise HTTPException(409, "이미 결과가 등록되었습니다")
        v.outcome, v.followed = data.outcome.strip(), local_today()
    return save(db, v, user, data.op)


# ---------- 현장 사진 ----------
MAX_PHOTOS = 30


def editable_visit(db, user, farm_id, visit_id):
    """사진을 붙이거나 지울 수 있는 기록: 컨설팅사는 자기 회사 기록, 농장은 농장이 직접 적은 기록."""
    staff, q = access(db, user, farm_id)
    v = db.scalar(q.where(Visit.id == visit_id))
    if not v:
        raise HTTPException(404, "기록을 찾을 수 없습니다")
    if user.role == "farm_viewer" or (not staff and not v.external):
        raise HTTPException(403, "이 기록에는 사진을 올릴 수 없습니다")
    return staff, v


def photo_items(db, visits, staff):
    """기록 번호 → 사진 목록 (농장 계정에는 내부용 사진을 빼고)"""
    ids = [v.id for v in visits]
    if not ids:
        return {}
    q = select(Photo).where(Photo.visit_id.in_(ids)).order_by(Photo.taken_at.is_(None), Photo.taken_at, Photo.id)
    if not staff:
        q = q.where(Photo.internal.is_(False))
    out = defaultdict(list)
    for p in db.scalars(q):
        out[p.visit_id].append({"id": p.id, "thumb": signed_visit_url(p.id, "thumb"), "full": signed_visit_url(p.id, "full"),
                                "w": p.width, "h": p.height, "taken_at": p.taken_at.isoformat() if p.taken_at else None,
                                "internal": p.internal})
    return out


@router.post(PATH + "/{visit_id}/photos")
async def add_photos(farm_id: int, visit_id: int, files: list[UploadFile] = File(...), internal: bool = Query(False),
                     db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff, v = editable_visit(db, user, farm_id, visit_id)
    if len(files) > MAX_PHOTOS:
        raise HTTPException(400, f"한 번에 {MAX_PHOTOS}장까지 올릴 수 있습니다")
    saved, failed = 0, []
    for f in files:
        try:
            info = save_photo(v.id, await f.read(), folder="visits")
        except ValueError as e:
            failed.append({"name": f.filename, "error": str(e)})
            continue
        db.add(Photo(visit_id=v.id, uploaded_by=user.id, internal=staff and internal, **info))
        saved += 1
    if saved:
        audit(db, user.id, "consultation_photos", target_farm_id=v.farm_id, detail={"visit": v.id, "count": saved})
    db.commit()
    return {"saved": saved, "failed": failed, "photos": photo_items(db, [v], staff).get(v.id, [])}


class PhotoChange(BaseModel):
    internal: bool


@router.patch(PATH + "/{visit_id}/photos/{photo_id}")
def change_photo(farm_id: int, visit_id: int, photo_id: int, data: PhotoChange, db: Session = Depends(get_db),
                 user: User = Depends(current_user)):
    staff, v = editable_visit(db, user, farm_id, visit_id)
    p = db.get(Photo, photo_id)
    if not staff or not p or p.visit_id != v.id:
        raise HTTPException(404 if staff else 403, "사진을 찾을 수 없습니다")
    p.internal = data.internal
    db.commit()
    return {"photos": photo_items(db, [v], staff).get(v.id, [])}


@router.delete(PATH + "/{visit_id}/photos/{photo_id}")
def delete_photo(farm_id: int, visit_id: int, photo_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff, v = editable_visit(db, user, farm_id, visit_id)
    p = db.get(Photo, photo_id)
    if not p or p.visit_id != v.id:
        raise HTTPException(404, "사진을 찾을 수 없습니다")
    if not staff and p.uploaded_by != user.id:
        raise HTTPException(403, "올린 사람만 지울 수 있습니다")
    for k in (p.key, p.thumb_key):
        storage.delete(k)
    db.delete(p)
    audit(db, user.id, "consultation_photo_deleted", target_farm_id=v.farm_id, detail={"visit": v.id, "photo": photo_id})
    db.commit()
    return {"photos": photo_items(db, [v], staff).get(v.id, [])}


@router.get("/api/consultations/visit-photos/{photo_id}/{size}")
def visit_photo_file(photo_id: int, size: Literal["full", "thumb"], exp: int = Query(...), sig: str = Query(...),
                     db: Session = Depends(get_db)):
    if not check_visit_sig(photo_id, size, exp, sig):
        raise HTTPException(403, "사진 링크가 만료되었습니다. 화면을 새로 고쳐 주세요")
    p = db.get(Photo, photo_id)
    if not p:
        raise HTTPException(404, "사진을 찾을 수 없습니다")
    return Response(storage.get(p.thumb_key if size == "thumb" else p.key), media_type="image/jpeg",
                    headers={"Cache-Control": "private, max-age=3600"})


def own_farm(db, user, farm_id):
    f = db.get(Farm, farm_id)
    if not f or not f.active or f.consultancy_id != user.consultancy_id or farm_id not in accessible_farm_ids(db, user):
        raise HTTPException(404, "옮길 농장을 찾을 수 없습니다")
    return f


def has_notes(db):
    return inspect(db.connection()).has_table("ev26_note")


def move_note(db, note_id, farm_id):
    if has_notes(db):
        db.execute(text("UPDATE ev26_note SET farm_id=:f WHERE note_id=:n"), {"f": farm_id, "n": note_id})


def context(db, rules, rows, when):
    row = rows.get(when)
    if not row:
        return [], {}
    history = []
    for n in range(1, 15):
        prior = rows.get(when - DAY*n)
        if not prior or prior.flock_id != row.flock_id:
            break
        history.insert(0, prior)
    return [w for w in entry_warnings(db, None, row, history, rules) if w["code"] in ISSUES], values(row)


def values(row):
    m = compute(row)
    return {"산란율(%)": m["lay_rate"], "급수(L)": row.water_l, "사료(g/수)": m["feed_per_bird_g"],
            "폐사(만 수당)": m["mortality_per_10k"]}


@router.get(PATH)
def history(farm_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    staff, q = access(db, user, farm_id)
    visits = db.scalars(q.order_by(Visit.visited.desc(), Visit.id.desc())).all()
    houses = {h.id: h for h in db.scalars(select(House).where(House.farm_id == farm_id))}
    today = local_today()
    dates = {today-DAY*i for i in range(17)}
    for v in visits:
        dates.update(v.visited + DAY*i for i in range(-14, 8))
    rows = defaultdict(dict)
    # 날짜를 나눠 조회해 SQLite 매개변수 한도를 넘지 않는다.
    days = sorted(dates)
    for start in range(0, len(days), 500):
        for row in db.scalars(select(Day).where(Day.farm_id == farm_id, Day.date <= today,
                                                Day.date.in_(days[start:start+500]))):
            rows[row.house_id][row.date] = row
    signals = []
    rules = [r for r in rules_of(db, db.get(Farm, farm_id).consultancy_id) if r.group == "entry"]
    for h in houses.values():
        last = max(rows[h.id], default=None)
        if not h.active or not last or last < today - DAY*2:
            continue
        alerts, current = context(db, rules, rows[h.id], last)
        for w in alerts:
            signals.append(dict(**w, house_id=h.id, date=last, metrics=current, matches=[]))
    items = []
    shots = photo_items(db, visits, staff)
    for v in visits:
        series = rows[v.house_id]
        past, at = context(db, rules, series, v.visited)
        after = series.get(v.visited + DAY*7)
        later = values(after) if after and at and after.flock_id is not None and after.flock_id == series[v.visited].flock_id else {}
        item = {k:getattr(v,k) for k in ("id","provider","advisor","visited","house_id","issue",
                "observation","action","shared","external","outcome","followed")}
        item.update(at=at, later=later, signals=[w["code"] for w in past],
                    imported=bool(v.source_key))  # 지난 노트에서 옮긴 기록 (농장 계정에도 표시만, 노트 번호는 안 보냄)
        item["shots"] = shots.get(v.id, [])
        item["can_photo"] = user.role != "farm_viewer" and (staff or v.external)
        if staff:
            item.update(private_note=v.private_note, source_key=v.source_key)
        items.append(item)
        for s in signals:
            if v.visited >= s["date"] or s["code"] not in [v.issue, *item["signals"]]:
                continue
            same = v.house_id == s["house_id"]
            measured = s["code"] in item["signals"]
            reason = ["방문일에도 같은 생산 경고" if measured else "동일한 상담 이슈"]
            if same:
                reason.append("같은 계사")
            if v.outcome:
                reason.append("후속 결과 있음")
            # 기준 일자 이후의 결과가 없는 경우에도 관련 기록 자체는 검색 가능하다.
            s["matches"].append(dict(id=v.id, reason=reason, rank=4*measured+2*same+bool(v.outcome)))
    for s in signals:
        s["matches"] = sorted(s["matches"], key=lambda x:-x["rank"])[:3]
    if staff and user.role in BANSUK_ROLES:  # 손글씨 원본 사진은 컨설팅사만 본다
        pages = note_photos(db, user, [i["source_key"] for i in items if i.get("source_key")])
        for i in items:
            key = i.get("source_key")
            if key:
                note, _, doc = key.partition(":")
                i["photos"] = [d for d in pages.get(note, []) if not doc or d == doc]
    return dict(staff=staff, writable=user.role!="farm_viewer", advisor=user.name, today=today,
                houses=[dict(id=h.id,name=h.name) for h in houses.values()], issues=ISSUES,
                signals=signals, visits=items)


@router.get("/api/consultations")
def office(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """계약 중인 농장의 자사 기록만 모은다. 이관 원본은 테이블이 있을 때만 조회한다."""
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 전용 화면입니다")
    cid = user.consultancy_id
    farm_rows = db.execute(select(Farm.id, Farm.name, Farm.contract_type, Farm.note).where(
        Farm.id.in_(accessible_farm_ids(db, user)), Farm.active.is_(True),
        Farm.consultancy_id == cid).order_by(Farm.name)).all()
    farms = {i: name for i, name, _, _ in farm_rows}
    rows = db.scalars(select(Visit).where(
        Visit.farm_id.in_(list(farms)), Visit.consultancy_id == cid,
        Visit.external.is_(False)).order_by(Visit.visited.desc(), Visit.id.desc())).all()
    house_names = dict(db.execute(select(House.id, House.name).where(
        House.id.in_({v.house_id for v in rows if v.house_id}))).all()) if rows else {}
    visits, used = [], set()
    for v in rows:
        visits.append(dict(id=v.id, farm_id=v.farm_id, visited=v.visited, advisor=v.advisor,
                           issue=ISSUES.get(v.issue, v.issue), observation=v.observation,
                           action=v.action, shared=v.shared, outcome=v.outcome, followed=v.followed,
                           house=house_names.get(v.house_id) if v.house_id else None,
                           source=bool(v.source_key)))
        if v.source_key:
            used.add(v.source_key.split(":")[0])
    return {"farms":[{"id":i,"name":name,"test_only":kind=="test_only","auto":(note or "").startswith(AUTO_FARM)}
                     for i,name,kind,note in farm_rows],
            "visits":visits, "notes":list(source_notes(db, user, farms, used))}


def source_notes(db, user, farms, used):
    """방문 기록의 원본이 되는 지난 노트(사진 노트·농장 메모). 아직 옮기지 않은 것은 사유와 함께."""
    if user.consultancy_id is None or not has_notes(db):
        return
    cols = {c["name"] for c in inspect(db.connection()).get_columns("ev26_note")}
    reason = "n.move_note" if "move_note" in cols else "NULL"
    rows = db.execute(text(f"""
        SELECT n.note_id,n.title,n.date_hint,n.farm_id,n.category,n.body,{reason} AS move_note
        FROM ev26_note n
        WHERE n.consultancy_id=:cid AND (n.category='농장메모' OR {reason} IS NOT NULL OR EXISTS (
            SELECT 1 FROM ev26_document d WHERE d.note_id=n.note_id AND d.kind='consult'))
        ORDER BY n.date_hint DESC NULLS LAST, n.note_id DESC
    """), {"cid": user.consultancy_id}).mappings().all()
    pages = defaultdict(list)
    for d in db.execute(text("""
        SELECT d.note_id,d.document_id,d.sha256,d.transcription FROM ev26_document d
        JOIN ev26_note n ON n.note_id=d.note_id
        WHERE n.consultancy_id=:cid AND d.kind='consult' ORDER BY d.document_id
    """), {"cid": user.consultancy_id}).mappings():
        label = summaries().get(d["document_id"], {})
        pages[d["note_id"]].append({"document_id": d["document_id"], "transcription": d["transcription"] or "",
                                    "summary": label.get("summary") if label.get("sha256") == d["sha256"] else None})
    for n in rows:
        if n["farm_id"] is not None and n["farm_id"] not in farms:
            continue
        saved = n["note_id"] in used
        why = None if saved else (n["move_note"] or ("농장 이름 없음" if n["farm_id"] is None else
                                                     "방문 날짜 없음" if not n["date_hint"] else "아직 옮기지 않음"))
        text_all = "\n".join([n["body"] or "", *(p["transcription"] for p in pages.get(n["note_id"], []))])
        yield {"note_id": n["note_id"], "title": n["title"], "date_hint": n["date_hint"], "farm_id": n["farm_id"],
               "body": n["body"] or "", "pages": pages.get(n["note_id"], []), "saved": saved, "reason": why,
               "issue": None if saved else guess_issue(text_all)}


# 노트 글에서 상담 주제를 짐작할 때 쓰는 낱말. 같은 점수면 앞에 있는 주제(문제 성격이 뚜렷한 쪽)를 고른다.
ISSUE_WORDS = {
    "disease": r"질병|감염|대장균|마이코|\bMG\b|\bMS\b|콕시|장염|기생충|구충|항생|투약|처방|증상|호흡기|설사|바이러스|세균|진드기|와구모|살모넬라|\bIB\b|\bND\b|저병원성|LPAI|코라이자|마렉|낭충",
    "mortality_spike": r"폐사|도태|부검",
    "lay_drop": r"산란율|산란\s*저하|산란이|난중|오란|파란|방란|난각|연란",
    "vaccine": r"백신|접종|분무",
    "growth": r"체중|균일도|육성|중추",
    "water_l_drop": r"음수|급수|니플|음용수",
    "feed_per_bird_g_drop": r"사료\s*섭취|섭취량|사료량|급여량",
    "environment": r"환기|온도|습도|휀|팬|입기|점등|조명|조도|시설|난상|계분|쿨링|에어덕트|케이지|급이기",
    "biosecurity": r"방역|소독|차단|출입",
}


def guess_issue(text: str) -> str:
    score = {k: len(re.findall(p, text)) for k, p in ISSUE_WORDS.items()}
    best = max(score.values(), default=0)
    return next((k for k, v in score.items() if v == best), "other") if best else "other"


def note_photos(db, user, keys):
    """노트 번호 → 그 노트의 원본 사진 번호들 (이 컨설팅사 노트만)"""
    schema = inspect(db.connection())
    if not keys or user.consultancy_id is None or not all(schema.has_table(t) for t in ("ev26_note", "ev26_document")):
        return {}
    has_data = "file_data" in {c["name"] for c in schema.get_columns("ev26_document")}
    rows = db.execute(text(f"""
        SELECT d.note_id, d.document_id FROM ev26_document d JOIN ev26_note n ON n.note_id = d.note_id
        WHERE n.consultancy_id = :cid AND d.kind = 'consult' AND d.note_id IN :notes
        {"AND d.file_data IS NOT NULL" if has_data else ""}
        ORDER BY d.document_id
    """).bindparams(bindparam("notes", expanding=True)),
        {"cid": user.consultancy_id, "notes": sorted({k.split(":")[0] for k in keys})})
    out = defaultdict(list)
    for note, doc in rows:
        out[note].append(doc)
    return out


@lru_cache(maxsize=1)
def summaries():
    path = Path(__file__).resolve().parents[2] / "data" / "consultation-summaries.json"
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else {}


def documents(db, user, farms, photo_id=None):
    schema = inspect(db.connection())
    if user.consultancy_id is None or not all(schema.has_table(t) for t in ("ev26_note","ev26_document")):
        return
    fields = "d.file_data" if photo_id is not None else "d.sha256,d.transcription"
    condition = "AND d.document_id=:photo" if photo_id is not None else ""
    docs = db.execute(text(f"""
        SELECT n.note_id,n.title,n.date_hint,n.farm_id,d.document_id,{fields}
        FROM ev26_note n JOIN ev26_document d ON d.note_id=n.note_id
        WHERE n.consultancy_id=:cid AND d.kind='consult' {condition}
        ORDER BY n.date_hint DESC NULLS LAST, d.document_id
    """), {"cid":user.consultancy_id, "photo":photo_id}).mappings()
    for doc in docs:
        if doc["farm_id"] is None or doc["farm_id"] in farms:
            yield doc


@router.get("/api/consultations/photos/{document_id}")
def photo(document_id: str, preview: bool = False, db: Session = Depends(get_db),
          user: User = Depends(current_user)):
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 전용 사진입니다")
    farms = set(db.scalars(select(Farm.id).where(
        Farm.id.in_(accessible_farm_ids(db, user)), Farm.active.is_(True),
        Farm.consultancy_id == user.consultancy_id)))
    doc = next(documents(db, user, farms, document_id), None)
    if not doc or not doc["file_data"]:
        raise HTTPException(404, "사진이 없습니다")
    raw = bytes(doc["file_data"])
    if preview:
        with Image.open(BytesIO(raw)) as im:
            im.thumbnail((1200, 1200))
            buf = BytesIO()
            ImageOps.exif_transpose(im).convert("RGB").save(buf, "JPEG", quality=88)
            raw = buf.getvalue()
    return Response(raw, media_type="image/jpeg", headers={
        "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"})


class NewFarm(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=100)
    region: str | None = Field(default=None, max_length=100)


@router.post("/api/consultations/farms")
def new_farm(data: NewFarm, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """방문 기록을 쓰다가 목록에 없는 농장을 등록한다. 사양 관리 계약 전이므로 '의뢰처'(검사만 농장)로 만든다.
    계약이 정해지면 계정·농장 관리에서 바꾼다."""
    if user.role not in BANSUK_ROLES or user.consultancy_id is None:
        raise HTTPException(403, "컨설팅사 직원만 농장을 등록할 수 있습니다")
    cid = user.consultancy_id
    same = db.scalar(select(Farm).where(Farm.consultancy_id == cid, func.lower(Farm.name) == data.name.lower()))
    if same:
        raise HTTPException(409, "같은 이름의 농장이 이미 있습니다. 목록에서 고르세요")
    f = Farm(name=data.name, consultancy_id=cid, contract_type="test_only", region=data.region or None,
             note=AUTO_FARM + " 방문 기록에서 등록")
    db.add(f)
    db.flush()
    audit(db, user.id, "farm_created", target_farm_id=f.id, detail={"contract_type": "test_only", "via": "consultation"})
    db.commit()
    return {"id": f.id, "name": f.name, "test_only": True}


class Merge(BaseModel):
    into: int


@router.post("/api/consultations/farms/{farm_id}/merge")
def merge_farm(farm_id: int, data: Merge, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """방문 기록·노트 이관 중에 만든 농장을 기존 농장으로 합친다: 기록과 원본 노트를 옮기고 이 농장은 닫는다."""
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 직원만 합칠 수 있습니다")
    src, dst = own_farm(db, user, farm_id), own_farm(db, user, data.into)
    if src.id == dst.id:
        raise HTTPException(422, "같은 농장입니다")
    if not (src.note or "").startswith(AUTO_FARM):
        raise HTTPException(409, "컨설팅 기록에서 새로 만든 농장만 합칠 수 있습니다")
    if db.scalar(select(func.count()).select_from(House).where(House.farm_id == src.id)):
        raise HTTPException(409, "계사가 등록된 농장은 합칠 수 없습니다. 계정·농장 관리에서 정리하세요")
    visits = db.scalars(select(Visit).where(Visit.farm_id == src.id)).all()
    taken = set(db.scalars(select(Visit.source_key).where(Visit.farm_id == dst.id, Visit.source_key.is_not(None))))
    if any(v.source_key and v.source_key in taken for v in visits):
        raise HTTPException(409, "같은 원본에서 옮긴 기록이 두 농장에 모두 있습니다")
    for v in visits:
        v.farm_id, v.house_id = dst.id, None
    if has_notes(db):
        db.execute(text("UPDATE ev26_note SET farm_id=:d WHERE farm_id=:s"), {"d": dst.id, "s": src.id})
        if inspect(db.connection()).has_table("ev26_evidence"):
            db.execute(text("UPDATE ev26_evidence SET farm_id=:d WHERE farm_id=:s"), {"d": dst.id, "s": src.id})
    src.active = False
    src.note = f"{src.note} · {dst.name}(#{dst.id})로 합침"
    audit(db, user.id, "farm_merged", target_farm_id=dst.id, detail={"from": src.id, "visits": len(visits)})
    db.commit()
    return {"into": dst.id, "visits": len(visits)}
