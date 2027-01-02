import { go, stripBase } from "@/lib/base";
import { reportNetwork } from "./monitor";
import type {
  LayStats,
  VaccineComponent,
  ProgramOrigin,
  OpinionGuide,
  OeCase,
  OePhrase,
  OePhraseFam,
  OeSummary,
  SeroBaselineRow,
  SeroTest,
  LabImageMarks,
  FlockHistoryData, LabKind, LabNumbering, LabLetterhead,
  DailyRecord,
  PlanTarget,
  LabelPhoto,
  LabelPhotoBrief,
  LabelSummary,
  PhotoRegionItem,
  Epidemic,
  OutbreaksAround,
  LabBrief,
  LabClientRow,
  LabFarmInfo,
  LabOrderCounts,
  LabOrderDetail,
  LabOrderIn,
  LabOrderRow,
  LabProjectRow,
  LabTarget,
  LabTurnaroundRow,
  LabDetail,
  LabIn,
  TiterSeries,
  AdminFarm,
  AdminHouse,
  AdminUser,
  AuditItem,
  FarmConfigIn,
  Role,
  NecropsyCase,
  FlockBoard,
  VaccineItem,
  VaccineOffer,
  Supplier,
  Advice,
  AdviceItem,
  Validation,
  DiffRow,
  LineageVersion,
  SignalRow,
  SignalsData,
  Coverage,
  ProgramHistory,
  CompareSide,
  VaccineInfo,
  ProgramSummary,
  ProgramItemRow,
  FlockVaccination,
  DueRow,
  ImportBatchItem,
  ManagedFlock,
  NotificationItem,
  CaseResult,
  AnalysisDashboard,
  AnalysisQuery,
  Catalog,
  Dashboard,
  DayView,
  FlockItem,
  FlockReport,
  HouseView,
  QueryResult,
  Session,
  SessionUser,
  Widget, EngineRules, RuleChange, RulePreview, VaccineFit, LabPreview, SpreadAntigen } from "./types";
import { setOrg, storedLang, tr } from "./i18n";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const SESSION_KEY = "bansuk.session";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** 데모 둘러보기로 들어온 로그인인지 (토큰이 demo_ 로 시작) */
export function isDemoSession(s: { token: string } | null | undefined): boolean {
  return !!s && s.token.startsWith("demo_");
}

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* 저장소를 못 쓰는 환경이면 이번 접속 동안만 유지 */
  }
  setOrg(s?.consultancy?.name ?? null);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("bansuk-session"));
}

const OFFLINE = () => tr("서버에 연결할 수 없습니다. 서버가 켜져 있는지, 같은 네트워크인지 확인한 뒤 새로고침해 주세요");

export async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": storedLang(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    reportNetwork(path, init.method ?? "GET");
    throw new ApiError(0, OFFLINE());
  }
  if (res.status >= 502 && res.status <= 504) reportNetwork(path, init.method ?? "GET", res.status === 504 ? "timeout" : "unreachable");
  if (!res.ok) {
    let msg = tr("요청을 처리하지 못했습니다 ({status})", { status: res.status });
    let code: string | undefined;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") msg = body.detail;
      else if (body.detail?.message) {
        msg = body.detail.message;
        code = body.detail.code;
      }
    } catch {
      /* 본문 없음 */
    }
    // 첫 로그인 단계(새 비밀번호·이메일 등록)가 남았으면 첫 화면으로 보내 그 단계부터 하게 한다
    if (res.status === 403 && (code === "pin_change_required" || code === "email_required") && typeof window !== "undefined"
        && stripBase(window.location.pathname) !== "/") {
      go("/");
    }
    throw new ApiError(res.status, msg, code);
  }
  // 데이터 대신 웹 페이지가 오면(서버가 꺼졌거나 다른 프로그램이 응답) 알아볼 수 있는 말로
  if (res.status !== 204 && !(res.headers.get("content-type") ?? "").includes("json")) throw new ApiError(res.status, OFFLINE());
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function downloadCsv(token: string, flockId: number, filename: string) {
  const res = await fetch(`${API_URL}/api/reports/flocks/${flockId}/data.csv`, {
    headers: { Authorization: `Bearer ${token}`, "Accept-Language": storedLang() },
  });
  if (!res.ok) throw new ApiError(res.status, tr("원자료를 받지 못했습니다"));
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

type DashIn = { name: string; shared: boolean; widgets: Widget[] };

export const analysisApi = {
  catalog: (t: string) => request<Catalog>("/api/analysis/catalog", {}, t),
  query: (t: string, q: AnalysisQuery) =>
    request<QueryResult>("/api/analysis/query", { method: "POST", body: JSON.stringify(q) }, t),
  list: (t: string) => request<{ dashboards: AnalysisDashboard[] }>("/api/analysis/dashboards", {}, t),
  create: (t: string, d: DashIn) =>
    request<AnalysisDashboard>("/api/analysis/dashboards", { method: "POST", body: JSON.stringify(d) }, t),
  update: (t: string, id: number, d: DashIn) =>
    request<AnalysisDashboard>(`/api/analysis/dashboards/${id}`, { method: "PUT", body: JSON.stringify(d) }, t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/analysis/dashboards/${id}`, { method: "DELETE" }, t),
};

export const api = {
  flocks: (token: string, farmId: number) =>
    request<{ flocks: FlockItem[] }>(`/api/farms/${farmId}/flocks`, {}, token),
  report: (token: string, flockId: number, q: { age_from?: number; age_to?: number; baseline?: string }) => {
    const p = new URLSearchParams();
    if (q.age_from) p.set("age_from", String(q.age_from));
    if (q.age_to) p.set("age_to", String(q.age_to));
    if (q.baseline) p.set("baseline", q.baseline);
    return request<FlockReport>(`/api/reports/flocks/${flockId}?${p}`, {}, token);
  },
  issue: (token: string, flockId: number, body: object) =>
    request<FlockReport>(`/api/reports/flocks/${flockId}/issue`, { method: "POST", body: JSON.stringify(body) }, token),
  issued: (token: string, reportNo: string) => request<FlockReport>(`/api/reports/issued/${reportNo}`, {}, token),
  dashboard: (token: string, farmId: number, date: string) =>
    request<Dashboard>(`/api/farms/${farmId}/dashboard?date=${date}`, {}, token),
  changePin: (token: string, current: string, next: string) =>
    request<{ user: SessionUser; farms: Session["farms"] }>(
      "/api/auth/change-pin",
      { method: "POST", body: JSON.stringify({ current, new: next }) },
      token,
    ),
  logout: (token: string) => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }, token),
  /** login: 이메일 (이메일을 아직 등록하지 않은 예전 계정은 휴대폰 번호) */
  login: (login: string, pin: string) =>
    request<Session>("/api/auth/login", { method: "POST", body: JSON.stringify({ login, pin }) }),
  /** '농장 데모 둘러보기': 서버에 데모 DB가 있는지, 데모 농장주로 들어가기 (가상 자료, 저장 안 됨) */
  demoAvailable: () => request<{ available: boolean }>("/api/demo"),
  demoStart: () => request<Session>("/api/demo/start", { method: "POST" }),
  me: (token: string) => request<{ user: SessionUser; farms: Session["farms"]; consultancy?: Session["consultancy"] }>("/api/me", {}, token),
  /** 내 로그인 이메일 등록·변경 (지금 비밀번호로 본인 확인) */
  setEmail: (token: string, email: string, pin: string) =>
    request<{ user: SessionUser; farms: Session["farms"] }>("/api/auth/email", { method: "POST", body: JSON.stringify({ email, pin }) }, token),
  day: (token: string, farmId: number, date: string) =>
    request<DayView>(`/api/farms/${farmId}/day?date=${date}`, {}, token),
  dailyRange: (token: string, farmId: number, start: string, end: string) =>
    request<{ records: (DailyRecord & { house_id: number })[] }>(`/api/farms/${farmId}/daily?start=${start}&end=${end}`, {}, token),
  saveDaily: (token: string, farmId: number, houseId: number, date: string, body: object) =>
    request<HouseView>(
      `/api/farms/${farmId}/houses/${houseId}/daily/${date}`,
      { method: "PUT", body: JSON.stringify(body) },
      token,
    ),
};

type UserIn = { name: string; email: string; phone?: string | null; role: Role; farm_ids: number[] };
type FarmIn = {
  name: string;
  region: string | null;
  contract_type: "program" | "test_only";
  active: boolean;
  importer: string | null;
  houses: AdminHouse[];
  config: FarmConfigIn | null;
};

export const adminApi = {
  users: (t: string) => request<{ users: AdminUser[]; roles: Record<Role, string> }>("/api/admin/users", {}, t),
  createUser: (t: string, b: UserIn) =>
    request<{ user: AdminUser; temp_pin: string }>("/api/admin/users", { method: "POST", body: JSON.stringify(b) }, t),
  updateUser: (t: string, id: number, b: Partial<UserIn> & { active?: boolean }) =>
    request<{ user: AdminUser }>(`/api/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  resetPin: (t: string, id: number) =>
    request<{ user: AdminUser; temp_pin: string }>(`/api/admin/users/${id}/reset-pin`, { method: "POST" }, t),
  unlock: (t: string, id: number) => request<{ user: AdminUser }>(`/api/admin/users/${id}/unlock`, { method: "POST" }, t),
  farms: (t: string) => request<{ farms: AdminFarm[]; grades: Record<string, string>; importers: Record<string, string> }>("/api/admin/farms", {}, t),
  inputSuggest: (t: string, id: number) => request<Partial<FarmConfigIn> & { grades: string[] }>(`/api/admin/farms/${id}/input-suggest`, {}, t),
  createFarm: (t: string, b: FarmIn) =>
    request<{ farm: AdminFarm }>("/api/admin/farms", { method: "POST", body: JSON.stringify(b) }, t),
  updateFarm: (t: string, id: number, b: FarmIn) =>
    request<{ farm: AdminFarm }>(`/api/admin/farms/${id}`, { method: "PUT", body: JSON.stringify(b) }, t),
  audit: (t: string) => request<{ items: AuditItem[] }>("/api/admin/audit", {}, t),
};

// ---------- 플랫폼 관리자: 컨설팅사 ----------
export type PlatformAdminRow = { id: number; name: string; email: string | null; phone: string | null; status: "active" | "temp" | "inactive"; last_login_at: string | null };
export type PlatformConsultancy = {
  id: number; name: string; note: string | null; active: boolean; farms: number; staff: number; admins: PlatformAdminRow[]; created_at: string | null;
};
type ConsultancyIn = { name: string; note: string | null; active: boolean };

export const platformApi = {
  list: (t: string) => request<{ consultancies: PlatformConsultancy[] }>("/api/platform/consultancies", {}, t),
  create: (t: string, b: ConsultancyIn) => request<PlatformConsultancy>("/api/platform/consultancies", { method: "POST", body: JSON.stringify(b) }, t),
  update: (t: string, id: number, b: ConsultancyIn) =>
    request<PlatformConsultancy>(`/api/platform/consultancies/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  createAdmin: (t: string, id: number, b: { name: string; email: string; phone?: string | null }) =>
    request<{ admin: PlatformAdminRow; temp_pin: string }>(`/api/platform/consultancies/${id}/admins`, { method: "POST", body: JSON.stringify(b) }, t),
  resetPin: (t: string, userId: number) =>
    request<{ admin: PlatformAdminRow; temp_pin: string }>(`/api/platform/admins/${userId}/reset-pin`, { method: "POST" }, t),
};

// ---------- 플랫폼 관리자 콘솔 ----------
export type ConsoleStatus = "active" | "temp" | "expired" | "locked" | "inactive" | "no_id";
export type ConsoleOverview = {
  totals: { consultancies: number; consultancies_all: number; farms: number; houses: number; flocks_active: number; users: number; users_active: number;
    staff: number; farm_users: number; platform: number; records: number; records_7d: number; logins_7d: number };
  status: Partial<Record<ConsoleStatus, number>>;
  consultancies: { id: number; name: string; active: boolean; farms: number; staff: number; farm_users: number; records_7d: number; last_record: string | null; last_login: string | null }[];
  recent_logins: { name: string; login: string | null; role_label: string; consultancy: string | null; at: string | null }[];
};
export type ConsoleUser = { id: number; name: string; login: string | null; phone: string | null; role: string; role_label: string; consultancy_id: number | null;
  consultancy: string | null; farms: string[]; status: ConsoleStatus; last_login_at: string | null; created_at: string | null };
export type ConsoleSystem = {
  version: { commit: string | null; commit_date: string | null; message: string | null; branch: string | null };
  runtime: { python: string; os: string; db: string; migration: string | null; env: string; started_at: string; uptime_s: number };
  tables: Record<string, number>; storage: { files: number; bytes: number };
  jobs: { breeder_tables: number; data_refs: number; data_refs_at: string | null; farm_models: number; farm_models_tried: number; farm_models_at: string | null };
};
export type ConsoleAudit = { id: number; at: string | null; action: string; actor: string | null; consultancy: string | null; target_user: string | null; target_farm: string | null; detail: Record<string, unknown> };
export type MonitorKind = "server" | "request" | "job" | "client" | "network";
export type MonitorJob = { name: string; label: string; every_s: number | null; state: "ok" | "failing" | "stale" | "never" | "off"; enabled: boolean;
  last_started_at: string | null; last_ok_at: string | null; last_error_at: string | null; last_error: string | null;
  last_duration_ms: number | null; runs: number; failures: number };
export type MonitorEventRow = { id: number; kind: MonitorKind; title: string; where: string | null; detail: string | null;
  context: { device?: string; screen?: string; status?: number; ms?: number; reason?: string };
  count: number; today: number; week: number; daily: { day: string; n: number }[];
  consultancies: { name: string | null; scope: "consultancy" | "platform" | "none"; count: number }[]; users: { id: number; name: string; login?: string | null; count: number }[];
  last_user: { id: number; name: string; login: string | null } | null; first_at: string; last_at: string; resolved_at: string | null };
export type MonitorData = { health: "ok" | "warning" | "problem";
  summary: Record<MonitorKind, { today: number; week: number; open: number; new_24h: number }>;
  jobs: MonitorJob[]; events: MonitorEventRow[]; formats?: { open: number; errors: number } };
export type FormatLevel = "ok" | "new" | "info" | "warn" | "error";
export type FormatFinding = { level: FormatLevel; code: string; text: string; items: string[] };
export type FormatCheckRow = {
  id: number; level: FormatLevel; findings: FormatFinding[]; error: string | null;
  farm: { id: number; name: string }; consultancy: string | null; importer: { code: string; label: string };
  filename: string; created_at: string; uploaded_by: { name: string; role: string } | null;
  shape: { sheets: number | null; rows: number | null; first: string | null; last: string | null; houses: number; metrics: number; labels: number };
  base: { id: number; created_at: string; filename: string } | null;
  accepted: boolean; resolved_at: string | null; resolution: string | null; can_recheck: boolean;
};
export type FormatFarmRow = {
  farm: { id: number; name: string }; consultancy: string | null; active: boolean; importer: { code: string; label: string };
  last: { id: number; level: FormatLevel; at: string; filename: string } | null; base_at: string | null; open: number;
};
export type FormatsData = { open: number; errors: number; farms: FormatFarmRow[]; checks: FormatCheckRow[] };
export const consoleApi = {
  monitor: (t: string, p: { kind?: string; resolved?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (p.kind) qs.set("kind", p.kind);
    if (p.resolved) qs.set("show_resolved", "true");
    return request<MonitorData>(`/api/platform/monitor?${qs}`, {}, t);
  },
  resolve: (t: string, id: number) => request<{ ok: boolean }>(`/api/platform/monitor/${id}/resolve`, { method: "POST" }, t),
  reopen: (t: string, id: number) => request<{ ok: boolean }>(`/api/platform/monitor/${id}/reopen`, { method: "POST" }, t),
  overview: (t: string) => request<ConsoleOverview>("/api/platform/overview", {}, t),
  formats: (t: string, show: "open" | "all" = "open") => request<FormatsData>(`/api/platform/formats?show=${show}`, {}, t),
  formatResolve: (t: string, id: number, resolution: "accepted" | "fixed" | "ignored") =>
    request<{ ok: boolean }>(`/api/platform/formats/${id}/resolve`, { method: "POST", body: JSON.stringify({ resolution }) }, t),
  formatReopen: (t: string, id: number) => request<{ ok: boolean }>(`/api/platform/formats/${id}/reopen`, { method: "POST" }, t),
  formatRecheck: (t: string, id: number) => request<FormatCheckRow>(`/api/platform/formats/${id}/recheck`, { method: "POST" }, t),
  users: (t: string, p: { q?: string; role?: string; cid?: number | null } = {}) => {
    const qs = new URLSearchParams();
    if (p.q) qs.set("q", p.q);
    if (p.role) qs.set("role", p.role);
    if (p.cid != null) qs.set("cid", String(p.cid));
    return request<{ users: ConsoleUser[]; roles: Record<string, string> }>(`/api/platform/users?${qs}`, {}, t);
  },
  resetPin: (t: string, id: number) => request<{ temp_pin: string; login: string }>(`/api/platform/users/${id}/reset-pin`, { method: "POST" }, t),
  unlock: (t: string, id: number) => request<{ ok: boolean }>(`/api/platform/users/${id}/unlock`, { method: "POST" }, t),
  setActive: (t: string, id: number, active: boolean) =>
    request<{ ok: boolean }>(`/api/platform/users/${id}/active`, { method: "POST", body: JSON.stringify({ active }) }, t),
  system: (t: string) => request<ConsoleSystem>("/api/platform/system", {}, t),
  audit: (t: string, p: { cid?: number | null; action?: string } = {}) => {
    const qs = new URLSearchParams();
    if (p.cid != null) qs.set("cid", String(p.cid));
    if (p.action) qs.set("action", p.action);
    return request<{ actions: string[]; rows: ConsoleAudit[]; roles: Record<string, string> }>(`/api/platform/audit?${qs}`, {}, t);
  },
};

const post = (path: string, t: string, body: object = {}) =>
  request<NecropsyCase>(path, { method: "POST", body: JSON.stringify(body) }, t);

export const casesApi = {
  list: (t: string, q: { status?: string; farm_id?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.status) p.set("status", q.status);
    if (q.farm_id) p.set("farm_id", String(q.farm_id));
    return request<{ cases: NecropsyCase[] }>(`/api/cases?${p}`, {}, t);
  },
  get: (t: string, id: number) => request<NecropsyCase>(`/api/cases/${id}`, {}, t),
  report: (t: string, b: { farm_id: number; house_id: number | null; dead_count: number | null; onset: string | null; symptoms: string[]; note: string | null }) =>
    post("/api/cases", t, b),
  propose: (t: string, id: number, b: { slots: string[]; vet_id?: number | null; message?: string | null }) => post(`/api/cases/${id}/propose`, t, b),
  accept: (t: string, id: number, at: string) => post(`/api/cases/${id}/accept`, t, { at }),
  request: (t: string, id: number, b: { at?: string | null; message?: string | null }) => post(`/api/cases/${id}/request`, t, b),
  confirm: (t: string, id: number, b: { at: string; vet_id?: number | null; message?: string | null }) => post(`/api/cases/${id}/confirm`, t, b),
  message: (t: string, id: number, text: string) => post(`/api/cases/${id}/message`, t, { text }),
  cancel: (t: string, id: number, reason: string | null) => post(`/api/cases/${id}/cancel`, t, { reason }),
  result: (t: string, id: number, b: Omit<CaseResult, "performed_at" | "final_diagnosis"> & { performed_at?: string | null; final_diagnosis?: string | null }) =>
    request<NecropsyCase>(`/api/cases/${id}/result`, { method: "PUT", body: JSON.stringify(b) }, t),
  share: (t: string, id: number) => post(`/api/cases/${id}/share`, t),
  diagnosis: (t: string, id: number, b: { final_diseases: string[]; final_diagnosis: string | null }) =>
    request<NecropsyCase>(`/api/cases/${id}/diagnosis`, { method: "PUT", body: JSON.stringify(b) }, t),
  deletePhoto: (t: string, id: number, photoId: number) =>
    request<NecropsyCase>(`/api/cases/${id}/photos/${photoId}`, { method: "DELETE" }, t),
  /** 사진 올리기. FormData라 Content-Type은 브라우저가 정한다. */
  uploadPhotos: async (t: string, id: number, files: Blob[]) => {
    const fd = new FormData();
    files.forEach((f, i) => fd.append("files", f, `photo-${i}.jpg`));
    const res = await fetch(`${API_URL}/api/cases/${id}/photos`, {
      method: "POST",
      body: fd,
      headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    if (!res.ok) {
      let msg = tr("요청을 처리하지 못했습니다 ({status})", { status: res.status });
      try {
        const b = await res.json();
        if (typeof b.detail === "string") msg = b.detail;
      } catch {
        /* 본문 없음 */
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as NecropsyCase;
  },
};

export const notificationsApi = {
  list: (t: string) => request<{ unread: number; items: NotificationItem[] }>("/api/notifications", {}, t),
  count: (t: string) => request<{ unread: number }>("/api/notifications/count", {}, t),
  readAll: (t: string) => request<{ unread: number }>("/api/notifications/read-all", { method: "POST" }, t),
  read: (t: string, id: number) => request<{ unread: number }>(`/api/notifications/${id}/read`, { method: "POST" }, t),
};

type FlockRes = { flock: ManagedFlock; linked_records: number };
export const flocksApi = {
  board: (t: string, farmId: number) => request<FlockBoard>(`/api/farms/${farmId}/flock-board`, {}, t),
  place: (t: string, farmId: number, b: { house_id: number; placed_on: string; placed_count: number; breed?: string | null; hatchery?: string | null; name?: string | null; placed_age_days?: number | null; source?: string | null; unit_price?: number | null; extra_count?: number | null }) =>
    request<FlockRes>(`/api/farms/${farmId}/flocks`, { method: "POST", body: JSON.stringify(b) }, t),
  edit: (t: string, id: number, b: Partial<{ name: string; placed_on: string; placed_count: number; breed: string; hatchery: string; placed_age_days: number | null; source: string | null; unit_price: number | null; extra_count: number | null }>) =>
    request<FlockRes>(`/api/flocks/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  move: (t: string, id: number, b: { to_house_id: number; date: string; count?: number | null }) =>
    request<FlockRes>(`/api/flocks/${id}/move`, { method: "POST", body: JSON.stringify(b) }, t),
  close: (t: string, id: number, b: { date: string; reason: string; note?: string | null }) =>
    request<FlockRes>(`/api/flocks/${id}/close`, { method: "POST", body: JSON.stringify(b) }, t),
  undo: (t: string, id: number) => request<FlockRes>(`/api/flocks/${id}/undo`, { method: "POST" }, t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/flocks/${id}`, { method: "DELETE" }, t),
};

export const importsApi = {
  list: (t: string, farmId: number) =>
    request<{ importer: { code: string; label: string } | null; batches: ImportBatchItem[] }>(`/api/farms/${farmId}/imports`, {}, t),
  /** 올리기. onSent(0~1)로 보낸 비율을, 다 보내면 1을 알린다 (그 뒤는 서버가 읽는 시간) */
  upload: (t: string, farmId: number, file: File, overwriteManual: boolean, onSent?: (frac: number) => void) =>
    new Promise<ImportBatchItem>((resolve, reject) => {
      const fd = new FormData();
      fd.append("file", file, file.name);
      fd.append("overwrite_manual", overwriteManual ? "true" : "false");
      const path = `/api/farms/${farmId}/imports`;
      const x = new XMLHttpRequest();
      x.open("POST", `${API_URL}${path}`);
      x.setRequestHeader("Authorization", `Bearer ${t}`);
      x.setRequestHeader("Accept-Language", storedLang());
      if (onSent) {
        x.upload.onprogress = (e) => e.lengthComputable && e.total > 0 && onSent(e.loaded / e.total);
        x.upload.onload = () => onSent(1);
      }
      x.onerror = () => {
        reportNetwork(path, "POST");
        reject(new ApiError(0, OFFLINE()));
      };
      x.onload = () => {
        let body: unknown = null;
        try {
          body = JSON.parse(x.responseText);
        } catch {
          /* 본문 없음 */
        }
        if (x.status >= 200 && x.status < 300) return resolve(body as ImportBatchItem);
        if (x.status >= 502 && x.status <= 504) reportNetwork(path, "POST", x.status === 504 ? "timeout" : "unreachable");
        const d = (body as { detail?: unknown } | null)?.detail;
        reject(new ApiError(x.status, typeof d === "string" ? d : tr("요청을 처리하지 못했습니다 ({status})", { status: x.status })));
      };
      x.send(fd);
    }),
  apply: (t: string, id: number) => request<ImportBatchItem>(`/api/imports/${id}/apply`, { method: "POST" }, t),
  discard: (t: string, id: number) => request<ImportBatchItem>(`/api/imports/${id}/discard`, { method: "POST" }, t),
  revert: (t: string, id: number) => request<ImportBatchItem>(`/api/imports/${id}/revert`, { method: "POST" }, t),
  download: async (t: string, b: ImportBatchItem) => {
    const res = await fetch(`${API_URL}/api/imports/${b.id}/file`, { headers: { Authorization: `Bearer ${t}` } });
    if (!res.ok) throw new ApiError(res.status, tr("원본 파일을 받지 못했습니다"));
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = b.filename;
    a.click();
    URL.revokeObjectURL(url);
  },
};

export type ProgramIn = {
  name: string; description?: string | null; active?: boolean; farm_id?: number | null; reason?: string | null; draft?: boolean;
  items: Omit<ProgramItemRow, "id" | "vaccine" | "kind" | "default_route" | "diseases">[];
};
type VaccineIn = Omit<VaccineItem, "id">;
const json = (method: string, body: object) => ({ method, body: JSON.stringify(body) });
export const vaccinesApi = {
  vaccines: (t: string) => request<{ vaccines: VaccineItem[] }>("/api/vaccines", {}, t),
  createVaccine: (t: string, b: VaccineIn) => request<VaccineItem>("/api/vaccines", json("POST", b), t),
  updateVaccine: (t: string, id: number, b: VaccineIn) => request<VaccineItem>(`/api/vaccines/${id}`, json("PUT", b), t),
  programs: (t: string) => request<{ programs: ProgramSummary[] }>("/api/programs", {}, t),
  program: (t: string, id: number) => request<ProgramSummary>(`/api/programs/${id}`, {}, t),
  createProgram: (t: string, b: ProgramIn) => request<ProgramSummary>("/api/programs", json("POST", b), t),
  updateProgram: (t: string, id: number, b: ProgramIn) => request<ProgramSummary>(`/api/programs/${id}`, json("PUT", b), t),
  newVersion: (t: string, id: number, b: ProgramIn) => request<ProgramSummary>(`/api/programs/${id}/new-version`, json("POST", b), t),
  publish: (t: string, id: number, b: { reason?: string | null; retire_previous?: boolean }) => request<ProgramSummary>(`/api/programs/${id}/publish`, json("POST", b), t),
  discard: (t: string, id: number, reason?: string | null) => request<{ ok: boolean }>(`/api/programs/${id}/discard`, json("POST", { reason: reason ?? null }), t),
  fork: (t: string, id: number, b: { name: string; farm_id?: number | null; reason?: string | null; draft?: boolean }) => request<ProgramSummary>(`/api/programs/${id}/fork`, json("POST", b), t),
  history: (t: string, id: number) => request<ProgramHistory>(`/api/programs/${id}/history`, {}, t),
  revision: (t: string, id: number) => request<{ id: number; items: AdviceItem[]; validation: Validation[]; coverage: Coverage[] }>(`/api/programs/revisions/${id}`, {}, t),
  compare: (t: string, q: { a?: number; b?: number; a_rev?: number; b_rev?: number }) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return request<{ a: CompareSide; b: CompareSide; diff: DiffRow[] }>(`/api/programs/compare?${qs}`, {}, t);
  },
  flock: (t: string, flockId: number) => request<FlockVaccination>(`/api/flocks/${flockId}/vaccination`, {}, t),
  assign: (t: string, flockId: number, b: { program_id: number | null; from_date: string; reason?: string | null }) =>
    request<FlockVaccination>(`/api/flocks/${flockId}/program`, json("POST", b), t),
  record: (t: string, flockId: number, b: { date: string; vaccine_id: number; route?: string | null; birds?: number | null; lot?: string | null; program_item_id?: number | null; planned_id?: number | null; note?: string | null }) =>
    request<FlockVaccination>(`/api/flocks/${flockId}/vaccinations`, json("POST", b), t),
  removeRecord: (t: string, id: number) => request<FlockVaccination>(`/api/vaccinations/${id}`, { method: "DELETE" }, t),
  due: (t: string, days = 14) => request<{ items: DueRow[]; today: string }>(`/api/vaccination/due?days=${days}`, {}, t),
  targets: (t: string) => request<{ farms: PlanTarget[] }>("/api/vaccination/targets", {}, t),
  plan: (t: string, flockId: number, b: { vaccine_id: number; planned_on: string; route?: string | null; note?: string | null }) =>
    request<{ id: number }>(`/api/flocks/${flockId}/planned`, json("POST", b), t),
  removePlan: (t: string, id: number) => request<{ ok: boolean }>(`/api/planned/${id}`, { method: "DELETE" }, t),
  // 추천·검증·이력
  advice: (t: string, q: { flock_id?: number; program_id?: number; farm_id?: number; as_of?: string }) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));
    return request<Advice>(`/api/vaccine-advice?${qs}`, {}, t);
  },
  advicePreview: (t: string, b: AdviceBody) => request<{ items: AdviceItem[]; validation: Validation[]; diff: DiffRow[]; applied: string[] }>("/api/vaccine-advice/preview", json("POST", b), t),
  adviceApply: (t: string, b: AdviceBody & { reason?: string | null; name?: string | null; assign?: boolean }) =>
    request<{ program: { id: number; label: string; version: number }; applied: string[]; assigned: boolean }>("/api/vaccine-advice/apply", json("POST", b), t),
  vaccineFit: (t: string, b: { items: Partial<ProgramItemRow>[]; index: number | null; age_days: number }) =>
    request<{ age_days: number; vaccines: VaccineFit[] }>("/api/programs/vaccine-fit", json("POST", b), t),
  checkDraft: (t: string, items: Partial<ProgramItemRow>[], baseProgramId?: number | null) =>
    request<{ validation: Validation[]; coverage: Coverage[]; diff?: DiffRow[] }>("/api/programs/check", json("POST", { items, base_program_id: baseProgramId ?? null }), t),
  lineage: (t: string, id: number) => request<{ name: string; versions: LineageVersion[] }>(`/api/programs/${id}/lineage`, {}, t),
  signals: (t: string) => request<SignalsData>("/api/vaccine-signals", {}, t),
  saveSignal: (t: string, b: Omit<SignalRow, "id" | "farm" | "created_by" | "active">, id?: number) =>
    request<{ id: number }>(id ? `/api/vaccine-signals/${id}` : "/api/vaccine-signals", json(id ? "PUT" : "POST", b), t),
  removeSignal: (t: string, id: number) => request<{ ok: boolean }>(`/api/vaccine-signals/${id}`, { method: "DELETE" }, t),
  saveProfile: (t: string, farmId: number, b: { flags: string[]; note?: string | null }) => request<{ flags: string[] }>(`/api/farms/${farmId}/vaccine-profile`, json("PUT", b), t),
  suppliers: (t: string) => request<{ suppliers: Supplier[] }>("/api/vaccine-suppliers", {}, t),
  saveSupplier: (t: string, b: Omit<Supplier, "id" | "offers">, id?: number) =>
    request<Supplier>(id ? `/api/vaccine-suppliers/${id}` : "/api/vaccine-suppliers", json(id ? "PUT" : "POST", b), t),
  vaccineInfo: (t: string, id: number, q: { route?: string | null; age?: number | null } = {}) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
    return request<VaccineInfo>(`/api/vaccines/${id}/info?${qs}`, {}, t);
  },
  setOffers: (t: string, vaccineId: number, offers: VaccineOffer[]) =>
    request<{ offers: VaccineOffer[] }>(`/api/vaccines/${vaccineId}/offers`, json("PUT", offers.map((o) => ({ supplier_id: o.supplier_id, unit: o.unit || null, price: o.price ?? null, note: o.note || null }))), t),
};
export type RuleIn = Partial<{ template: string; enabled: boolean; level: "error" | "warn" | "info"; params: Record<string, unknown>; title: string; title_en: string | null;
  reason: string | null; reason_en: string | null; review: boolean; review_note: string | null; change_reason: string | null }>;
export const engineApi = {
  rules: (t: string) => request<EngineRules>("/api/engine/rules", {}, t),
  save: (t: string, b: RuleIn, id?: number) => request<{ id: number; code?: string; changed?: boolean }>(id ? `/api/engine/rules/${id}` : "/api/engine/rules", json(id ? "PUT" : "POST", b), t),
  reset: (t: string, id: number, reason?: string) => request<{ id: number }>(`/api/engine/rules/${id}/reset`, json("POST", { change_reason: reason || null }), t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/engine/rules/${id}`, { method: "DELETE" }, t),
  history: (t: string, id: number) => request<{ changes: RuleChange[] }>(`/api/engine/rules/${id}/history`, {}, t),
  preview: (t: string, b: { template: string; params: Record<string, unknown>; level: string; title?: string; reason?: string | null }) =>
    request<RulePreview>("/api/engine/rules/preview", json("POST", b), t),
};
export type AdviceBody = { flock_id?: number; program_id?: number; farm_id?: number; as_of?: string; accepted: string[] };

export const labDeskApi = {
  orders: (t: string, f: { view?: string; q?: string; client_id?: number; project_id?: number; farm_id?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<{ items: LabOrderRow[]; counts: LabOrderCounts; can_order: boolean; is_researcher: boolean }>(`/api/lab/orders?${qs}`, {}, t);
  },
  order: (t: string, id: number) => request<LabOrderDetail>(`/api/lab/orders/${id}`, {}, t),
  createOrder: (t: string, b: LabOrderIn) => request<LabOrderDetail>("/api/lab/orders", json("POST", b), t),
  updateOrder: (t: string, id: number, b: LabOrderIn) => request<LabOrderDetail>(`/api/lab/orders/${id}`, json("PUT", b), t),
  removeOrder: (t: string, id: number) => request<{ ok: boolean }>(`/api/lab/orders/${id}`, { method: "DELETE" }, t),
  removeTest: (t: string, id: number, sid: number) => request<LabOrderDetail>(`/api/lab/orders/${id}/tests/${sid}`, { method: "DELETE" }, t),
  setDue: (t: string, id: number, due_on: string | null, reason?: string) => request<LabOrderDetail>(`/api/lab/orders/${id}/due`, json("POST", { due_on, reason }), t),
  targets: (t: string) => request<{ items: LabTarget[] }>("/api/lab/targets", {}, t),
  turnaround: (t: string) => request<{ items: LabTurnaroundRow[]; can_edit: boolean }>("/api/lab/turnaround", {}, t),
  saveTurnaround: (t: string, items: LabTurnaroundRow[]) => request<{ items: LabTurnaroundRow[]; can_edit: boolean }>("/api/lab/turnaround", json("PUT", { items }), t),
  /** 저장하면 붙을 계군번호 미리 보기 */
  flockCode: (t: string, f: { farm_id: number; house_id?: number | null; label?: string | null; day?: string | null; placed_on?: string | null; age?: number | null }) =>
    request<{ flock_code: string | null }>(`/api/lab/flock-code?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]))}`, {}, t),
  /** 접수번호 규칙과 분야별 다음 번호 */
  numbering: (t: string) => request<LabNumbering & { next: Record<LabKind, string>; can_edit: boolean }>("/api/lab/numbering", {}, t),
  saveNumbering: (t: string, b: LabNumbering) => request<LabNumbering & { next: Record<LabKind, string>; can_edit: boolean }>("/api/lab/numbering", json("PUT", b), t),
  /** 성적서 아래쪽 발행 기관 정보 */
  letterhead: (t: string) => request<LabLetterhead & { can_edit: boolean }>("/api/lab/letterhead", {}, t),
  saveLetterhead: (t: string, b: Pick<LabLetterhead, "name" | "name_en" | "address" | "contact" | "note">) =>
    request<LabLetterhead & { can_edit: boolean }>("/api/lab/letterhead", json("PUT", b), t),
  letterheadImage: async (t: string, which: "logo" | "stamp", file: File) => {
    const fd = new FormData();
    fd.append("file", file, file.name || "image.png");
    const res = await fetch(`${API_URL}/api/lab/letterhead/${which}`, {
      method: "POST", body: fd, headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("그림을 올리지 못했습니다"));
    return body as LabLetterhead & { can_edit: boolean };
  },
  removeLetterheadImage: (t: string, which: "logo" | "stamp") =>
    request<LabLetterhead & { can_edit: boolean }>(`/api/lab/letterhead/${which}`, { method: "DELETE" }, t),
  clients: (t: string) => request<{ items: LabClientRow[]; can_edit: boolean }>("/api/lab/clients", {}, t),
  saveClient: (t: string, id: number | null, b: Partial<LabClientRow>) =>
    request<LabClientRow>(id ? `/api/lab/clients/${id}` : "/api/lab/clients", json(id ? "PUT" : "POST", b), t),
  projects: (t: string) => request<{ items: LabProjectRow[]; can_edit: boolean }>("/api/lab/projects", {}, t),
  saveProject: (t: string, id: number | null, b: Partial<LabProjectRow>) =>
    request<LabProjectRow>(id ? `/api/lab/projects/${id}` : "/api/lab/projects", json(id ? "PUT" : "POST", b), t),
  farms: (t: string) => request<{ items: LabFarmInfo[]; can_edit: boolean }>("/api/lab/farms", {}, t),
  farm: (t: string, farmId: number) => request<LabFarmInfo>(`/api/lab/houses?farm_id=${farmId}`, {}, t),
  farmNote: (t: string, farmId: number, note: string | null) => request<LabFarmInfo>(`/api/lab/farms/${farmId}/note`, json("PUT", { note }), t),
  createTestFarm: (t: string, b: { name: string; region?: string | null; address?: string | null; owner_name?: string | null; phone?: string | null; note?: string | null; houses?: string[] }) =>
    request<LabFarmInfo>("/api/lab/farms", json("POST", b), t),
  age: (t: string, houseId: number, day: string) => request<{ age_days: number | null; placed_on: string | null; flock: string | null }>(`/api/lab/age?house_id=${houseId}&day=${day}`, {}, t),
};

export const labApi = {
  list: (t: string, f: { farm_id?: number; case_id?: number; kind?: string; status?: string; client_id?: number; project_id?: number; origin?: string;
    cum?: number; latest?: boolean; q?: string; field?: string; date_field?: string; date_from?: string; date_to?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<{ items: LabBrief[]; can_edit: boolean; total: number | null; limit: number }>(`/api/lab?${qs}`, {}, t);
  },
  get: (t: string, id: number) => request<LabDetail>(`/api/lab/${id}`, {}, t),
  create: (t: string, b: LabIn) => request<LabDetail>("/api/lab", json("POST", b), t),
  update: (t: string, id: number, b: LabIn) => request<LabDetail>(`/api/lab/${id}`, json("PUT", b), t),
  issue: (t: string, id: number) => request<LabDetail>(`/api/lab/${id}/issue`, { method: "POST" }, t),
  saveOpinion: (t: string, id: number, opinion: string) => request<LabDetail>(`/api/lab/${id}/opinion`, json("PUT", { opinion }), t),
  opinionGuide: (t: string, id: number) => request<OpinionGuide>(`/api/lab/${id}/opinion-guide`, {}, t),
  unissue: (t: string, id: number) => request<LabDetail>(`/api/lab/${id}/unissue`, { method: "POST" }, t),
  complete: (t: string, id: number) => request<LabDetail>(`/api/lab/${id}/complete`, { method: "POST" }, t),
  reopen: (t: string, id: number) => request<LabDetail>(`/api/lab/${id}/reopen`, { method: "POST" }, t),
  epi: (t: string, id: number, b: { share: boolean; sido?: string | null; sigungu?: string | null; place?: string | null; species?: string | null; note?: string | null }) =>
    request<LabDetail>(`/api/lab/${id}/epi`, json("POST", b), t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/lab/${id}`, { method: "DELETE" }, t),
  /** 혈청 패턴: 농장과 상관없이 항원별 검사 (일령·분포·평균·CV·앞뒤) */
  seroPatterns: (t: string, since?: string) =>
    request<{ antigens: { code: string; tests: number }[]; tests: SeroTest[] }>(`/api/lab/sero/patterns${since ? `?since=${since}` : ""}`, {}, t),
  seroBaselines: (t: string, antigen: string) =>
    request<{ antigen: string; current: SeroBaselineRow[]; history: SeroBaselineRow[]; expect_neg: boolean; rules: { window_days: number; good_pct: number; bad_pct: number } }>(`/api/lab/sero/baselines?antigen=${encodeURIComponent(antigen)}`, {}, t),
  /** 검사한 적 있는 계군 (최근 검사 순) */
  flocks: (t: string, farmId: number) => request<{ items: { code: string; n: number; sero: number; last: string | null }[] }>(`/api/lab/flocks?farm_id=${farmId}`, {}, t),
  /** 한 계군의 누적 검사 */
  history: (t: string, f: { farm_id: number; code: string; kind?: string; target?: string | null; report_id?: number }) =>
    request<FlockHistoryData>(`/api/lab/history?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]))}`, {}, t),
  nextNo: (t: string, kind: string, day?: string | null) => request<{ report_no: string }>(`/api/lab/next-no?kind=${kind}${day ? `&day=${day}` : ""}`, {}, t),
  titers: (t: string, farmId: number, houseId?: number | null) =>
    request<{ series: TiterSeries[]; spread: SpreadAntigen[] }>(`/api/lab/titers?farm_id=${farmId}${houseId ? `&house_id=${houseId}` : ""}`, {}, t),
  /** 표준 입력 양식 내려받기 */
  template: async (t: string) => {
    const res = await fetch(`${API_URL}/api/lab/template.xlsx`, { headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() } });
    if (!res.ok) throw new ApiError(res.status, tr("양식을 받지 못했습니다"));
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "lab-template.xlsx";
    a.click();
    URL.revokeObjectURL(url);
  },
  addImages: async (t: string, id: number, files: File[], kind = "other") => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f, f.name || "image.png"));
    const res = await fetch(`${API_URL}/api/lab/${id}/images?kind=${kind}`, {
      method: "POST", body: fd, headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("이미지를 올리지 못했습니다"));
    return body as LabDetail;
  },
  editImage: (t: string, id: number, imgId: number, b: { kind?: string; caption?: string | null; sort_order?: number; marks?: LabImageMarks | null }) =>
    request<LabDetail>(`/api/lab/${id}/images/${imgId}`, json("PATCH", b), t),
  removeImage: (t: string, id: number, imgId: number) => request<LabDetail>(`/api/lab/${id}/images/${imgId}`, { method: "DELETE" }, t),
  /** 성적서 엑셀 여러 개 → 무엇이 들어갈지 미리보기 */
  importPreview: async (t: string, files: File[]) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f, f.name));
    const res = await fetch(`${API_URL}/api/lab/import/preview`, {
      method: "POST", body: fd, headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("파일을 올리지 못했습니다"));
    return body as LabPreview;
  },
  importCommit: (t: string, b: { token: string; items: { index: number; action: "create" | "replace" | "skip"; farm_id: number | null; house_id: number | null; disease?: string | null }[] }) =>
    request<{ created: number[]; replaced: number[]; skipped: number }>("/api/lab/import/commit", json("POST", b), t),
  /** 올렸던 원본 엑셀 받기 */
  file: async (t: string, id: number, name: string) => {
    const res = await fetch(`${API_URL}/api/lab/${id}/file`, { headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() } });
    if (!res.ok) throw new ApiError(res.status, tr("원본 파일을 받지 못했습니다"));
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "report.xlsx";
    a.click();
    URL.revokeObjectURL(url);
  },
  importFile: async (t: string, file: File, format = "standard_xlsx") => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${API_URL}/api/lab/import?format=${format}`, {
      method: "POST",
      body: fd,
      headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("파일을 올리지 못했습니다"));
    return body as { created: number[]; skipped: { farm: string | null; reason: string }[] };
  },
};

export const epidemicApi = {
  around: (t: string, days = 60) => request<OutbreaksAround>(`/api/outbreaks/around?days=${days}`, {}, t),
  get: (t: string, days: number, region?: string | null) =>
    request<Epidemic>(`/api/epidemic?days=${days}${region ? `&region=${encodeURIComponent(region)}` : ""}`, {}, t),
};

export type LabelSaveBody = {
  regions: PhotoRegionItem[]; diseases: string[]; normal: boolean; note: string | null; status: "done" | "todo" | "skip";
} & LabelText;
export type LabelText = {
  observation?: string | null; limitations?: string | null;
  meta?: { source_group: string | null; scene_link: string | null; split: string | null; filename_hints: string[] };
};
export const labelingApi = {
  summary: (t: string) => request<LabelSummary>("/api/labeling/summary", {}, t),
  list: (t: string, status: string, f: { farm_id?: number; organ?: string; disease?: string; offset?: number; q?: string } = {}) => {
    const qs = new URLSearchParams({ status, limit: "60", ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])) });
    return request<{ total: number; items: LabelPhotoBrief[] }>(`/api/labeling/photos?${qs}`, {}, t);
  },
  get: (t: string, id: number, queue: string) => request<LabelPhoto>(`/api/labeling/photos/${id}?queue=${queue}`, {}, t),
  save: (
    t: string,
    id: number,
    b: LabelSaveBody,
  ) =>
    request<LabelPhoto>(
      `/api/labeling/photos/${id}`,
      json("PUT", {
        ...b,
        regions: b.regions.map((r) => ({
          id: r.id, key: r.key, organ: r.organ, lesions: r.lesions, points: r.points, status: r.status,
          kind: r.kind ?? "organ", label: r.label ?? null, parent_key: r.parent_key ?? null,
          condition: r.condition ?? null,
        })),
      }),
      t,
    ),
  /** 설명·자료 정보만 저장 (영역·질병·완료 상태는 그대로) */
  saveText: (t: string, id: number, b: LabelText) =>
    request<Pick<LabelPhoto, "observation" | "limitations" | "dataset">>(`/api/labeling/photos/${id}/text`, json("PATCH", b), t),
  auto: (t: string, id: number) => request<LabelPhoto & { added: number }>(`/api/labeling/photos/${id}/auto`, { method: "POST" }, t),
  autoPending: (t: string) => request<{ queued: number }>("/api/labeling/auto-pending", { method: "POST" }, t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/labeling/photos/${id}`, { method: "DELETE" }, t),
  upload: async (t: string, files: File[], farmId?: number | null) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    if (farmId) fd.append("farm_id", String(farmId));
    const res = await fetch(`${API_URL}/api/labeling/upload`, {
      method: "POST",
      body: fd,
      headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("파일을 올리지 못했습니다"));
    return body as { saved: number; duplicates: number; failed: { name: string; error: string }[]; auto: boolean };
  },
  exportZip: async (t: string) => {
    const res = await fetch(`${API_URL}/api/labeling/export.zip`, { headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() } });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new ApiError(res.status, typeof body.detail === "string" ? body.detail : tr("학습 데이터를 받지 못했습니다"));
    }
    const name = /filename="?([^";]+)"?/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "bansuk-labels.zip";
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  },
};

export type UpcomingVaccination = {
  item_id: number;
  flock_id: number;
  planned: string;
  age_days: number;
  status: "overdue" | "due" | "upcoming" | "done";
  house: string | null;
  vaccine: { id: number; name: string } | null;
  route: string | null;
};
export const farmVaccinationApi = {
  upcoming: (t: string, farmId: number) => request<{ items: UpcomingVaccination[]; today: string }>(`/api/farms/${farmId}/vaccination/upcoming?days=14`, {}, t),
};

export type OverviewFarm = {
  id: number; name: string; region: string | null; houses: number; entered_today: number; last_input: string | null;
  lay_rate_7d: number | null; lay_rate_change: number | null; mortality_7d: number; open_cases: number;
  cases_awaiting_bansuk: number; vacc_overdue: number; vacc_week: number; series: (number | null)[];
  lat: number | null; lng: number | null; approx: boolean;
  signal: FarmSignal;
};
/* 이상 신호 등급: 정상·관찰·주의·긴급, 기록이 없으면 판정 보류(missing) */
export type SignalLevel = "ok" | "observe" | "warn" | "danger" | "missing";
export type FarmSignal = {
  level: SignalLevel; stale_days: number | null; as_of: string | null; action: string | null;
  counts: Partial<Record<SignalLevel, number>>;
  evidence: { level: string; house: string | null; kind: string; title: string; action?: string | null }[];
};
export type Overview = {
  today: string;
  dates: string[];
  farms: OverviewFarm[];
  todo: {
    cases: { id: number; farm: string; status: string; dead_count: number | null; reported_at: string | null }[];
    vaccinations: { farm: string; farm_id: number; flock_id: number; house: string | null; vaccine: string | null; planned: string; status: string }[];
    missing_input: string[];
  };
};
export const overviewApi = { get: (t: string, days = 90) => request<Overview>(`/api/bansuk/overview?days=${days}`, {}, t) };

/* ---------- 비교 기준 (출처 있는 DB 기준만) ---------- */
export type RefKind = "official" | "data" | "model";
/** 화면에서 쓴 비교 기준과 출처 (품종사 기준표 / 자체 데이터 / 예측 모델) */
export type RefDetail = {
  breed?: string | null; source_title?: string | null; source_date?: string | null; source_url?: string | null; source_note?: string | null;
  retrieved_on?: string | null; shared?: boolean; method?: string | null; sample_flocks?: number | null; computed_at?: string | null;
  model_version?: string | null; cycles?: number | null; mae?: number | null; mae_base?: number | null;
};
export type RefMeta = { id: number; kind: RefKind; kind_label: string; name: string; breed: string | null; source: string; how?: string; detail?: RefDetail };
export type RefOption = RefMeta & { shared: boolean };
export type RefPoint = { metric: string; week: number; value: number; low: number | null; high: number | null; n: number | null };
export type RefSet = RefOption & {
  breed_aliases: string[] | null; source_title: string | null; source_url: string | null; source_date: string | null;
  source_note: string | null; method: string | null; sample_flocks: number | null; model_version: string | null; active: boolean;
  computed_at: string | null; metrics?: string[]; weeks?: [number, number] | null; points?: RefPoint[];
  retrieved_on?: string | null; source_file?: string | null; source_sha256?: string | null; created_at?: string | null;
  farm_id?: number | null; model_stats?: ModelStats | null;
};
export type RefPreview = {
  points: RefPoint[]; ignored_columns: string[]; metrics: string[]; source_file?: string | null; source_sha256?: string | null;
  /** PDF에서 읽은 문서 정보 (등록 칸을 미리 채운다) */
  suggest?: { name: string; breed: string; breed_aliases: string[]; source_title: string; source_date: string; source_note: string };
  checks?: { rows: number; weeks: [number, number]; pages: number[]; hen_day_sum_ok: number; hen_day_sum_total: number };
};
export type ModelMetricStat = { used: boolean; window?: number; k?: number; mae?: number; mae_base?: number; coverage?: number; points?: number };
export type ModelStats = { cycles: number; adopted: boolean; why?: string; metrics: Record<string, ModelMetricStat> };
/** 농장별 예측 모델: 농장마다 가장 최근 학습 결과 (쓰지 않기로 한 것도) */
export type ModelEval = { id: number; farm_id: number; farm: string | null; active: boolean; model_version: string | null; computed_at: string | null; method: string | null; stats: ModelStats | null };
export type RefList = { references: RefSet[]; metrics: Record<string, { label: string; unit: string }>; kinds?: Record<string, string>; model_evals?: ModelEval[] };
export type RefIn = {
  name: string; breed?: string | null; breed_aliases?: string[]; source_title: string; source_url?: string | null; source_date: string;
  source_note?: string | null; points: RefPoint[];
  retrieved_on?: string | null; source_file?: string | null; source_sha256?: string | null;
};

/* ---------- 농장 운영: 브리핑·단가·사료 실측·출하 ---------- */
export type BriefMoney = { revenue: number; feed_cost: number; other_cost: number; profit: number; feed_cost_per_tray?: number | null; breakeven_lay?: number | null };
export type BriefCull = { days: number; date: string; slope_week: number } | null;
export type BriefHouse = {
  house_id: number; house: string; kind: string; empty: boolean; missing?: boolean; stopped?: boolean;
  flock_id?: number; age_weeks?: number; age_days?: number; flock_code?: string | null; date?: string; birds?: number;
  lay?: number | null; std_lay?: number | null; lay_prev?: number | null;
  egg_weight?: number | null; std_egg_weight?: number | null; feed_g?: number | null; std_feed_g?: number | null;
  std_lay_low?: number | null; std_feed_low?: number | null; std_feed_high?: number | null; reference_id?: number | null;
  std_egg_weight_low?: number | null; std_egg_weight_high?: number | null;
  mortality?: number | null; water_l?: number | null; water_prev?: number | null;
  money?: BriefMoney | null; cull?: BriefCull;
};
export type FeedStock = {
  house_id: number; house: string; stock_kg: number; daily_use_kg: number; days_left: number | null;
  basis: "measured" | "estimated"; checked_on: string | null; last_in: { date: string; kg: number } | null; alert: boolean;
};
export type Economics = {
  /** 농장이 넣은 단가만 (예시 단가 없음). 빠진 것은 missing 에 */
  egg_prices: Record<string, number>; feed_price: number | null; other_cost: number | null; feed_alert_days: number;
  reference_set_id: number | null; grade_labels: Record<string, string>; missing: string[] | null; references?: RefOption[];
  /** 이 농장이 입력하는 규격 */
  grades?: string[] | null;
};
export type Briefing = {
  as_of: string | null; houses: BriefHouse[]; feed: FeedStock[];
  money: { farm: BriefMoney | null; houses: (BriefMoney & { house_id: number; house: string; cull: BriefCull })[]; missing?: string[] | null } | null;
  economics: Economics | null; references: RefMeta[]; withdrawals?: Withdrawal[];
  /** 동별 기준 비교에 고를 수 있는 기준과 지금 고른 것 (null 이면 자동) */
  ref_options?: RefOption[]; ref_choice?: number | null;
};
export type EggShip = { id: number; date: string; buyer: string; grade: string; grade_label: string; trays: number; price: number | null; amount: number | null; note: string | null };
export type BirdShip = { id: number; date: string; house: string | null; flock: string | null; flock_id: number | null; count: number; buyer: string | null; price: number | null; avg_weight: number | null; amount: number | null; full: boolean; note: string | null };
export type Shipments = {
  eggs: EggShip[]; birds: BirdShip[]; buyers: string[];
  egg_stock: { since: string | null; grades: { grade: string; label: string; produced: number; shipped: number; stock: number }[] };
  targets: { house_id: number; house: string; flock_id: number; flock: string | null; age_weeks: number; age_days?: number | null; flock_code?: string | null; birds: number | null }[];
  egg_prices: Record<string, number>; grade_labels: Record<string, string>; farm_grades?: string[];
  prices_visible?: boolean; can_edit?: boolean; withdrawals?: Withdrawal[];
};

export const opsApi = {
  briefing: (t: string, farmId: number, ref?: number | null) => request<Briefing>(`/api/farms/${farmId}/briefing${ref ? `?ref=${ref}` : ""}`, {}, t),
  econ: (t: string, farmId: number) => request<Economics>(`/api/farms/${farmId}/economics`, {}, t),
  saveEcon: (t: string, farmId: number, body: Pick<Economics, "egg_prices" | "feed_price" | "other_cost" | "feed_alert_days" | "reference_set_id">) =>
    request<Economics>(`/api/farms/${farmId}/economics`, { method: "PUT", body: JSON.stringify(body) }, t),
  feedStock: (t: string, farmId: number, body: { house_id: number; date: string; kg: number }) =>
    request<{ ok: boolean }>(`/api/farms/${farmId}/feed-stock`, { method: "POST", body: JSON.stringify(body) }, t),
  shipments: (t: string, farmId: number, days = 90) => request<Shipments>(`/api/farms/${farmId}/shipments?days=${days}`, {}, t),
  addEgg: (t: string, farmId: number, body: { date: string; buyer: string; grade: string; trays: number; price: number | null; note?: string }) =>
    request<EggShip>(`/api/farms/${farmId}/egg-shipments`, { method: "POST", body: JSON.stringify(body) }, t),
  delEgg: (t: string, id: number) => request<{ ok: boolean }>(`/api/egg-shipments/${id}`, { method: "DELETE" }, t),
  addBird: (t: string, farmId: number, body: { flock_id: number; date: string; count: number; buyer?: string; price?: number | null; avg_weight?: number | null; full: boolean; reason: "shipped" | "culled"; note?: string }) =>
    request<BirdShip>(`/api/farms/${farmId}/bird-shipments`, { method: "POST", body: JSON.stringify(body) }, t),
};

/* ---------- 농장 설정: 농장 정보·계사·직원·거래처·사료·약품 ---------- */
export type SetupHouse = { id: number; name: string; kind: string; sort_order: number; active: boolean; capacity: number | null; area_m2: number | null; housing: string | null; tiers: number | null; silo_count: number | null; silo_t: number | null; reference_set_id: number | null; has_records: boolean };
export type SetupStaff = { id: number; name: string; role: string; role_label: string; email: string | null; phone: string | null; active: boolean; house_ids: number[]; must_change_pin: boolean };
export type SetupPartner = { id: number; kind: string; name: string; biz_no: string | null; contact: string | null; phone: string | null; prices: Record<string, number>; note: string | null; active: boolean };
export type SetupFeed = { id: number; name: string; partner_id: number | null; stage: string | null; price_per_kg: number | null; active: boolean };
export type SetupMed = { id: number; kind: string; name: string; ingredient: string | null; withdrawal_days: number | null; unit: string | null; active: boolean };
export type FarmSetup = {
  farm: { id: number; name: string; region: string | null; farm_no: string | null; egg_code: string | null; housing_env: number | null; licensed_birds: number | null; address: string | null; owner_name: string | null; phone: string | null };
  houses: SetupHouse[]; partners: SetupPartner[]; feeds: SetupFeed[]; medicines: SetupMed[]; staff?: SetupStaff[];
  standards: { options: RefOption[]; farm_default: number | null };
  labels: { housing: Record<string, string>; partner_kinds: Record<string, string>; feed_stages: Record<string, string>; med_kinds: Record<string, string>; staff_roles: Record<string, string> };
  me: { role: string; can_manage: boolean; is_owner: boolean };
};
type J = Record<string, unknown>;
const sPut = (body: unknown) => ({ method: "PUT", body: JSON.stringify(body) });
const sPost = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
export const setupApi = {
  get: (t: string, f: number) => request<FarmSetup>(`/api/farms/${f}/setup`, {}, t),
  info: (t: string, f: number, b: J) => request<{ ok: boolean }>(`/api/farms/${f}/info`, sPut(b), t),
  addHouse: (t: string, f: number, b: J) => request<SetupHouse>(`/api/farms/${f}/houses`, sPost(b), t),
  putHouse: (t: string, f: number, id: number, b: J) => request<SetupHouse>(`/api/farms/${f}/houses/${id}`, sPut(b), t),
  order: (t: string, f: number, ids: number[]) => request<{ ok: boolean }>(`/api/farms/${f}/house-order`, sPut({ house_ids: ids }), t),
  standards: (t: string, f: number, b: { farm_default?: number | null; houses?: Record<number, number | null> }) => request<{ ok: boolean }>(`/api/farms/${f}/standards`, sPut(b), t),
  addStaff: (t: string, f: number, b: J) => request<{ staff: SetupStaff; temp_pin: string }>(`/api/farms/${f}/staff`, sPost(b), t),
  editStaff: (t: string, f: number, id: number, b: J) => request<{ staff: SetupStaff }>(`/api/farms/${f}/staff/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  resetStaff: (t: string, f: number, id: number) => request<{ temp_pin: string }>(`/api/farms/${f}/staff/${id}/reset-pin`, { method: "POST" }, t),
  addMaster: (t: string, f: number, kind: "partners" | "feeds" | "medicines", b: J) => request<J>(`/api/farms/${f}/masters/${kind}`, sPost(b), t),
  putMaster: (t: string, f: number, kind: "partners" | "feeds" | "medicines", id: number, b: J) => request<J>(`/api/farms/${f}/masters/${kind}/${id}`, sPut(b), t),
};

// ---------- 방역·투약 기록부 ----------
export type Withdrawal = { id: number; medicine: string; house_ids: number[]; houses: string[]; end_date: string; until: string; dosing: boolean; days_left: number };
export type MedLog = {
  id: number; medicine_id: number | null; medicine: string; house_ids: number[]; houses: string[]; start_date: string; end_date: string;
  dose: string | null; route: string; reason: string | null; prescriber: string | null; withdrawal_days: number; until: string; active: boolean; note: string | null;
};
export type BioLog = {
  id: number; date: string; time: string | null; kind: "disinfect" | "visitor" | "vehicle"; area: string | null; house_ids: number[]; houses: string[];
  medicine_id: number | null; product: string | null; dilution: string | null; person: string | null; org: string | null; phone: string | null;
  purpose: string | null; vehicle_no: string | null; disinfected: boolean; note: string | null;
};
export const recordsApi = {
  meds: (t: string, f: number) => request<{ items: MedLog[]; active: Withdrawal[]; can_edit: boolean }>(`/api/farms/${f}/medications`, {}, t),
  addMed: (t: string, f: number, b: J) => request<MedLog>(`/api/farms/${f}/medications`, sPost(b), t),
  putMed: (t: string, f: number, id: number, b: J) => request<MedLog>(`/api/farms/${f}/medications/${id}`, sPut(b), t),
  delMed: (t: string, f: number, id: number) => request<{ ok: boolean }>(`/api/farms/${f}/medications/${id}`, { method: "DELETE" }, t),
  bio: (t: string, f: number, days = 90) => request<{ items: BioLog[]; last_disinfect: string | null; can_edit: boolean }>(`/api/farms/${f}/biosecurity?days=${days}`, {}, t),
  addBio: (t: string, f: number, b: J) => request<BioLog>(`/api/farms/${f}/biosecurity`, sPost(b), t),
  delBio: (t: string, f: number, id: number) => request<{ ok: boolean }>(`/api/farms/${f}/biosecurity/${id}`, { method: "DELETE" }, t),
};

// ---------- 계군 성적표 ----------
export type CardWeek = {
  week: number; days: number; birds: number | null; lay: number | null; std_lay: number | null; egg_weight: number | null; std_egg_weight: number | null;
  feed_g: number | null; std_feed_g: number | null; mort_week: number; mort_cum_pct: number | null; std_mort_cum: number | null;
  hh_eggs: number | null; std_hh_eggs: number | null; hh_mass_kg: number | null;
  std_lay_low?: number | null; std_mort_week?: number | null; std_mort_week_high?: number | null;
};
export type FlockCard = {
  flock: { id: number; name: string | null; code?: string | null; age_days?: number; placed_on: string; status: string; closed_on: string | null };
  reference: RefMeta | null;
  summary: {
    age_weeks: number; age_days?: number | null; flock_code?: string | null; from_week: number; placed: number; base_birds: number | null; late_start: boolean; birds: number | null; hh_eggs: number | null; std_hh_eggs: number | null;
    mort_cum_pct: number | null; std_mort_cum: number | null; livability: number | null; peak_lay: number | null; peak_week: number | null;
    std_hh_eggs_low?: number | null; std_mort_cum_high?: number | null;
    weeks_over_90: number; hh_mass_kg: number | null; fcr: number | null;
  } | null;
  weeks: CardWeek[];
  peers: { id: number; name: string; placed_on: string; weeks: Record<string, { lay: number | null; hh_eggs: number | null; mort_cum_pct: number | null }>; at_same_week: { hh_eggs: number | null; mort_cum_pct: number | null; lay: number | null } | null }[];
};
export const cardApi = { get: (t: string, flockId: number) => request<FlockCard>(`/api/flocks/${flockId}/card`, {}, t) };

// ---------- 대시보드 (경영) ----------
export type ExecMonth = {
  month: string; eggs: number | null; days?: number; trays?: number; lay?: number | null; feed_kg?: number; deaths?: number; trays_sold?: number;
  egg_revenue?: number; bird_revenue?: number; revenue?: number | null; sales?: number; feed_cost?: number | null; other_cost?: number | null; margin?: number | null; feed_cost_per_egg?: number | null;
};
/** 단가가 빠졌으면 생산액·비용·마진은 null (예시 단가로 채우지 않는다) */
export type ExecPeriod = { eggs: number; revenue: number | null; sales: number; cost: number | null; feed_cost: number | null; margin: number | null; avg_price: number | null; days: number };
export type ExecDash = {
  as_of: string | null; months: ExecMonth[];
  kpi: { this: ExecPeriod; prev: ExecPeriod; last_year: ExecPeriod; label_this: string; label_prev: string } | null;
  buyers: { buyer: string; trays: number; revenue: number; share: number; avg_price: number | null }[];
  capacity: { birds: number; capacity: number | null; rate: number | null; houses: number; occupied: number } | null;
  flocks: { house: string; age_weeks: number | null; age_days?: number | null; flock_code?: string | null; birds: number | null; lay: number | null; std_lay: number | null; std_lay_low?: number | null;
    money: { revenue: number; feed_cost: number; other_cost: number; profit: number; feed_cost_per_tray: number | null; breakeven_lay: number | null } | null;
    cull: { days: number; date: string; slope_week: number } | null }[];
  grades: Record<string, number>;
  prices?: { feed_price: number | null; other_cost: number | null };
  price_missing?: string[]; references?: RefMeta[];
};
export type FlockStatus = {
  house_id: number; house: string; flock_id: number; flock: string; placed_on: string; rearing: boolean; age_weeks: number | null; age_days?: number | null; flock_code?: string | null; birds: number | null;
  lay: number | null; std_lay: number | null; egg_weight: number | null; std_egg_weight: number | null; feed_g: number | null; std_feed_g: number | null;
  hh_eggs: number | null; std_hh_eggs: number | null; livability: number | null; mort_cum_pct: number | null; std_mort_cum: number | null; peak_lay: number | null;
  to_transfer: number | null; cull: { days: number; date: string } | null; withdrawal_until: string | null;
  weeks: { week: number; lay: number | null; std: number | null }[]; level: "ok" | "watch" | "bad"; reasons: string[];
  reference_id?: number | null;
  std_lay_low?: number | null; std_feed_high?: number | null; std_egg_weight_low?: number | null; std_hh_eggs_low?: number | null; std_mort_cum_high?: number | null;
};
export type FlockStatusDash = {
  as_of: string | null; flocks: FlockStatus[];
  summary: { flocks: number; laying: number; rearing: number; bad: number; watch: number; birds: number; lay: number | null; std_lay: number | null; avg_age: number | null; avg_age_days?: number | null } | null;
  references?: RefMeta[];
};
export type BenchFarm = {
  farm_id: number; farm: string; region: string | null; no_data?: boolean; houses?: number; last_date?: string; lag_days?: number; completeness?: number;
  lay?: number | null; lay_dev?: number | null; mort_week?: number | null; feed_g?: number | null; fcr?: number | null; eggw_dev?: number | null; crack?: number | null;
  age_weeks?: number | null; age_days?: number | null; flock_code?: string | null; birds?: number; lay_dev_trend?: number | null; mort_trend?: number | null; rank?: number; quartile?: number;
};
export type Dist = { min: number; q1: number; median: number; q3: number; max: number } | null;
export type Benchmark = {
  as_of: string; window: number; farms: BenchFarm[];
  attention: { farm_id: number; farm: string; reasons: string[] }[];
  data_issues: { farm_id: number; farm: string; lag_days: number | null; completeness: number | null; last_date: string | null }[];
  dist: Record<string, Dist>; total: { farms: number; birds: number; lay_dev: number | null };
  references?: RefMeta[];
};
export type BiosecDash = {
  as_of: string; months: string[];
  kpi: { events_90: number; events_prev: number; farms_affected: number; notifiable: number; waiting: number; open_cases: number; resp_hours: number | null;
    tests_90: number; positive_90: number; overdue: number; overdue_farms: number; spikes: number; farms: number };
  diseases: { code: string; label: string; count: number; prev: number; farms: number; confirmed: number }[];
  trend: Record<string, number | string>[]; trend_keys: { code: string; label: string }[];
  notifiable: { farm: string; disease: string; date: string; confirmed: boolean }[];
  work: { month: string; reported: number; necropsies: number; tests: number; positive: number }[];
  overdue: { farm_id: number; farm: string; count: number; oldest: string; items: string[] }[];
  spikes: { farm_id: number; farm: string; now: number; base: number; ratio: number; last_date: string }[];
  withdrawals: { farm_id: number; farm: string; medicine: string; houses: string[]; until: string; dosing: boolean }[];
  no_disinfect: { farm_id: number; farm: string; last: string | null }[];
};
/* 정란(합격란)·방란 현황 — 어떻게 셌는지(basis)를 항상 함께 */
export type EggQualityBasis = { method: "recorded" | "derived" | "none"; pass_grades: string[]; defect_grades: string[]; other_grades: string[]; has_floor: boolean; how: string; formula: string };
export type EggQualitySum = { days: number; total: number; pass: number | null; pass_rate: number | null; floor: number | null; floor_rate: number | null;
  parts: { grade: string; label: string; kind: "defect" | "other"; count: number; rate: number | null }[] };
export type EggQuality = { farm_id: number; farm: string; as_of: string | null; basis: EggQualityBasis;
  week?: EggQualitySum & { start: string; end: string }; prev?: EggQualitySum;
  houses?: (EggQualitySum & { house_id: number; house: string })[];
  trend?: { start: string; end: string; pass_rate: number | null; floor_rate: number | null; total: number }[];
  months?: { month: string; days: number; total: number; pass: number | null; pass_rate: number | null; floor: number | null; floor_rate: number | null }[] };

export const dashApi = {
  biosec: (t: string) => request<BiosecDash>(`/api/bansuk/biosecurity`, {}, t),
  benchmark: (t: string, window = 28) => request<Benchmark>(`/api/bansuk/benchmark?window=${window}`, {}, t),
  exec: (t: string, f: number) => request<ExecDash>(`/api/farms/${f}/exec`, {}, t),
  flockStatus: (t: string, f: number) => request<FlockStatusDash>(`/api/farms/${f}/flock-status`, {}, t),
  eggQuality: (t: string, f: number) => request<EggQuality>(`/api/farms/${f}/egg-quality`, {}, t),
};

// ---------- 그룹 (회사) ----------
export type GroupWeek = { eggs: number; eggs_day: number; lay: number | null; std_lay: number | null; std_gap?: number | null; deaths: number; feed: number; mort_week: number | null };
export type GroupFarm = {
  farm_id: number; farm: string; region: string | null; houses: number; laying_houses: number; birds: number; last_date: string | null;
  flocks: number; rearing: number; week: GroupWeek; prev: GroupWeek; bench: BenchFarm | undefined;
};
export type GroupDash = {
  group: { id: number; name: string }; as_of: string | null; farms: GroupFarm[]; bench: Benchmark;
  trend: Record<string, number | string | null>[]; kpi: { birds: number; houses: number; farms: number; week: GroupWeek; prev: GroupWeek; label: string } | null;
  farm_names?: Record<string, string>; references?: RefMeta[];
};
export const groupApi = {
  list: (t: string) => request<{ groups: { id: number; name: string; single?: boolean; farms: { id: number; name: string }[] }[] }>(`/api/groups`, {}, t),
  dash: (t: string, id: number) => request<GroupDash>(`/api/groups/${id}/dashboard`, {}, t),
  eggQuality: (t: string, id: number) => request<{ farms: EggQuality[] }>(`/api/groups/${id}/egg-quality`, {}, t),
};

/* ---------- 경보 설정 · 통계 분석 ---------- */
export type StatMetric = "lay" | "water" | "feed" | "mort";
export type AlertMode = "auto" | "fixed" | "off";
export type AlertSettings = { sensitivity: "low" | "normal" | "high"; metrics: Record<StatMetric, { mode: AlertMode; fixed: number }>; light: "auto" | "off" };
export type AlertPreview = Record<StatMetric, { alerts: number; house_days: number; per_house_month: number | null }>;
export type AlertSettingsPayload = { settings: AlertSettings; defaults: AlertSettings; preview: AlertPreview | null; preview_days: number; as_of: string | null; labels: Record<StatMetric, string> };
export type StatPoint = { date: string; value: number; expected?: number | null; lo?: number; hi?: number; z?: number; flag?: "warn" | "danger" | "drift"; drift_gap?: number; drift_since?: string | null };
export type StatSeries = { label: string; unit: string; status: "ok" | "warn" | "danger" | "drift" | "fixed" | "learning" | "none" | "off"; sigma: number | null; mode: AlertMode; points: StatPoint[]; flags: number };
export type StatEvent = { date: string; end?: string; kind: "vacc" | "med" | "move"; label: string };
export type StatHouse = { house_id: number; house: string; kind: string; events: StatEvent[]; flock: string | null; age_weeks: number; age_days?: number | null; flock_code?: string | null; birds: number | null; metrics: Partial<Record<StatMetric, StatSeries>>; alerts: { level: string; kind: string; title: string; detail: string }[] };
export type StatForecast = { week_starts: string[]; total: number[]; history_starts: string[]; history: number[]; houses: { house: string; house_id: number; weeks: number[]; last_week: number; age_weeks: number; age_days?: number | null; flock_code?: string | null; onset: boolean }[]; checks: { origin: string; predicted: number; actual: number; error_pct: number; houses: number }[]; mape: number | null; last_week_total: number };
export type StatSiblingRow = { house: string; house_id: number; lay: number | null; lay_vs_std: number | null; feed_g: number | null; water_ml: number | null; mort28_pct: number | null; loss_pct: number | null; birds: number | null };
export type StatSiblings = { placed_on: string; age_weeks: number; age_days?: number | null; flock_code?: string | null; houses: StatSiblingRow[]; flags: { house: string; key: string; text: string }[] };
export type StatsDash = { as_of: string | null; days: number; houses: StatHouse[]; forecast: StatForecast | null; siblings: StatSiblings[]; settings: AlertSettings; farm: { id: number; name: string }; can_edit: boolean; references?: RefMeta[] };

export const statsApi = {
  dash: (t: string, farmId: number, days = 90) => request<StatsDash>(`/api/farms/${farmId}/stats?days=${days}`, {}, t),
  alerts: (t: string, farmId: number) => request<AlertSettingsPayload>(`/api/farms/${farmId}/alert-settings`, {}, t),
  preview: (t: string, farmId: number, body: AlertSettings) =>
    request<AlertSettingsPayload>(`/api/farms/${farmId}/alert-settings/preview`, { method: "POST", body: JSON.stringify(body) }, t),
  saveAlerts: (t: string, farmId: number, body: AlertSettings) =>
    request<AlertSettingsPayload>(`/api/farms/${farmId}/alert-settings`, { method: "PUT", body: JSON.stringify(body) }, t),
};

/** 계사별 상태 칸의 근거 한 줄: 지표·값·평소 값과 범위·판정 (글은 화면에서 만든다) */
export type SignalReason = {
  m: "lay" | "water" | "feed" | "mort"; level: SignalLevel; kind: "drop" | "drift" | "spike" | "observe";
  v: number | null; exp: number | null; lo: number | null; hi: number | null; z: number | null; learning: boolean;
  drift_gap?: number | null; since?: string | null; action: string;
};
export type SignalCell = { date: string; level: SignalLevel; why?: string[] | null; reasons?: SignalReason[] | null };
export type FarmSignals = FarmSignal & {
  dates: string[];
  houses: { house_id: number; house: string; kind: string; age_weeks: number; age_days?: number | null; flock_code?: string | null; birds: number | null; last_record: string | null; entered_today: boolean; level: SignalLevel; cells: SignalCell[] }[];
};
export const signalsApi = { get: (t: string, farmId: number, days = 14) => request<FarmSignals>(`/api/farms/${farmId}/signals?days=${days}`, {}, t) };

/* ---------- 대시보드 편집 ---------- */
export type CatalogMetric = {
  key: string; label: string; unit: string; group: string; kind: "num" | "text"; digits: number; core: boolean;
  agg: string; help: string | null; kpi: "last" | "sum7" | "avg7" | "none"; better: "up" | "down" | null;
  available: boolean; days: number; last: string | null;
};
export type MetricCatalog = { as_of: string | null; metrics: CatalogMetric[]; groups: string[] };
export type SeriesData = {
  as_of?: string; dates: string[]; houses: { id: number; name: string; kind: string }[];
  data: Record<string, { farm: (number | string | null)[]; houses: Record<string, (number | string | null)[]> }>;
};
export type DashItem = { i: string; type: "kpi" | "trend" | "houses" | "grades" | "texts" | "weekly" | "flow" | "treemap" | "section"; x: number; y: number; w: number; h: number; metric?: string; section?: string; opts?: Record<string, unknown> };
export type DashLayout = { v: number; items: DashItem[] };
export type DashLayouts = { default: DashLayout | null; mine: DashLayout | null; can_edit_default: boolean };

export const boardApi = {
  catalog: (t: string, farmId: number) => request<MetricCatalog>(`/api/farms/${farmId}/catalog`, {}, t),
  series: (t: string, farmId: number, keys: string[], days = 90) =>
    request<SeriesData>(`/api/farms/${farmId}/series?keys=${encodeURIComponent(keys.join(","))}&days=${days}`, {}, t),
  layout: (t: string, board: string, scope: string) => request<DashLayouts>(`/api/dashboards/${board}?scope=${encodeURIComponent(scope)}`, {}, t),
  save: (t: string, board: string, scope: string, target: "default" | "mine", layout: DashLayout) =>
    request<DashLayouts>(`/api/dashboards/${board}?scope=${encodeURIComponent(scope)}&target=${target}`, { method: "PUT", body: JSON.stringify(layout) }, t),
  reset: (t: string, board: string, scope: string, target: "default" | "mine") =>
    request<DashLayouts>(`/api/dashboards/${board}?scope=${encodeURIComponent(scope)}&target=${target}`, { method: "DELETE" }, t),
};

/* ---------- 시각화 (흐름·트리맵) ---------- */
export type FlowLink = { source: string; target: string; value: number; layer?: number };
export type BirdFlow = { house_id: number; house: string; kind: string; since: string; basis: string; start: number; alive: number; died: number; culled: number; shipped: number; gap: number };
export type Flows = {
  as_of: string | null;
  eggs: { since: string; links: FlowLink[]; totals: Record<string, number> } | null;
  birds: BirdFlow[];
  causes: { days: number; links: FlowLink[]; house_days: number } | null;
};
export type VizHouse = {
  group_id: number | null; group: string; farm_id: number; farm: string; house_id: number; house: string; kind: string;
  age_weeks: number | null; age_days?: number | null; flock_code?: string | null; birds: number | null; lay7: number | null; lay_prev: number | null; lay_change: number | null;
  mort7: number; mort_rate7: number | null; level: SignalLevel; stale?: boolean; last_record?: string | null; as_of: string | null;
  /** rearing 육성사 · prelay 산란동이지만 아직 산란 전 · laying 산란 중 */
  stage?: "rearing" | "prelay" | "laying";
  feed_g7?: number | null; bw?: number | null; bw_date?: string | null; uniformity?: number | null;
  /** 계군 기준표의 그 주령 체중과 차이 (기준이 없으면 null) */
  bw_std?: number | null; bw_vs_std?: number | null; bw_std_name?: string | null;
};
export const vizApi = {
  flows: (t: string, farmId: number, days = 30) => request<Flows>(`/api/farms/${farmId}/flows?days=${days}`, {}, t),
  houses: (t: string, scope: string) => request<{ as_of: string; houses: VizHouse[] }>(`/api/viz/houses?scope=${encodeURIComponent(scope)}`, {}, t),
};

// ---------- 비교 기준 관리 ----------
const jpost = (b: unknown) => ({ method: "POST", body: JSON.stringify(b) });
export const refApi = {
  list: (t: string) => request<RefList>(`/api/references`, {}, t),
  get: (t: string, id: number) => request<RefSet>(`/api/references/${id}`, {}, t),
  recompute: (t: string) => request<{ made: string[] }>(`/api/references/recompute`, { method: "POST" }, t),
  preview: (t: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<RefPreview>(`/api/references/preview`, { method: "POST", body: fd }, t);
  },
  create: (t: string, b: RefIn) => request<RefSet>(`/api/references`, jpost(b), t),
  patch: (t: string, id: number, b: Partial<{ active: boolean; name: string; breed_aliases: string[]; source_note: string }>) =>
    request<RefSet>(`/api/references/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  /** 기준표 엑셀 양식 내려받기 */
  template: async (t: string) => {
    const res = await fetch(`${API_URL}/api/references-template.xlsx`, { headers: { Authorization: `Bearer ${t}`, "Accept-Language": storedLang() } });
    if (!res.ok) throw new ApiError(res.status, tr("양식을 받지 못했습니다"));
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "reference-template.xlsx";
    a.click();
    URL.revokeObjectURL(url);
  },
};
export const platformRefApi = {
  list: (t: string) => request<RefList>(`/api/platform/references`, {}, t),
  get: (t: string, id: number) => request<RefSet>(`/api/platform/references/${id}`, {}, t),
  preview: (t: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<RefPreview>(`/api/platform/references/preview`, { method: "POST", body: fd }, t);
  },
  create: (t: string, b: RefIn) => request<RefSet>(`/api/platform/references`, jpost(b), t),
  patch: (t: string, id: number, b: Partial<{ active: boolean; name: string; breed_aliases: string[]; source_note: string }>) =>
    request<RefSet>(`/api/platform/references/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
};

export const opinionEngineApi = {
  summary: (t: string) => request<OeSummary>("/api/opinion-engine/summary", {}, t),
  phrases: (t: string, kind: string, antigen?: string, q?: string) => {
    const qs = new URLSearchParams({ kind, ...(antigen ? { antigen } : {}), ...(q ? { q } : {}) });
    return request<{ items: OePhrase[] }>(`/api/opinion-engine/phrases?${qs}`, {}, t);
  },
  exclude: (t: string, b: { kind: string; antigen: string | null; text: string }) => request<{ ok: boolean }>("/api/opinion-engine/exclude", json("POST", b), t),
  include: (t: string, b: { kind: string; antigen: string | null; text: string }) => request<{ ok: boolean }>("/api/opinion-engine/include", json("POST", b), t),
  phraseLib: (t: string, antigen?: string, q?: string) => {
    const qs = new URLSearchParams({ ...(antigen ? { antigen } : {}), ...(q ? { q } : {}) });
    return request<{ items: OePhraseFam[]; units: number; rules: { min_p: number; min_uses: number } }>(`/api/opinion-engine/phrase-library?${qs}`, {}, t);
  },
  cases: (t: string, kind?: string, q?: string) => {
    const qs = new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) });
    return request<{ total: number; items: OeCase[] }>(`/api/opinion-engine/cases?${qs}`, {}, t);
  },
};

// ---------- 기상 위험 엔진 ----------
export type WxDay = {
  date: string; forecast: boolean; t_min: number | null; t_max: number | null; t_mean: number | null; rh_mean: number | null;
  rh_max: number | null; dew_mean: number | null; precip_mm: number | null; precip_hours: number | null; wind_max: number | null;
  spread: number | null; diurnal: number | null; rules: string[];
};
export type WxCond = { m: string; op: ">=" | "<=" | ">" | "<"; v: number };
export type WxRule = {
  id: number; code: string; title: string; level: "danger" | "warn" | "info"; months: number[]; min_days: number;
  conditions: WxCond[]; reason: string; guidance: string[]; source: "general" | "experience"; builtin: boolean; enabled: boolean;
  evidence?: { confirmed: number; review: number; farms: number };
};
export type WxSummary = { days: number; t_min: number | null; t_max: number | null; t_mean: number | null; rh_mean: number | null;
  spread: number | null; diurnal: number | null; precip_mm: number | null; forecast_days: number };
export type WxEffect = { baseline_per10k: number; window_per10k: number; peak_per10k: number; peak_date: string | null; excess_deaths: number; ratio: number | null };
export type WxWarning = {
  rule: WxRule; phase: "now" | "soon" | "after"; start: string; end: string; level: "danger" | "warn" | "info"; summary: WxSummary;
  evidence: { confirmed: number; review: number; farms: number };
  farm_cases: { start: string; end: string; note: string; summary: { weather?: WxSummary; farm?: WxEffect | null } }[];
};
export type WxOutlook = { engine: string; point: string | null; rough?: boolean; today?: string; days: WxDay[]; warnings: WxWarning[]; reason?: string };
export type WxCase = {
  id: number; farm_id: number; farm: string | null; rule_id: number | null; rule: string | null; start: string; end: string;
  status: "review" | "confirmed" | "dismissed"; effect: string; summary: { weather?: WxSummary | null; farm?: WxEffect | null };
  note: string; auto: boolean; decided_at: string | null;
};
export type WxOverview = {
  engine: string; fetched_at: string | null; review: number; syncing: boolean; sync_error: string | null;
  farms: { farm_id: number; farm: string; region: string | null; point: string | null; rough?: boolean; warnings: WxWarning[]; after: WxWarning[]; today: WxDay | null; has_weather: boolean }[];
};
export type WxRuleIn = Omit<WxRule, "id" | "code" | "guidance" | "source" | "builtin" | "evidence"> & { guidance: string };
export type WxEpisode = { farm_id: number; farm: string; start: string; end: string; weather: WxSummary; farm_effect: WxEffect | null; spike: boolean };

export const weatherApi = {
  farm: (t: string, farmId: number) => request<WxOutlook>(`/api/farms/${farmId}/weather`, {}, t),
  overview: (t: string) => request<WxOverview>("/api/weather/overview", {}, t),
  sync: (t: string) => request<{ started: boolean; running: boolean }>("/api/weather/sync", { method: "POST" }, t),
  rules: (t: string) => request<{ engine: string; metrics: Record<string, { label: string; unit: string }>; rules: WxRule[]; can_edit: boolean }>("/api/weather/rules", {}, t),
  createRule: (t: string, b: WxRuleIn) => request<WxRule>("/api/weather/rules", { method: "POST", body: JSON.stringify(b) }, t),
  editRule: (t: string, id: number, b: WxRuleIn) => request<WxRule>(`/api/weather/rules/${id}`, { method: "PUT", body: JSON.stringify(b) }, t),
  deleteRule: (t: string, id: number) => request<{ ok: boolean }>(`/api/weather/rules/${id}`, { method: "DELETE" }, t),
  preview: (t: string, b: WxRuleIn & { farm_id?: number | null }) => request<{ episodes: WxEpisode[]; total: number; with_records: number; spikes: number }>("/api/weather/preview", { method: "POST", body: JSON.stringify(b) }, t),
  cases: (t: string) => request<{ cases: WxCase[] }>("/api/weather/cases", {}, t),
  changeCase: (t: string, id: number, b: { status?: WxCase["status"]; note?: string }) => request<{ ok: boolean }>(`/api/weather/cases/${id}`, { method: "PATCH", body: JSON.stringify(b) }, t),
  createCase: (t: string, b: { farm_id: number; rule_id: number | null; start: string; end: string; note: string }) => request<{ id: number }>("/api/weather/cases", { method: "POST", body: JSON.stringify(b) }, t),
};

/* ---------- 농장이 받아 쓰는 자료: 진료 자료 · 생산 전망 · 점검 서류 ---------- */
export type ClinicRow = { code: string; label: string; unit: string; digits: number; now: number | null; before: number | null; diff: number | null; ref: number | null; ref_low: number | null; ref_high: number | null };
export type ClinicDay = { date: string; age_days: number; birds: number | null; mortality: number | null; cull: number | null; lay: number | null; feed: number | null; water: number | null; temp_min: number | null; temp_max: number | null; humidity: number | null };
export type ClinicVaccine = { date: string; age_days: number; vaccine: string; route: string | null; lot?: string | null; note?: string | null; status?: string };
export type ClinicHouse = {
  house_id: number; house: string; kind: string; housing: string | null;
  flock: { code: string | null; breed: string | null; placed_on: string; placed: number | null; hatchery: string | null; age_days: number; birds: number | null; source: string | null };
  last_record: string | null; stale_days: number | null; rows: ClinicRow[]; missing: string[]; alerts: { level: string; title: string; detail: string }[]; mort14: number | null;
  chart: { date: string; lay: number | null; mortality: number | null; water: number | null; feed: number | null }[]; daily: ClinicDay[];
  body: { date: string; weight: number; uniformity: number | null } | null; memos: { date: string; text: string }[];
  vaccines: { done: ClinicVaccine[]; done_total: number; plan: ClinicVaccine[]; program: string | null };
  lab: { sero: { antigen: string; points: { date: string; age_days: number | null; n: number; mean: number }[] }[];
    tests: { date: string | null; age_days: number | null; kind: string; target: string; n: number; positive: number; suspect: number; report_no: string | null }[];
    opinions: { date: string | null; report_no: string | null; text: string }[] };
  cases: { date: string; dead_count: number | null; symptoms: string[]; note: string | null; status: string; suspected: string[]; final: string[]; summary: string | null; diagnosis: string | null; advice: string | null }[];
  meds: { medicine: string; from: string; to: string; route: string; dose: string | null; reason: string | null; prescriber: string | null; until: string; active: boolean }[];
  feed_changes: { date: string; from: string; to: string }[];
};
export type Clinic = { farm: { id: number; name: string; region: string | null }; made_at: string; made_by: string; days: number; houses: ClinicHouse[]; all_houses: { id: number; name: string }[]; references: RefMeta[] };
export type OutlookHouse = { house: string; house_id: number; weeks: number[]; last_week: number; age_weeks: number; age_days: number; flock_code: string | null; onset: boolean; grades: Record<string, number[]>; beyond: number | null; closing_in: number | null };
export type Outlook = {
  farm: { id: number; name: string }; eggs_per_tray: number; today: string; as_of: string | null; stale_days: number; week_starts: string[]; total: number[]; history_starts: string[]; history: number[]; last_week_total: number;
  grades: { code: string; label: string; last_week: number; weeks: number[]; error_pct: number | null }[]; houses: OutlookHouse[]; left_out: { house: string; why: string }[]; mape: number | null;
  checks: StatForecast["checks"]; grade_mode: "now" | "drift"; closing: { week: number; flocks: number } | null; references: RefMeta[];
};
export type FarmDoc = { key: string; title: string; cols: { label: string; w: number }[]; rows: string[][]; gaps: string[]; note: string | null };
export type FarmDocs = { farm: { id: number; name: string; region: string | null }; from: string; to: string; made_on: string; docs: FarmDoc[] };

export const farmReportsApi = {
  clinic: (t: string, f: number, b: { house_ids: number[] | null; days: number }) => request<Clinic>(`/api/farms/${f}/clinic`, sPost(b), t),
  outlook: (t: string, f: number) => request<Outlook>(`/api/farms/${f}/outlook`, {}, t),
  documents: (t: string, f: number, from: string, to: string, kinds: string[]) => request<FarmDocs>(`/api/farms/${f}/documents?from=${from}&to=${to}&kinds=${kinds.join(",")}`, {}, t),
};

/* ---------- 프로그램 적용 기록 (컨설팅사) ---------- */
export type ProgramUseFlock = { flock_id: number; farm_id: number; farm: string; house: string | null; house_kind: string | null; code: string | null; placed_on: string; age_days: number; began: string; state: "on" | "from" | "off" | "unset"; origin: ProgramOrigin | null; program_id: number | null; label: string | null; since: string | null; reason: string | null };
export type ProgramUseRecord = { id: number; farm: string; region: string | null; flock_id: number; code: string | null; houses: string[]; breed: string | null; placed_on: string; placed_count: number; closed_on: string | null; state: "on" | "from" | "off" | "unset"; origin: ProgramOrigin | null; days: number; label: string | null; programs: string[]; shots: number; due: number; done: number; lay: LayStats | null; left_on: string | null; updated_at: string | null };
export type ProgramUseLine = { program: string | null; planned_age: number | null; planned_on: string | null; vaccine: string | null; kind: string | null; components: VaccineComponent[]; route: string | null; dose: string | null; condition: string | null; date: string | null; age: number | null; lot: string | null; birds: number | null; by: string | null; status: "done" | "missed" | "upcoming" | "optional" | "extra" };
export type ProgramUseList = { today: string; flocks: ProgramUseFlock[]; records: ProgramUseRecord[] };
export type ProgramUseDay = { date: string; age_days: number; house: string; stage: "rearing" | "laying"; total_eggs: number | null; lay_rate: number | null; feed_per_bird_g: number | null; water_per_bird_ml: number | null; bird_count: number | null; mortality: number | null; egg_weight: number | null } & Record<string, string | number | null>;
export type OriginOption = { flock_id: number; farm: string; house: string; code: string | null; placed_on: string; gap_days: number; programs: string[]; same_farm: boolean };
export const programUseApi = {
  days: (t: string, id: number) => request<{ rows: ProgramUseDay[]; fields: string[] }>(`/api/program-use/${id}/days`, {}, t),
  originOptions: (t: string, flockId: number) => request<{ flocks: OriginOption[] }>(`/api/program-use/origin-options?flock_id=${flockId}`, {}, t),
  setOrigin: (t: string, b: { flock_ids: number[]; source_flock_id?: number | null; program_id?: number | null }) => request<{ ok: boolean }>("/api/program-use/origin", { method: "PUT", body: JSON.stringify(b) }, t),
  list: (t: string) => request<ProgramUseList>("/api/program-use", {}, t),
  one: (t: string, id: number) => request<ProgramUseRecord & { periods: { label: string | null; from: string; to: string | null; reason: string | null; set_by: string | null }[]; lines: ProgramUseLine[] }>(`/api/program-use/${id}`, {}, t),
  lines: (t: string) => request<{ rows: (ProgramUseLine & { farm: string; code: string | null; breed: string | null; placed_on: string })[] }>("/api/program-use/lines", {}, t),
};

/* ---------- 아침 조언 (메모) ---------- */
export type AdviceLevel = "danger" | "warn" | "info";
export type AdviceAnswer = "found" | "ok" | "done";
export type AdviceNote = {
  id: number; day: string; as_of: string | null; first_on: string; days: number; code: string; group: "advice" | "care"; kind: string; level: AdviceLevel;
  title: string; why: string; todo: string[]; houses: { id: number | null; flock_id?: number | null; name: string | null; level: AdviceLevel; facts: string[] }[];
  source: string; source_url: string; answer: AdviceAnswer | null; answer_note: string; can_answer?: boolean;
  result: { status: "recovered" | "same" | "worse" | "unknown"; houses: { house: string; on: string; value: number; status: string }[] } | null;
};
export type FarmAdvice = { today: string; as_of: string | null; notes: AdviceNote[]; history: AdviceNote[] };
export type AdviceCond = { m: string; op: ">=" | "<=" | ">" | "<" | "=="; v: number };
export type AdviceRule = {
  id: number; code: string; group: "advice" | "care" | "entry"; kind: string; level: AdviceLevel; title: string; why: string; todo: string[]; house_kind: "all" | "laying" | "rearing";
  months: number[]; conditions: AdviceCond[]; min_days: number; quiet_days: number; origin: "official" | "general" | "consultant"; source: string; source_url: string;
  builtin: boolean; changed: boolean; enabled: boolean; reviewed_at: string | null; testable: boolean;
  score?: { sent: number; found: number; ok: number; done: number; recovered: number; checked: number } | null;
};
export type AdviceRuleIn = Pick<AdviceRule, "title" | "level" | "why" | "house_kind" | "months" | "conditions" | "min_days" | "quiet_days" | "source" | "enabled"> & { group: "advice" | "care"; todo: string };
export type AdviceMetrics = Record<string, { label: string; unit: string; group: string; testable: boolean }>;
export type AdvicePreview = {
  days: number; farms: number; house_days: number; total: number; per_farm_month: number;
  episodes: { farm: string; farm_id: number; house: string; date: string; days: number; level: AdviceLevel; facts: string[] }[];
};
export const adviceApi = {
  farm: (t: string, farmId: number) => request<FarmAdvice>(`/api/farms/${farmId}/advice`, {}, t),
  answer: (t: string, id: number, answer: AdviceAnswer | null, note = "") => request<AdviceNote>(`/api/advice/${id}/answer`, { method: "PUT", body: JSON.stringify({ answer, note }) }, t),
  overview: (t: string) => request<{ today: string; farms: { farm_id: number; farm: string; notes: AdviceNote[] }[] }>("/api/advice/overview", {}, t),
  rules: (t: string) => request<{ rules: AdviceRule[]; metrics: AdviceMetrics; can_edit: boolean }>("/api/advice/rules", {}, t),
  create: (t: string, b: AdviceRuleIn) => request<AdviceRule>("/api/advice/rules", { method: "POST", body: JSON.stringify(b) }, t),
  edit: (t: string, id: number, b: AdviceRuleIn) => request<AdviceRule>(`/api/advice/rules/${id}`, { method: "PUT", body: JSON.stringify(b) }, t),
  act: (t: string, id: number, act: "review" | "on" | "off" | "reset") => request<AdviceRule>(`/api/advice/rules/${id}/${act}`, { method: "POST" }, t),
  remove: (t: string, id: number) => request<{ ok: boolean }>(`/api/advice/rules/${id}`, { method: "DELETE" }, t),
  preview: (t: string, b: AdviceRuleIn & { farm_id?: number | null }) => request<AdvicePreview>("/api/advice/preview", { method: "POST", body: JSON.stringify(b) }, t),
};

/* ---------- 계군 비교 (x축 주령) ---------- */
export type CompareOption = {
  key: string; farm_id: number; farm: string; house: string | null; rearing: boolean; code: string | null; breed: string | null; placed_on: string;
  closed: boolean; from_week: number; to_week: number; program: string | null; left_on: string | null;
};
export type CompareMetric = { key: string; label: string; unit: string; digits: number; ref: boolean; better: boolean | null };
export type CompareEvent = { date: string; age_days: number; kind: "vacc" | "case" | "med"; text: string };
export type CompareFlock = {
  key: string; farm: string; house: string | null; code: string | null; breed: string | null; program: string | null; born: string; placed_on: string;
  closed_on: string | null; left_on: string | null; weeks: Record<string, Record<string, number | null>>; std: Record<string, Record<string, number>>;
  reference_id: number | null; cum_from: number | null; missing: number; events: CompareEvent[];
};
export type FlockCompare = { metrics: CompareMetric[]; flocks: CompareFlock[]; references: RefMeta[] };
export const flockCompareApi = {
  options: (t: string) => request<{ max: number; flocks: CompareOption[] }>("/api/flock-compare/options", {}, t),
  get: (t: string, keys: string[]) => request<FlockCompare>(`/api/flock-compare?keys=${keys.join(",")}`, {}, t),
};

/* ---------- 계사 일정표 ---------- */
export type PlanKind = "in" | "out" | "clean" | "work";
export type HousePlanIn = { house_id: number; kind: PlanKind; start: string; end: string; count?: number | null; note?: string | null; done?: boolean };
export type HousePlanItem = { id: number; kind: PlanKind; start: string; end: string; count: number | null; note: string | null; done: boolean; late: boolean };
type Usual = { value: number; low: number; high: number; n: number } | null;
export type HouseSchedule = {
  today: string; can_edit: boolean; first: string | null;
  houses: { house_id: number; house: string; kind: string; capacity: number | null; empty_since: string | null; cleans: string[]; guess: { date: string; age_days: number; n: number } | null; plans: HousePlanItem[];
    stays: { flock_id: number; code: string | null; breed: string | null; from: string; to: string | null; age_in: number; age_out: number | null; count: number; placed_on: string; how: string | null }[];
    gaps: { from: string; to: string; days: number; cleans: number }[] }[];
  usual: Record<string, { gap: Usual; out_age: Usual }>;
  warnings: { level: "info" | "warn" | "danger"; house: string; code: "in_full" | "out_empty" | "short_gap" | "no_clean" | "work_full" | "late"; date: string; kind?: PlanKind; days?: number; low?: number; n?: number }[];
};
export const housePlanApi = {
  get: (t: string, f: number) => request<HouseSchedule>(`/api/farms/${f}/house-schedule`, {}, t),
  add: (t: string, f: number, b: HousePlanIn) => request<HouseSchedule>(`/api/farms/${f}/house-schedule`, sPost(b), t),
  update: (t: string, f: number, id: number, b: HousePlanIn) => request<HouseSchedule>(`/api/farms/${f}/house-schedule/${id}`, { method: "PUT", body: JSON.stringify(b) }, t),
  remove: (t: string, f: number, id: number) => request<HouseSchedule>(`/api/farms/${f}/house-schedule/${id}`, { method: "DELETE" }, t),
};

/* ---------- 계사 환기 시뮬레이션 ---------- */
export type VentSpec = {
  length: number; width: number; height: number; u_wall: number; u_roof: number; tightness: "tight" | "normal" | "loose"; birds: number; weight_kg: number; egg_kg: number; housing: "cage" | "floor"; tiers: number; heat_adj: number;
  fan_id: string; fan_watts: number; fan_curve: [number, number][]; fans: number; fan_condition: number; inlet: "combi" | "end" | "side"; tunnel_on: number; side_area: number; inlet_area: number;
  pad_area: number; pad_eff: number; pad_on: number; free_area: number; target: number; co2_max: number; rh_max: number; dp_target: number; manure: "daily" | "semiweekly"; floors: number; shaft_area: number; floor_birds: number[] | null; floor_kind: "walk" | "side" | "sealed"; deck_open: number; void_width: number; cage_form: "h" | "a"; rows: number; nests: "none" | "one" | "both"; perch: boolean;
  /** 직접 놓은 것 (3D 계사). 있으면 케이지·산란상·횃대·급이·급수의 자리를 자동으로 정하지 않고 이것을 쓴다 */
  items?: BarnItem[];
};
export type BarnKind = "cage" | "nest" | "perch" | "wall" | "box" | "feed" | "water" | "egg" | "light" | "heater" | "stir" | "fan" | "sensor" | "panel" | "door" | "camera" | "silo";
/** x, z: 가운데 자리 (앞 끝·왼벽에서 m), y: 바닥에서 아랫면까지, q: 층 */
export type BarnItem = { id: string; kind: BarnKind; name: string; x: number; z: number; y: number; len: number; wid: number; hei: number; q: number; auto: boolean };
export type VentControl = { fans: number; speed: number; opening: number; night_fans: number | null; night_from: number; night_to: number };
export type VentWx = { kind: "live" | "hot" | "cold" | "swing" | "manual"; t_min?: number; t_max?: number; rh?: number };
export type VentStep = { at: string; out: number; out_rh: number; zones: number[]; cells: number[]; cells_rh: number[]; layers: number[]; mean: number; lo: number; hi: number; tmin: number; tmax: number; et: number; rh: number; rh_max: number; co2: number; nh3: number; arc: number; fans: number; opening: number; dp: number; q: number; v: number; kw: number; pad: boolean; end: boolean; bc: number[] };
export type VentSummary = { min: number; min_at: string; min_fans: number; max: number; max_at: string; max_fans: number; cold_h: number; ok_h: number; warm_h: number; hot_h: number; swing: number; spot_min: number; spot_max: number; spread: number; et_max: number; nh3_max: number; drop_h: number; min_band: [number, number]; max_band: [number, number]; co2_high: number; co2_max: number; rh_max: number; dp_max: number; v_max: number; kwh_day: number; hours: number };
export type VentRun = { steps: VentStep[]; summary: VentSummary };
export type VentFan = { id: string; maker: string; name: string; size_mm: number; watts: number; curve: [number, number][]; source: string; vfd: boolean };
export type VentDesign = { id: number; name: string; house_id: number | null; spec: VentSpec; control: VentControl; quote: VentQuote | null };
export type VentMyFan = { id: string; name: string; curve: [number, number][]; watts: number; vfd: boolean; size_mm: number };
export type VentQuote = { per_bird: number; spare: boolean; years: number; kwh_won: number; base_won: number; install: number; prices: Record<string, number>; mine: VentMyFan[] };
export type VentChoice = {
  rows: { id: string; fans: number | null; min_fans?: number; kwh?: number; power?: number; buy?: number | null; total?: number | null; break_even?: number; q_bird?: number }[];
  best: string | null; need_q: number; need_bird: number; by: "bird" | "rise"; dp: number; floors: number; inlet_have: number; inlet_want: number; wall_fit: number; speed: number;
};
export type VentOptions = {
  farm: { id: number; name: string }; fans: VentFan[]; example: VentSpec; houses: { id: number; name: string; known: Partial<VentSpec>; area_m2: number | null }[];
  weather: Partial<Record<"hot" | "cold" | "swing", { date: string; t_min: number; t_max: number }>>; has_live: boolean; comfort: [number, number]; hot: number;
  assume: { key: string; label: string; value: number; unit: string }[]; zones: number; designs: VentDesign[]; quote: VentQuote; ref_price: Record<string, { won: number; low: number; high: number; note: string }>;
};
export type VentCheckRow = { fans: number; hot_max: number; hot_et: number; hot_h: number; v_max: number; dp_max: number; cold_min: number; cold_h: number; cold_co2: number; cold_nh3: number; q_max: number; q_bird: number; kwh_year: number | null };
export type VentCheck = { now: VentCheckRow; sweep: VentCheckRow[]; hot_day: { date: string; t_min: number; t_max: number }; cold_day: { date: string; t_min: number; t_max: number } };

export type VentObs = { hour: number; t_out: number; rh_out: number; fans: number; t_in: number };
export type VentCal = { heat_adj: number; before: number; after: number; edge: boolean; rows: { t_in: number; before: number; after: number }[] };

export type BarnOptions = { means: "mean" | "set" | "sensor" | "unknown"; sensor: string | null };
export type BarnLayout = { spec: VentSpec; control: VentControl | null; items: BarnItem[]; options: BarnOptions; updated_at?: string | null };
export type BarnReading = { sensor: string; at: string; temp: number | null; rh: number | null; co2: number | null; nh3: number | null; source: string };
export type BarnRecord = { date: string; temp_min: number | null; temp_max: number | null; humidity: number | null; birds: number | null; mortality: number | null };
export type BarnHouse = { id: number; name: string; kind: string; flock: { age_days: number; age_weeks: number; breed: string | null; code: string | null } | null; layout: BarnLayout | null; start: VentSpec; designs: { id: number; name: string; spec: VentSpec; control: VentControl }[]; known: Partial<VentSpec>; looks_set: boolean; record: BarnRecord | null; readings: Record<string, BarnReading>; can_input: boolean };
export type Barns = { farm: { id: number; name: string }; fans: VentFan[]; comfort: [number, number]; hot: number; can_edit: boolean; has_weather: boolean; houses: BarnHouse[] };
export type BarnAlert = { level: "danger" | "warn" | "info"; code: string; at?: string; peak_at?: string; value?: number; limit?: number; hours?: number; now?: boolean; floor?: number; sensor?: string; calc?: number };
export type BarnWx = { at: string; t: number; rh: number; sun: number; wind: number; rain?: number; snow?: number; cloud?: number | null; dir?: number | null };
/** 잰 값에 맞춘 결과. sensors[].t·h·w: 걸음마다의 목표 온도·습도와 믿음(0~1) */
export type BarnFit = { params: Record<string, { from: number; to: number; edge: boolean }>; sensors: { id: string; x: number; y: number; z: number; t: (number | null)[]; h: (number | null)[]; w: number[]; at: string | null; temp?: number; before?: number; after?: number }[]; apart: string[]; blind: number | null; daily: { lo: number | null; hi: number | null; date: string; at: string | null } | null };
export type BarnLive = { spec: VentSpec; floors: { run: VentRun; empty: boolean }[]; shared: boolean; now: number; has_flock: boolean; weather: BarnWx[]; weather_source: "hourly" | "daily"; alerts: BarnAlert[]; weather_warnings: { title: string; level: string; phase: string; start: string; end: string; guidance: string[] }[]; record: BarnRecord | null; compare: { min: number; max: number; hours: number } | null; aim: number | null; readings: Record<string, BarnReading>; fit: BarnFit | null };
export const barnApi = {
  list: (t: string, f: number) => request<Barns>(`/api/farms/${f}/barns`, {}, t),
  save: (t: string, f: number, h: number, b: BarnLayout) => request<BarnLayout>(`/api/farms/${f}/barns/${h}`, { method: "PUT", body: JSON.stringify(b) }, t),
  remove: (t: string, f: number, h: number) => request<{ ok: boolean }>(`/api/farms/${f}/barns/${h}`, { method: "DELETE" }, t),
  live: (t: string, f: number, h: number) => request<BarnLive>(`/api/farms/${f}/barns/${h}/live`, sPost({}), t),
  readings: (t: string, f: number, h: number, days: number) => request<{ rows: BarnReading[] }>(`/api/farms/${f}/barns/${h}/readings?days=${days}`, {}, t),
  addReadings: (t: string, f: number, h: number, b: { at?: string; rows: Partial<BarnReading>[]; fill_daily: boolean }) => request<{ saved: number; filled: string[]; readings: Record<string, BarnReading> }>(`/api/farms/${f}/barns/${h}/readings`, sPost(b), t),
};

export const ventApi = {
  calibrate: (t: string, f: number, spec: VentSpec, obs: VentObs[]) => request<VentCal>(`/api/farms/${f}/ventilation/calibrate`, sPost({ spec, obs }), t),
  options: (t: string, f: number) => request<VentOptions>(`/api/farms/${f}/ventilation`, {}, t),
  simulate: (t: string, f: number, b: { spec: VentSpec; control: VentControl; weather: VentWx }) => request<{ floors: { mine: VentRun; auto: VentRun; empty: boolean }[]; shared: boolean; weather_source: "hourly" | "daily" | "manual" }>(`/api/farms/${f}/ventilation/simulate`, sPost(b), t),
  check: (t: string, f: number, spec: VentSpec, sweep: boolean) => request<VentCheck>(`/api/farms/${f}/ventilation/check`, sPost({ spec, sweep }), t),
  chooseFan: (t: string, f: number, spec: VentSpec, quote: VentQuote) => request<VentChoice>(`/api/farms/${f}/ventilation/choose-fan`, sPost({ spec, quote }), t),
  save: (t: string, f: number, b: { name: string; house_id: number | null; spec: VentSpec; control: VentControl; quote: VentQuote }, id?: number) => request<{ id: number; designs: VentDesign[] }>(`/api/farms/${f}/ventilation/designs${id ? `?design_id=${id}` : ""}`, sPost(b), t),
  remove: (t: string, f: number, id: number) => request<{ designs: VentDesign[] }>(`/api/farms/${f}/ventilation/designs/${id}`, { method: "DELETE" }, t),
};
