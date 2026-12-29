"""계정별 표시 이름 가리기 (시연용 계정에서 농장·지역이 드러나지 않게).

User.display_aliases = {
    "replace": {"가나그룹": "XX그룹", "논산농장": "S농장", "충남 논산": "", "nonsan": "S", ...},
    "mask": ["address", "owner_name", "farm_no", "egg_code", "lat", "lng"],
}

- 응답(JSON·CSV): 그 계정에 나가는 글자에서 실제 이름을 보일 이름으로 바꾸고, mask 칸은 '비공개'(좌표는 null)로.
- 요청(JSON): 거꾸로 바꿔서 저장한다. 화면에 보인 'S농장'을 그대로 저장해도 실제 이름이 바뀌지 않는다.
  '비공개'인 칸은 요청에서 빼서 원래 값을 지킨다.
- 실제 데이터는 바꾸지 않는다. 다른 계정(반석 등)에는 실제 이름이 그대로 보인다.
"""
from __future__ import annotations

import json
import time
from typing import Any

MASKED = "비공개"
_cache: dict[str, tuple[float, dict | None]] = {}
TTL = 30.0


def lookup_by_token(token: str) -> dict | None:
    """로그인 토큰 → 그 계정의 가리기 설정 (30초 캐시)."""
    from ..db import SessionLocal
    from ..models import AuthToken, User
    from ..security import _token_hash

    h = _token_hash(token)
    hit = _cache.get(h)
    if hit and time.time() - hit[0] < TTL:
        return hit[1]
    db = SessionLocal()
    try:
        row = db.get(AuthToken, h)
        u = db.get(User, row.user_id) if row else None
        val = _normalize(u.display_aliases) if u else None
        if u:
            val = _with_brand(_with_codes(db, u, val), _consultancy_name(db, u))
    finally:
        db.close()
    if len(_cache) > 5000:
        _cache.clear()
    _cache[h] = (time.time(), val)
    return val


def _normalize(raw: dict | None) -> dict | None:
    if not raw or not (raw.get("replace") or raw.get("mask")):
        return None
    rep = {k: v for k, v in (raw.get("replace") or {}).items() if k}
    # 긴 이름부터 바꾼다 ('논산농장'을 '논산'보다 먼저)
    fwd = sorted(rep.items(), key=lambda kv: -len(kv[0]))
    # 거꾸로 바꾸기는 3글자 이상 이름만 ('S' 같은 짧은 글자가 메모의 다른 글자를 바꾸지 않도록)
    back = sorted(((v, k) for k, v in rep.items() if v and len(v) >= 3), key=lambda kv: -len(kv[0]))
    return {"fwd": fwd, "back": back, "mask": set(raw.get("mask") or [])}


BRAND = "반석"


def _consultancy_name(db, u) -> str | None:
    from ..models import Consultancy
    from ..security import user_cid

    cid = user_cid(db, u)
    c = db.get(Consultancy, cid) if cid and cid > 0 else None
    return c.name if c else None


def _batchim(word: str) -> bool:
    ch = word[-1:] or " "
    code = ord(ch) - 0xAC00
    return 0 <= code < 11172 and code % 28 != 0


def brand_pairs(name: str) -> list[tuple[str, str]]:
    """시스템 문구의 처음 회사 이름(반석)을 그 사람 컨설팅사 이름으로. 조사는 받침에 맞춘다."""
    b = _batchim(name)
    pairs = [(f"{BRAND}엘티씨 · {BRAND}가금진료", name), (f"{BRAND}엘티씨 / {BRAND}가금진료", name), (f"{BRAND}엘티씨", name),
             (f"{BRAND}가금진료", name), (f"{BRAND}LTC", name), ("Bansuk LTC", name), ("Bansuk", name)]
    for josa_b, josa_n in (("이", "가"), ("은", "는"), ("을", "를"), ("과", "와")):
        pairs.append((f"{BRAND}{josa_b} ", f"{name}{josa_b if b else josa_n} "))
    pairs.append((f"{BRAND}으로", f"{name}{'으로' if b else '로'}"))
    pairs.append((BRAND, name))
    return pairs


def _with_codes(db, u, al: dict | None) -> dict | None:
    """계군 고유번호 앞의 농장 약칭도 가린다: 이름이 가려지는 농장이면 가린 이름으로 만든 약칭으로."""
    if not al or not al["fwd"]:
        return al
    from ..models import Farm
    from ..security import user_cid
    from .flockcode import short_farm

    pairs, shown_codes = [], set()
    for name, code in db.query(Farm.name, Farm.code).filter(Farm.consultancy_id == user_cid(db, u), Farm.code.isnot(None)):
        shown = _sub(name, al["fwd"])
        if shown != name:
            c = short_farm(shown)
            shown_codes.add(c)
            pairs.append((f"{code}-", f"{c}-"))
            if len(code) >= 2:
                pairs.append((code, c))
    names = {a for a, _ in al["fwd"]}
    return {**al, "codes": shown_codes, "fwd": sorted(al["fwd"] + [p for p in pairs if p[0] not in names], key=lambda kv: -len(kv[0]))}


def _with_brand(al: dict | None, name: str | None) -> dict | None:
    """처음 회사가 아닌 컨설팅사 계정이면 응답의 회사 이름을 바꾼다 (요청은 그대로)."""
    if not name or name == BRAND:
        return al
    al = al or {"fwd": [], "back": [], "mask": set()}
    return {**al, "fwd": al["fwd"] + brand_pairs(name)}


def _sub(s: str, pairs: list[tuple[str, str]]) -> str:
    for a, b in pairs:
        if a in s:
            s = s.replace(a, b)
    return s


def outgoing(obj: Any, al: dict) -> Any:
    if isinstance(obj, str):
        return _sub(obj, al["fwd"])
    if isinstance(obj, list):
        return [outgoing(x, al) for x in obj]
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            nk = _sub(k, al["fwd"]) if isinstance(k, str) else k
            if k in al["mask"] and v not in (None, ""):
                out[nk] = None if isinstance(v, (int, float)) else MASKED
            else:
                out[nk] = outgoing(v, al)
        return out
    return obj


def incoming(obj: Any, al: dict) -> Any:
    if isinstance(obj, str):
        return _sub(obj, al["back"])
    if isinstance(obj, list):
        return [incoming(x, al) for x in obj]
    if isinstance(obj, dict):
        # '비공개'로 보인 칸은 보내지 않은 것으로 (원래 값을 지킨다)
        # 가린 농장 약칭도 그대로 돌아오면 보내지 않은 것으로 (짧은 글자라 거꾸로 바꾸지 않는다)
        return {k: incoming(v, al) for k, v in obj.items()
                if not (k in al["mask"] and v == MASKED) and not (k == "code" and isinstance(v, str) and v in al.get("codes", ()))}
    return obj


class AliasMiddleware:
    """가리기 설정이 있는 계정의 /api 요청·응답만 바꾼다. 나머지는 그대로 통과."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        auth = headers.get(b"authorization", b"").decode("latin-1")
        token = auth.split(" ", 1)[1].strip() if auth.lower().startswith("bearer ") else None
        al = lookup_by_token(token) if token else None
        is_login = scope["path"] == "/api/auth/login"
        if not al and not is_login:
            return await self.app(scope, receive, send)

        # 요청: JSON 이면 거꾸로 바꿔서 넘긴다
        if al and scope["method"] in ("POST", "PUT", "PATCH") and b"json" in headers.get(b"content-type", b""):
            chunks = []
            while True:
                msg = await receive()
                chunks.append(msg.get("body", b""))
                if not msg.get("more_body"):
                    break
            body = b"".join(chunks)
            try:
                body = json.dumps(incoming(json.loads(body), al), ensure_ascii=False).encode()
            except (ValueError, UnicodeDecodeError):
                pass
            sent = False

            async def replay():
                nonlocal sent
                if not sent:
                    sent = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return await receive()

            receive_ = replay
            scope = dict(scope)
            scope["headers"] = [(k, v) for k, v in scope["headers"] if k.lower() != b"content-length"] + [
                (b"content-length", str(len(body)).encode())]
        else:
            receive_ = receive

        start: dict = {}
        parts: list[bytes] = []

        async def send_(msg):
            if msg["type"] == "http.response.start":
                start.update(msg)
                return
            if msg["type"] != "http.response.body":
                return await send(msg)
            parts.append(msg.get("body", b""))
            if msg.get("more_body"):
                return
            body = b"".join(parts)
            hs = list(start.get("headers", []))
            ctype = next((v for k, v in hs if k.lower() == b"content-type"), b"")
            use = al
            try:
                if b"json" in ctype:
                    data = json.loads(body)
                    if is_login and not use and isinstance(data, dict) and data.get("token"):
                        use = lookup_by_token(data["token"])
                    if use:
                        body = json.dumps(outgoing(data, use), ensure_ascii=False).encode()
                elif use and (b"text/csv" in ctype or b"text/plain" in ctype):
                    body = _sub(body.decode("utf-8"), use["fwd"]).encode("utf-8")
            except (ValueError, UnicodeDecodeError):
                pass
            hs = [(k, v) for k, v in hs if k.lower() != b"content-length"] + [(b"content-length", str(len(body)).encode())]
            await send({**start, "headers": hs})
            await send({"type": "http.response.body", "body": body, "more_body": False})

        await self.app(scope, receive_, send_)
