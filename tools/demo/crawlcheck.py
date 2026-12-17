"""정적 데모를 링크 따라 돌며: 빠진 응답, 로그인 화면, 빈 화면, 404 를 모은다."""
import asyncio, json, sys
from urllib.parse import urlparse
from playwright.async_api import async_playwright
B = "http://localhost:8200"
MAX = int(sys.argv[1]) if len(sys.argv) > 1 else 80
async def run(p, role):
    b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
    page = await (await b.new_context(viewport={"width": 1500, "height": 950})).new_page()
    bad = []
    page.on("response", lambda r: bad.append(f"HTTP{r.status} {urlparse(r.url).path}") if r.status >= 400 and "localhost:8200" in r.url else None)
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)[:160]))
    await page.goto(B + "/demopage/")
    await page.evaluate("(r) => { localStorage.setItem('demo.role', r); localStorage.setItem('demo.ok', '6ee07bb2451f9f7bf8a0904f228a20dd28b0dbacb38ec4d5982bdd0e210b9acd'); }", role)
    seen, queue, per, out = set(), ["/demopage/"], {}, {}
    n = 0
    while queue and n < MAX:
        path = queue.pop(0)
        if path in seen: continue
        seen.add(path); n += 1
        bad.clear(); errs.clear()
        try:
            await page.goto(B + path, wait_until="domcontentloaded", timeout=20000)
        except Exception as e:
            out[path] = "goto " + str(e)[:80]; continue
        await page.wait_for_timeout(2500)
        info = await page.evaluate("""() => ({miss: window.__demoMiss || [], login: !!document.querySelector('.auth, form:not(#demo-gate-form) input[type=password]'),
            text: (document.body.innerText || '').trim().length, url: location.pathname + location.search,
            links: [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))})""")
        probs = []
        if info["login"]: probs.append("LOGIN")
        if info["text"] < 50: probs.append("BLANK")
        if info["miss"]: probs.append("miss:" + ",".join(m.split("|",1)[1] for m in info["miss"][:4]))
        if bad: probs.append(" ".join(sorted(set(bad))[:4]))
        if errs: probs.append("err:" + errs[0])
        if not info["url"].startswith("/demopage"): probs.append("LEFT " + info["url"])
        if probs: out[path] = " | ".join(probs)
        for h in info["links"]:
            if not h or not h.startswith("/demopage/") or "/_next/" in h or "demo-data" in h: continue
            u = urlparse(h); key = u.path
            c = per.get(key, 0)
            if h in seen or h in queue or (u.query and c >= 3): continue
            per[key] = c + 1; queue.append(h)
    await b.close()
    print(sorted({urlparse(x).path for x in seen}))
    return n, out
async def main():
    async with async_playwright() as p:
        for role in (sys.argv[2].split(",") if len(sys.argv) > 2 else ["farm_owner", "admin", "bansuk_vet"]):
            n, out = await run(p, role)
            print(f"== {role}: {n} pages, {len(out)} with problems")
            for k, v in out.items(): print("  ", k, "→", v)
asyncio.run(main())
