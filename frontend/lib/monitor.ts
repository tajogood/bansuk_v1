/**
 * 브라우저에서 난 문제를 플랫폼 관리자 콘솔(상태 감시)로 보낸다.
 * - 화면 오류: 처리되지 않은 자바스크립트 오류
 * - 연결 실패: 서버에 닿지 못한 요청 (기기 오프라인 / 서버 무응답)
 * 입력값·화면 내용은 보내지 않는다. 오프라인이면 기기에 모아 두었다가 연결되면 보낸다.
 * api.ts를 가져오지 않는다 (서로 가져오면 순환).
 */
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const KEY = "bansuk.monitor.q";
const MAX_QUEUE = 50;
const PER_MESSAGE = 3; // 같은 화면 오류는 한 번 열린 동안 3번까지만

type Ev = {
  kind: "client" | "network";
  message?: string;
  screen?: string;
  api?: string;
  method?: string;
  reason?: "offline" | "unreachable" | "timeout";
  stack?: string;
  at: string;
};

const seen = new Map<string, number>();
let installed = false;
let flushing = false;

function load(): Ev[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

function save(q: Ev[]) {
  try {
    if (q.length) localStorage.setItem(KEY, JSON.stringify(q.slice(-MAX_QUEUE)));
    else localStorage.removeItem(KEY);
  } catch {
    /* 저장 공간이 없으면 버린다 */
  }
}

function token(): string | null {
  try {
    return JSON.parse(localStorage.getItem("bansuk.session") ?? "null")?.token ?? null;
  } catch {
    return null;
  }
}

function push(e: Omit<Ev, "at" | "screen">) {
  if (typeof window === "undefined") return;
  const q = load();
  q.push({ ...e, screen: window.location.pathname, at: new Date().toISOString() });
  save(q);
  if (navigator.onLine) setTimeout(flush, 1500);
}

export async function flush() {
  if (typeof window === "undefined" || flushing || !navigator.onLine) return;
  const q = load();
  if (!q.length) return;
  flushing = true;
  const batch = q.slice(0, 20);
  try {
    const t = token();
    const res = await fetch(`${API_URL}/api/monitor/report`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
      body: JSON.stringify({ events: batch }),
    });
    // 받았거나(204) 형식이 틀렸으면(422) 버린다. 서버가 안 받으면 다음에 다시
    if (res.ok || res.status === 422) save(load().slice(batch.length));
  } catch {
    /* 아직 연결 안 됨 */
  } finally {
    flushing = false;
  }
}

/** api.ts: 서버에 닿지 못한 요청 */
export function reportNetwork(path: string, method: string, reason?: Ev["reason"]) {
  if (path.startsWith("/api/monitor/")) return;
  push({ kind: "network", api: path, method, reason: reason ?? (navigator.onLine ? "unreachable" : "offline") });
}

const IGNORE = [/ResizeObserver loop/i, /^Script error\.?$/i, /extension:\/\//i, /AbortError/i, /Load failed$/i, /Failed to fetch$/i];

export function reportError(message: string, stack?: string) {
  const msg = (message || "").slice(0, 500);
  if (!msg || IGNORE.some((r) => r.test(msg) || (stack && r.test(stack)))) return;
  if (!navigator.onLine) return; // 오프라인 중에 화면 조각을 못 불러 나는 오류는 연결 실패로 이미 남는다
  const n = (seen.get(msg) ?? 0) + 1;
  seen.set(msg, n);
  if (n > PER_MESSAGE) return;
  push({ kind: "client", message: msg, stack: stack?.slice(0, 4000) });
}

export function installMonitor() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => {
    if (e.error || e.message) reportError(e.error?.message ? `${e.error.name ?? "Error"}: ${e.error.message}` : e.message, e.error?.stack);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    if (r && typeof r === "object" && "status" in r) return; // 서버가 거절한 요청(ApiError)은 화면이 이미 안내한다
    reportError(r instanceof Error ? `${r.name}: ${r.message}` : String(r ?? "unhandled rejection"), r instanceof Error ? r.stack : undefined);
  });
  window.addEventListener("online", () => setTimeout(flush, 2000));
  setTimeout(flush, 5000); // 지난번에 못 보낸 것
}
