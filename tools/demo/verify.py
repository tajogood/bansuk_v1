"""정적 데모(:8200/demopage)를 역할별로 돌며 빠진 응답·화면 오류를 모은다. python3 verify.py [shots]"""
import asyncio, json, sys
from urllib.parse import urlparse
from playwright.async_api import async_playwright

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
B = "http://localhost:8200/demopage"
idx = json.load(open("/home/claude/demo_work/demo-data/index.json"))["map"]
SHOTS = len(sys.argv) > 1
CUSTOM = json.loads(sys.argv[2]) if len(sys.argv) > 2 else None
async def run(p, role, paths):
    b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
    ctx = await b.new_context(viewport={"width": 1500, "height": 950})
    page = await ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)[:200]))
    await page.goto(B + "/")
    await page.evaluate("(r) => localStorage.setItem('demo.role', r)", role)
    miss = set()
    for path in paths:
        await page.goto(B + path, wait_until="load")
        await page.wait_for_timeout(2500)
        await scroll(page)
        m = await page.evaluate("() => window.__demoMiss || []")
        miss |= set(m)
        if SHOTS:
            await page.screenshot(path=f"/tmp/shots/v_{role}_{path.strip('/').replace('/','_').replace('?','_') or 'home'}.png", full_page=True)
    await b.close()
    return miss, errs
async def main():
    pages = {}
    for k in idx:
        pass
    by_role = {"farm_owner": ["/", "/records/", "/stats/", "/flocks/", "/cases/", "/shipping/", "/biosec/", "/lab/", "/settings/", "/upload/", "/exec/", "/flock-status/"],
               "admin": ["/", "/group/", "/epidemic/", "/vaccines/", "/lab/", "/desk/", "/sero/", "/cases/", "/analysis/", "/benchmark/", "/admin/", "/opinion-engine/", "/photos/", "/references/"],
               "bansuk_vet": ["/", "/lab/", "/cases/", "/vaccination/"]}
    if CUSTOM:
        by_role = CUSTOM
    async with async_playwright() as p:
        for role, paths in by_role.items():
            miss, errs = await run(p, role, paths)
            print(role, "miss", len(miss)); [print("  ", m) for m in sorted(miss)[:40]]
            print("  errors", errs[:5])
asyncio.run(main())
