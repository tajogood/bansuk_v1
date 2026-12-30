"use client";
import dynamic from "next/dynamic";
import { ageOf } from "@/lib/format";
import { go } from "@/lib/base";

import { Tip } from "@/components/help/Help";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import LangToggle from "@/components/LangToggle";
import NotificationBell from "@/components/NotificationBell";
import type { Pending } from "@/components/lab/ImageManager";
import ReportSheet from "@/components/lab/ReportSheet";
import FlockHistory from "@/components/lab/FlockHistory";
import { downloadReport } from "@/components/lab/download";
import { casesApi, labApi, labDeskApi, loadSession } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { k, tr, useLang, useT } from "@/lib/i18n";
import { ANTIGENS, DEFAULT_ELISA, FORMS, LAB_KINDS, MAX_GROUP, antigenName, autoTitle, countsOf, formName, isGenericTitle, kindName, meanOf, opinionFor } from "@/lib/lab";
import { ORIGIN_SHORT, STATUS, md } from "@/lib/labdesk";
import type { LabBrief, LabDetail, LabForm, LabImageItem, LabIn, LabSampleRow, SeroRow, Session } from "@/lib/types";
import "../cases.css";
import "../lab.css";
import NeedLogin from "@/components/NeedLogin";

// 입력·소견 작성·발행용 도구는 필요할 때만 불러온다
const ElisaEditor = dynamic(() => import("@/components/lab/Editors").then((m) => m.ElisaEditor));
const PcrEditor = dynamic(() => import("@/components/lab/Editors").then((m) => m.PcrEditor));
const ImageManager = dynamic(() => import("@/components/lab/ImageManager"));
const ImportDialog = dynamic(() => import("@/components/lab/ImportDialog"));
const EpiPanel = dynamic(() => import("@/components/lab/EpiPanel"));
const OpinionDesk = dynamic(() => import("@/components/lab/OpinionDesk"));

const BANSUK = new Set(["bansuk_vet", "bansuk_staff", "admin"]);
const STAFF = new Set([...BANSUK, "lab_researcher"]);

/** 접수함에서 왔으면 그 접수로 돌아간다 */
function orderParam(): number | null {
  if (typeof window === "undefined") return null;
  return Number(new URLSearchParams(window.location.search).get("o")) || null;
}
const withO = (href: string) => {
  const o = orderParam();
  return o ? `${href}${href.includes("?") ? "&" : "?"}o=${o}` : href;
};
const GROUPS = Array.from({ length: MAX_GROUP + 1 }, (_, i) => i);

function todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

type Mode = { kind: "list" } | { kind: "view"; id: number } | { kind: "edit"; id: number | null; caseId: number | null; farmId: number | null };

function readMode(): Mode {
  const q = new URLSearchParams(window.location.search);
  if (q.get("id")) return { kind: "view", id: Number(q.get("id")) };
  if (q.get("edit")) return { kind: "edit", id: Number(q.get("edit")), caseId: null, farmId: null };
  if (q.get("new")) return { kind: "edit", id: null, caseId: Number(q.get("case")) || null, farmId: Number(q.get("farm")) || null };
  return { kind: "list" };
}

function Badge({ r }: { r: LabBrief }) {
  const t = useT();
  if (r.status !== "issued") return <span className={`lb-badge is-draft s-${r.status}`}>{t(STATUS[r.status])}</span>;
  if (r.positive === true) return <span className="lb-badge is-pos">{t("양성")}</span>;
  if (r.positive === false) return <span className="lb-badge is-neg">{t("음성")}</span>;
  return null;
}

/** 목록 제목: 입력한 제목이 있으면 그것, 없거나 '혈청검사'처럼 이름뿐이면 자동 ('농장 계사 일령 검사') */
function whatOf(r: LabBrief): { text: string; auto: boolean } {
  if (!isGenericTitle(r.title)) return { text: r.title!, auto: false };
  const what = r.kind === "serology" ? null : r.target || (r.disease ? label(DISEASES, r.disease) : null);
  return { text: autoTitle({ farm: r.farm || r.farm_label || r.client, house: r.house_label || r.house, age_days: r.age_days, kind: r.kind, what }), auto: true };
}

// ---------------------------------------------------------------- 목록

type Search = { q: string; field: string; dateField: string; from: string; to: string };
const NO_SEARCH: Search = { q: "", field: "all", dateField: "sampled", from: "", to: "" };
const HIT_WHERE: Record<string, string> = {
  opinion: k("소견"), status_note: k("현황"), requester: k("의뢰자"), file: k("원본 파일"), sheet: k("시트"), order_note: k("접수 메모"), sample: k("시료"),
};
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 검색어를 <mark>로 */
function Hl({ text, words }: { text: string; words: string[] }) {
  if (!words.length || !text) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return <>{text.split(re).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

function SearchBar({ value, onChange }: { value: Search; onChange: (s: Search) => void }) {
  const t = useT();
  const [text, setText] = useState(value.q);
  useEffect(() => setText(value.q), [value.q]);
  // 글자를 칠 때마다 부르지 않고 잠깐 멈추면 찾는다
  useEffect(() => {
    if (text === value.q) return;
    const h = setTimeout(() => onChange({ ...value, q: text }), 350);
    return () => clearTimeout(h);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = new Date();
  const preset = (months: number | "year") => {
    const from = months === "year" ? new Date(today.getFullYear(), 0, 1) : new Date(today.getFullYear(), today.getMonth() - months, today.getDate());
    onChange({ ...value, from: iso(from), to: iso(today) });
  };
  const active = value.q || value.from || value.to;
  return (
    <div className="lb-search" role="search">
      <div className="lb-search-q">
        <select value={value.field} onChange={(e) => onChange({ ...value, field: e.target.value })} aria-label={t("찾을 곳")}>
          <option value="all">{t("전체")}</option>
          <option value="title">{t("제목·검사명")}</option>
          <option value="content">{t("내용·소견")}</option>
          <option value="farm">{t("농장·계사·의뢰처")}</option>
          <option value="no">{t("접수번호")}</option>
        </select>
        <span className="lb-search-in">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input type="search" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onChange({ ...value, q: text })}
            placeholder={t("농장, 계사, 검사명, 접수번호, 소견… (띄어 쓰면 모두 포함)")} aria-label={t("검색어")} />
        </span>
      </div>
      <div className="lb-search-d">
        <select value={value.dateField} onChange={(e) => onChange({ ...value, dateField: e.target.value })} aria-label={t("기간 기준")}>
          <option value="sampled">{t("채취일")}</option>
          <option value="requested">{t("의뢰일")}</option>
          <option value="issued">{t("발행일")}</option>
        </select>
        <input type="date" value={value.from} max={value.to || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} aria-label={t("시작일")} />
        <span aria-hidden="true">~</span>
        <input type="date" value={value.to} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} aria-label={t("끝일")} />
        <span className="lb-search-pre">
          <button type="button" onClick={() => preset(1)}>{t("1개월")}</button>
          <button type="button" onClick={() => preset(3)}>{t("3개월")}</button>
          <button type="button" onClick={() => preset("year")}>{t("올해")}</button>
        </span>
        {active && <button type="button" className="link-btn" onClick={() => { setText(""); onChange(NO_SEARCH); }}>{t("검색 지우기")}</button>}
      </div>
    </div>
  );
}

function LabList({ session, isBansuk, isStaff }: { session: Session; isBansuk: boolean; isStaff: boolean }) {
  const t = useT();
  const lang = useLang();
  const [farmId, setFarmId] = useState<number | "">(() => Number(new URLSearchParams(window.location.search).get("farm")) || (session.farms.length === 1 ? session.farms[0].id : ""));
  const [kind, setKind] = useState<string>("");
  const [origin, setOrigin] = useState<string>("");
  const [status, setStatus] = useState<string>("");
  const [search, setSearch] = useState<Search>(() => {
    const q = new URLSearchParams(window.location.search);
    return { q: q.get("q") ?? "", field: q.get("field") ?? "all", dateField: q.get("by") ?? "sampled", from: q.get("from") ?? "", to: q.get("to") ?? "" };
  });
  // 누적 검사만: 0 끔, 2·3·5 이상. latest: 계군마다 가장 최근 성적서만
  const [cum, setCum] = useState<number>(() => Number(new URLSearchParams(window.location.search).get("cum")) || 0);
  const [latest, setLatest] = useState<boolean>(() => new URLSearchParams(window.location.search).get("latest") === "1");
  const [total, setTotal] = useState<{ n: number | null; limit: number }>({ n: null, limit: 200 });
  // 의뢰처·과제 화면에서 '성적서 n건'을 누르고 온 경우
  const [scope] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return { client_id: Number(q.get("client")) || undefined, project_id: Number(q.get("project")) || undefined };
  });
  const [items, setItems] = useState<LabBrief[] | null>(null);
  const [flocks, setFlocks] = useState<{ code: string; n: number; sero: number; last: string | null }[]>([]);
  const [flock, setFlock] = useState<string>(() => new URLSearchParams(window.location.search).get("flock") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(() => {
    labApi
      .list(session.token, { farm_id: farmId || undefined, kind: kind || undefined, origin: origin || undefined, status: status || undefined, cum: cum || undefined, latest: (cum > 0 && latest) || undefined, ...scope,
        q: search.q.trim() || undefined, field: search.q.trim() ? search.field : undefined,
        date_field: search.from || search.to ? search.dateField : undefined, date_from: search.from || undefined, date_to: search.to || undefined })
      .then((r) => { setItems(r.items); setTotal({ n: r.total, limit: r.limit }); })
      .catch((e) => setError(e.message));
  }, [session, farmId, kind, origin, status, cum, latest, scope, search]);
  // 검색 조건을 주소에 남겨 두면 성적서를 열었다가 돌아와도 그대로
  useEffect(() => {
    const u = new URL(window.location.href);
    const set = (k: string, v: string, dflt = "") => (v && v !== dflt ? u.searchParams.set(k, v) : u.searchParams.delete(k));
    set("q", search.q.trim()); set("field", search.field, "all"); set("by", search.dateField, "sampled"); set("from", search.from); set("to", search.to);
    set("cum", cum ? String(cum) : ""); set("latest", cum && latest ? "1" : "");
    window.history.replaceState(null, "", u.toString());
  }, [search, cum, latest]);
  const words = useMemo(() => search.q.trim().split(/\s+/).filter(Boolean), [search.q]);
  const searching = !!(search.q.trim() || search.from || search.to || cum);
  useEffect(() => load(), [load, lang]);

  useEffect(() => {
    setFlocks([]);
    if (!farmId) return;
    labApi.flocks(session.token, farmId).then((r) => {
      setFlocks(r.items);
      setFlock((f) => (r.items.some((x) => x.code === f) ? f : ""));
    }).catch(() => {});
  }, [session, farmId]);

  const drafts = items?.filter((i) => i.status !== "issued").length ?? 0;

  return (
    <div className="cs-body lb-body">
      {isBansuk && (
        <div className="lb-tools">
          <a className="cs-primary lb-btn" href="/desk/">{t("검사 접수함")}</a>
          <a className="lb-btn" href={`/lab/?new=1${farmId ? `&farm=${farmId}` : ""}`}>
            {t("접수 없이 결과 입력")}
          </a>
          <button type="button" className="lb-btn" onClick={() => setImporting(true)}>
            {t("성적서 엑셀 올리기")}
          </button>
          <button type="button" className="link-btn" onClick={() => labApi.template(session.token).catch((e) => setError(e.message))}>
            {t("여러 건 한꺼번에 입력 양식 받기")}
          </button>
        </div>
      )}
      {importing && (
        <ImportDialog
          token={session.token}
          onClose={() => setImporting(false)}
          onDone={(m) => { setImporting(false); setMsg(m); load(); }}
        />
      )}
      {msg && <p className="warn">{msg}</p>}
      {error && <p className="warn warn-error">{error}</p>}
      {(scope.client_id || scope.project_id) && (
        <p className="warn">
          {scope.project_id ? t("이 과제의 성적서만 보고 있습니다.") : t("이 의뢰처의 성적서만 보고 있습니다.")} <a href="/lab/">{t("전체 보기")}</a>
        </p>
      )}

      <SearchBar value={search} onChange={setSearch} />

      <div className="lb-filters">
        {session.farms.length > 1 && (
          <select value={farmId} onChange={(e) => setFarmId(Number(e.target.value) || "")} aria-label={t("농장")}>
            <option value="">{t("전체 농장")}</option>
            {session.farms.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        )}
        <div className="lb-chips" role="radiogroup" aria-label={t("검사 종류")}>
          <button type="button" aria-pressed={kind === ""} onClick={() => setKind("")}>{t("전체")}</button>
          {LAB_KINDS.map((k) => (
            <button key={k.code} type="button" aria-pressed={kind === k.code} onClick={() => setKind(k.code)}>{t(k.label)}</button>
          ))}
        </div>
        <div className="lb-chips lb-cumf">
          <button type="button" aria-pressed={cum > 0} onClick={() => setCum(cum ? 0 : 2)}>{t("누적 검사만")}</button>
          {cum > 0 && (
            <>
              <select value={cum} onChange={(e) => setCum(Number(e.target.value))} aria-label={t("누적 횟수")}>
                {[2, 3, 5, 8].map((n) => <option key={n} value={n}>{t("{n}번 이상", { n })}</option>)}
              </select>
              <label><input type="checkbox" checked={latest} onChange={(e) => setLatest(e.target.checked)} />{t("계군마다 최근 1장만")}</label>
            </>
          )}
        </div>
        {isStaff && (
          <>
            <div className="lb-chips" role="radiogroup" aria-label={t("의뢰처")}>
              <button type="button" aria-pressed={origin === ""} onClick={() => setOrigin("")}>{t("모든 의뢰처")}</button>
              {(["managed", "test_only", "client"] as const).map((o) => (
                <button key={o} type="button" aria-pressed={origin === o} onClick={() => setOrigin(o)}>{t(o === "client" ? "기관·과제" : o === "managed" ? "관리 농장" : "검사만 농장")}</button>
              ))}
            </div>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t("상태")}>
              <option value="">{t("모든 상태")}</option>
              {(["requested", "draft", "ready", "issued"] as const).map((x) => <option key={x} value={x}>{t(STATUS[x])}</option>)}
            </select>
          </>
        )}
      </div>

      {farmId !== "" && flocks.length > 0 && (
        <section className="cs-sec lb-trend">
          <div className="cs-sec-head">
            <h2>{t("계군별 누적 추이")}<Tip term="titre_group" /></h2>
            <select value={flock} onChange={(e) => setFlock(e.target.value)} aria-label={t("계군번호")}>
              <option value="">{t("계군 고르기")}</option>
              {flocks.map((f) => (
                <option key={f.code} value={f.code}>{f.code} · {t("검사 {n}건", { n: f.n })}{f.last ? ` · ${t("최근 {d}", { d: f.last.slice(2).replaceAll("-", ".") })}` : ""}</option>
              ))}
            </select>
          </div>
          {flock === "" ? (
            <p className="cs-muted">{t("계군을 고르면 같은 검사를 날짜 순으로 이어서 보여 줍니다. 역가군 흐름과 계사 앞·뒤, 층별 차이가 함께 나옵니다.")}</p>
          ) : (
            <FlockHistory token={session.token} farmId={farmId} code={flock} />
          )}
        </section>
      )}

      <section className="cs-sec">
        <div className="cs-sec-head">
          <h2>{searching ? t("검색 결과") : t("검사 결과")}</h2>
          {searching && total.n != null && (
            <span className="lb-found">
              {t("{n}건 찾음", { n: total.n })}
              {total.n > total.limit && <small>{t(" · 최근 {m}건만 보여 줍니다", { m: total.limit })}</small>}
            </span>
          )}
          {isStaff && drafts > 0 && <span className="cs-muted">{t("발행 전 {n}건", { n: drafts })}</span>}
        </div>
        {items === null ? (
          <p className="cs-muted">{t("불러오는 중")}</p>
        ) : items.length === 0 ? (
          <p className="cs-muted">{searching ? t("찾는 성적서가 없습니다. 검색어를 줄이거나 '찾을 곳'을 '전체'로 바꿔 보세요.")
            : isStaff ? t("조건에 맞는 성적서가 없습니다. 새 검사는 '검사 접수함'에서 접수합니다.") : t("아직 받은 검사 결과가 없습니다.")}</p>
        ) : (
          <ul className="lb-list">
            {items.map((r) => { const w = whatOf(r); return (
              <li key={r.id}>
                <a href={`/lab/?id=${r.id}`}>
                  <span className="lb-date">{r.sampled_on ?? r.requested_on ?? "—"}</span>
                  <span className="lb-main">
                    <strong><Hl text={w.text} words={words} /></strong>
                    <small>
                      <Hl words={words} text={[
                        // 자동 제목에 이미 농장·계사·일령이 있으면 아래 줄에서는 빼고, 혈청은 항원을 보여 준다
                        w.auto ? "" : session.farms.length > 1 || r.client || words.length ? r.farm || r.farm_label || r.client : "",
                        w.auto ? "" : r.house_label || r.house, w.auto || r.age_days === null ? "" : ageOf(r.age_days), r.flock_code ?? "",
                        r.kind === "serology" && r.antigens.length ? r.antigens.map(antigenName).join(", ") : "",
                        r.form ? formName(r.form) : kindName(r.kind), r.report_no,
                        r.project ? `${t("과제")}: ${r.project}` : "", isStaff && r.origin && r.origin !== "managed" ? t(ORIGIN_SHORT[r.origin]) : "",
                        isStaff && r.status !== "issued" && r.due_on ? t("{d} 예정", { d: md(r.due_on) }) : ""].filter(Boolean).join(" · ")} />
                    </small>
                    {r.hit && <small className="lb-hit"><b>{t(HIT_WHERE[r.hit.where] ?? r.hit.where)}</b> <Hl text={r.hit.text} words={words} /></small>}
                  </span>
                  {(r.cum ?? 0) > 1 && <span className="lb-cum" title={t("같은 계군의 같은 검사를 이날까지 {n}번 했습니다. 성적서에 누적 추이가 들어 있습니다.", { n: r.cum! })}>{t("누적 {n}회", { n: r.cum! })}</span>}
                  <Badge r={r} />
                </a>
              </li>
            ); })}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- 결과 보기

/** 성적서 진행: 연구원 결과 입력 → 입력 완료 → 소견 작성(대표·운영부장·수의사) → 발행 */
function Flow({ d }: { d: LabDetail }) {
  const t = useT();
  const hasOpinion = !!(d.opinion || "").trim();
  const at = d.status === "issued" ? 4 : d.status === "ready" ? (hasOpinion ? 3 : 2) : d.status === "draft" ? 1 : 0;
  const steps = [
    { k: t("결과 입력"), who: t("연구원") },
    { k: t("입력 완료"), who: t("연구원") },
    { k: t("소견 작성"), who: t("운영부장·수의사") },
    { k: t("발행"), who: t("연구원·운영부장·대표") },
  ];
  const next = d.status === "issued" ? null
    : at <= 1 ? (d.can_opinion ? t("연구원이 결과를 넣고 '입력 완료'를 누르면 소견을 씁니다. 지금 써도 됩니다.") : t("결과를 넣고 '입력 완료'를 누르면 운영부장·수의사가 소견을 씁니다. 급하면 바로 발행해도 됩니다."))
    : at === 2 ? (d.can_opinion ? t("결과가 들어왔습니다. 아래 '검사소견'에서 가이드를 보고 소견을 쓰세요.") : t("입력을 마쳤습니다. 운영부장·수의사의 소견을 기다리거나 바로 발행할 수 있습니다."))
    : t("소견이 있습니다. 확인하고 발행하세요.");
  return (
    <div className="lf lr-noprint">
      <ol className="lf-steps">
        {steps.map((s, i) => (
          <li key={i} className={i < at ? "is-done" : i === at ? "is-now" : ""}>
            <span className="lf-dot" aria-hidden="true">{i < at ? <svg viewBox="0 0 16 16" width="13" height="13"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg> : i + 1}</span>
            <span className="lf-k">{s.k}<small>{s.who}</small></span>
          </li>
        ))}
      </ol>
      {next && (
        <p className="lf-next">
          {next}
          {d.can_opinion && at >= 1 && d.status !== "issued" && <a href="#opinion">{t("소견 쓰러 가기")}</a>}
        </p>
      )}
    </div>
  );
}

function LabView({ session, id }: { session: Session; id: number }) {
  const t = useT();
  const lang = useLang();
  const [d, setD] = useState<LabDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saveOpinion = useRef<(() => Promise<void>) | null>(null);
  const bindSave = useCallback((fn: (() => Promise<void>) | null) => { saveOpinion.current = fn; }, []);
  useEffect(() => {
    labApi.get(session.token, id).then(setD).catch((e) => setError(e.message));
  }, [session, id, lang]);
  const act = async (fn: () => Promise<LabDetail>) => {
    setBusy(true);
    setError(null);
    try {
      setD(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const dl = async (fmt: "pdf" | "jpg") => {
    const el = document.getElementById("lab-report-sheet");
    if (!el || !d) return;
    setBusy(true);
    setError(null);
    try {
      const name = [d.report_no, d.farm || d.client, d.target].filter(Boolean).join("_").replace(/[\\/:*?"<>|\s]+/g, "_") || `report-${d.id}`;
      await downloadReport(el, name, fmt);
    } catch (e) {
      setError(tr("파일을 만들지 못했습니다: {e}", { e: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  if (error && !d) return <div className="cs-body"><p className="warn warn-error">{error}</p></div>;
  if (!d) return <div className="cs-body"><p className="cs-muted">{t("불러오는 중")}</p></div>;
  const reportAntigens = Array.from(new Set(d.sero.map((r) => r.antigen)));
  const writer = d.can_opinion && d.status !== "requested"; // 소견은 발행하는 사람이 성적서 화면에서 바로 쓴다
  return (
    <div className="cs-body lb-body lr-body">
      <div className="lr-topbar">
        <Badge r={d} />
        {d.source === "import" && d.file_name && <span className="cs-muted">{t("엑셀에서 가져옴: {f}", { f: d.file_name })}{d.sheet ? ` · ${d.sheet}` : ""}</span>}
        <span className="cs-spacer" />
        {d.has_file && (
          <button type="button" className="link-btn" onClick={() => labApi.file(session.token, d.id, d.file_name ?? "report.xlsx").catch((e) => setError(e.message))}>
            {t("원본 엑셀 받기")}
          </button>
        )}
        <button type="button" className="lb-btn" disabled={busy} onClick={() => dl("pdf")}>{t("PDF 받기")}</button>
        <button type="button" className="lb-btn" disabled={busy} onClick={() => dl("jpg")}>{t("JPG 받기")}</button>
        <button type="button" className="lb-btn" onClick={() => window.print()}>{t("인쇄")}</button>
      </div>
      {d.is_staff && <Flow d={d} />}
      {d.is_staff && !d.farm_id && d.status === "issued" && (
        <p className="cs-muted lb-note lr-noprint">{t("기관 의뢰처는 계정이 없어 직접 볼 수 없습니다. PDF나 JPG로 받아 메일로 보내세요.")}</p>
      )}

      <div id="lab-report-sheet">
        <ReportSheet d={d} opinionEditor={writer ? <OpinionDesk token={session.token} d={d} onSaved={setD} bindSave={bindSave} /> : undefined}
          history={d.farm_id && d.flock_code && d.status !== "requested" ? d.flock_code.split(", ").map((c) => (
            <FlockHistory key={c} token={session.token} farmId={d.farm_id!} code={c} kind={d.kind === "serology" && !d.sero.length ? undefined : d.kind} target={d.target}
              highlight={d.sampled_on} antigens={d.sero.length ? reportAntigens : d.antigens} reportId={d.id} />
          )) : undefined} />
      </div>

      {d.epi && <EpiPanel token={session.token} d={d} onSaved={setD} />}

      {d.case && (
        <section className="cs-sec lr-noprint">
          <h2>{t("부검 건")}</h2>
          <p>
            <a href={`/cases/?id=${d.case.id}`}>{t("이 검사를 의뢰한 부검 건 보기")}</a>
          </p>
          {d.case.suspected.length > 0 && (
            <p className="cs-muted">{t("의심 질병")}: {d.case.suspected.map((c) => label(DISEASES, c)).join(", ")}</p>
          )}
          <p>
            <strong>{t("최종 진단")}</strong>: {d.case.final_diagnosis || t("아직 적지 않았습니다 (부검 결과 화면에서 적습니다)")}
          </p>
        </section>
      )}

      {error && <p className="warn warn-error">{error}</p>}
      {d.is_staff && (
        <div className="cs-actions lb-actions lr-noprint">
          {d.status !== "issued" ? (
            <>
              {d.can_opinion && !d.order_id && (
                <button type="button" className="cs-danger" disabled={busy} onClick={async () => {
                  if (!window.confirm(tr("이 검사 결과를 지울까요?"))) return;
                  await labApi.remove(session.token, d.id).then(() => go("/lab/")).catch((e) => setError(e.message));
                }}>
                  {t("지우기")}
                </button>
              )}
              {d.can_edit && d.status !== "ready" && <a className="lb-btn" href={withO(`/lab/?edit=${d.id}`)}>{d.status === "requested" ? t("결과 입력") : t("고치기")}</a>}
              {d.status === "draft" && (
                <button type="button" className="lb-btn" disabled={busy} onClick={() => act(() => labApi.complete(session.token, d.id))}>
                  {t("입력 완료")}
                </button>
              )}
              {d.status === "ready" && (
                <button type="button" className="lb-btn" disabled={busy} onClick={() => act(() => labApi.reopen(session.token, d.id))}>
                  {t("다시 고치기")}
                </button>
              )}
              {d.can_issue && (d.status === "draft" || d.status === "ready") && (
                <button type="button" className="cs-primary" disabled={busy} onClick={() => {
                  // 빠진 것이 있으면 한 번 묻는다 (연구원이 소견 없이 바로 발행하는 경우도 있다)
                  const miss = [d.farm_id && !d.flock_code ? tr("계군번호") : "", !d.can_opinion && !(d.opinion || "").trim() ? tr("검사소견") : ""].filter(Boolean);
                  if (miss.length && !window.confirm(tr("{m} 없이 발행할까요?", { m: miss.join(", ") }))) return;
                  act(async () => {
                  if (saveOpinion.current) await saveOpinion.current(); // 쓰던 소견을 먼저 저장
                  return labApi.issue(session.token, d.id);
                  });
                }}>
                  {d.farm_id ? t("발행하고 농장에 알리기") : t("발행")}
                </button>
              )}
            </>
          ) : d.can_issue ? (
            <>
              <button type="button" disabled={busy} onClick={() => act(() => labApi.unissue(session.token, d.id))}>
                {t("발행 취소")}
              </button>
              {d.can_edit && <a className="lb-btn" href={withO(`/lab/?edit=${d.id}`)}>{t("고치기")}</a>}
            </>
          ) : null}
        </div>
      )}
      {d.can_edit && d.status === "issued" && d.farm_id && <p className="cs-muted lb-note lr-noprint">{t("발행한 결과를 고치면 농장에 '수정됨' 알림이 갑니다.")}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- 입력·고치기

const PCR_DEFAULT: LabSampleRow[] = [
  { sample: k("양성 대조"), result: "positive", control: true },
  { sample: k("음성 대조"), result: "negative", control: true },
  { sample: "", result: "negative", control: false },
];

const FORM_DEFAULTS: Record<LabForm, Partial<LabIn>> = {
  gel: { kind: "pcr", method: "PCR" },
  qpcr: { kind: "pcr", method: "Real time PCR" },
  elisa: { kind: "serology", method: "ELISA" },
  sero_table: { kind: "serology", method: "HI" },
  culture: { kind: "culture", method: "배양·동정" },
  other: { kind: "other", method: null },
};

function emptyIn(farmId: number, caseId: number | null): LabIn {
  return {
    kind: "pcr", form: "gel", farm_id: farmId, house_id: null, case_id: caseId, report_no: null, requester: null, requested_on: todayLocal(),
    sampled_on: todayLocal(), age_days: null, method: "PCR", target: null, disease: null, opinion: null, title: null,
    issued_on: null, placed_on: null, head_count: null, status_note: null, farm_label: null, house_label: null, elisa: null,
    samples: PCR_DEFAULT.map((s) => ({ ...s, sample: tr(s.sample) })), sero: [],
  };
}

function SeroEditor({ rows, onChange }: { rows: SeroRow[]; onChange: (r: SeroRow[]) => void }) {
  const t = useT();
  const set = (i: number, p: Partial<SeroRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="lb-sero-edit">
      {rows.map((r, i) => {
        const n = r.counts.reduce((a, b) => a + (b || 0), 0);
        return (
          <fieldset key={i} className="cs-finding">
            <div className="lb-row">
              <select value={r.antigen} onChange={(e) => set(i, { antigen: e.target.value })} aria-label={t("항원")}>
                {ANTIGENS.map((a) => (
                  <option key={a.code} value={a.code}>{t(a.label)}</option>
                ))}
              </select>
              <input value={r.layer ?? r.group_label ?? ""} placeholder={t("층·구획 (예: 1층, 1호차)")} onChange={(e) => set(i, { layer: e.target.value || null, group_label: null })} aria-label={t("층·구획")} />
              <div className="lb-seg lr-posseg" role="radiogroup" aria-label={t("위치")}>
                {([[null, t("전체")], ["front", t("앞")], ["back", t("뒤")]] as const).map(([v, lab]) => (
                  <button key={String(v)} type="button" aria-pressed={(r.position ?? null) === v} className={v === "back" ? "is-back" : ""} onClick={() => set(i, { position: v, group_label: null })}>{lab}</button>
                ))}
              </div>
              <button type="button" className="link-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))}>{t("빼기")}</button>
            </div>
            <div className="lb-scroll">
              <div className="lb-counts" role="group" aria-label={t("역가군별 마리 수")}>
                {GROUPS.map((g) => (
                  <label key={g}>
                    <span>{g}</span>
                    <input
                      inputMode="numeric"
                      value={r.counts[g] || ""}
                      onChange={(e) => {
                        const c = [...r.counts];
                        while (c.length <= g) c.push(0);
                        c[g] = Number(e.target.value.replace(/\D/g, "")) || 0;
                        set(i, { counts: c });
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
            <p className="cs-muted">{t("시료 {n}수, 평균 {m}", { n, m: meanOf(r.counts) ?? "—" })}</p>
          </fieldset>
        );
      })}
      <div className="lr-edit-actions">
        <button type="button" onClick={() => onChange([...rows, { antigen: rows[rows.length - 1]?.antigen ?? "nd_hi", group_label: null, counts: [] }])}>
          + {t("항원 줄 추가")}
        </button>
        <button type="button" onClick={() => {
          const a = rows[rows.length - 1]?.antigen ?? "nd_hi";
          const add = (["1층", "2층"] as const).flatMap((l) => (["front", "back"] as const).map((p) => ({ antigen: a, group_label: null, layer: l, position: p, counts: [] as number[] })));
          onChange([...rows.filter((r) => r.counts.some((c) => c)), ...add]);
        }}>
          + {t("1층·2층 × 앞·뒤 4줄")}
        </button>
        <span className="cs-muted">{t("분홍 줄(계사 뒤쪽)은 '뒤', 흰 줄(앞쪽)은 '앞'으로 고르세요.")}</span>
      </div>
    </div>
  );
}

function LabEdit({ session, id, caseId, farmId }: { session: Session; id: number | null; caseId: number | null; farmId: number | null }) {
  const t = useT();
  const isBoss = BANSUK.has(session.user.role);
  const [who, setWho] = useState<{ client: string | null; fromOrder: boolean; status: string }>({ client: null, fromOrder: false, status: "draft" });
  const [b, setB] = useState<LabIn | null>(null);
  const [images, setImages] = useState<LabImageItem[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [antigen, setAntigen] = useState("ms_elisa");
  const [houses, setHouses] = useState<{ id: number; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (id) {
      labApi
        .get(session.token, id)
        .then((d) => {
          setImages(d.images);
          if (d.sero[0]) setAntigen(d.sero[0].antigen);
          else if (d.kind === "serology" && d.target) {
            // 접수한 검사 이름(예: IB ELISA, MG ELISA)으로 항원을 맞춘다
            const tg = d.target.toLowerCase().replace(/[^a-z]/g, " ");
            const m = ANTIGENS.find((a) => a.code.endsWith("_elisa") && new RegExp(`\\b${a.code.split("_")[0]}\\b`).test(tg));
            if (m) setAntigen(m.code);
          }
          setWho({ client: d.client || null, fromOrder: !!d.order_id, status: d.status });
          // 접수한 검사는 분야에 맞는 양식으로 시작 (혈청 → 항원별 분포, 그 밖 → 시료별 판정)
          const firstForm = d.form ?? (d.kind === "serology" ? (/elisa/i.test(d.target ?? "") ? "elisa" : "sero_table") : d.kind === "pcr" && /real|q-?pcr|ct/i.test(d.method ?? "") ? "qpcr" : d.kind === "pcr" ? "gel" : d.kind === "culture" ? "culture" : "other");
          const fresh = d.status === "requested" && !d.samples.length && !d.sero.length;
          setB({
            kind: d.kind, form: firstForm, farm_id: d.farm_id, client_id: d.client_id ?? null, project_id: d.project_id ?? null, house_id: d.house_id, case_id: d.case_id,
            report_no: d.report_no, requester: d.requester, requested_on: d.requested_on, sampled_on: d.sampled_on, age_days: d.age_days,
            method: d.method, target: d.target, disease: d.disease, opinion: d.opinion, title: d.title, issued_on: d.issued_on,
            placed_on: d.placed_on, head_count: d.head_count, status_note: d.status_note, farm_label: d.farm_label, house_label: d.house_label,
            house_rows: d.house_rows, placed_text: d.placed_text, age_text: d.age_text,
            elisa: d.elisa ?? (fresh && firstForm === "elisa" ? { ...DEFAULT_ELISA, ranges: DEFAULT_ELISA.ranges.map((r) => [...r]) } : null),
            samples: fresh ? (firstForm === "elisa" ? Array.from({ length: 8 }, (_, i) => ({ sample: String(i + 1), result: "na" as const, control: false }))
              : firstForm === "sero_table" ? [] : PCR_DEFAULT.map((x) => ({ ...x, sample: tr(x.sample) }))) : d.samples,
            sero: fresh && firstForm === "sero_table" ? [{ antigen: "nd_hi", group_label: null, counts: [] }] : d.sero,
          });
        })
        .catch((e) => setError(e.message));
    } else {
      const f = farmId ?? session.farms[0]?.id;
      if (f) setB(emptyIn(f, caseId));
      if (caseId) {
        // 부검 건에서 왔으면 농장·계사를 맞춘다
        casesApi.get(session.token, caseId).then((c) => setB((p) => (p ? { ...p, farm_id: c.farm?.id ?? p.farm_id, house_id: c.house?.id ?? null } : p))).catch(() => {});
      }
    }
  }, [session, id, caseId, farmId]);

  useEffect(() => {
    if (!b?.farm_id) return setHouses([]);
    labDeskApi.farm(session.token, b.farm_id).then((r) => setHouses(r.houses.map((h) => ({ id: h.id, name: h.name })))).catch(() => setHouses([]));
  }, [session, b?.farm_id]);

  // 저장하면 붙을 접수번호·계군번호를 미리 보여 준다
  const [nextNo, setNextNo] = useState<string | null>(null);
  const [flockCode, setFlockCode] = useState<string | null>(null);
  useEffect(() => {
    if (!b || b.report_no) return;
    labApi.nextNo(session.token, b.kind, b.requested_on).then((r) => setNextNo(r.report_no)).catch(() => {});
  }, [session, b?.kind, b?.requested_on, b?.report_no]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!b?.farm_id || (b.house_rows?.length ?? 0) > 1) return setFlockCode(null);
    const h = setTimeout(() => {
      labDeskApi.flockCode(session.token, { farm_id: b.farm_id!, house_id: b.house_id, label: b.house_label, day: b.sampled_on ?? b.requested_on, placed_on: b.placed_on, age: b.age_days })
        .then((r) => setFlockCode(r.flock_code)).catch(() => {});
    }, 250);
    return () => clearTimeout(h);
  }, [session, b?.farm_id, b?.house_id, b?.house_label, b?.sampled_on, b?.requested_on, b?.placed_on, b?.age_days]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (p: Partial<LabIn>) => setB((x) => (x ? { ...x, ...p } : x));
  const setForm = (f: LabForm) => {
    if (!b) return;
    const base = FORM_DEFAULTS[f];
    const p: Partial<LabIn> = { form: f, kind: base.kind, method: b.method && b.form && FORM_DEFAULTS[b.form].method !== b.method ? b.method : base.method ?? null };
    if (f === "elisa") {
      p.elisa = b.elisa ?? { ...DEFAULT_ELISA, ranges: DEFAULT_ELISA.ranges.map((r) => [...r]) };
      p.samples = b.form === "elisa" && b.samples.length ? b.samples : Array.from({ length: 8 }, (_, i) => ({ sample: String(i + 1), result: "na" as const, control: false }));
    } else if (f === "sero_table") {
      p.sero = b.sero.length ? b.sero : [{ antigen: "nd_hi", group_label: null, counts: [] }];
    } else if (b.form === "elisa" || b.form === "sero_table" || !b.samples.length) {
      p.samples = PCR_DEFAULT.map((x) => ({ ...x, sample: tr(x.sample) }));
    }
    set(p);
  };

  const submit = async (e: React.FormEvent, complete = false) => {
    e.preventDefault();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      const form = b.form ?? "gel";
      const samples = form === "sero_table" ? [] : b.samples.filter((s) => s.sample.trim() || s.od != null || s.titer != null);
      const sero = form === "elisa" ? [{ antigen, group_label: null, counts: countsOf(samples) }] : form === "sero_table" ? b.sero : [];
      const body: LabIn = { ...b, samples, sero, elisa: form === "elisa" ? b.elisa : null };
      const saved = id ? await labApi.update(session.token, id, body) : await labApi.create(session.token, body);
      // 저장 전에 모아 둔 이미지를 종류별로 올린다
      const byKind = new Map<string, Pending[]>();
      pending.forEach((p) => byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p]));
      let seen = new Set(saved.images.map((i) => i.id));
      for (const [kind, list] of byKind) {
        const d = await labApi.addImages(session.token, saved.id, list.map((p) => p.file), kind);
        // 저장 전에 맞춰 둔 레인 표시를 새로 올라간 사진에 붙인다 (올린 순서 그대로)
        const fresh = d.images.filter((i) => !seen.has(i.id));
        seen = new Set(d.images.map((i) => i.id));
        for (let k = 0; k < list.length && k < fresh.length; k++) {
          if (list[k].marks) await labApi.editImage(session.token, saved.id, fresh[k].id, { marks: list[k].marks });
        }
      }
      if (complete) await labApi.complete(session.token, saved.id);
      const o = orderParam();
      go(complete && o ? `/desk/?order=${o}` : withO(`/lab/?id=${saved.id}`));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (!b) return <div className="cs-body">{error ? <p className="warn warn-error">{error}</p> : <p className="cs-muted">{t("불러오는 중")}</p>}</div>;
  const form = b.form ?? "gel";
  // 제목을 비워 두면 붙는 자동 제목 ('농장 계사 일령 검사')
  const autoT = autoTitle({
    farm: b.farm_label || session.farms.find((f) => f.id === b.farm_id)?.name || who.client,
    house: b.house_label || houses.find((h) => h.id === b.house_id)?.name, age_days: b.age_days, kind: b.kind,
    what: b.kind === "serology" ? null : b.target || (b.disease ? label(DISEASES, b.disease) : null),
  });
  const imgKind = form === "qpcr" ? "amp" : form === "gel" || (b.kind === "pcr" && form === "other") ? "gel" : form === "elisa" ? "chart" : "photo";
  return (
    <form className="cs-body lb-body lb-form" onSubmit={submit}>
      <section className="cs-sec">
        <h2>{t("성적서 종류")}</h2>
        <div className="lr-forms" role="radiogroup" aria-label={t("성적서 종류")}>
          {FORMS.map((f) => (
            <button key={f.code} type="button" role="radio" aria-checked={form === f.code} onClick={() => setForm(f.code)}>
              <b>{t(f.label)}</b>
              <small>{t(f.hint)}</small>
            </button>
          ))}
        </div>
        {b.case_id && <p className="cs-muted">{t("부검 건 #{id}에서 의뢰한 검사로 연결됩니다.", { id: b.case_id })}</p>}
      </section>

      <section className="cs-sec">
        <h2>{t("성적서 정보")}</h2>
        <div className="lb-grid">
          <label className="lr-span2">
            {t("성적서 제목")}
            <input value={isGenericTitle(b.title) ? "" : b.title ?? ""} placeholder={autoT} onChange={(e) => set({ title: e.target.value || null })} />
            <small className="lb-hint">{t("비워 두면 '{a}'로 자동으로 붙습니다. 바꾸고 싶을 때만 쓰세요.", { a: autoT })}</small>
          </label>
          <label>
            {t("접수번호")}
            <input value={b.report_no ?? ""} placeholder={nextNo ?? ""} onChange={(e) => set({ report_no: e.target.value || null })} />
            {!b.report_no && nextNo && <small className="lb-hint">{t("비워 두면 {n}으로 자동으로 붙습니다", { n: nextNo })}</small>}
          </label>
          {b.farm_id && (b.house_rows?.length ?? 0) < 2 && (
            <label>
              {t("계군번호 (자동)")}
              <input readOnly value={flockCode ?? ""} placeholder={t("계사와 입추일(또는 일령)을 넣으면 붙습니다")} />
            </label>
          )}
          <label>
            {t("발행일자 (비우면 발행할 때)")}
            <input type="date" value={b.issued_on ?? ""} onChange={(e) => set({ issued_on: e.target.value || null })} />
          </label>
          <label>
            {t("의뢰자")}
            <input value={b.requester ?? ""} onChange={(e) => set({ requester: e.target.value || null })} />
          </label>
          {b.client_id ? (
            <label>
              {t("의뢰처")}
              <input value={who.client ?? ""} readOnly />
            </label>
          ) : (
            <label>
              {t("농장")}
              <select value={b.farm_id ?? ""} disabled={!!b.case_id || (who.fromOrder && !isBoss)} onChange={(e) => set({ farm_id: Number(e.target.value), house_id: null })}>
                {session.farms.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </label>
          )}
          <label hidden={!!b.client_id}>
            {t("계사")}
            <select value={b.house_id ?? ""} onChange={(e) => set({ house_id: Number(e.target.value) || null })}>
              <option value="">{t("선택 안 함")}</option>
              {houses.map((h) => (
                <option key={h.id} value={h.id}>{h.name}</option>
              ))}
            </select>
          </label>
          <label>
            {b.client_id ? t("시료 출처") : t("계사명 (성적서 표기, 선택)")}<Tip text={t("등록된 계사 이름과 다르게 적을 때 (예: 3동-1호차(봉산부화장)). 성적서에는 이 이름이 나옵니다.")} />
            <input value={b.house_label ?? ""} placeholder={houses.find((h) => h.id === b.house_id)?.name ?? ""} onChange={(e) => set({ house_label: e.target.value || null })} />
          </label>
          <label>
            {t("입추일")}
            <input type="date" value={b.placed_on ?? ""} onChange={(e) => set({ placed_on: e.target.value || null })} />
          </label>
          <label>
            {t("일령 (비우면 계군에서 계산)")}
            <input inputMode="numeric" value={b.age_days ?? ""} onChange={(e) => set({ age_days: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) })} />
          </label>
          <label>
            {t("의뢰일")}
            <input type="date" value={b.requested_on ?? ""} onChange={(e) => set({ requested_on: e.target.value || null })} />
          </label>
          <label>
            {t("시료채취일")}
            <input type="date" value={b.sampled_on ?? ""} onChange={(e) => set({ sampled_on: e.target.value || null })} />
          </label>
          {(form === "elisa" || form === "sero_table") && (
            <label>
              {t("사육두수")}
              <input inputMode="numeric" value={b.head_count ?? ""} onChange={(e) => set({ head_count: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) })} />
            </label>
          )}
          <label>
            {t("검사방법")}
            <input value={b.method ?? ""} placeholder="PCR, RT-PCR, ELISA" onChange={(e) => set({ method: e.target.value || null })} />
          </label>
          <label>
            {form === "elisa" ? t("검사내역") : t("검사질병")}
            <input value={b.target ?? ""} placeholder={form === "elisa" ? "MS (마이코플라즈마 시노비애 감염증)" : "APV (115 bp)"} onChange={(e) => set({ target: e.target.value || null })} />
          </label>
          <label>
            {t("질병 (유행 질병 집계용)")}
            <select value={b.disease ?? ""} onChange={(e) => set({ disease: e.target.value || null })}>
              <option value="">{t("선택 안 함")}</option>
              {DISEASES.map((x) => (
                <option key={x.code} value={x.code}>{t(x.label)}</option>
              ))}
            </select>
          </label>
          {(form === "elisa" || form === "sero_table") && (
            <label className="lr-span2">
              {t("현황 (선택)")}
              <input value={b.status_note ?? ""} onChange={(e) => set({ status_note: e.target.value || null })} />
            </label>
          )}
        </div>
      </section>

      <section className="cs-sec">
        <h2>{t("검사 이미지")}</h2>
        <ImageManager
          token={session.token}
          labId={id}
          images={images}
          onSaved={(d) => setImages(d.images)}
          pending={pending}
          setPending={setPending}
          defaultKind={imgKind}
          rows={b.samples}
          target={b.target}
          onAddSamples={(names) => setB((x) => {
            if (!x) return x;
            // 이름이 빈 시료 줄부터 채우고, 모자라면 줄을 더한다
            const rows = x.samples.map((r) => ({ ...r }));
            const rest = [...names];
            rows.forEach((r) => { if (!r.control && !r.sample.trim() && rest.length) r.sample = rest.shift()!; });
            return { ...x, samples: [...rows, ...rest.map((n) => ({ sample: n, result: "negative" as const, control: false }))] };
          })}
        />
      </section>

      <section className="cs-sec">
        <h2>
          {form === "elisa" ? t("시료별 ELISA 결과") : form === "sero_table" ? t("항원별 역가군 분포") : t("시료별 결과")}
          {(form === "elisa" || form === "sero_table") && <Tip term="titre_group" />}
        </h2>
        {form === "elisa" ? (
          <ElisaEditor
            rows={b.samples}
            spec={b.elisa ?? DEFAULT_ELISA}
            antigen={antigen}
            onRows={(samples) => set({ samples })}
            onSpec={(elisa) => set({ elisa })}
            onAntigen={setAntigen}
          />
        ) : form === "sero_table" ? (
          <SeroEditor rows={b.sero} onChange={(sero) => set({ sero })} />
        ) : (
          <PcrEditor rows={b.samples} ct={form === "qpcr"} onChange={(samples) => set({ samples })} />
        )}
      </section>

      {!isBoss ? (
        <section className="cs-sec">
          <p className="cs-muted">{t("검사소견은 결과를 넣은 뒤 운영부장·수의사가 성적서 화면에서 씁니다.")}{b.opinion ? ` ${t("지금 소견: {o}", { o: b.opinion.slice(0, 60) + (b.opinion.length > 60 ? "…" : "") })}` : ""}</p>
        </section>
      ) : (
      <section className="cs-sec">
        <label className="lb-block">
          <span className="lr-op-head">
            {t("검사소견 (농장에 보임)")}
            {form !== "elisa" && form !== "sero_table" && (
              <button type="button" className="link-btn" onClick={() => set({ opinion: opinionFor(b.target, b.samples) })}>
                {t("결과로 문구 만들기")}
              </button>
            )}
          </span>
          <textarea rows={3} value={b.opinion ?? ""} onChange={(e) => set({ opinion: e.target.value || null })} />
        </label>
      </section>
      )}

      {error && <p className="warn warn-error">{error}</p>}
      <div className="cs-actions lb-actions">
        <a className="lb-btn" href={orderParam() ? `/desk/?order=${orderParam()}` : id ? `/lab/?id=${id}` : "/lab/"}>{t("취소")}</a>
        <button type="submit" className={who.status === "issued" ? "cs-primary" : "lb-btn"} disabled={busy}>
          {busy ? t("저장 중") : who.status === "issued" ? t("저장") : t("저장 (입력 중)")}
        </button>
        {id && who.status !== "issued" && (
          <button type="button" className="cs-primary" disabled={busy} onClick={(e) => submit(e as unknown as React.FormEvent, true)}>
            {t("저장하고 입력 완료")}
          </button>
        )}
      </div>
      <p className="cs-muted lb-note">{t("'입력 완료'를 누르면 대표·운영팀장에게 알림이 갑니다. 바로 발행하려면 저장한 뒤 성적서 화면에서 '발행'을 누르세요. 발행하기 전에는 농장·의뢰처에 보이지 않습니다.")}</p>
    </form>
  );
}

// ---------------------------------------------------------------- 페이지

export default function LabPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  useEffect(() => {
    setSession(loadSession());
    setMode(readMode());
  }, []);
  const isBansuk = useMemo(() => !!session && BANSUK.has(session.user.role), [session]);
  const isStaff = useMemo(() => !!session && STAFF.has(session.user.role), [session]);
  if (!session || !mode)
    return session === null && mode ? (
      <main className="cs-wrap"><p className="cs-pad"><NeedLogin /></p></main>
    ) : null;
  const o = orderParam();
  const back = o ? { href: `/desk/?order=${o}`, label: t("검사 접수함") } : mode.kind === "list" ? { href: "/", label: t("처음 화면") } : { href: "/lab/", label: t("검사 성적서") };
  const title = mode.kind === "edit" ? (mode.id ? t("검사 결과 입력") : t("검사 결과 입력")) : isStaff ? t("검사 성적서") : t("질병 검사 결과");
  return (
    <main className="cs-wrap">
      <header className="cs-head">
        <a href={back.href} className="cs-back">‹ {back.label}</a>
        <h1>{title}</h1>
        <span className="cs-spacer" />
        {session.user.role !== "lab_researcher" && <a href="/epidemic/" className="lb-head-link">{t("최근 유행 질병")}</a>}
        <LangToggle />
        <NotificationBell token={session.token} />
      </header>
      {mode.kind === "list" && <LabList session={session} isBansuk={isBansuk} isStaff={isStaff} />}
      {mode.kind === "view" && <LabView session={session} id={mode.id} />}
      {mode.kind === "edit" &&
        (isStaff && (isBansuk || mode.id) ? (
          <LabEdit session={session} id={mode.id} caseId={mode.caseId} farmId={mode.farmId} />
        ) : (
          <div className="cs-body"><p className="cs-muted">{t("검사 결과 입력은 컨설팅사 계정에서 할 수 있습니다.")}</p></div>
        ))}
    </main>
  );
}
