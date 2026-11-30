"use client";

import { useCallback, useEffect, useState } from "react";
import LangToggle from "@/components/LangToggle";
import VaccineCalendar from "@/components/viz/VaccineCalendar";
import PlanDialog from "@/components/PlanDialog";
import { usePref } from "@/lib/usePref";
import NotificationBell from "@/components/NotificationBell";
import { ApiError, loadSession, vaccinesApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { tr, useLang, useT } from "@/lib/i18n";
import type { AdviceItem, DueRow, ProgramItemRow, ProgramSummary, Session, Supplier, Validation, VaccineComponent, VaccineItem, VaccineOffer } from "@/lib/types";
import AdviceWorkbench from "@/components/vx/AdviceWorkbench";
import Lineage from "@/components/vx/Lineage";
import ProgramTimeline from "@/components/vx/ProgramTimeline";
import Signals from "@/components/vx/Signals";
import { ValidationList, fmtDate } from "@/components/vx/parts";
import { KINDS, ROUTES, SCHEDULE_STATUS, ageWeeks, diseasesText } from "@/lib/vaccines";
import "../cases.css";
import "../flocks.css";
import "../vaccines.css";
import "../vx-advice.css";

const BANSUK = new Set(["bansuk_vet", "bansuk_staff", "admin"]);
type Tab = "due" | "advice" | "programs" | "signals" | "vaccines";

function DueBoard({ token }: { token: string }) {
  const t = useT();
  const lang = useLang();
  const [items, setItems] = useState<DueRow[] | null>(null);
  const [today, setToday] = useState("");
  const [days, setDays] = usePref("vacc_days", 30);
  const [view, setView] = usePref<"calendar" | "list">("vacc_view", "calendar");
  const [plan, setPlan] = useState<{ flockId?: number; date?: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    vaccinesApi
      .due(token, days)
      .then((r) => {
        setItems(r.items);
        setToday(r.today);
      })
      .catch(() => setItems([]));
  }, [token, days, lang, rev]);
  if (!items) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const groups: [string, DueRow[]][] = [
    [t("밀린 접종"), items.filter((i) => i.status === "overdue")],
    [t("이번 주"), items.filter((i) => i.status === "due")],
    [t("그다음"), items.filter((i) => i.status === "upcoming")],
  ];
  return (
    <div>
      <div className="vx-viewtoggle">
        <div className="vx-days">
          {[7, 14, 30, 60].map((n) => (
            <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)}>
              {t("앞으로 {n}일", { n })}
            </button>
          ))}
        </div>
        <div className="vx-viewtools">
          <div className="seg" role="group" aria-label={t("보기")}>
            <button type="button" aria-pressed={view === "calendar"} onClick={() => setView("calendar")}>
              {t("달력")}
            </button>
            <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>
              {t("목록")}
            </button>
          </div>
          <button type="button" className="btn-primary vx-add" onClick={() => setPlan({})}>
            + {t("접종 일정 추가")}
          </button>
        </div>
      </div>
      {msg && (
        <p className="vx-msg" role="status">
          {msg}
        </p>
      )}
      {view === "calendar" && today && (
        <section className="panel">
          <VaccineCalendar items={items} today={today} days={days} onPick={(flockId, date) => setPlan({ flockId, date })} />
        </section>
      )}
      {plan && today && (
        <PlanDialog
          token={token}
          today={today}
          init={plan}
          onClose={() => setPlan(null)}
          onSaved={(m) => {
            setPlan(null);
            setMsg(m);
            setRev((r) => r + 1);
            setTimeout(() => setMsg(null), 4000);
          }}
        />
      )}
      {view === "list" && groups.map(([title, list]) => (
        <section key={title} className="vx-group">
          <h2>
            {title} <span>{list.length}</span>
          </h2>
          {list.length === 0 ? (
            <p className="cs-empty">{t("없음")}</p>
          ) : (
            <ul className="vx-schedule">
              {list.map((s) => (
                <li key={`${s.flock_id}-${s.item_id}`} className={`st-${s.status}`}>
                  <div className="vx-when">
                    <strong>{s.planned.slice(5)}</strong>
                    <span>{ageWeeks(s.age_days)}</span>
                  </div>
                  <div className="vx-what">
                    <strong>
                      {s.farm.name} · {s.house}
                    </strong>
                    <span>
                      {s.vaccine?.name}
                      {s.route ? ` · ${label(ROUTES, s.route)}` : ""}
                    </span>
                    <span className="cs-muted">{s.program}</span>
                  </div>
                  <div className="vx-state">
                    <span className={`vx-badge vb-${s.status}`}>{t(SCHEDULE_STATUS[s.status])}</span>
                    <a className="vx-do" href={`/vaccination/?flock=${s.flock_id}`}>
                      {t("열기")}
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function ProgramEditor({
  token,
  program,
  vaccines,
  onSaved,
  onClose,
}: {
  token: string;
  program: ProgramSummary | null;
  vaccines: VaccineItem[];
  onSaved: (p: ProgramSummary, msg: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(program?.name ?? "");
  const [desc, setDesc] = useState(program?.description ?? "");
  const [active, setActive] = useState(program?.active ?? true);
  const [items, setItems] = useState<ProgramItemRow[]>(program?.items ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needVersion, setNeedVersion] = useState(false);
  const [reason, setReason] = useState("");
  const [checks, setChecks] = useState<Validation[]>([]);
  const patch = (i: number, p: Partial<ProgramItemRow>) => setItems(items.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const body = () => ({
    name,
    description: desc || null,
    active,
    reason: reason.trim() || null,
    items: items.map((i) => ({ age_days: i.age_days, vaccine_id: i.vaccine_id, route: i.route || null, note: i.note || null })),
  });
  // 편집하는 동안 매뉴얼 원칙 점검 (AE 10주령 전, APV 생독은 오일백신 전, EDS 누락 …)
  useEffect(() => {
    const h = window.setTimeout(() => {
      vaccinesApi
        .checkDraft(token, items.filter((i) => i.vaccine_id).map((i) => ({ age_days: i.age_days, vaccine_id: i.vaccine_id, route: i.route, note: i.note })))
        .then((r) => setChecks(r.validation))
        .catch(() => {});
    }, 300);
    return () => window.clearTimeout(h);
  }, [items, token]);
  const vmap = new Map(vaccines.map((v) => [v.id, v]));
  const tlItems: AdviceItem[] = items
    .map((i) => {
      const v = vmap.get(i.vaccine_id);
      return { age_days: i.age_days, vaccine_id: i.vaccine_id, vaccine: v?.name ?? i.vaccine ?? "", kind: v?.kind ?? i.kind ?? null, diseases: (v?.components ?? []).map((c) => c.disease), route: i.route, default_route: v?.route ?? null, note: i.note };
    })
    .sort((a, b) => a.age_days - b.age_days);

  const save = async (asNew = false) => {
    setBusy(true);
    setError(null);
    try {
      if (!program) onSaved(await vaccinesApi.createProgram(token, body()), t("프로그램을 만들었습니다"));
      else if (asNew) onSaved(await vaccinesApi.newVersion(token, program.id, body()), t("새 버전을 만들었습니다. 계군에 적용하려면 계군 화면에서 바꾸세요."));
      else onSaved(await vaccinesApi.updateProgram(token, program.id, body()), t("저장했습니다"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setNeedVersion(true);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet vx-editor" onClick={(e) => e.stopPropagation()}>
        <h2>{program ? t("{label} 고치기", { label: program.label }) : t("새 백신 프로그램")}</h2>
        {program && program.flocks > 0 && <p className="warn">{t("계군 {n}개에 적용된 프로그램입니다. 일정을 바꾸면 새 버전으로 저장됩니다.", { n: program.flocks })}</p>}
        <label>
          {t("이름")}
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={!!program && program.flocks > 0} />
        </label>
        <label>
          {t("설명 (선택)")}
          <input value={desc} onChange={(e) => setDesc(e.target.value)} />
        </label>
        <label className="vx-toggle">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {t("사용 중 (끄면 새 계군에 고를 수 없음)")}
        </label>
        {tlItems.length > 0 && (
          <div className="vx-editor-tl">
            <ProgramTimeline items={tlItems} validation={checks} height={170} />
          </div>
        )}
        <ValidationList list={checks} />
        <fieldset>
          <legend>{t("접종 일정")}</legend>
          <div className="vx-items">
            {items.map((it, i) => (
              <div key={i} className="vx-item">
                <div className="vx-age">
                  <input
                    inputMode="numeric"
                    aria-label={t("주령")}
                    value={Math.floor(it.age_days / 7)}
                    onChange={(e) => patch(i, { age_days: (Number(e.target.value.replace(/\D/g, "")) || 0) * 7 + (it.age_days % 7) })}
                  />
                  <span>{t("주")}</span>
                  <input
                    inputMode="numeric"
                    aria-label={t("일")}
                    value={it.age_days % 7}
                    onChange={(e) => patch(i, { age_days: Math.floor(it.age_days / 7) * 7 + Math.min(6, Number(e.target.value.replace(/\D/g, "")) || 0) })}
                  />
                  <span>{t("일")}</span>
                </div>
                <select value={it.vaccine_id} onChange={(e) => patch(i, { vaccine_id: Number(e.target.value) })} aria-label={t("백신")}>
                  {vaccines.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <select value={it.route ?? ""} onChange={(e) => patch(i, { route: e.target.value || null })} aria-label={t("접종 경로")}>
                  <option value="">{t("기본 경로")}</option>
                  {ROUTES.map((r) => (
                    <option key={r.code} value={r.code}>
                      {tr(r.label)}
                    </option>
                  ))}
                </select>
                <input placeholder={t("메모")} value={it.note ?? ""} onChange={(e) => patch(i, { note: e.target.value })} />
                <button type="button" className="link-btn cs-danger" onClick={() => setItems(items.filter((_, k) => k !== i))}>
                  {t("빼기")}
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="link-btn"
            disabled={!vaccines.length}
            onClick={() => setItems([...items, { age_days: (items.length ? items[items.length - 1].age_days : 0) + 7, vaccine_id: vaccines[0]?.id, route: null, note: null }])}
          >
            {t("접종 항목 추가")}
          </button>
          {!vaccines.length && <p className="cs-muted">{t("먼저 '백신' 탭에서 백신을 등록하세요.")}</p>}
        </fieldset>
        {program && (
          <label>
            {t("바꾸는 이유 (새 버전 변경 기록에 남음)")}
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("예: 혈청 모니터링에서 MG 야외감염 확인")} />
          </label>
        )}
        {needVersion && (
          <div className="cs-callout">
            {t("계군에 적용된 프로그램이라 일정은 새 버전으로 저장해야 합니다.")}
            <button type="button" className="cs-primary" onClick={() => save(true)} disabled={busy}>
              {t("새 버전으로 저장")}
            </button>
          </div>
        )}
        {error && <p className="warn warn-error">{error}</p>}
        <div className="cs-actions">
          <button type="button" onClick={onClose}>
            {t("취소")}
          </button>
          {program && program.flocks > 0 && (
            <button type="button" onClick={() => save(true)} disabled={busy}>
              {t("새 버전으로 저장")}
            </button>
          )}
          <button type="button" className="cs-primary" onClick={() => save(false)} disabled={busy || !name.trim()}>
            {t("저장")}
          </button>
        </div>
      </div>
    </div>
  );
}

function VaccineEditor({ token, vaccine, suppliers, onSaved, onClose }: { token: string; vaccine: VaccineItem | null; suppliers: Supplier[]; onSaved: (msg: string) => void; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState(vaccine?.name ?? "");
  const [maker, setMaker] = useState(vaccine?.maker ?? "");
  const [kind, setKind] = useState(vaccine?.kind ?? "live");
  const [route, setRoute] = useState(vaccine?.route ?? "spray");
  const [comps, setComps] = useState<VaccineComponent[]>(vaccine?.components?.length ? vaccine.components : [{ disease: "nd", strain: "" }]);
  const [note, setNote] = useState(vaccine?.note ?? "");
  const [active, setActive] = useState(vaccine?.active ?? true);
  const [offers, setOffers] = useState<VaccineOffer[]>(vaccine?.offers ?? []);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    const body = { name, maker: maker || null, kind, route, components: comps.filter((c) => c.disease).map((c) => ({ disease: c.disease, strain: c.strain || null })), note: note || null, active };
    try {
      const saved = vaccine ? await vaccinesApi.updateVaccine(token, vaccine.id, body) : await vaccinesApi.createVaccine(token, body);
      await vaccinesApi.setOffers(token, saved.id, offers.filter((o) => o.supplier_id));
      onSaved(t("백신을 저장했습니다"));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{vaccine ? t("백신 고치기") : t("백신 등록")}</h2>
        <label>
          {t("제품명")}
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {t("제조사 (선택)")}
          <input value={maker} onChange={(e) => setMaker(e.target.value)} />
        </label>
        <fieldset>
          <legend>{t("종류")}</legend>
          <div className="cs-chips">
            {KINDS.map((k) => (
              <button key={k.code} type="button" aria-pressed={kind === k.code} onClick={() => setKind(k.code)}>
                {tr(k.label)}
              </button>
            ))}
          </div>
        </fieldset>
        <label>
          {t("기본 접종 경로")}
          <select value={route} onChange={(e) => setRoute(e.target.value)}>
            {ROUTES.map((r) => (
              <option key={r.code} value={r.code}>
                {tr(r.label)}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>{t("성분 (혼합백신은 여러 줄)")}</legend>
          {comps.map((c, i) => (
            <div key={i} className="vx-comp">
              <select value={c.disease} onChange={(e) => setComps(comps.map((x, k) => (k === i ? { ...x, disease: e.target.value } : x)))} aria-label={t("대상 질병")}>
                {DISEASES.map((d) => (
                  <option key={d.code} value={d.code}>
                    {tr(d.label)}
                  </option>
                ))}
              </select>
              <input placeholder={t("균주 (선택)")} value={c.strain ?? ""} onChange={(e) => setComps(comps.map((x, k) => (k === i ? { ...x, strain: e.target.value } : x)))} />
              {comps.length > 1 && (
                <button type="button" className="link-btn cs-danger" onClick={() => setComps(comps.filter((_, k) => k !== i))}>
                  {t("빼기")}
                </button>
              )}
            </div>
          ))}
          <button type="button" className="link-btn" onClick={() => setComps([...comps, { disease: "ib", strain: "" }])}>
            {t("성분 추가")}
          </button>
        </fieldset>
        <label>
          {t("메모 (선택)")}
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <fieldset>
          <legend>{t("판매처·단가")}</legend>
          {!suppliers.length && <p className="cs-muted">{t("먼저 오른쪽 '판매처'에서 판매처를 등록하세요.")}</p>}
          {offers.map((o, i) => (
            <div key={i} className="vx-offer">
              <select value={o.supplier_id || ""} onChange={(e) => setOffers(offers.map((x, k) => (k === i ? { ...x, supplier_id: Number(e.target.value) } : x)))} aria-label={t("판매처")}>
                <option value="">{t("판매처")}</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <input placeholder={t("단위 (예: 1,000수)")} value={o.unit ?? ""} onChange={(e) => setOffers(offers.map((x, k) => (k === i ? { ...x, unit: e.target.value } : x)))} />
              <input
                inputMode="numeric"
                placeholder={t("단가 (원)")}
                value={o.price ?? ""}
                onChange={(e) => setOffers(offers.map((x, k) => (k === i ? { ...x, price: e.target.value.replace(/\D/g, "") ? Number(e.target.value.replace(/\D/g, "")) : null } : x)))}
              />
              <button type="button" className="link-btn cs-danger" onClick={() => setOffers(offers.filter((_, k) => k !== i))}>
                {t("빼기")}
              </button>
            </div>
          ))}
          {suppliers.length > 0 && (
            <button type="button" className="link-btn" onClick={() => setOffers([...offers, { supplier_id: 0, unit: null, price: null, note: null }])}>
              {t("판매처 추가")}
            </button>
          )}
        </fieldset>
        <label className="vx-toggle">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {t("사용 중")}
        </label>
        {error && <p className="warn warn-error">{error}</p>}
        <div className="cs-actions">
          <button type="button" onClick={onClose}>
            {t("취소")}
          </button>
          <button type="button" className="cs-primary" onClick={save} disabled={!name.trim()}>
            {t("저장")}
          </button>
        </div>
      </div>
    </div>
  );
}

function SupplierSheet({ token, supplier, onSaved, onClose }: { token: string; supplier: Supplier | null; onSaved: (m: string) => void; onClose: () => void }) {
  const t = useT();
  const [d, setD] = useState({
    name: supplier?.name ?? "",
    contact: supplier?.contact ?? "",
    phone: supplier?.phone ?? "",
    region: supplier?.region ?? "",
    note: supplier?.note ?? "",
    active: supplier?.active ?? true,
  });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    try {
      await vaccinesApi.saveSupplier(token, { ...d, contact: d.contact || null, phone: d.phone || null, region: d.region || null, note: d.note || null }, supplier?.id);
      onSaved(t("판매처를 저장했습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{supplier ? t("판매처 고치기") : t("판매처 등록")}</h2>
        <label>
          {t("이름")}
          <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
        </label>
        <label>
          {t("담당자 (선택)")}
          <input value={d.contact} onChange={(e) => setD({ ...d, contact: e.target.value })} />
        </label>
        <label>
          {t("전화 (선택)")}
          <input value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} />
        </label>
        <label>
          {t("공급 지역 (선택)")}
          <input value={d.region} onChange={(e) => setD({ ...d, region: e.target.value })} />
        </label>
        <label>
          {t("메모 (선택)")}
          <input value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} />
        </label>
        <label className="vx-toggle">
          <input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} />
          {t("거래 중")}
        </label>
        {err && <p className="warn warn-error">{err}</p>}
        <div className="cs-actions">
          <button type="button" onClick={onClose}>
            {t("취소")}
          </button>
          <button type="button" className="cs-primary" onClick={save} disabled={!d.name.trim()}>
            {t("저장")}
          </button>
        </div>
      </div>
    </div>
  );
}

function won(n: number | null | undefined) {
  return n == null ? "" : `${n.toLocaleString()}${tr("원")}`;
}

export default function VaccinesPage() {
  const t = useT();
  const lang = useLang();
  const [session, setSession] = useState<Session | null>(null);
  const [tab, setTab] = useState<Tab>("due");
  const [programs, setPrograms] = useState<ProgramSummary[]>([]);
  const [vaccines, setVaccines] = useState<VaccineItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [editProgram, setEditProgram] = useState<ProgramSummary | null | "new">(null);
  const [editVaccine, setEditVaccine] = useState<VaccineItem | null | "new">(null);
  const [editSupplier, setEditSupplier] = useState<Supplier | null | "new">(null);
  const [lineageId, setLineageId] = useState<number | null>(null);
  const [adviceFlock, setAdviceFlock] = useState<number | null>(null);
  const [adviceKey, setAdviceKey] = useState(0);
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setSession(loadSession());
    const p = new URLSearchParams(window.location.search);
    const tb = p.get("tab") as Tab | null;
    if (tb && ["due", "advice", "programs", "signals", "vaccines"].includes(tb)) setTab(tb);
    if (p.get("flock")) setAdviceFlock(Number(p.get("flock")));
    if (p.get("program")) {
      setLineageId(Number(p.get("program")));
      setTab("programs");
    }
  }, []);
  const reload = useCallback(() => {
    if (!session || !BANSUK.has(session.user.role)) return;
    vaccinesApi.programs(session.token).then((r) => setPrograms(r.programs)).catch(() => {});
    vaccinesApi.vaccines(session.token).then((r) => setVaccines(r.vaccines)).catch(() => {});
    vaccinesApi.suppliers(session.token).then((r) => setSuppliers(r.suppliers)).catch(() => {});
  }, [session]);
  useEffect(() => reload(), [reload, lang]);
  const flash = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(null), 3200);
  };
  const go = (tb: Tab) => {
    setTab(tb);
    const u = new URL(window.location.href);
    u.searchParams.set("tab", tb);
    if (tb !== "programs") u.searchParams.delete("program");
    window.history.replaceState(null, "", u);
  };
  const openLineage = (id: number | null) => {
    setLineageId(id);
    const u = new URL(window.location.href);
    if (id) u.searchParams.set("program", String(id));
    else u.searchParams.delete("program");
    window.history.replaceState(null, "", u);
  };

  if (!session) return null;
  if (!BANSUK.has(session.user.role))
    return (
      <main className="cs-wrap">
        <p className="cs-pad">{t("반석 계정에서 사용할 수 있습니다.")}</p>
      </main>
    );

  // 프로그램을 이름별로 묶는다 (버전 계보)
  const families = [...programs.reduce((m, p) => m.set(p.name, [...(m.get(p.name) ?? []), p]), new Map<string, ProgramSummary[]>()).entries()].map(([name, vs]) => {
    const sorted = [...vs].sort((a, b) => b.version - a.version);
    return { name, versions: sorted, latest: sorted[0], active: sorted.find((v) => v.active), flocks: vs.reduce((a, v) => a + v.flocks, 0) };
  }).sort((a, b) => b.versions.length - a.versions.length || a.name.localeCompare(b.name));
  const kindOrder = ["live", "vector", "inactivated", "other"];
  const shownVaccines = vaccines
    .filter((v) => !q.trim() || (v.name + " " + diseasesText(v.components)).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name));

  return (
    <main className="cs-wrap vx-page">
      <header className="cs-head">
        <a href="/" className="cs-back">
          ‹ {t("생산 기록")}
        </a>
        <h1>{t("백신 프로그램")}</h1>
        <span className="cs-spacer" />
        <LangToggle />
        <NotificationBell token={session.token} />
      </header>
      <nav className="ad-tabs vx-tabs" role="tablist">
        {(
          [
            ["due", t("접종 일정")],
            ["advice", t("추천·점검")],
            ["programs", t("프로그램 {n}", { n: families.length })],
            ["signals", t("상황 신호")],
            ["vaccines", t("백신·판매처 {n}", { n: vaccines.length })],
          ] as const
        ).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)}>
            {l}
          </button>
        ))}
      </nav>
      <div className="cs-body vx-body">
        {tab === "due" && <DueBoard token={session.token} />}
        {tab === "advice" && (
          <AdviceWorkbench
            key={adviceKey}
            token={session.token}
            programs={programs}
            initFlock={adviceFlock}
            onCreated={(pid, m) => {
              flash(m);
              reload();
              openLineage(pid);
              go("programs");
              setAdviceKey((k) => k + 1);
            }}
          />
        )}
        {tab === "programs" &&
          (lineageId ? (
            <Lineage
              token={session.token}
              programId={lineageId}
              onBack={() => openLineage(null)}
              onEdit={async (id) => setEditProgram(await vaccinesApi.program(session.token, id))}
              onAdvise={() => go("advice")}
            />
          ) : (
            <>
              <div className="vx-toolbar">
                <p className="cs-muted">{t("버전을 누르면 바뀐 것·사유·적용 계군 산란 성적을 볼 수 있습니다.")}</p>
                <button type="button" className="btn-primary vx-new" onClick={() => setEditProgram("new")}>
                  {t("새 프로그램")}
                </button>
              </div>
              <div className="vx-families">
                {families.map((f) => {
                  const last = f.latest.change_log?.[0];
                  return (
                    <article key={f.name} className={`panel vx-family${f.active ? "" : " is-off"}`}>
                      <button type="button" className="vx-family-main" onClick={() => openLineage(f.latest.id)}>
                        <span className="vx-family-name">{f.name}</span>
                        <span className="cs-muted">
                          {t("버전 {n}개", { n: f.versions.length })} · {t("계군 {n}개 적용", { n: f.flocks })} · {t("접종 {n}회", { n: f.latest.item_count })}
                        </span>
                        {last && (
                          <span className="vx-family-last">
                            <b>v{f.latest.version}</b> {last.text}
                          </span>
                        )}
                      </button>
                      <ol className="vx-chain">
                        {[...f.versions].reverse().map((v) => (
                          <li key={v.id} className={v.active ? "is-active" : ""}>
                            <button type="button" onClick={() => openLineage(v.id)} title={v.description ?? ""}>
                              <b>v{v.version}</b>
                              <span>{v.ref_date ? fmtDate(v.ref_date) : fmtDate(v.created_at)}</span>
                              {v.flocks > 0 && <i>{v.flocks}</i>}
                            </button>
                          </li>
                        ))}
                      </ol>
                    </article>
                  );
                })}
              </div>
            </>
          ))}
        {tab === "signals" && <Signals token={session.token} flash={flash} />}
        {tab === "vaccines" && (
          <div className="vx-catalog">
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2>{t("백신·약품")}</h2>
                  <span className="cs-muted">{t("추천 규칙은 이 목록에서 성분·종류가 맞는 제품을 고릅니다")}</span>
                </div>
                <div className="vx-catalog-tools">
                  <input className="ad-input" placeholder={t("이름·질병으로 찾기")} value={q} onChange={(e) => setQ(e.target.value)} />
                  <button type="button" className="btn-primary" onClick={() => setEditVaccine("new")}>
                    {t("백신 등록")}
                  </button>
                </div>
              </div>
              <table className="vx-table vx-cat-table">
                <thead>
                  <tr>
                    <th>{t("제품명")}</th>
                    <th>{t("종류")}</th>
                    <th>{t("성분")}</th>
                    <th>{t("기본 접종 경로")}</th>
                    <th>{t("판매처·최저가")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shownVaccines.map((v) => {
                    const prices = (v.offers ?? []).filter((o) => o.price != null);
                    const best = prices.length ? prices.reduce((a, b) => ((a.price ?? 0) <= (b.price ?? 0) ? a : b)) : null;
                    return (
                      <tr key={v.id} className={v.active ? "is-click" : "is-click is-off"} onClick={() => setEditVaccine(v)}>
                        <td>
                          <strong>{v.name}</strong>
                          {v.maker && <small>{v.maker}</small>}
                        </td>
                        <td>
                          <span className={`vx-kind k-${v.kind}`}>{label(KINDS, v.kind)}</span>
                        </td>
                        <td className="vx-note">{diseasesText(v.components)}</td>
                        <td>{label(ROUTES, v.route)}</td>
                        <td>
                          {(v.offers ?? []).length ? (
                            <span>
                              {t("{n}곳", { n: (v.offers ?? []).length })}
                              {best && (
                                <small>
                                  {best.supplier} · {won(best.price)}
                                  {best.unit ? ` / ${best.unit}` : ""}
                                </small>
                              )}
                            </span>
                          ) : (
                            <span className="cs-muted">–</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <aside className="panel vx-suppliers">
              <div className="panel-head">
                <h2>{t("판매처")}</h2>
                <button type="button" className="ln-ghost" onClick={() => setEditSupplier("new")}>
                  + {t("등록")}
                </button>
              </div>
              {suppliers.length === 0 ? (
                <p className="cs-empty">{t("등록한 판매처가 없습니다")}</p>
              ) : (
                <ul className="vx-suplist">
                  {suppliers.map((s) => (
                    <li key={s.id} className={s.active ? "" : "is-off"}>
                      <button type="button" onClick={() => setEditSupplier(s)}>
                        <strong>{s.name}</strong>
                        <span className="cs-muted">{[s.region, s.contact, s.phone].filter(Boolean).join(" · ")}</span>
                        <span className="vx-supcount">{t("취급 백신 {n}", { n: s.offers })}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          </div>
        )}
      </div>
      {editProgram && (
        <ProgramEditor
          token={session.token}
          program={editProgram === "new" ? null : editProgram}
          vaccines={vaccines.filter((v) => v.active)}
          onClose={() => setEditProgram(null)}
          onSaved={(p, m) => {
            setEditProgram(null);
            flash(m);
            reload();
            if (lineageId) openLineage(p.id);
          }}
        />
      )}
      {editVaccine && (
        <VaccineEditor
          token={session.token}
          vaccine={editVaccine === "new" ? null : editVaccine}
          suppliers={suppliers.filter((s) => s.active)}
          onClose={() => setEditVaccine(null)}
          onSaved={(m) => {
            setEditVaccine(null);
            flash(m);
            reload();
          }}
        />
      )}
      {editSupplier && (
        <SupplierSheet
          token={session.token}
          supplier={editSupplier === "new" ? null : editSupplier}
          onClose={() => setEditSupplier(null)}
          onSaved={(m) => {
            setEditSupplier(null);
            flash(m);
            reload();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
