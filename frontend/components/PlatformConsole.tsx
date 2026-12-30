"use client";

/**
 * 플랫폼 관리자 콘솔: 개요(이용 현황) · 컨설팅사 · 계정 · 시스템 · 변경 기록.
 * 플랫폼 운영자용. 농장의 생산 기록·단가·백신 프로그램 내용은 보이지 않고 숫자 집계만 본다.
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import PlatformAdmin from "@/components/PlatformAdmin";
import { formatPhone } from "@/components/Login";
import { ApiError, consoleApi, type FormatCheckRow, type FormatLevel, type FormatsData, type MonitorData, type MonitorEventRow, type MonitorJob, type MonitorKind, type ConsoleAudit, type ConsoleOverview, type ConsoleStatus, type ConsoleSystem, type ConsoleUser } from "@/lib/api";
import { locale, useT } from "@/lib/i18n";
import "../app/analysis.css";
import "../app/admin.css";
import "../app/console.css";

type Tab = "overview" | "monitor" | "formats" | "consultancies" | "users" | "system" | "audit";
const TABS: Tab[] = ["overview", "monitor", "formats", "consultancies", "users", "system", "audit"];
const TAB_LABEL: Record<Tab, string> = { overview: "개요", monitor: "상태 감시", formats: "엑셀 양식", consultancies: "컨설팅사", users: "계정", system: "시스템", audit: "변경 기록" };
const LEVEL: Record<FormatLevel, [string, string]> = {
  ok: ["같음", "s-active"], new: ["첫 기준", "s-temp"], info: ["조금 다름", "s-temp"], warn: ["살펴볼 것", "s-expired"], error: ["읽기 실패", "s-locked"],
};
const RESOLUTION: Record<string, string> = { accepted: "새 기준으로 받아들임", fixed: "파서 고침", ignored: "문제 아님", auto: "자동" };
const KINDS: MonitorKind[] = ["server", "request", "job", "client", "network"];
const KIND_LABEL: Record<MonitorKind, string> = { server: "서버 오류", request: "요청 형식 오류", job: "작업 오류", client: "화면 오류", network: "연결 실패" };
const KIND_HELP: Record<MonitorKind, string> = {
  server: "서버가 요청을 처리하다 실패했습니다. 사용자는 오류 안내를 봤습니다.",
  request: "화면이 보낸 요청의 모양이 서버와 다릅니다. 화면과 서버 버전이 어긋났을 때 주로 납니다.",
  job: "알림·비교 기준 계산 같은 백그라운드 작업이 실패했습니다.",
  client: "사용자 브라우저에서 화면 코드가 오류를 냈습니다.",
  network: "사용자 기기가 서버에 닿지 못했습니다. 기기 오프라인이면 농장 쪽 인터넷 문제입니다.",
};
const JOB_STATE: Record<MonitorJob["state"], [string, string]> = {
  ok: ["정상", "s-active"], failing: ["실패", "s-locked"], stale: ["멈춘 듯함", "s-locked"], never: ["아직 안 돌았음", "s-temp"], off: ["꺼 둠", "s-inactive"],
};
const STATUS_LABEL: Record<ConsoleStatus, string> = {
  active: "사용 중", temp: "임시 비밀번호", expired: "임시 비밀번호 만료", locked: "잠김", inactive: "꺼짐", no_id: "아이디 미등록",
};
const STATUS_CLASS: Record<ConsoleStatus, string> = {
  active: "s-active", temp: "s-temp", expired: "s-expired", locked: "s-locked", inactive: "s-inactive", no_id: "s-temp",
};
const ACTION_LABEL: Record<string, string> = {
  consultancy_created: "컨설팅사 만듦", consultancy_updated: "컨설팅사 수정", user_created: "계정 만듦", user_updated: "계정 수정",
  user_unlocked: "잠금 풂", staff_created: "직원 계정 만듦", staff_updated: "직원 계정 수정", staff_pin_reset: "직원 비밀번호 초기화",
  pin_reset: "비밀번호 초기화", pin_set: "비밀번호 바꿈", email_set: "아이디 정함", farm_created: "농장 등록", farm_updated: "농장 수정",
  import_applied: "엑셀 반영", format_check_resolved: "엑셀 양식 점검 처리", format_rechecked: "엑셀 양식 다시 점검", import_reverted: "엑셀 반영 취소", references_recomputed: "비교 기준 다시 계산",
  alert_settings_updated: "알림 설정 바꿈", biosecurity_logged: "방역 기록", biosecurity_deleted: "방역 기록 지움", birds_shipped: "노계 출하 기록",
  egg_shipped: "계란 출하 기록", dashboard_default_saved: "대시보드 기본값 저장", economics_updated: "농장 단가 바꿈", engine_rule_saved: "규칙 저장",
  engine_rule_deleted: "규칙 지움", farm_info_updated: "농장 정보 수정", farm_vaccine_profile_saved: "농장 백신 설정 저장", flock_placed: "계군 입추",
  flock_moved: "계군 이동", flock_updated: "계군 수정", flock_closed: "계군 마감", flock_deleted: "계군 지움", house_added: "계사 추가",
  house_updated: "계사 수정", lab_created: "검사 등록", lab_updated: "검사 수정", lab_deleted: "검사 지움", lab_imported: "검사 결과 가져옴",
  lab_issued: "검사 결과 발행", lab_unissued: "검사 결과 발행 취소", labels_exported: "학습 자료 내보냄", medication_logged: "투약 기록", clinic_made: "진료 자료 만듦", documents_made: "점검 서류 만듦",
  medication_updated: "투약 기록 수정", medication_deleted: "투약 기록 지움", photos_archived: "사진 보관", program_assigned: "백신 프로그램 지정",
  program_saved: "백신 프로그램 저장", program_version: "백신 프로그램 새 판", reference_created: "비교 기준 등록", reference_updated: "비교 기준 수정",
  vaccination_added: "접종 기록", vaccination_deleted: "접종 기록 지움", vaccination_planned: "접종 계획", vaccination_plan_deleted: "접종 계획 지움",
  vaccine_saved: "백신 저장", vaccine_signal_saved: "백신 신호 저장", vaccine_signal_deleted: "백신 신호 지움", vaccine_supplier_saved: "공급처 저장",
};

const toDate = (s: string) => new Date(s.length > 10 && !/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s + "Z" : s);
const fmtTime = (s: string | null) => (s ? toDate(s).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : "");
const fmtDay = (s: string | null) => (s ? toDate(s).toLocaleDateString(locale(), { month: "short", day: "numeric" }) : "");
const n = (v: number) => v.toLocaleString(locale());

function ago(s: string | null, t: ReturnType<typeof useT>): string {
  if (!s) return t("없음");
  const m = Math.round((Date.now() - toDate(s).getTime()) / 60000);
  if (m < 1) return t("방금");
  if (m < 60) return t("{n}분 전", { n: m });
  if (m < 60 * 24) return t("{n}시간 전", { n: Math.round(m / 60) });
  return t("{n}일 전", { n: Math.round(m / 1440) });
}

function bytes(b: number) {
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}

function uptime(s: number, t: ReturnType<typeof useT>) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? t("{d}일 {h}시간", { d, h }) : h ? t("{h}시간 {m}분", { h, m }) : t("{m}분", { m });
}

export default function PlatformConsole({ token }: { token: string }) {
  const t = useT();
  const [tab, setTab] = useState<Tab>(() => {
    if (typeof window === "undefined") return "overview";
    const q = new URLSearchParams(window.location.search).get("tab") as Tab | null;
    return q && TABS.includes(q) ? q : "overview";
  });
  const go = (x: Tab) => {
    setTab(x);
    const u = new URL(window.location.href);
    if (x === "overview") u.searchParams.delete("tab");
    else u.searchParams.set("tab", x);
    window.history.replaceState(null, "", u.pathname + u.search);
  };

  return (
    <div className="an-wrap pc">
      <header className="an-head">
        <h1>{t("플랫폼 관리")}</h1>
        <span className="an-spacer" />
      </header>
      <nav className="ad-tabs" role="tablist">
        {TABS.map((x) => (
          <button key={x} type="button" role="tab" aria-selected={tab === x} onClick={() => go(x)}>
            {t(TAB_LABEL[x])}
          </button>
        ))}
      </nav>
      {tab === "overview" && <Overview token={token} onOpen={go} />}
      {tab === "monitor" && <Monitor token={token} />}
      {tab === "formats" && <Formats token={token} />}
      {tab === "consultancies" && (
        <div className="ad-body">
          <PlatformAdmin token={token} embedded />
        </div>
      )}
      {tab === "users" && <Users token={token} />}
      {tab === "system" && <System token={token} />}
      {tab === "audit" && <Audit token={token} />}
    </div>
  );
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const t = useT();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    setError(null);
    load().then(setData, (e) => setError(e instanceof ApiError ? e.message : t("불러오지 못했습니다. 잠시 뒤 다시 열어 주세요")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => reload(), [reload]);
  return { data, error, reload };
}

function Overview({ token, onOpen }: { token: string; onOpen: (t: Tab) => void }) {
  const t = useT();
  const { data, error } = useLoad<ConsoleOverview>(() => consoleApi.overview(token), [token]);
  const mon = useLoad<MonitorData>(() => consoleApi.monitor(token), [token]);
  if (error) return <p className="an-error an-pad">{error}</p>;
  if (!data) return <p className="an-muted an-pad">{t("불러오는 중…")}</p>;
  const T = data.totals;
  const M = mon.data;
  const attention = (data.status.locked ?? 0) + (data.status.expired ?? 0) + (data.status.no_id ?? 0);
  return (
    <div className="ad-body pc-grid">
      <section className="pc-kpis" aria-label={t("전체 이용 현황")}>
        <div className="pc-kpi">
          <span className="pc-kpi-n">{n(T.consultancies)}</span>
          <span className="pc-kpi-l">{t("컨설팅사")}</span>
          {T.consultancies_all > T.consultancies && <span className="pc-kpi-s">{t("꺼진 곳 {n}", { n: T.consultancies_all - T.consultancies })}</span>}
        </div>
        <div className="pc-kpi">
          <span className="pc-kpi-n">{n(T.farms)}</span>
          <span className="pc-kpi-l">{t("농장")}</span>
          <span className="pc-kpi-s">{t("계사 {h} · 키우는 계군 {f}", { h: n(T.houses), f: n(T.flocks_active) })}</span>
        </div>
        <div className="pc-kpi">
          <span className="pc-kpi-n">{n(T.users_active)}</span>
          <span className="pc-kpi-l">{t("사용 중인 계정")}</span>
          <span className="pc-kpi-s">{t("직원 {s} · 농장 {f} · 플랫폼 {p}", { s: T.staff, f: T.farm_users, p: T.platform })}</span>
        </div>
        <div className="pc-kpi">
          <span className="pc-kpi-n">{n(T.records_7d)}</span>
          <span className="pc-kpi-l">{t("최근 7일 일일 기록")}</span>
          <span className="pc-kpi-s">{t("전체 {n}건", { n: n(T.records) })}</span>
        </div>
        <div className="pc-kpi">
          <span className="pc-kpi-n">{n(T.logins_7d)}</span>
          <span className="pc-kpi-l">{t("최근 7일 로그인한 계정")}</span>
        </div>
      </section>

      {M && M.health !== "ok" && (
        <button type="button" className={`pc-alert ${M.health === "problem" ? "is-bad" : ""}`} onClick={() => onOpen("monitor")}>
          <strong>{t(M.health === "problem" ? "확인할 문제가 있습니다" : "살펴볼 오류가 있습니다")}</strong>
          <span>{healthReason(M, t)}</span>
          <span className="pc-alert-go">{t("상태 감시 보기")}</span>
        </button>
      )}
      {M?.formats && M.formats.open > 0 && (
        <button type="button" className={`pc-alert ${M.formats.errors ? "is-bad" : ""}`} onClick={() => onOpen("formats")}>
          <strong>{t("엑셀 양식이 달라진 농장이 있습니다")}</strong>
          <span>{t("살펴볼 점검 {n}건 (읽기 실패 {e}건). 파서를 고치거나 새 기준으로 받아들여 주세요.", { n: M.formats.open, e: M.formats.errors })}</span>
          <span className="pc-alert-go">{t("엑셀 양식 보기")}</span>
        </button>
      )}
      {attention > 0 && (
        <button type="button" className="pc-alert" onClick={() => onOpen("users")}>
          <strong>{t("살펴볼 계정 {n}개", { n: attention })}</strong>
          <span>
            {[
              data.status.locked ? t("잠김 {n}", { n: data.status.locked }) : null,
              data.status.expired ? t("임시 비밀번호 만료 {n}", { n: data.status.expired }) : null,
              data.status.no_id ? t("아이디 미등록 {n}", { n: data.status.no_id }) : null,
            ].filter(Boolean).join(", ")}
          </span>
          <span className="pc-alert-go">{t("계정 보기")}</span>
        </button>
      )}

      <section className="an-card pc-wide">
        <h2 className="pc-h2">{t("컨설팅사별 이용 현황")}</h2>
        <div className="an-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("컨설팅사")}</th>
                <th className="num">{t("농장")}</th>
                <th className="num">{t("직원")}</th>
                <th className="num">{t("농장 계정")}</th>
                <th className="num">{t("최근 7일 기록")}</th>
                <th>{t("마지막 기록")}</th>
                <th>{t("마지막 로그인")}</th>
              </tr>
            </thead>
            <tbody>
              {data.consultancies.map((c) => (
                <tr key={c.id} className={c.active ? "" : "is-off"}>
                  <td className="strong">{c.name}{!c.active && <span className="ad-badge s-inactive pc-ml">{t("꺼짐")}</span>}</td>
                  <td className="num">{c.farms}</td>
                  <td className="num">{c.staff}</td>
                  <td className="num">{c.farm_users}</td>
                  <td className="num">{c.records_7d ? n(c.records_7d) : <span className="an-muted">0</span>}</td>
                  <td>{c.last_record ? fmtDay(c.last_record) : <span className="an-muted">{t("없음")}</span>}</td>
                  <td>{ago(c.last_login, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="an-muted pc-foot">{t("숫자만 집계합니다. 농장 기록 내용·단가·백신 프로그램은 각 컨설팅사 안에서만 보입니다.")}</p>
      </section>

      <section className="an-card">
        <h2 className="pc-h2">{t("최근 로그인")}</h2>
        <ul className="pc-list">
          {data.recent_logins.map((r, i) => (
            <li key={i}>
              <span className="strong">{r.name}</span>
              <span className="an-muted">{[r.role_label, r.consultancy].filter(Boolean).join(" · ")}</span>
              <span className="pc-when">{ago(r.at, t)}</span>
            </li>
          ))}
          {!data.recent_logins.length && <li className="an-muted">{t("아직 로그인 기록이 없습니다")}</li>}
        </ul>
      </section>
    </div>
  );
}

function Users({ token }: { token: string }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");
  const [only, setOnly] = useState<"" | "attention">("");
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ name: string; login: string; pin: string } | null>(null);
  const { data, error, reload } = useLoad(() => consoleApi.users(token, { role }), [token, role]);
  const ql = q.trim().toLowerCase();
  const rows = (data?.users ?? []).filter((u) => {
    if (only === "attention" && !["locked", "expired", "no_id"].includes(u.status)) return false;
    if (!ql) return true;
    return [u.name, u.login, u.phone, u.consultancy, ...u.farms].some((v) => v && v.toLowerCase().includes(ql));
  });

  const act = async (u: ConsoleUser, kind: "reset" | "unlock" | "off" | "on") => {
    if (kind === "reset" && !window.confirm(t("{name}님 비밀번호를 초기화할까요? 지금 쓰는 비밀번호로는 더 이상 로그인할 수 없습니다.", { name: u.name }))) return;
    if (kind === "off" && !window.confirm(t("{name}님 계정을 끌까요? 바로 로그아웃되고 다시 켤 때까지 로그인할 수 없습니다.", { name: u.name }))) return;
    setBusy(u.id);
    setMsg(null);
    try {
      if (kind === "reset") {
        const r = await consoleApi.resetPin(token, u.id);
        setIssued({ name: u.name, login: r.login, pin: r.temp_pin });
      } else if (kind === "unlock") {
        await consoleApi.unlock(token, u.id);
        setMsg(t("{name}님 잠금을 풀었습니다", { name: u.name }));
      } else {
        await consoleApi.setActive(token, u.id, kind === "on");
        setMsg(t(kind === "on" ? "{name}님 계정을 켰습니다" : "{name}님 계정을 껐습니다", { name: u.name }));
      }
      reload();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : t("처리하지 못했습니다"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ad-body">
      <div className="ad-toolbar">
        <input className="ad-search" type="search" value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={t("이름·아이디·컨설팅사·농장으로 찾기")} aria-label={t("계정 찾기")} />
        <select className="pc-select" value={role} onChange={(e) => setRole(e.target.value)} aria-label={t("계정 종류")}>
          <option value="">{t("모든 계정")}</option>
          <option value="staff">{t("컨설팅사 직원")}</option>
          <option value="farm">{t("농장 계정")}</option>
          <option value="platform">{t("플랫폼 관리자")}</option>
        </select>
        <label className="pc-check">
          <input type="checkbox" checked={only === "attention"} onChange={(e) => setOnly(e.target.checked ? "attention" : "")} />
          {t("살펴볼 계정만")}
        </label>
        <span className="an-spacer" />
        <span className="an-muted">{t("{n}개", { n: rows.length })}</span>
      </div>
      {error && <p className="an-error">{error}</p>}
      {msg && <p className="pc-msg" role="status">{msg}</p>}
      <section className="an-card">
        <div className="an-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("이름")}</th>
                <th>{t("아이디")}</th>
                <th>{t("역할")}</th>
                <th>{t("소속")}</th>
                <th>{t("상태")}</th>
                <th>{t("마지막 로그인")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className={u.status === "inactive" ? "is-off" : ""}>
                  <td>
                    <span className="strong">{u.name}</span>
                    {u.phone && <div className="an-muted pc-sub">{formatPhone(u.phone)}</div>}
                  </td>
                  <td>{u.login ?? <span className="an-muted">{t("아이디 미등록")}</span>}</td>
                  <td>{t(u.role_label)}</td>
                  <td>
                    {u.consultancy ?? <span className="an-muted">{u.role === "platform_admin" ? t("플랫폼") : t("없음")}</span>}
                    {u.farms.length > 0 && <div className="an-muted pc-sub">{u.farms.join(", ")}</div>}
                  </td>
                  <td><span className={`ad-badge ${STATUS_CLASS[u.status]}`}>{t(STATUS_LABEL[u.status])}</span></td>
                  <td>{u.last_login_at ? fmtTime(u.last_login_at) : <span className="an-muted">{t("없음")}</span>}</td>
                  <td className="ad-actions">
                    {u.status === "locked" && (
                      <button type="button" className="an-mini" disabled={busy === u.id} onClick={() => act(u, "unlock")}>{t("잠금 풀기")}</button>
                    )}
                    {u.status !== "inactive" && (
                      <button type="button" className="an-mini" disabled={busy === u.id} onClick={() => act(u, "reset")}>{t("비밀번호 초기화")}</button>
                    )}
                    <button type="button" className="an-mini" disabled={busy === u.id} onClick={() => act(u, u.status === "inactive" ? "on" : "off")}>
                      {t(u.status === "inactive" ? "켜기" : "끄기")}
                    </button>
                  </td>
                </tr>
              ))}
              {data && !rows.length && (
                <tr><td colSpan={7} className="an-muted pc-empty">{t("맞는 계정이 없습니다")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {issued && (
        <div className="ad-drawer-bg" onClick={() => setIssued(null)}>
          <div className="ad-issued" role="dialog" aria-modal="true" aria-labelledby="pc-issued" onClick={(e) => e.stopPropagation()}>
            <h2 id="pc-issued">{t("{name}님 비밀번호를 초기화했습니다", { name: issued.name })}</h2>
            <dl>
              <dt>{t("아이디")}</dt>
              <dd>{issued.login}</dd>
              <dt>{t("임시 비밀번호")}</dt>
              <dd className="ad-pin num">{issued.pin}</dd>
            </dl>
            <p>{t("이 번호는 지금 한 번만 보입니다. 본인에게 알려 주세요. 7일 안에 로그인해 새 비밀번호를 정해야 하고, 지나면 다시 초기화해야 합니다.")}</p>
            <div className="an-actions">
              <button type="button" className="ad-btn an-primary" onClick={() => setIssued(null)}>{t("확인")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function System({ token }: { token: string }) {
  const t = useT();
  const { data, error, reload } = useLoad<ConsoleSystem>(() => consoleApi.system(token), [token]);
  if (error) return <p className="an-error an-pad">{error}</p>;
  if (!data) return <p className="an-muted an-pad">{t("불러오는 중…")}</p>;
  const v = data.version, r = data.runtime, j = data.jobs;
  return (
    <div className="ad-body pc-grid">
      <section className="an-card">
        <h2 className="pc-h2">{t("버전")}</h2>
        <dl className="pc-dl">
          <dt>{t("커밋")}</dt><dd className="num">{v.commit ?? t("알 수 없음")}{v.branch && <span className="an-muted"> ({v.branch})</span>}</dd>
          <dt>{t("커밋 날짜")}</dt><dd>{fmtTime(v.commit_date) || t("알 수 없음")}</dd>
          <dt>{t("내용")}</dt><dd>{v.message ?? ""}</dd>
          <dt>{t("DB 구조 버전")}</dt><dd className="num">{r.migration ?? t("알 수 없음")}</dd>
        </dl>
      </section>
      <section className="an-card">
        <h2 className="pc-h2">{t("서버")}</h2>
        <dl className="pc-dl">
          <dt>{t("실행 시간")}</dt><dd>{uptime(r.uptime_s, t)} <span className="an-muted">({t("{when}부터", { when: fmtTime(r.started_at) })})</span></dd>
          <dt>{t("환경")}</dt><dd>{r.env}</dd>
          <dt>{t("데이터베이스")}</dt><dd>{r.db}</dd>
          <dt>Python</dt><dd className="num">{r.python}</dd>
          <dt>{t("운영체제")}</dt><dd>{r.os}</dd>
        </dl>
      </section>
      <section className="an-card">
        <h2 className="pc-h2">{t("비교 기준 계산")}</h2>
        <dl className="pc-dl">
          <dt>{t("품종사 기준표")}</dt><dd>{t("{n}개", { n: j.breeder_tables })}</dd>
          <dt>{t("데이터 기준")}</dt><dd>{t("{n}개", { n: j.data_refs })} <span className="an-muted">{j.data_refs_at ? t("{when} 계산", { when: ago(j.data_refs_at, t) }) : ""}</span></dd>
          <dt>{t("농장별 모델")}</dt>
          <dd>
            {t("쓰는 중 {a} / 학습한 농장 {b}", { a: j.farm_models, b: j.farm_models_tried })}{" "}
            <span className="an-muted">{j.farm_models_at ? t("{when} 학습", { when: ago(j.farm_models_at, t) }) : ""}</span>
          </dd>
        </dl>
        <p className="an-muted pc-foot">{t("매일 새벽에 다시 계산합니다. 농장별 모델은 검증에서 기본 기준보다 정확할 때만 씁니다.")}</p>
      </section>
      <section className="an-card">
        <h2 className="pc-h2">{t("저장된 데이터")}</h2>
        <dl className="pc-dl">
          {Object.entries(data.tables).map(([k, val]) => (
            <Fragment key={k}><dt>{t(k)}</dt><dd className="num">{n(val)}</dd></Fragment>
          ))}
          <dt>{t("올린 파일")}</dt><dd className="num">{t("{n}개", { n: n(data.storage.files) })} · {bytes(data.storage.bytes)}</dd>
        </dl>
      </section>
      <div className="pc-wide pc-right">
        <button type="button" className="ad-btn" onClick={reload}>{t("새로 고침")}</button>
      </div>
    </div>
  );
}

function Audit({ token }: { token: string }) {
  const t = useT();
  const [action, setAction] = useState("");
  const { data, error } = useLoad<{ actions: string[]; rows: ConsoleAudit[]; roles: Record<string, string> }>(() => consoleApi.audit(token, { action }), [token, action]);
  const roles = data?.roles ?? {};
  const detail = (d: Record<string, unknown>) =>
    Object.entries(d)
      .filter(([k, v]) => !["by", "consultancy_id", "fields"].includes(k) && v !== null && typeof v !== "object")
      .map(([k, v]) =>
        k === "role" ? t("역할 {v}", { v: t(roles[String(v)] ?? String(v)) })
          : k === "active" ? t(v ? "켬" : "끔")
          : k === "name" ? t("이름 {v}", { v: String(v) })
          : `${k}: ${String(v)}`)
      .join(", ");
  return (
    <div className="ad-body">
      <div className="ad-toolbar">
        <select className="pc-select" value={action} onChange={(e) => setAction(e.target.value)} aria-label={t("작업 종류")}>
          <option value="">{t("모든 작업")}</option>
          {(data?.actions ?? []).map((a) => <option key={a} value={a}>{ACTION_LABEL[a] ? t(ACTION_LABEL[a]) : a}</option>)}
        </select>
        <span className="an-spacer" />
        <span className="an-muted">{t("최근 {n}건", { n: data?.rows.length ?? 0 })}</span>
      </div>
      {error && <p className="an-error">{error}</p>}
      <section className="an-card">
        <div className="an-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("시각")}</th>
                <th>{t("작업")}</th>
                <th>{t("한 사람")}</th>
                <th>{t("컨설팅사")}</th>
                <th>{t("대상")}</th>
                <th>{t("내용")}</th>
              </tr>
            </thead>
            <tbody>
              {(data?.rows ?? []).map((r) => (
                <tr key={r.id}>
                  <td className="pc-nowrap">{fmtTime(r.at)}</td>
                  <td>{ACTION_LABEL[r.action] ? t(ACTION_LABEL[r.action]) : <span className="num">{r.action}</span>}</td>
                  <td>{r.actor ?? <span className="an-muted">{t("시스템")}</span>}</td>
                  <td>{r.consultancy ?? <span className="an-muted">{t("플랫폼")}</span>}</td>
                  <td>{[r.target_user, r.target_farm].filter(Boolean).join(" · ")}</td>
                  <td className="an-muted pc-detail">{detail(r.detail)}</td>
                </tr>
              ))}
              {data && !data.rows.length && (
                <tr><td colSpan={6} className="an-muted pc-empty">{t("기록이 없습니다")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function healthReason(m: MonitorData, t: ReturnType<typeof useT>): string {
  const parts: string[] = [];
  for (const j of m.jobs) if (j.state === "failing" || j.state === "stale") parts.push(t("{job} {state}", { job: t(j.label), state: t(JOB_STATE[j.state][0]) }));
  for (const k of KINDS) if (m.summary[k].today) parts.push(t("오늘 {kind} {n}건", { kind: t(KIND_LABEL[k]), n: m.summary[k].today }));
  if (m.formats?.open) parts.push(t("엑셀 양식 살펴볼 것 {n}건", { n: m.formats.open }));
  return parts.join(", ");
}

function scopeName(c: MonitorEventRow["consultancies"][number], t: ReturnType<typeof useT>) {
  return c.name ?? (c.scope === "platform" ? t("플랫폼") : c.scope === "none" ? t("로그인 전") : t("없음"));
}

function Bars({ daily }: { daily: { day: string; n: number }[] }) {
  const max = Math.max(1, ...daily.map((d) => d.n));
  return (
    <svg className="pc-bars" viewBox={`0 0 ${daily.length * 6} 20`} width={daily.length * 6} height="20" role="img"
      aria-label={daily.map((d) => `${d.day} ${d.n}`).join(", ")}>
      {daily.map((d, i) => (
        <rect key={d.day} x={i * 6} y={d.n ? 20 - Math.max(2, (d.n / max) * 20) : 19} width="4" height={d.n ? Math.max(2, (d.n / max) * 20) : 1}
          className={d.n ? (i === daily.length - 1 ? "on today" : "on") : "off"} />
      ))}
    </svg>
  );
}

function Monitor({ token }: { token: string }) {
  const t = useT();
  const [kind, setKind] = useState<MonitorKind | "">("");
  const [resolved, setResolved] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { data, error, reload } = useLoad<MonitorData>(() => consoleApi.monitor(token, { kind, resolved }), [token, kind, resolved]);
  if (error) return <p className="an-error an-pad">{error}</p>;
  if (!data) return <p className="an-muted an-pad">{t("불러오는 중…")}</p>;

  const mark = async (e: MonitorEventRow, done: boolean) => {
    setMsg(null);
    try {
      await (done ? consoleApi.resolve(token, e.id) : consoleApi.reopen(token, e.id));
      setMsg(t(done ? "해결로 표시했습니다. 다시 나면 목록에 돌아옵니다." : "다시 열었습니다"));
      setOpen(null);
      reload();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : t("처리하지 못했습니다"));
    }
  };
  const health = {
    ok: [t("지금 확인할 문제가 없습니다"), t("오늘 난 오류가 없고 백그라운드 작업도 제때 돌고 있습니다.")],
    warning: [t("살펴볼 오류가 있습니다"), healthReason(data, t)],
    problem: [t("확인할 문제가 있습니다"), healthReason(data, t)],
  }[data.health];

  return (
    <div className="ad-body pc-grid">
      <section className={`pc-health is-${data.health}`} role="status">
        <strong>{health[0]}</strong>
        <span>{health[1]}</span>
        <button type="button" className="an-mini" onClick={reload}>{t("새로 고침")}</button>
      </section>

      <section className="pc-kpis pc-kinds" aria-label={t("종류별 오류")}>
        {KINDS.map((k) => {
          const S = data.summary[k];
          return (
            <button key={k} type="button" className={`pc-kpi pc-kind-btn ${kind === k ? "is-on" : ""}`} aria-pressed={kind === k}
              onClick={() => setKind(kind === k ? "" : k)} title={t(KIND_HELP[k])}>
              <span className="pc-kpi-l">{t(KIND_LABEL[k])}</span>
              <span className={`pc-kpi-n ${S.today ? "is-hot" : ""}`}>{n(S.today)}</span>
              <span className="pc-kpi-s">{t("오늘 · 7일 {w} · 남은 묶음 {o}", { w: n(S.week), o: S.open })}</span>
            </button>
          );
        })}
      </section>

      <section className="an-card pc-wide">
        <h2 className="pc-h2">{t("백그라운드 작업")}</h2>
        <div className="an-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("작업")}</th>
                <th>{t("상태")}</th>
                <th>{t("마지막 성공")}</th>
                <th>{t("마지막 실패")}</th>
                <th className="num">{t("실행 / 실패")}</th>
                <th className="num">{t("걸린 시간")}</th>
              </tr>
            </thead>
            <tbody>
              {data.jobs.map((j) => (
                <tr key={j.name}>
                  <td>
                    <span className="strong">{t(j.label)}</span>
                    {j.every_s && <div className="an-muted pc-sub">{j.every_s >= 86400 ? t("하루 한 번") : t("{m}분마다", { m: Math.round(j.every_s / 60) })}</div>}
                  </td>
                  <td><span className={`ad-badge ${JOB_STATE[j.state][1]}`}>{t(JOB_STATE[j.state][0])}</span></td>
                  <td>{j.last_ok_at ? ago(j.last_ok_at, t) : <span className="an-muted">{t("없음")}</span>}</td>
                  <td>
                    {j.last_error_at ? (
                      <>
                        {ago(j.last_error_at, t)}
                        <div className="an-muted pc-sub pc-detail">{j.last_error}</div>
                      </>
                    ) : <span className="an-muted">{t("없음")}</span>}
                  </td>
                  <td className="num">{n(j.runs)} / {n(j.failures)}</td>
                  <td className="num">{j.last_duration_ms != null ? (j.last_duration_ms >= 1000 ? `${(j.last_duration_ms / 1000).toFixed(1)}s` : `${j.last_duration_ms}ms`) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.jobs.some((j) => j.state === "stale") && (
          <p className="pc-foot pc-warn">{t("'멈춘 듯함'은 정해진 주기의 두 배가 지나도록 돌지 않았다는 뜻입니다. 서버가 다시 시작되며 멈췄는지 확인해 주세요.")}</p>
        )}
      </section>

      <section className="pc-wide">
        <div className="ad-toolbar">
          <div className="pc-seg" role="group" aria-label={t("오류 종류")}>
            <button type="button" aria-pressed={kind === ""} onClick={() => setKind("")}>{t("전체")}</button>
            {KINDS.map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{t(KIND_LABEL[k])}</button>
            ))}
          </div>
          <label className="pc-check">
            <input type="checkbox" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
            {t("해결한 것도 보기")}
          </label>
          <span className="an-spacer" />
          <span className="an-muted">{t("{n}개 묶음", { n: data.events.length })}</span>
        </div>
        {msg && <p className="pc-msg" role="status">{msg}</p>}
        {kind && <p className="an-muted pc-foot pc-kind-help">{t(KIND_HELP[kind])}</p>}
        <div className="an-card pc-events">
          {data.events.map((e) => (
            <div key={e.id} className={`pc-ev ${open === e.id ? "is-open" : ""} ${e.resolved_at ? "is-done" : ""}`}>
              <button type="button" className="pc-ev-row" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
                <span className={`pc-kind k-${e.kind}`}>{t(KIND_LABEL[e.kind])}</span>
                <span className="pc-ev-main">
                  <span className="pc-ev-title">{e.title}</span>
                  <span className="an-muted pc-sub">
                    {[e.where, e.consultancies.map((c) => scopeName(c, t)).slice(0, 2).join(", "), e.context.device].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Bars daily={e.daily} />
                <span className="pc-ev-count num">
                  <strong>{n(e.count)}</strong>
                  <span className="an-muted">{e.today ? t("오늘 {n}", { n: e.today }) : t("오늘 0")}</span>
                </span>
                <span className="pc-when">{ago(e.last_at, t)}</span>
              </button>
              {open === e.id && (
                <div className="pc-ev-detail">
                  <dl className="pc-dl">
                    <dt>{t("처음 · 마지막")}</dt><dd>{fmtTime(e.first_at)} · {fmtTime(e.last_at)}</dd>
                    {e.where && e.where !== e.context.screen && <><dt>{t("위치")}</dt><dd className="num">{e.where}</dd></>}
                    {e.context.screen && <><dt>{t("화면")}</dt><dd className="num">{e.context.screen}</dd></>}
                    {e.context.status != null && <><dt>{t("응답")}</dt><dd>{e.context.status}{e.context.ms != null && ` · ${e.context.ms}ms`}</dd></>}
                    {e.context.device && <><dt>{t("마지막 기기")}</dt><dd>{e.context.device}</dd></>}
                    <dt>{t("컨설팅사")}</dt>
                    <dd>{e.consultancies.map((c) => `${scopeName(c, t)} ${c.count}`).join(", ")}</dd>
                    {e.users.length > 0 && (
                      <><dt>{t("겪은 사람")}</dt><dd>{e.users.map((u) => `${u.name}${u.login ? ` (${u.login})` : ""} ${u.count}`).join(", ")}</dd></>
                    )}
                  </dl>
                  {e.detail && <pre className="pc-trace">{e.detail}</pre>}
                  <div className="an-actions">
                    {e.resolved_at
                      ? <button type="button" className="ad-btn" onClick={() => mark(e, false)}>{t("다시 열기")}</button>
                      : <button type="button" className="ad-btn an-primary" onClick={() => mark(e, true)}>{t("해결로 표시")}</button>}
                  </div>
                </div>
              )}
            </div>
          ))}
          {!data.events.length && (
            <p className="an-muted pc-empty">{t(resolved || kind ? "맞는 기록이 없습니다" : "남은 오류가 없습니다. 새로 나면 여기에 모입니다.")}</p>
          )}
        </div>
        <p className="an-muted pc-foot">{t("같은 오류는 한 줄로 묶어 셉니다. 입력값·비밀번호는 저장하지 않으며, 90일 동안 다시 나지 않은 기록은 지웁니다.")}</p>
      </section>
    </div>
  );
}

function Formats({ token }: { token: string }) {
  const t = useT();
  const [show, setShow] = useState<"open" | "all">("open");
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { data, error, reload } = useLoad<FormatsData>(() => consoleApi.formats(token, show), [token, show]);
  if (error) return <p className="an-error an-pad">{error}</p>;
  if (!data) return <p className="an-muted an-pad">{t("불러오는 중…")}</p>;

  const act = async (c: FormatCheckRow, what: "accepted" | "fixed" | "ignored" | "reopen" | "recheck") => {
    setMsg(null);
    setBusy(c.id);
    try {
      if (what === "recheck") {
        const r = await consoleApi.formatRecheck(token, c.id);
        setMsg(r.level === "warn" || r.level === "error"
          ? t("다시 읽었지만 아직 달라 보입니다: {s}", { s: t(LEVEL[r.level][0]) })
          : t("지금 파서로 다시 읽으니 문제가 없습니다. 해결로 표시했습니다."));
      } else if (what === "reopen") {
        await consoleApi.formatReopen(token, c.id);
        setMsg(t("다시 열었습니다"));
      } else {
        await consoleApi.formatResolve(token, c.id, what);
        setMsg(t(what === "accepted" ? "이 파일의 양식을 새 기준으로 삼았습니다. 다음 업로드부터 이것과 견줍니다." : "처리했습니다"));
      }
      setOpen(null);
      reload();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : t("처리하지 못했습니다"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ad-body pc-grid">
      <section className={`pc-health is-${data.errors ? "problem" : data.open ? "warning" : "ok"}`} role="status">
        <strong>{data.open ? t("살펴볼 엑셀 양식 {n}건", { n: data.open }) : t("엑셀 양식이 모두 기준과 같습니다")}</strong>
        <span>{t("농장 엑셀을 올릴 때마다 지난번 기준 양식과 이름표·시트 모양·읽힌 항목을 견줍니다. 값은 보지 않습니다.")}</span>
        <button type="button" className="an-mini" onClick={reload}>{t("새로 고침")}</button>
      </section>

      <section className="an-card pc-wide">
        <h2 className="pc-h2">{t("농장별 엑셀 양식")}</h2>
        <div className="an-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("농장")}</th>
                <th>{t("양식")}</th>
                <th>{t("마지막 점검")}</th>
                <th>{t("기준 양식")}</th>
                <th className="num">{t("살펴볼 것")}</th>
              </tr>
            </thead>
            <tbody>
              {data.farms.map((f) => (
                <tr key={f.farm.id} className={f.active ? "" : "is-off"}>
                  <td>
                    <span className="strong">{f.farm.name}</span>
                    {f.consultancy && <div className="an-muted pc-sub">{f.consultancy}</div>}
                  </td>
                  <td className="pc-sub">{f.importer.label}</td>
                  <td>
                    {f.last ? (
                      <>
                        <span className={`ad-badge ${LEVEL[f.last.level][1]}`}>{t(LEVEL[f.last.level][0])}</span>
                        <div className="an-muted pc-sub">{ago(f.last.at, t)} · {f.last.filename}</div>
                      </>
                    ) : <span className="an-muted">{t("아직 없음")}</span>}
                  </td>
                  <td>{f.base_at ? fmtDay(f.base_at) : <span className="an-muted">{t("없음 (다음 업로드가 기준)")}</span>}</td>
                  <td className="num">{f.open ? <strong className="pc-warn">{f.open}</strong> : <span className="an-muted">0</span>}</td>
                </tr>
              ))}
              {!data.farms.length && <tr><td colSpan={5} className="an-muted">{t("엑셀 양식이 지정된 농장이 없습니다")}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="pc-wide">
        <div className="ad-toolbar">
          <div className="pc-seg" role="group" aria-label={t("보기")}>
            <button type="button" aria-pressed={show === "open"} onClick={() => setShow("open")}>{t("살펴볼 것")}</button>
            <button type="button" aria-pressed={show === "all"} onClick={() => setShow("all")}>{t("모든 점검")}</button>
          </div>
          <span className="an-spacer" />
          <span className="an-muted">{t("{n}건", { n: data.checks.length })}</span>
        </div>
        {msg && <p className="pc-msg" role="status">{msg}</p>}
        <div className="an-card pc-events">
          {data.checks.map((c) => {
            const main = c.findings.filter((f) => f.level === "warn" || f.level === "error");
            return (
              <div key={c.id} className={`pc-ev ${open === c.id ? "is-open" : ""} ${c.resolved_at ? "is-done" : ""}`}>
                <button type="button" className="pc-ev-row pc-fmt-row" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                  <span className={`ad-badge ${LEVEL[c.level][1]}`}>{t(LEVEL[c.level][0])}</span>
                  <span className="pc-ev-main">
                    <span className="pc-ev-title">{c.farm.name} · {c.filename}</span>
                    <span className="an-muted pc-sub">
                      {(main.length ? main : c.findings).map((f) => t(f.text)).slice(0, 2).join(" · ") || t("기준과 같습니다")}
                    </span>
                  </span>
                  <span className="pc-when">{ago(c.created_at, t)}</span>
                </button>
                {open === c.id && (
                  <div className="pc-ev-detail">
                    <dl className="pc-dl">
                      <dt>{t("농장 · 양식")}</dt><dd>{[c.farm.name, c.consultancy, c.importer.label].filter(Boolean).join(" · ")}</dd>
                      <dt>{t("올린 때 · 사람")}</dt><dd>{fmtTime(c.created_at)}{c.uploaded_by ? ` · ${c.uploaded_by.name} (${c.uploaded_by.role})` : ` · ${t("서버에서 반영")}`}</dd>
                      <dt>{t("파일 모양")}</dt>
                      <dd>{t("시트 {s}개 · 이름표 {l}개 · 계사 {h}개 · 읽은 기록 {r}건 · 항목 {m}개", { s: c.shape.sheets ?? 0, l: c.shape.labels, h: c.shape.houses, r: n(c.shape.rows ?? 0), m: c.shape.metrics })}
                        {c.shape.first && ` · ${c.shape.first} ~ ${c.shape.last}`}</dd>
                      <dt>{t("견준 기준")}</dt><dd>{c.base ? `${fmtTime(c.base.created_at)} · ${c.base.filename}` : t("없음 (이 파일이 첫 기준)")}</dd>
                      {c.resolved_at && <><dt>{t("처리")}</dt><dd>{t(RESOLUTION[c.resolution || ""] || c.resolution || "")} · {fmtTime(c.resolved_at)}</dd></>}
                    </dl>
                    <ul className="pc-fmt-list">
                      {c.findings.map((f, i) => (
                        <li key={i} className={`is-${f.level}`}>
                          <span className={`ad-badge ${LEVEL[f.level][1]}`}>{t(LEVEL[f.level][0])}</span>
                          <span>
                            {t(f.text)}
                            {f.items.length > 0 && <span className="pc-fmt-items">{f.items.join(", ")}</span>}
                          </span>
                        </li>
                      ))}
                      {!c.findings.length && <li className="an-muted">{t("기준과 같습니다")}</li>}
                    </ul>
                    {c.error && <pre className="pc-trace">{c.error}</pre>}
                    <div className="an-actions">
                      {c.can_recheck && <button type="button" className="ad-btn" disabled={busy === c.id} onClick={() => act(c, "recheck")}>{t("지금 파서로 다시 점검")}</button>}
                      {c.resolved_at ? (
                        <button type="button" className="ad-btn" disabled={busy === c.id} onClick={() => act(c, "reopen")}>{t("다시 열기")}</button>
                      ) : (
                        <>
                          <button type="button" className="ad-btn" disabled={busy === c.id} onClick={() => act(c, "ignored")}>{t("문제 아님")}</button>
                          <button type="button" className="ad-btn" disabled={busy === c.id} onClick={() => act(c, "fixed")}>{t("파서 고침")}</button>
                          {c.level !== "error" && (
                            <button type="button" className="ad-btn an-primary" disabled={busy === c.id} onClick={() => act(c, "accepted")}>{t("새 기준으로 받아들이기")}</button>
                          )}
                        </>
                      )}
                    </div>
                    <p className="an-muted pc-foot">{t("'새 기준으로 받아들이기'는 바뀐 양식이 맞게 읽힐 때 씁니다. 파서가 놓치는 항목이 있으면 파서를 고친 뒤 '지금 파서로 다시 점검'으로 확인하세요. 다시 점검은 기록을 바꾸지 않습니다.")}</p>
                  </div>
                )}
              </div>
            );
          })}
          {!data.checks.length && (
            <p className="an-muted pc-empty">{t(show === "open" ? "살펴볼 양식 변화가 없습니다. 생기면 여기에 모입니다." : "아직 점검 기록이 없습니다")}</p>
          )}
        </div>
      </section>
    </div>
  );
}
