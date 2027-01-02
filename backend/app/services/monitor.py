"""플랫폼 관리자용 오류·작업 감시 (앱 안쪽만. 서버 자원·DB 서버 상태는 클라우드 감시 도구에서 본다).

- 서버 오류: 처리 중 예외와 5xx 응답, 요청 형식 오류(422), 백그라운드 작업 로그의 오류
- 브라우저 보고: 화면 오류(자바스크립트)와 서버에 닿지 못한 요청(기기 오프라인·서버 무응답)
- 작업 상태: 접종 알림 반복, 비교 기준 계산이 마지막으로 언제 돌았고 성공했는지

같은 오류는 한 줄(MonitorEvent)로 묶어 횟수·날짜별 건수·컨설팅사별 건수를 센다.
요청 본문·입력값·비밀번호·DB 파라미터 값은 저장하지 않는다. 기록이 실패해도 원래 요청에는 영향이 없다.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
import re
import threading
import time
import traceback
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy.exc import IntegrityError

log = logging.getLogger("bansuk.monitor")
APP_DIR = str(Path(__file__).resolve().parents[1])
KEEP_DAYS = 90  # 이보다 오래 다시 나지 않은 오류 묶음은 지운다
DAILY_DAYS = 30
_busy = threading.local()  # 기록 중에 또 오류가 나도 무한히 돌지 않게


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


def clean(msg: str | None, limit: int = 300) -> str:
    """오류 문구에서 값이 들어갈 수 있는 부분(DB 파라미터 등)을 빼고 줄인다."""
    s = str(msg or "").strip()
    s = re.sub(r"\[parameters: .*?\](?=\s*(\(|\[|$))", "[parameters 생략]", s, flags=re.S)
    s = re.sub(r"\(Background on this error at: [^)]*\)", "", s)
    s = re.sub(r"\s+", " ", s)
    return s[:limit]


def norm_path(p: str | None) -> str:
    """/api/flocks/123/daily?x=1 → /api/flocks/{id}/daily"""
    p = (p or "").split("?", 1)[0].split("#", 1)[0]
    p = re.sub(r"/\d+(?=/|$)", "/{id}", p)
    p = re.sub(r"/[0-9a-f]{8}-[0-9a-f-]{27,}(?=/|$)", "/{uuid}", p)
    return p[:200]


def device(ua: str | None) -> str:
    u = ua or ""
    os_ = next((n for k, n in (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Windows", "Windows"),
                               ("Mac OS", "Mac"), ("Linux", "Linux")) if k in u), "기타")
    br = next((n for k, n in (("SamsungBrowser", "삼성 인터넷"), ("Whale", "웨일"), ("Edg/", "Edge"), ("KAKAOTALK", "카카오톡"),
                              ("NAVER", "네이버"), ("Chrome", "Chrome"), ("Firefox", "Firefox"), ("Safari", "Safari")) if k in u), "")
    return f"{os_} {br}".strip()


def user_from_auth(db, authorization: str | None) -> tuple[int | None, int | None]:
    """요청의 로그인 토큰으로 (사용자 id, 컨설팅사 id). 로그인 전이거나 만료면 (None, None)."""
    if not authorization or not authorization.lower().startswith("bearer "):
        return None, None
    from ..models import AuthToken, User
    from ..security import _token_hash, user_cid

    row = db.get(AuthToken, _token_hash(authorization.split(" ", 1)[1].strip()))
    if not row:
        return None, None
    u = db.get(User, row.user_id)
    if not u:
        return None, None
    try:
        return u.id, user_cid(db, u)
    except Exception:  # noqa: BLE001
        return u.id, None


def _fp(*parts) -> str:
    return hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()[:40]


def record(kind: str, fp_parts: tuple, title: str, *, where: str | None = None, detail: str | None = None,
           context: dict | None = None, user_id: int | None = None, cid: int | None = None,
           authorization: str | None = None, at: dt.datetime | None = None) -> None:
    """오류 한 건을 묶음에 더한다. 어떤 경우에도 예외를 밖으로 내지 않는다."""
    if getattr(_busy, "on", False):
        return
    _busy.on = True
    try:
        from ..db import SessionLocal
        from ..models import MonitorEvent

        with SessionLocal() as db:
            if authorization and user_id is None:
                user_id, cid = user_from_auth(db, authorization)
            fp = _fp(*fp_parts)
            at = at or _now()
            for attempt in range(2):
                ev = db.query(MonitorEvent).filter(MonitorEvent.kind == kind, MonitorEvent.fingerprint == fp).first()
                if not ev:
                    ev = MonitorEvent(kind=kind, fingerprint=fp, title=clean(title), count=0, first_at=at, last_at=at,
                                      daily={}, by_consultancy={})
                    db.add(ev)
                ev.count = (ev.count or 0) + 1
                ev.last_at = max(ev.last_at or at, at)
                ev.title = clean(title)
                ev.where = (where or "")[:200] or None
                if detail:
                    ev.detail = clean(detail, 8000) if kind != "client" else str(detail)[:8000]
                ctx = dict(context or {})
                users = dict((ev.context or {}).get("users") or {})
                if user_id:
                    users[str(user_id)] = users.get(str(user_id), 0) + 1
                    users = dict(sorted(users.items(), key=lambda x: -x[1])[:20])
                ctx["users"] = users
                ev.context = ctx
                day = at.date().isoformat()
                daily = dict(ev.daily or {})
                daily[day] = daily.get(day, 0) + 1
                cutoff = (at.date() - dt.timedelta(days=DAILY_DAYS)).isoformat()
                ev.daily = {k: v for k, v in daily.items() if k >= cutoff}
                bc = dict(ev.by_consultancy or {})
                key = "platform" if cid == -1 else str(cid) if cid is not None else "none"  # -1: 플랫폼 관리자
                bc[key] = bc.get(key, 0) + 1
                ev.by_consultancy = bc
                if user_id:
                    ev.last_user_id = user_id
                if ev.resolved_at and at > ev.resolved_at:
                    ev.resolved_at, ev.resolved_by = None, None  # 해결로 표시한 뒤 다시 났다
                try:
                    db.commit()
                    break
                except IntegrityError:  # 같은 오류가 동시에 처음 기록된 경우
                    db.rollback()
                    if attempt:
                        raise
    except Exception:  # noqa: BLE001
        pass
    finally:
        _busy.on = False


def _app_frame(tb) -> str:
    """앱 코드 중 가장 안쪽 위치 (파일:함수). 같은 오류를 묶는 기준."""
    frames = [f for f in traceback.extract_tb(tb) if f.filename.startswith(APP_DIR)]
    if not frames:
        frames = traceback.extract_tb(tb)[-1:]
    if not frames:
        return ""
    f = frames[-1]
    return f"{Path(f.filename).name}:{f.name}"


def _trace(exc: BaseException) -> str:
    """추적 정보는 코드 위치만 (앱 바깥 라이브러리 줄은 줄여서)."""
    lines = []
    for f in traceback.extract_tb(exc.__traceback__):
        mine = f.filename.startswith(APP_DIR)
        name = f.filename[len(APP_DIR) - 3:] if mine else "…/" + "/".join(Path(f.filename).parts[-2:])
        lines.append(f'{"" if mine else "  "}{name}:{f.lineno} {f.name}' + (f"\n    {f.line}" if mine and f.line else ""))
    lines.append(f"{type(exc).__name__}: {clean(str(exc), 1000)}")
    return "\n".join(lines[-40:])


def record_exception(exc: BaseException, *, kind: str = "server", where: str | None = None,
                     context: dict | None = None, authorization: str | None = None,
                     user_id: int | None = None, cid: int | None = None) -> None:
    where = where or ""
    title = f"{type(exc).__name__}: {clean(str(exc), 200)}" if str(exc) else type(exc).__name__
    record(kind, (type(exc).__name__, where, _app_frame(exc.__traceback__)), title, where=where, detail=_trace(exc),
           context=context, authorization=authorization, user_id=user_id, cid=cid)


class MonitorMiddleware:
    """처리하지 못한 예외와 5xx 응답을 기록한다 (순수 ASGI: 응답 흐름을 건드리지 않음)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope.get("path", "").startswith("/api/"):
            return await self.app(scope, receive, send)
        status = {"code": 0}

        async def _send(msg):
            if msg["type"] == "http.response.start":
                status["code"] = msg["status"]
            await send(msg)

        t0 = time.monotonic()
        try:
            await self.app(scope, receive, _send)
        except Exception as e:
            self._done(scope, 500, t0, e)
            raise
        if status["code"] >= 500:
            self._done(scope, status["code"], t0, None)

    @staticmethod
    def _where(scope) -> str:
        route = scope.get("route")
        path = getattr(route, "path", None) or norm_path(scope.get("path"))
        return f'{scope.get("method", "")} {path}'

    def _done(self, scope, code: int, t0: float, exc: BaseException | None) -> None:
        headers = {k.decode().lower(): v.decode(errors="replace") for k, v in scope.get("headers", [])}
        where = self._where(scope)
        ctx = {"status": code, "ms": int((time.monotonic() - t0) * 1000), "device": device(headers.get("user-agent"))}
        auth = headers.get("authorization")
        if exc is not None:
            record_exception(exc, where=where, context=ctx, authorization=auth)
        else:
            record("server", ("status", code, where), f"응답 {code}", where=where, context=ctx, authorization=auth)


def record_validation(request, errors: list[dict]) -> None:
    """422: 화면이 보낸 요청이 서버가 기대한 모양과 다를 때 (화면·서버 버전 차이 등). 입력값은 남기지 않는다."""
    route = request.scope.get("route")
    where = f'{request.method} {getattr(route, "path", None) or norm_path(request.url.path)}'
    fields = sorted({".".join(str(x) for x in e.get("loc", ())) + f' ({e.get("type", "")})' for e in errors})[:10]
    record("request", (where, *fields), "요청 형식이 맞지 않음: " + ", ".join(fields), where=where,
           context={"status": 422, "device": device(request.headers.get("user-agent"))},
           authorization=request.headers.get("authorization"))


class LogHandler(logging.Handler):
    """앱 로그의 ERROR(주로 백그라운드 작업)를 기록. 요청 중 예외는 미들웨어가 따로 기록하므로 uvicorn 로그는 뺀다."""

    def __init__(self):
        super().__init__(level=logging.ERROR)

    def emit(self, rec: logging.LogRecord) -> None:
        if not (rec.name.startswith("bansuk") or rec.name.startswith("app")) or rec.name == log.name:
            return
        msg = clean(rec.getMessage(), 200)
        if rec.exc_info and rec.exc_info[1] is not None:
            e = rec.exc_info[1]
            if getattr(e, "_monitored", False):  # track()가 이미 기록했다
                return
            record("job", (rec.name, msg, type(e).__name__, _app_frame(e.__traceback__)),
                   f"{msg}: {type(e).__name__}: {clean(str(e), 150)}", where=rec.name, detail=_trace(e))
        else:
            record("job", (rec.name, msg), msg, where=rec.name)


def install_log_handler() -> None:
    root = logging.getLogger()
    if not any(isinstance(h, LogHandler) for h in root.handlers):
        root.addHandler(LogHandler())


# ---------- 백그라운드 작업 ----------

JOBS = {
    "reminders": {"label": "접종 알림 반복", "every_s": 30 * 60},
    "references": {"label": "비교 기준·농장별 모델 계산", "every_s": 24 * 3600},
    "advice": {"label": "아침 조언 만들기", "every_s": 24 * 3600},
    "startup": {"label": "서버 시작 준비", "every_s": None},
    "official": {"label": "공식 가축전염병 발생 받기", "every_s": 3 * 3600},
}


@contextmanager
def track(name: str):
    """with track("references"): ...  — 시작·성공·실패와 걸린 시간을 남긴다. 예외는 그대로 다시 던진다."""
    from ..db import SessionLocal
    from ..models import JobStatus

    t0 = time.monotonic()
    started = _now()

    def save(ok: bool, err: BaseException | None = None):
        try:
            with SessionLocal() as db:
                j = db.get(JobStatus, name) or JobStatus(name=name, runs=0, failures=0)
                db.add(j)
                j.last_started_at = started
                j.runs = (j.runs or 0) + 1
                j.last_duration_ms = int((time.monotonic() - t0) * 1000)
                if ok:
                    j.last_ok_at = _now()
                else:
                    j.failures = (j.failures or 0) + 1
                    j.last_error_at = _now()
                    j.last_error = f"{type(err).__name__}: {clean(str(err), 400)}"
                db.commit()
        except Exception:  # noqa: BLE001
            pass

    try:
        yield
    except Exception as e:
        save(False, e)
        record_exception(e, kind="job", where=f"job:{name}")
        try:
            e._monitored = True  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass
        raise
    save(True)


def prune(db) -> int:
    from ..models import MonitorEvent

    cut = _now() - dt.timedelta(days=KEEP_DAYS)
    n = db.query(MonitorEvent).filter(MonitorEvent.last_at < cut).delete(synchronize_session=False)
    db.commit()
    return n
