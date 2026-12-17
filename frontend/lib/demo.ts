/**
 * 정적 데모 모드 (NEXT_PUBLIC_DEMO=1 로 빌드할 때만 켜짐).
 *
 * 서버 없이 GitHub Pages 같은 곳에서 화면을 보여 주려고, 미리 가상 자료 서버에서 받아 둔 응답(public/demo-data)을
 * fetch 대신 돌려준다. 저장·변경 요청은 막고 안내만 한다. 시계는 자료를 받은 날로 고정한다.
 * 보통 빌드에서는 아무 일도 하지 않는다.
 */
import { BASE, withBase } from "./base";

export const DEMO = process.env.NEXT_PUBLIC_DEMO === "1";
// 자료를 받은 날·역할별 로그인 정보: demo-data/meta.json (화면이 뜨기 전에 필요해 동기로 읽는다)
let META: { now?: string; sessions?: Record<string, Record<string, unknown>> } | null = null;
function meta() {
  if (META) return META;
  META = {};
  if (!DEMO || typeof window === "undefined") return META;
  try {
    const x = new XMLHttpRequest();
    x.open("GET", withBase(`/demo-data/meta.json?v=${BUILD}`), false);
    x.send();
    if (x.status === 200) META = JSON.parse(x.responseText);
  } catch {
    /* 없음 */
  }
  // 파일을 못 받으면(배포 중 등) 빌드에 넣어 둔 값으로: 로그인 화면이 뜨지 않게
  if (!META?.sessions) {
    try {
      META = JSON.parse(process.env.NEXT_PUBLIC_DEMO_META ?? "{}");
    } catch {
      META = {};
    }
  }
  return META!;
}
const ROLE_KEY = "demo.role";
const BUILD = process.env.NEXT_PUBLIC_DEMO_BUILD ?? "0";
const SESSION_KEY = "bansuk.session";

type Entry = { f: string; t: string; s: number };
type Index = { map: Record<string, Entry> };

export const DEMO_ROLES: { role: string; label: string }[] = [
  { role: "farm_owner", label: "농장주" },
  { role: "admin", label: "컨설팅사 대표" },
  { role: "bansuk_vet", label: "수의사" },
];

function sessions(): Record<string, Record<string, unknown>> {
  return meta().sessions ?? {};
}

export function demoRole(): string {
  try {
    const r = localStorage.getItem(ROLE_KEY);
    if (r && sessions()[r]) return r;
  } catch {
    /* 저장소 없음 */
  }
  return "farm_owner";
}

export function demoSession(): Record<string, unknown> | null {
  return sessions()[demoRole()] ?? null;
}

export function setDemoRole(role: string) {
  try {
    localStorage.setItem(ROLE_KEY, role);
    localStorage.setItem(SESSION_KEY, JSON.stringify(sessions()[role]));
  } catch {
    /* 저장소 없음 */
  }
  window.location.href = withBase("/");
}

// ---------------------------------------------------------------- 응답 찾기

function normQuery(u: URL): string {
  const ps = [...u.searchParams.entries()].sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1));
  return ps.length ? "?" + ps.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&") : "";
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

let indexP: Promise<Index> | null = null;
function index(real: typeof fetch): Promise<Index> {
  if (!indexP) indexP = real(withBase(`/demo-data/index.json?v=${BUILD}`)).then((r) => r.json()).catch(() => ({ map: {} }));
  return indexP;
}

function bodyText(init?: RequestInit): string {
  const b = init?.body;
  return typeof b === "string" ? b : "";
}

/** 같은 경로의 기록 중 가장 비슷한 쿼리 (날짜 값이 달라도 같은 이름의 값을 많이 맞춘 것). */
function closest(map: Record<string, Entry>, prefix: string, u: URL): Entry | null {
  let best: [number, Entry] | null = null;
  const want = new URLSearchParams(u.search);
  for (const k of Object.keys(map)) {
    if (!k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    if (rest && !rest.startsWith("?")) continue;
    const got = new URLSearchParams(rest.slice(1));
    let score = 0;
    want.forEach((v, key) => {
      if (got.get(key) === v) score += 3;
      else if (got.has(key)) score += 1;
    });
    got.forEach((_, key) => {
      if (!want.has(key)) score -= 1;
    });
    if (!best || score > best[0]) best = [score, map[k]];
  }
  return best ? best[1] : null;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function answer(real: typeof fetch, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(url, window.location.href);
  const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
  if (u.pathname === "/api/monitor/report") return new Response(null, { status: 204 });
  const { map } = await index(real);
  const role = demoRole();
  const path = u.pathname;
  const tail = method === "GET" ? "" : `#${hash(bodyText(init))}`;
  const keys = [`${role}|${method} ${path}${normQuery(u)}${tail}`];
  let e: Entry | null = null;
  for (const k of keys) if (map[k]) e = map[k];
  if (!e && method === "GET") {
    e = closest(map, `${role}|GET ${path}`, u);
    if (!e) for (const r of DEMO_ROLES) if (!e && r.role !== role) e = map[`${r.role}|GET ${path}${normQuery(u)}`] ?? null; // 다른 역할 자료가 있을 때만
  }
  if (!e) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((window as any).__demoMiss ??= []).push(`${role}|${method} ${path}${normQuery(u)}${tail}`);
    if (method !== "GET") return json(403, { detail: "데모 화면에서는 저장하거나 바꿀 수 없습니다." });
    return json(404, { detail: "데모에 준비되지 않은 자료입니다." });
  }
  const r = await real(withBase(`/demo-data/r/${e.f}`));
  if (e.t === "application/json") {
    // 응답 속 사진 주소("/api/photos/…")는 받아 둔 정적 파일 주소로 바꿔, 그림이 서버를 찾지 않게
    const txt = (await r.text()).replace(/"(\/api\/[^"\s]+)"/g, (m, p: string) => {
      const pu = new URL(p, window.location.origin);
      const hit = map[`${role}|GET ${pu.pathname}${normQuery(pu)}`];
      return hit && hit.t.startsWith("image/") ? JSON.stringify(withBase(`/demo-data/r/${hit.f}`)) : m;
    });
    return new Response(txt, { status: e.s, headers: { "content-type": e.t } });
  }
  const buf = await r.arrayBuffer();
  return new Response(e.s === 204 ? null : buf, { status: e.s, headers: { "content-type": e.t } });
}

// ---------------------------------------------------------------- 설치

function fixClock() {
  const fixed = Date.parse(meta().now ?? "");
  if (!fixed) return;
  const Real = Date;
  const delta = fixed - Real.now();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const D: any = function (this: unknown, ...a: unknown[]) {
    if (!(this instanceof D)) return new Real(Real.now() + delta).toString();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return a.length ? new (Real as any)(...a) : new Real(Real.now() + delta);
  };
  D.prototype = Real.prototype;
  D.now = () => Real.now() + delta;
  D.parse = Real.parse;
  D.UTC = Real.UTC;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).Date = D;
}

/** 하위 경로가 빠진 내부 주소 ("/exec/?farm=1") */
function needsBase(h: string | null): h is string {
  return !!h && h.startsWith("/") && !h.startsWith("//") && !(h === BASE || h.startsWith(BASE + "/"));
}

/** 누르는 순간 주소를 고친다: 화면이 다 뜨기 전이나 뒤로 가기로 돌아온 직후에 눌러도 하위 경로가 빠지지 않게. */
function guardClicks() {
  const onClick = (ev: MouseEvent) => {
    if (ev.defaultPrevented || (ev.button !== 0 && ev.button !== 1)) return;
    const a = (ev.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || a.hasAttribute("download")) return;
    const h = a.getAttribute("href");
    if (!needsBase(h)) return;
    ev.preventDefault();
    const url = withBase(h);
    if (ev.button === 1 || ev.ctrlKey || ev.metaKey || ev.shiftKey || a.target === "_blank") window.open(url, "_blank");
    else window.location.assign(url);
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("auxclick", onClick, true);
}

/** <img src="/api/…"> (부검 사진 등)도 받아 둔 응답으로 */
function fixImages(real: typeof fetch) {
  const done = new WeakMap<Element, string>();
  const fix = (img: Element) => {
    const src = img.getAttribute("src");
    if (!src || !src.startsWith("/api/") || done.get(img) === src) return;
    done.set(img, src);
    answer(real, src).then(async (r) => {
      if (!r.ok) return;
      const url = URL.createObjectURL(await r.blob());
      if (img.getAttribute("src") === src) {
        done.set(img, url);
        img.setAttribute("src", url);
      }
    }).catch(() => {});
  };
  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === "attributes" && m.target instanceof Element && m.target.tagName === "IMG") fix(m.target);
      m.addedNodes.forEach((n) => {
        if (n instanceof Element) {
          if (n.tagName === "IMG") fix(n);
          n.querySelectorAll?.("img[src^='/api/']").forEach(fix);
        }
      });
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  document.querySelectorAll("img[src^='/api/']").forEach(fix);
}

function fixLinks() {
  // 화면 코드의 "/records/" 같은 주소를 하위 경로(/demopage/records/)로 바꾼다
  const fix = (a: Element) => {
    const h = a.getAttribute("href");
    if (needsBase(h)) a.setAttribute("href", withBase(h));
  };
  const scan = (root: ParentNode) => root.querySelectorAll?.("a[href^='/']").forEach(fix);
  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === "attributes" && m.target instanceof Element && m.target.tagName === "A") fix(m.target);
      m.addedNodes.forEach((n) => {
        if (n instanceof Element) {
          if (n.tagName === "A") fix(n);
          scan(n);
        }
      });
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["href"] });
  scan(document);
}

/** 비밀번호 화면: 맞으면 창(탭)을 닫기 전까지는 다시 묻지 않는다 */
function gate() {
  const want = process.env.NEXT_PUBLIC_DEMO_PASS_SHA ?? "";
  if (!want) return;
  try {
    localStorage.removeItem("demo.ok"); // 예전처럼 영구 저장된 표시는 지운다
  } catch {
    /* 없음 */
  }
  document.addEventListener("submit", async (ev) => {
    const f = ev.target as HTMLFormElement;
    if (f.id !== "demo-gate-form") return;
    ev.preventDefault();
    const inp = document.getElementById("demo-gate-pass") as HTMLInputElement | null;
    const err = document.getElementById("demo-gate-err");
    const v = (inp?.value ?? "").trim();
    let hex = "";
    try {
      const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
      hex = [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
    } catch {
      /* 보안 연결이 아니면 계산 못 함 */
    }
    if (hex === want) {
      try {
        sessionStorage.setItem("demo.ok", want);
      } catch {
        /* 없음 */
      }
      document.documentElement.classList.add("demo-ok");
    } else {
      if (err) err.textContent = "비밀번호가 맞지 않습니다.";
      inp?.select();
    }
  }, true);
}

function coverOff(): boolean {
  try {
    return localStorage.getItem("demo.coverOff") === "1";
  } catch {
    return false;
  }
}

function banner() {
  document.documentElement.classList.toggle("demo-cover-off", coverOff());
  if (document.getElementById("demo-bar")) return;
  const bar = document.createElement("div");
  bar.id = "demo-bar";
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "데모 안내");
  const role = demoRole();
  const roles = DEMO_ROLES.filter((r) => sessions()[r.role]);
  bar.innerHTML =
    `<span class="demo-tag">데모</span><span class="demo-note">가상 자료로 만든 미리보기입니다. 저장은 되지 않습니다.</span>` +
    `<button type="button" class="demo-cover" aria-pressed="${!coverOff()}" title="대시보드 카드 위 꼬리표: 지금 농장에서 쓰는 사양관리 엑셀만으로 볼 수 있는 항목(초록), 일부만(노랑), 앱에서 더 입력해야 하는 항목(회색)">엑셀 기준 표시</button>` +
    (roles.length < 2 ? "" : `<span class="demo-roles">${roles.map((r) => `<button type="button" data-role="${r.role}" aria-pressed="${r.role === role}">${r.label}</button>`).join("")}</span>`);
  bar.addEventListener("click", (ev) => {
    const cv = (ev.target as HTMLElement).closest("button.demo-cover") as HTMLButtonElement | null;
    if (cv) {
      const off = !coverOff();
      try {
        localStorage.setItem("demo.coverOff", off ? "1" : "");
      } catch {
        /* 없음 */
      }
      document.documentElement.classList.toggle("demo-cover-off", off);
      cv.setAttribute("aria-pressed", String(!off));
      return;
    }
    const b = (ev.target as HTMLElement).closest("button[data-role]") as HTMLButtonElement | null;
    if (b && b.dataset.role && b.dataset.role !== demoRole()) setDemoRole(b.dataset.role);
  });
  const css = document.createElement("style");
  css.textContent = `
#demo-bar{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483000;display:flex;align-items:center;gap:10px;
  padding:7px 8px 7px 12px;border-radius:999px;background:#13241c;color:#e8f1ec;font:500 13px/1.3 Pretendard,system-ui,sans-serif;
  box-shadow:0 6px 24px rgba(0,0,0,.28);max-width:calc(100vw - 24px)}
#demo-bar .demo-tag{background:#f4c542;color:#2b2200;font-weight:800;border-radius:999px;padding:2px 9px;font-size:12px}
#demo-bar .demo-note{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#demo-bar .demo-roles{display:flex;gap:4px;background:rgba(255,255,255,.08);border-radius:999px;padding:3px}
#demo-bar button{all:unset;cursor:pointer;padding:5px 11px;border-radius:999px;font-weight:700;font-size:12.5px;color:#cfe0d6}
#demo-bar .demo-roles button[aria-pressed="true"]{background:#e8f1ec;color:#13241c}
#demo-bar .demo-cover{border:1px solid rgba(255,255,255,.25)}
#demo-bar .demo-cover[aria-pressed="true"]{background:#2f6b4a;border-color:#2f6b4a;color:#fff}
#demo-bar .demo-cover::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;
  background:linear-gradient(90deg,#8fd9a8 0 33%,#f2cf6b 33% 66%,#b7c0c9 66%)}
#demo-bar button:focus-visible{outline:2px solid #f4c542;outline-offset:1px}
@media (max-width:720px){#demo-bar .demo-note{display:none}#demo-bar{bottom:calc(76px + env(safe-area-inset-bottom))}}
@media print{#demo-bar{display:none}}`;
  document.head.appendChild(css);
  document.body.appendChild(bar);
}

if (DEMO && typeof window !== "undefined") {
  fixClock();
  try {
    const s = demoSession();
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    /* 저장소 없음 */
  }
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, window.location.href);
    if (u.origin === window.location.origin && u.pathname.startsWith("/api/")) return answer(real, input, init);
    return real(input, init);
  }) as typeof fetch;
  index(real);
  gate();
  guardClicks();
  fixImages(real);
  // 뒤로 가기로 돌아온 화면(페이지 보관)에서도 주소를 다시 고친다
  window.addEventListener("pageshow", () => document.querySelectorAll("a[href^='/']").forEach((a) => {
    const h = a.getAttribute("href");
    if (needsBase(h)) a.setAttribute("href", withBase(h));
  }));
  const start = () => {
    fixLinks();
    banner();
  };
  // 화면이 다 붙은(하이드레이션) 뒤에 손댄다
  if (document.readyState === "complete") setTimeout(start, 600);
  else window.addEventListener("load", () => setTimeout(start, 600));
}
