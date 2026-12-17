"""한 농장 안에서만 공개 범위가 맞는 과거 방문을 현재 생산 경고와 대조한다."""
from collections import defaultdict
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Consultancy, ConsultationVisit as Visit, DailyRecord as Day, Farm, House, User
from ..security import BANSUK_ROLES, accessible_farm_ids, current_user, require_farm
from ..services.metrics import compute, warnings
from ..services.vaccines import local_today

router = APIRouter(tags=["consultations"])
PATH = "/api/farms/{farm_id}/consultations"
ISSUES = {"lay_drop": "산란율 하락", "water_l_drop": "급수량 감소",
          "feed_per_bird_g_drop": "사료 섭취 감소", "mortality_spike": "폐사 증가",
          "environment": "환경·시설", "growth": "체중·균일도", "other": "기타"}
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
    source_key: str | None = Field(default=None, pattern=r"^yeongho-20261215-\d{4}:\d{4}-\d{3}$")


class Change(BaseModel):
    op: Literal["share", "follow"]
    outcome: str = Field(default="", max_length=3000)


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
    provider = (db.get(Consultancy, cid).name if cid else "반석") if staff else data.provider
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
    else:
        if user.role == "farm_viewer" or not data.outcome.strip():
            raise HTTPException(403 if user.role == "farm_viewer" else 422, "조치 결과를 확인하세요")
        if v.outcome:
            raise HTTPException(409, "이미 결과가 등록되었습니다")
        v.outcome, v.followed = data.outcome.strip(), local_today()
    return save(db, v, user, data.op)


def context(rows, when):
    row = rows.get(when)
    if not row:
        return [], {}
    history = []
    for n in range(1, 15):
        prior = rows.get(when - DAY*n)
        if not prior or prior.flock_id != row.flock_id:
            break
        history.insert(0, prior)
    return [w for w in warnings(row, history) if w["code"] in ISSUES], values(row)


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
    for h in houses.values():
        last = max(rows[h.id], default=None)
        if not h.active or not last or last < today - DAY*2:
            continue
        alerts, current = context(rows[h.id], last)
        for w in alerts:
            signals.append(dict(**w, house_id=h.id, date=last, metrics=current, matches=[]))
    items = []
    for v in visits:
        series = rows[v.house_id]
        past, at = context(series, v.visited)
        after = series.get(v.visited + DAY*7)
        later = values(after) if after and at and after.flock_id is not None and after.flock_id == series[v.visited].flock_id else {}
        item = {k:getattr(v,k) for k in ("id","provider","advisor","visited","house_id","issue",
                "observation","action","shared","external","outcome","followed")}
        item.update(at=at, later=later, signals=[w["code"] for w in past])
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
    return dict(staff=staff, writable=user.role!="farm_viewer", advisor=user.name, today=today,
                houses=[dict(id=h.id,name=h.name) for h in houses.values()], issues=ISSUES,
                signals=signals, visits=items)


@router.get("/api/consultations")
def office(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """계약 중인 농장의 자사 기록만 모은다. 이관 원본은 테이블이 있을 때만 조회한다."""
    if user.role not in BANSUK_ROLES:
        raise HTTPException(403, "컨설팅사 전용 화면입니다")
    cid = user.consultancy_id
    farms = dict(db.execute(select(Farm.id, Farm.name).where(
        Farm.id.in_(accessible_farm_ids(db, user)), Farm.active.is_(True),
        Farm.consultancy_id == cid).order_by(Farm.name)).all())
    rows = db.scalars(select(Visit).where(
        Visit.farm_id.in_(list(farms)), Visit.consultancy_id == cid,
        Visit.external.is_(False)).order_by(Visit.visited.desc(), Visit.id.desc()))
    visits, used = [], set()
    for v in rows:
        visits.append(dict(id=v.id, farm_id=v.farm_id, visited=v.visited, advisor=v.advisor,
                           issue=ISSUES.get(v.issue, v.issue), observation=v.observation,
                           action=v.action, shared=v.shared, outcome=v.outcome))
        if v.source_key:
            used.add(v.source_key)
    pending = []
    schema = inspect(db.connection())
    if cid is not None and schema.has_table("ev26_note") and schema.has_table("ev26_document"):
        docs = db.execute(text("""
            SELECT n.note_id,n.title,n.date_hint,n.farm_id,d.document_id,d.transcription
            FROM ev26_note n JOIN ev26_document d ON d.note_id=n.note_id
            JOIN farm f ON f.id=n.farm_id AND f.consultancy_id=n.consultancy_id
            WHERE n.consultancy_id=:cid AND d.kind='consult' AND d.status='partial'
            ORDER BY n.date_hint DESC, d.document_id
        """), {"cid":cid}).mappings()
        for d in docs:
            key = d["note_id"] + ":" + d["document_id"]
            if d["farm_id"] in farms and d["transcription"] and key not in used:
                pending.append(dict(d))
    return {"farms":[{"id":i,"name":name} for i,name in farms.items()],
            "visits":visits, "pending":pending}
