/** 사이트가 하위 경로(예: GitHub Pages의 /demopage)에 올라갈 때를 위한 경로 도우미. 보통은 BASE = "" 라 아무 일도 하지 않는다. */
export const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");

/** "/lab/?id=3" → "/demopage/lab/?id=3" */
export function withBase(p: string): string {
  if (!BASE || !p.startsWith("/") || p.startsWith("//") || p === BASE || p.startsWith(BASE + "/")) return p;
  return BASE + p;
}

/** 지금 주소의 경로에서 BASE 를 뗀다 (메뉴 선택 표시 등). */
export function stripBase(p: string): string {
  if (!BASE || !p.startsWith(BASE)) return p;
  return p.slice(BASE.length) || "/";
}

/** 화면 이동 (window.location.href = … 대신) */
export function go(p: string, replace = false) {
  if (typeof window === "undefined") return;
  if (replace) window.location.replace(withBase(p));
  else window.location.href = withBase(p);
}
