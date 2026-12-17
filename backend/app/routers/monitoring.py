"""상태 감시: 브라우저 오류 보고 받기(누구나) + 플랫폼 관리자 콘솔 조회."""
from __future__ import annotations

import datetime as dt
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..audit import audit
from ..db import get_db
from ..models import Consultancy, FormatCheck, JobStatus, MonitorEvent, User
from ..services import monitor, official_outbreaks, reminders
from ..services.monitor import JOBS, clean, device, norm_path
from .platform import platform_user

router = APIRouter(tags=["monitor"])

# ---------- 브라우저 보고 ----------

_hits: dict[str, deque] = defaultdict(deque)
RATE = 60  # 한 기기(IP)에서 1분에 받는 보고 수


class ClientEvent(BaseModel):
    kind: str = Field(pattern="^(client|network)$")
    message: str = Field("", max_length=1000)
    screen: str | None = Field(None, max_length=300)  # 화면 경로
    api: str | None = Field(None, max_length=300)  # network: 요청한 API 경로
    method: str | None = Field(None, max_length=10)
    reason: str | None = Field(None, max_length=20)  # offline · unreachable · timeout
    stack: str | None = Field(None, max_length=4000)
    at: str | None = Field(None, max_length=40)  # 실제로 난 시각 (오프라인이었다가 나중에 보낼 때)


class ReportIn(BaseModel):
    events: list[ClientEvent] = Field(max_length=20)


def _at(s: str | None) -> dt.datetime | None:
    if not s:
        return None
    try:
        t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo:
        t = t.astimezone(dt.timezone.utc).replace(tzinfo=None)
    now = monitor._now()
    return t if now - dt.timedelta(days=7) <= t <= now + dt.timedelta(minutes=5) else None


REASON = {"offline": "기기가 오프라인", "timeout": "서버 응답이 늦음", "unreachable": "서버에 닿지 못함"}


@router.post("/api/monitor/report", status_code=204)
def report(body: ReportIn, request: Request, authorization: str | None = Header(default=None), db: Session = Depends(get_db)):
    """브라우저에서 난 화면 오류·연결 실패. 로그인 전에도 받는다 (값·입력 내용은 보내지 않는다)."""
    ip = request.client.host if request.client else "?"
    q, now = _hits[ip], time.monotonic()
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE:
        return None
    uid, cid = monitor.user_from_auth(db, authorization)
    dev = device(request.headers.get("user-agent"))
    for e in body.events[: max(0, RATE - len(q))]:
        q.append(now)
        screen = norm_path(e.screen)
        if e.kind == "network":
            api = f"{(e.method or 'GET').upper()} {norm_path(e.api)}"
            reason = e.reason if e.reason in REASON else "unreachable"
            monitor.record("network", (api, reason), f"{REASON[reason]}: {api}", where=api,
                           context={"device": dev, "screen": screen, "reason": reason}, user_id=uid, cid=cid, at=_at(e.at))
        else:
            msg = clean(e.message, 200) or "알 수 없는 화면 오류"
            top = next((ln.strip() for ln in (e.stack or "").splitlines()[1:3] if ln.strip()), "")
            top = norm_path(top.split("?")[0])[-120:]
            monitor.record("client", (msg, screen, top), msg, where=screen or None, detail=(e.stack or "")[:4000] or None,
                           context={"device": dev, "screen": screen}, user_id=uid, cid=cid, at=_at(e.at))
    return None


# ---------- 콘솔 ----------

def _iso(x):
    return x.isoformat() if x else None


def _job_rows(db: Session) -> list[dict]:
    rows = {j.name: j for j in db.query(JobStatus).all()}
    now = monitor._now()
    out = []
    for name, meta in JOBS.items():
        j = rows.get(name)
        every = meta["every_s"]
        enabled = (reminders.enabled() if name == "reminders"
                   else official_outbreaks.enabled() and reminders.enabled() if name == "official" else True)
        if not enabled:
            state = "off"
        elif not j:
            state = "never"
        elif j.last_error_at and (not j.last_ok_at or j.last_error_at > j.last_ok_at):
            state = "failing"
        elif enabled and every and j.last_started_at and now - j.last_started_at > dt.timedelta(seconds=every * 2 + 600):
            state = "stale"
        else:
            state = "ok"
        out.append({"name": name, "label": meta["label"], "every_s": every, "state": state, "enabled": enabled,
                    "last_started_at": _iso(j and j.last_started_at), "last_ok_at": _iso(j and j.last_ok_at),
                    "last_error_at": _iso(j and j.last_error_at), "last_error": j and j.last_error,
                    "last_duration_ms": j and j.last_duration_ms, "runs": j.runs if j else 0, "failures": j.failures if j else 0})
    return out


def _days_sum(daily: dict | None, days: int, today: dt.date) -> int:
    cut = (today - dt.timedelta(days=days - 1)).isoformat()
    return sum(v for k, v in (daily or {}).items() if k >= cut)


@router.get("/api/platform/monitor")
def overview(kind: str = "", show_resolved: bool = False, _: User = Depends(platform_user), db: Session = Depends(get_db)):
    today = monitor._now().date()
    evs = db.query(MonitorEvent).order_by(MonitorEvent.last_at.desc()).all()
    cname = dict(db.query(Consultancy.id, Consultancy.name).all())
    uids = {int(u) for e in evs for u in ((e.context or {}).get("users") or {})} | {e.last_user_id for e in evs if e.last_user_id}
    users = {u.id: u for u in db.query(User).filter(User.id.in_(uids or [0]))}

    summary = {}
    for k in ("server", "request", "job", "client", "network"):
        mine = [e for e in evs if e.kind == k]
        summary[k] = {"today": sum(_days_sum(e.daily, 1, today) for e in mine),
                      "week": sum(_days_sum(e.daily, 7, today) for e in mine),
                      "open": sum(1 for e in mine if not e.resolved_at),
                      "new_24h": sum(1 for e in mine if e.first_at >= monitor._now() - dt.timedelta(hours=24))}
    jobs = _job_rows(db)
    bad_jobs = [j for j in jobs if j["state"] in ("failing", "stale")]
    open_server_today = sum(1 for e in evs if e.kind in ("server", "job") and not e.resolved_at and _days_sum(e.daily, 1, today))
    fmt = {lv: n for lv, n in db.query(FormatCheck.level, func.count()).filter(FormatCheck.level.in_(("warn", "error")),
                                                                          FormatCheck.resolved_at.is_(None)).group_by(FormatCheck.level)}
    formats = {"open": sum(fmt.values()), "errors": fmt.get("error", 0)}
    if bad_jobs or open_server_today or formats["errors"]:
        health = "problem"
    elif formats["open"] or any(not e.resolved_at and _days_sum(e.daily, 1, today) for e in evs):
        health = "warning"
    else:
        health = "ok"

    def uname(uid):
        u = users.get(uid)
        return {"id": uid, "name": u.name, "login": u.email or None} if u else None

    rows = []
    for e in evs:
        if kind and e.kind != kind:
            continue
        if e.resolved_at and not show_resolved:
            continue
        ctx = dict(e.context or {})
        top_users = [dict(uname(int(u)) or {"id": int(u), "name": "?"}, count=n)
                     for u, n in sorted((ctx.pop("users", None) or {}).items(), key=lambda x: -x[1])[:5]]
        cons = [{"name": cname.get(int(c)) if c.isdigit() else None, "scope": c if not c.isdigit() else "consultancy", "count": n}
                for c, n in sorted((e.by_consultancy or {}).items(), key=lambda x: -x[1])]
        rows.append({"id": e.id, "kind": e.kind, "title": e.title, "where": e.where, "detail": e.detail, "context": ctx,
                     "count": e.count, "today": _days_sum(e.daily, 1, today), "week": _days_sum(e.daily, 7, today),
                     "daily": [{"day": (today - dt.timedelta(days=i)).isoformat(),
                                "n": (e.daily or {}).get((today - dt.timedelta(days=i)).isoformat(), 0)} for i in range(13, -1, -1)],
                     "consultancies": cons, "users": top_users, "last_user": uname(e.last_user_id) if e.last_user_id else None,
                     "first_at": _iso(e.first_at), "last_at": _iso(e.last_at), "resolved_at": _iso(e.resolved_at)})
    return {"health": health, "summary": summary, "jobs": jobs, "formats": formats, "events": rows[:300]}


@router.post("/api/platform/monitor/{event_id}/resolve")
def resolve(event_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    e = db.get(MonitorEvent, event_id)
    if not e:
        raise HTTPException(404, "기록이 없습니다")
    e.resolved_at, e.resolved_by = monitor._now(), me.id
    audit(db, me.id, "monitor_resolved", detail={"kind": e.kind, "title": e.title[:120]})
    db.commit()
    return {"ok": True}


@router.post("/api/platform/monitor/{event_id}/reopen")
def reopen(event_id: int, me: User = Depends(platform_user), db: Session = Depends(get_db)):
    e = db.get(MonitorEvent, event_id)
    if not e:
        raise HTTPException(404, "기록이 없습니다")
    e.resolved_at, e.resolved_by = None, None
    db.commit()
    return {"ok": True}
