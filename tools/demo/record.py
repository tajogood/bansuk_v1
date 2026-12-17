"""가상 자료 서버(:8100)의 화면을 역할별로 돌며 /api 응답을 모두 받아 둔다 → demo-data/index.json + r/*

python3 record.py [max_pages_per_role]
"""
import asyncio

async def scroll(page):
    try:
        h = await page.evaluate("() => document.body.scrollHeight")
        y = 0
        while y < h:
            y += 700
            await page.evaluate(f"window.scrollTo(0, {y})")
            await page.wait_for_timeout(350)
            h = await page.evaluate("() => document.body.scrollHeight")
        await page.wait_for_timeout(1200)
        await page.evaluate("window.scrollTo(0, 0)")
    except Exception:
        pass

import hashlib
import json
import os
import re
import sys
from urllib.parse import parse_qsl, urlencode, urlparse, quote

from playwright.async_api import async_playwright

BASE = "http://localhost:8100"
OUT = "/home/claude/demo_work/demo-data"
TOK = json.load(open("/home/claude/demo_work/toks.json"))
ROLES = ["farm_owner", "admin", "bansuk_vet"]
MAX = int(sys.argv[1]) if len(sys.argv) > 1 else 140
CAP = {"default": 6, "/lab/": 30, "/": 12, "/flock-card/": 12, "/cases/": 10, "/sero/": 4, "/report/": 6}
SKIP = re.compile(r"^/(api|_next|fonts)/|logout|\.(png|svg|jpg|xlsx|csv|zip|pdf)$")

index: dict[str, dict] = {}
os.makedirs(f"{OUT}/r", exist_ok=True)


def norm_query(q: str) -> str:
    ps = sorted(parse_qsl(q, keep_blank_values=True))
    return ("?" + "&".join(f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in ps)) if ps else ""


def fnv(s: str) -> str:
    h = 2166136261
    for ch in s:  # JS charCodeAt 와 같게 UTF-16 단위로
        for unit in (ch.encode("utf-16-le")[i:i + 2] for i in range(0, len(ch.encode("utf-16-le")), 2)):
            h ^= int.from_bytes(unit, "little")
            h = (h * 16777619) & 0xFFFFFFFF
    return format(h, "x")


async def crawl(p, role, mobile=False, pages_only=None):
    b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
    vp = {"width": 390, "height": 844} if mobile else {"width": 1500, "height": 950}
    ctx = await b.new_context(viewport=vp, device_scale_factor=1, is_mobile=mobile, has_touch=mobile)
    page = await ctx.new_page()
    pending = []

    async def keep(resp):
        u = urlparse(resp.url)
        if not u.path.startswith("/api/") or u.path == "/api/monitor/report":
            return
        req = resp.request
        try:
            body = await resp.body()
        except Exception:
            return
        tail = "" if req.method == "GET" else "#" + fnv(req.post_data or "")
        key = f"{role}|{req.method} {u.path}{norm_query(u.query)}{tail}"
        ct = (resp.headers.get("content-type") or "application/octet-stream").split(";")[0]
        ext = {"application/json": "json", "image/jpeg": "jpg", "image/png": "png", "text/csv": "csv"}.get(ct, "bin")
        name = hashlib.sha1(body).hexdigest()[:16] + "." + ext
        with open(f"{OUT}/r/{name}", "wb") as fh:
            fh.write(body)
        if key not in index or resp.status < 400:
            index[key] = {"f": name, "t": ct, "s": resp.status}

    page.on("response", lambda r: pending.append(asyncio.ensure_future(keep(r))))
    await page.goto(BASE + "/")
    me = await page.evaluate("async (t) => (await fetch('/api/me', {headers: {Authorization: 'Bearer ' + t}})).json()", TOK[role])
    sess = {"token": TOK[role], **me}
    await page.evaluate("""(s) => { localStorage.setItem('bansuk.session', JSON.stringify(s)); localStorage.setItem('bansuk_lang','ko');
                             localStorage.setItem('bansuk_theme','light'); }""", sess)
    seen, queue, per = set(), list(pages_only or ["/"]), {}
    n = 0
    while queue and n < MAX:
        path = queue.pop(0)
        if path in seen:
            continue
        seen.add(path)
        n += 1
        try:
            await page.goto(BASE + path, wait_until="load", timeout=30000)
        except Exception:
            pass
        await page.wait_for_timeout(2600)
        await scroll(page)
        # 탭·보기 전환 단추 (저장·삭제 단추는 누르지 않는다)
        for sel in ["[role=tab]:not([aria-selected=true])", ".pc-seg button[aria-pressed=false]"]:
            try:
                els = await page.query_selector_all(sel)
            except Exception:
                els = []
            for el in els[:10]:
                try:
                    if await el.is_visible():
                        await el.click(timeout=1500)
                        await page.wait_for_timeout(500)
                except Exception:
                    pass
        await page.wait_for_timeout(600)
        if pages_only:
            continue
        hrefs = await page.evaluate("() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))")
        for h in hrefs:
            if not h or not h.startswith("/") or h.startswith("//") or SKIP.search(urlparse(h).path):
                continue
            u = urlparse(h)
            key = u.path
            if len(key) > 1 and not key.endswith("/"):
                key += "/"
            full = key + (("?" + u.query) if u.query else "")
            if full in seen or full in queue:
                continue
            cnt = per.get(key, 0)
            if cnt >= CAP.get(key, CAP["default"]) and u.query:
                continue
            per[key] = cnt + 1
            queue.append(full)
    await asyncio.gather(*pending, return_exceptions=True)
    print(role, "mobile" if mobile else "", "pages", n, "left", len(queue), "records", len(index))
    await b.close()
    return sess


async def main():
    sessions = {}
    async with async_playwright() as p:
        for r in ROLES:
            s = await crawl(p, r)
            sessions[r] = {**s, "token": "demo"}
        await crawl(p, "farm_owner", mobile=True, pages_only=["/", "/records/", "/cases/", "/shipping/", "/biosec/", "/lab/", "/settings/"])
    json.dump({"map": index}, open(f"{OUT}/index.json", "w"), ensure_ascii=False)
    json.dump(sessions, open("/home/claude/demo_work/sessions.json", "w"), ensure_ascii=False)
    print("total", len(index))


asyncio.run(main())
