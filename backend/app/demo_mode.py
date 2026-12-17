"""'농장 데모 둘러보기': 가상 자료만 든 따로 된 DB로 요청을 돌린다.

- 데모는 실제 DB와 완전히 떨어진 별도 DB(DEMO_DATABASE_URL)와 별도 파일 폴더(DEMO_STORAGE_DIR)를 쓴다.
  실제 농장 자료를 읽거나 바꿀 길이 없고, 실제 계정 화면에 데모 농장이 나오지도 않는다.
- 데모 로그인 토큰은 'demo_' 로 시작한다. 그런 토큰(또는 서명에 demo가 든 사진 주소)으로 온 요청만 데모 DB로 간다.
- 데모에서는 저장하는 요청을 막는다 (둘러보기 전용). 데모 DB는 매일 새로 만든다 (app.demo_static).
"""
from __future__ import annotations

import contextvars
import os

TOKEN_PREFIX = "demo_"
_demo: contextvars.ContextVar[bool] = contextvars.ContextVar("demo", default=False)


def url() -> str | None:
    return os.environ.get("DEMO_DATABASE_URL") or None


def enabled() -> bool:
    return bool(url())


def is_demo() -> bool:
    return _demo.get()


def set_demo(on: bool):
    return _demo.set(on)


def reset(token) -> None:
    _demo.reset(token)


def sig_tag() -> str:
    """서명 주소(사진 등)에 섞는 표시: 데모 주소는 실제 서버 자료에, 실제 주소는 데모에 쓸 수 없게."""
    return "demo:" if is_demo() else ""


def url_suffix() -> str:
    return "&demo=1" if is_demo() else ""


# 데모에서도 되는 쓰기: 로그아웃, 알림 읽음, 내 화면 배치(하루 뒤 다시 만들어짐)
WRITE_OK = ("/api/auth/logout", "/api/notifications", "/api/demo/")


def request_is_demo(authorization: str | None, query_demo: str | None) -> bool:
    if not enabled():
        return False
    tok = (authorization or "").removeprefix("Bearer ").strip()
    return tok.startswith(TOKEN_PREFIX) or query_demo == "1"


class DemoMiddleware:
    """데모 토큰(또는 데모 서명 주소)으로 온 요청은 데모 DB로 돌리고, 저장하는 요청은 막는다. 가장 바깥에 둔다."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not enabled():
            return await self.app(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        from urllib.parse import parse_qs

        q = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        demo = request_is_demo(headers.get("authorization"), (q.get("demo") or [None])[0])
        if not demo:
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        if scope.get("method") not in ("GET", "HEAD", "OPTIONS") and path.startswith("/api/") and not path.startswith(WRITE_OK):
            import json

            lang = headers.get("accept-language", "")
            msg = "This is a demo, so changes are not saved" if lang.lower().startswith("en") else "데모 화면이라 저장하지 않습니다"
            body = json.dumps({"detail": msg}, ensure_ascii=False).encode()
            await send({"type": "http.response.start", "status": 403,
                        "headers": [(b"content-type", b"application/json; charset=utf-8"), (b"content-length", str(len(body)).encode())]})
            await send({"type": "http.response.body", "body": body})
            return
        tok = set_demo(True)
        try:
            return await self.app(scope, receive, send)
        finally:
            reset(tok)
