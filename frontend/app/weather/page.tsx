"use client";

/* 기상 위험 엔진: 지역 날씨로 농장에 외부 환경 주의사항을 주고, 현장 경험을 규칙·사례로 쌓는 곳 (컨설팅사).
   - 지금 주의: 관리 농장마다 지금 이어지는·곧 올 날씨 위험
   - 규칙: 조건(습도·이슬점 차·기온·비…) + 며칠 이어지면 + 어느 달. 고치기 전 '지난 2년에 시험'으로 폐사와 맞춰 본다
   - 경험 사례: 엔진이 찾은 '그때 폐사가 늘었던 날씨 구간'을 사람이 맞다/아니다로 확인하고, 겪은 일을 직접 적는다 */
import { useCallback, useEffect, useMemo, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import { WarningCard } from "@/components/WeatherPanel";
import { loadSession, weatherApi, type WxCase, type WxCond, type WxEpisode, type WxOverview, type WxRule, type WxRuleIn } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "@/components/weather.css";
import "./weather-page.css";

type Tab = "now" | "rules" | "cases";
type Metrics = Record<string, { label: string; unit: string }>;
const LEVEL: Record<WxRule["level"], string> = { danger: "위험", warn: "주의", info: "참고" };
const md = (iso: string) => iso.slice(5).replace("-", "/");
const ymd = (iso: string) => iso.slice(2).replaceAll("-", ".");

function monthsText(ms: number[], t: (s: string, v?: Record<string, string | number>) => string) {
  if (!ms.length) return t("일 년 내내");
  const s = [...ms].sort((a, b) => a - b);
  // 겨울처럼 해를 넘는 달(11,12,1,2,3)은 11~3월로
  const wrap = s.includes(1) && s.includes(12) && s.length < 12;
  if (wrap) {
    const tail = s.filter((m) => m >= 6), head = s.filter((m) => m < 6);
    return t("{a}~{b}월", { a: tail[0], b: head[head.length - 1] });
  }
  const contiguous = s.every((m, i) => i === 0 || m === s[i - 1] + 1);
  return contiguous ? t("{a}~{b}월", { a: s[0], b: s[s.length - 1] }) : s.map((m) => t("{m}월", { m })).join(", ");
}

function condText(c: WxCond[], min: number, metrics: Metrics, t: (s: string, v?: Record<string, string | number>) => string) {
  const op = { ">=": "≥", "<=": "≤", ">": ">", "<": "<" };
  return c.map((x) => `${t(metrics[x.m]?.label ?? x.m)} ${op[x.op]} ${x.v}${metrics[x.m]?.unit ?? ""}`).join(" · ") + " · " + t("{n}일 이상 이어질 때", { n: min });
}

export default function WeatherPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [tab, setTab] = useState<Tab>("now");
  const [ov, setOv] = useState<WxOverview | null>(null);
  const [rules, setRules] = useState<{ rules: WxRule[]; metrics: Metrics; can_edit: boolean } | null>(null);
  const [cases, setCases] = useState<WxCase[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => setSession(loadSession()), []);
  const token = session?.token ?? "";
  const load = useCallback(() => {
    if (!token) return;
    weatherApi.overview(token).then(setOv, (e) => setErr((e as Error).message));
    weatherApi.rules(token).then(setRules, (e) => setErr((e as Error).message));
    weatherApi.cases(token).then((r) => setCases(r.cases), (e) => setErr((e as Error).message));
  }, [token]);
  useEffect(load, [load]);
  useEffect(() => {  // 날씨를 받는 중이면 끝날 때까지 가끔 다시 본다
    if (!ov?.syncing) return;
    const id = setTimeout(load, 8000);
    return () => clearTimeout(id);
  }, [ov, load]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  const canEdit = !!rules?.can_edit;
  const nowCount = ov?.farms.filter((f) => f.warnings.length).length ?? 0;
  const review = cases?.filter((c) => c.status === "review").length ?? 0;
  return (
    <div className="bh wxp">
      <header className="bh-head">
        <div>
          <h1>{t("기상 위험 엔진")}</h1>
          <p className="muted-s">{t("지역 날씨를 3시간마다 받아, 규칙에 맞는 날씨 구간을 농장 대시보드에 주의사항으로 보냅니다. 지난 날씨 구간과 농장 폐사를 맞춰 경험을 쌓습니다.")}</p>
          <p className="muted-s">
            {ov?.fetched_at ? t("날씨를 마지막으로 받은 때 {d}", { d: new Date(ov.fetched_at + "Z").toLocaleString() }) : t("아직 날씨를 받지 않았습니다")}
            {" · "}{t("출처: Open-Meteo (지난날은 재분석, 앞으로 7일은 예보)")}
            {ov?.sync_error && <span className="wxp-err"> · {ov.sync_error}</span>}
          </p>
        </div>
        {canEdit && <button type="button" className="btn-ghost" disabled={ov?.syncing} onClick={() => weatherApi.sync(token).then(load, (e) => setErr((e as Error).message))}>
          {ov?.syncing ? t("날씨 받는 중 (처음은 1~2분)") : t("지금 날씨 받기")}
        </button>}
      </header>
      {err && <p className="bh-err" role="alert">{err}</p>}
      <div className="seg wxp-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "now"} onClick={() => setTab("now")}>{t("지금 주의")} <b>{nowCount}</b></button>
        <button role="tab" aria-selected={tab === "rules"} onClick={() => setTab("rules")}>{t("규칙")} <b>{rules?.rules.filter((r) => r.enabled).length ?? "–"}</b></button>
        <button role="tab" aria-selected={tab === "cases"} onClick={() => setTab("cases")}>{t("경험 사례")} {review > 0 && <b className="wxp-badge">{t("확인 필요 {n}", { n: review })}</b>}</button>
      </div>
      {tab === "now" && <NowTab ov={ov} />}
      {tab === "rules" && rules && <RulesTab token={token} data={rules} farms={ov?.farms ?? []} onChanged={load} />}
      {tab === "cases" && cases && rules && <CasesTab token={token} cases={cases} rules={rules.rules} farms={ov?.farms ?? []} canEdit={canEdit} onChanged={load} />}
    </div>
  );
}

function NowTab({ ov }: { ov: WxOverview | null }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  if (!ov) return <p className="muted-s">{t("불러오는 중")}</p>;
  const farms = [...ov.farms].sort((a, b) => b.warnings.length - a.warnings.length || a.farm.localeCompare(b.farm));
  return (
    <section className="panel">
      <table className="wxp-table">
        <thead><tr><th>{t("농장")}</th><th>{t("지역")}</th><th className="num">{t("오늘 기온")}</th><th className="num">{t("습도")}</th><th>{t("주의")}</th></tr></thead>
        <tbody>
          {farms.map((f) => (
            <FarmRow key={f.farm_id} f={f} open={open === f.farm_id} onToggle={() => setOpen(open === f.farm_id ? null : f.farm_id)} today={ov.farms.find((x) => x.today)?.today?.date ?? ""} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function FarmRow({ f, open, onToggle, today }: { f: WxOverview["farms"][number]; open: boolean; onToggle: () => void; today: string }) {
  const t = useT();
  const all = [...f.warnings, ...f.after];
  return (
    <>
      <tr className={all.length ? "is-click" : ""} onClick={all.length ? onToggle : undefined}>
        <td><b>{f.farm}</b>{f.rough && <small className="muted-c" title={t("농장 위치가 없어 도 중심 날씨")}> · {t("대략 위치")}</small>}</td>
        <td>{f.region ?? "–"}</td>
        <td className="num">{f.today ? `${f.today.t_min?.toFixed(0) ?? "–"} / ${f.today.t_max?.toFixed(0) ?? "–"}℃` : "–"}</td>
        <td className="num">{f.today?.rh_mean != null ? `${f.today.rh_mean.toFixed(0)}%` : "–"}</td>
        <td>
          {!f.has_weather ? <span className="muted-c">{f.point ? t("날씨 받기 전") : t("위치·지역 없음")}</span>
            : all.length === 0 ? <span className="muted-c">{t("없음")}</span>
            : all.map((w) => <span key={w.rule.id + w.start} className={`wxp-chip lv-${w.level}`}>{({ now: t("지금"), soon: t("예보"), after: t("끝난 뒤") })[w.phase]} · {w.rule.title}</span>)}
        </td>
      </tr>
      {open && <tr className="wxp-open"><td colSpan={5}><div className="wx-warns">{all.map((w) => <WarningCard key={w.rule.id + w.start} w={w} today={today} />)}</div></td></tr>}
    </>
  );
}

const EMPTY: WxRuleIn = { title: "", level: "warn", months: [], conditions: [{ m: "rh_mean", op: ">=", v: 85 }], min_days: 3, reason: "", guidance: "", enabled: true };

function RulesTab({ token, data, farms, onChanged }: { token: string; data: { rules: WxRule[]; metrics: Metrics; can_edit: boolean }; farms: WxOverview["farms"]; onChanged: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  return (
    <section className="wxp-rules">
      <div className="wxp-bar">
        <p className="muted-s">{t("규칙은 '이런 날씨가 며칠 이어지면 → 왜 위험한가 → 농장은 이렇게'입니다. 현장에서 겪은 일을 규칙으로 만들고, 지난 2년 날씨와 폐사로 시험해 보세요.")}</p>
        {data.can_edit && editing !== "new" && <button type="button" className="btn-primary" onClick={() => setEditing("new")}>{t("+ 경험으로 새 규칙")}</button>}
      </div>
      {editing === "new" && <RuleEditor token={token} metrics={data.metrics} farms={farms} init={EMPTY} onDone={() => { setEditing(null); onChanged(); }} />}
      {data.rules.map((r) => editing === r.id
        ? <RuleEditor key={r.id} token={token} metrics={data.metrics} farms={farms} id={r.id} builtin={r.builtin}
            init={{ title: r.title, level: r.level, months: r.months, conditions: r.conditions, min_days: r.min_days, reason: r.reason, guidance: r.guidance.join("\n"), enabled: r.enabled }}
            onDone={() => { setEditing(null); onChanged(); }} />
        : (
          <article key={r.id} className={`panel wxp-rule ${r.enabled ? "" : "is-off"}`}>
            <header>
              <span className={`wxp-chip lv-${r.level}`}>{t(LEVEL[r.level])}</span>
              <h3>{r.title}</h3>
              <span className="muted-c">{r.source === "experience" ? t("경험 규칙") : t("일반 기준")}{!r.enabled && ` · ${t("꺼짐")}`}</span>
              {data.can_edit && <button type="button" className="btn-ghost btn-s" onClick={() => setEditing(r.id)}>{t("고치기")}</button>}
            </header>
            <p className="wxp-cond">{condText(r.conditions, r.min_days, data.metrics, t)} · {monthsText(r.months, t)}</p>
            {r.evidence && (r.evidence.confirmed > 0 || r.evidence.review > 0) && (
              <p className="wxp-ev">{t("확인된 사례 {c}건 ({f}농장)", { c: r.evidence.confirmed, f: r.evidence.farms })}{r.evidence.review > 0 && ` · ${t("확인 필요 {n}건", { n: r.evidence.review })}`}</p>
            )}
            {r.reason && <p className="muted-s">{r.reason}</p>}
            {r.guidance.length > 0 && <ul className="wx-guide">{r.guidance.map((g) => <li key={g}>{g}</li>)}</ul>}
          </article>
        ))}
    </section>
  );
}

function RuleEditor({ token, metrics, farms, init, id, builtin, onDone }: {
  token: string; metrics: Metrics; farms: WxOverview["farms"]; init: WxRuleIn; id?: number; builtin?: boolean; onDone: () => void;
}) {
  const t = useT();
  const [f, setF] = useState<WxRuleIn>(init);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pv, setPv] = useState<{ episodes: WxEpisode[]; total: number; with_records: number; spikes: number } | null>(null);
  const [pvFarm, setPvFarm] = useState<number | "">("");
  const set = <K extends keyof WxRuleIn>(k: K, v: WxRuleIn[K]) => setF((x) => ({ ...x, [k]: v }));
  const setCond = (i: number, c: Partial<WxCond>) => set("conditions", f.conditions.map((x, j) => (j === i ? { ...x, ...c } : x)));
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setErr("");
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="panel wxp-editor" onSubmit={(e) => { e.preventDefault(); run(async () => { if (id) await weatherApi.editRule(token, id, f); else await weatherApi.createRule(token, f); onDone(); }); }}>
      <h3>{id ? t("규칙 고치기") : t("경험으로 새 규칙")}</h3>
      <div className="wxp-grid">
        <label className="wide">{t("이름")}<input required value={f.title} placeholder={t("예: 겨울 장기 강우·고습 (계사 결로)")} onChange={(e) => set("title", e.target.value)} /></label>
        <label>{t("수준")}<select value={f.level} onChange={(e) => set("level", e.target.value as WxRuleIn["level"])}>
          {(["danger", "warn", "info"] as const).map((l) => <option key={l} value={l}>{t(LEVEL[l])}</option>)}</select></label>
        <label>{t("며칠 이어지면")}<input type="number" min={1} max={30} value={f.min_days} onChange={(e) => set("min_days", Number(e.target.value) || 1)} /></label>
      </div>
      <fieldset className="wxp-conds">
        <legend>{t("조건 (모두 맞는 날)")}</legend>
        {f.conditions.map((c, i) => (
          <div key={i} className="wxp-cond-row">
            <select aria-label={t("항목")} value={c.m} onChange={(e) => setCond(i, { m: e.target.value })}>
              {Object.entries(metrics).map(([k, m]) => <option key={k} value={k}>{t(m.label)}</option>)}
            </select>
            <select aria-label={t("비교")} value={c.op} onChange={(e) => setCond(i, { op: e.target.value as WxCond["op"] })}>
              <option value=">=">{t("이상")} (≥)</option><option value="<=">{t("이하")} (≤)</option>
            </select>
            <input aria-label={t("값")} type="number" step="0.1" value={c.v} onChange={(e) => setCond(i, { v: Number(e.target.value) })} />
            <span className="muted-c">{metrics[c.m]?.unit}</span>
            {f.conditions.length > 1 && <button type="button" className="btn-ghost btn-s" onClick={() => set("conditions", f.conditions.filter((_, j) => j !== i))}>{t("빼기")}</button>}
          </div>
        ))}
        {f.conditions.length < 6 && <button type="button" className="btn-ghost btn-s" onClick={() => set("conditions", [...f.conditions, { m: "t_mean", op: "<=", v: 10 }])}>{t("+ 조건")}</button>}
      </fieldset>
      <fieldset className="wxp-months">
        <legend>{t("어느 달에 (고르지 않으면 일 년 내내)")}</legend>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
          <button type="button" key={m} aria-pressed={f.months.includes(m)} onClick={() => set("months", f.months.includes(m) ? f.months.filter((x) => x !== m) : [...f.months, m])}>{t("{m}월", { m })}</button>
        ))}
      </fieldset>
      <label className="wide">{t("왜 위험한가 (겪은 일)")}<textarea rows={3} value={f.reason} onChange={(e) => set("reason", e.target.value)}
        placeholder={t("예: 겨울에 비가 며칠 이어져 습도가 높게 유지되고 이슬점이 가까워져 계사 안이 매우 습해졌고, 약한 닭부터 폐사가 늘었다")} /></label>
      <label className="wide">{t("농장에 줄 조치 (한 줄에 하나씩)")}<textarea rows={4} value={f.guidance} onChange={(e) => set("guidance", e.target.value)} /></label>
      <label className="wxp-check"><input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> {t("켜기 (농장에 알림)")}</label>
      {err && <p className="bh-err" role="alert">{err}</p>}
      <div className="wxp-actions">
        <button type="submit" className="btn-primary" disabled={busy}>{t("저장")}</button>
        <span className="wxp-pv">
          <select aria-label={t("시험할 농장")} value={pvFarm} onChange={(e) => setPvFarm(e.target.value ? Number(e.target.value) : "")}>
            <option value="">{t("모든 관리 농장")}</option>
            {farms.map((x) => <option key={x.farm_id} value={x.farm_id}>{x.farm}</option>)}
          </select>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => run(async () => setPv(await weatherApi.preview(token, { ...f, farm_id: pvFarm || null })))}>{t("지난 2년에 시험해 보기")}</button>
        </span>
        <button type="button" className="btn-ghost" onClick={onDone}>{t("취소")}</button>
        {id && !builtin && <button type="button" className="btn-ghost wxp-danger" disabled={busy} onClick={() => { if (window.confirm(t("이 규칙을 지울까요? 되돌릴 수 없습니다."))) run(async () => { await weatherApi.deleteRule(token, id); onDone(); }); }}>{t("지우기")}</button>}
      </div>
      {pv && <Preview pv={pv} />}
    </form>
  );
}

function Effect({ e }: { e: WxEpisode["farm_effect"] }) {
  const t = useT();
  if (!e) return <span className="muted-c">{t("일보 없음")}</span>;
  return <span>{t("폐사(하루 만 수당) 평소 {a} → 최고 {b}", { a: e.baseline_per10k.toFixed(1), b: e.peak_per10k.toFixed(1) })}{e.excess_deaths > 0 && <> · {t("평소보다 {n}수 더", { n: e.excess_deaths.toLocaleString() })}</>}</span>;
}

function Preview({ pv }: { pv: { episodes: WxEpisode[]; total: number; with_records: number; spikes: number } }) {
  const t = useT();
  return (
    <div className="wxp-preview">
      <p><b>{t("지난 2년 구간 {n}개", { n: pv.total })}</b> · {t("일보가 있는 {m}개 중 폐사가 뚜렷이 늘어난 구간 {k}개", { m: pv.with_records, k: pv.spikes })}
        {pv.with_records > 0 && ` (${Math.round(pv.spikes / pv.with_records * 100)}%)`}</p>
      {pv.total === 0 && <p className="muted-s">{t("이 조건에 맞는 구간이 없습니다. 기준값을 조금 풀어 보세요.")}</p>}
      <ul>
        {pv.episodes.slice(0, 30).map((x) => (
          <li key={x.farm_id + x.start} className={x.spike ? "is-spike" : ""}>
            <b>{x.farm}</b> {ymd(x.start)}~{md(x.end)} ({t("{n}일", { n: x.weather.days })})
            <span className="muted-c"> · {x.weather.rh_mean != null && t("습도 {v}%", { v: x.weather.rh_mean.toFixed(0) })}{x.weather.spread != null && ` · ${t("이슬점 차 {v}℃", { v: x.weather.spread.toFixed(1) })}`}{x.weather.t_mean != null && ` · ${t("평균 {v}℃", { v: x.weather.t_mean.toFixed(0) })}`}</span>
            <br /><Effect e={x.farm_effect} />{x.spike && <span className="wxp-chip lv-warn">{t("폐사 증가")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CasesTab({ token, cases, rules, farms, canEdit, onChanged }: {
  token: string; cases: WxCase[]; rules: WxRule[]; farms: WxOverview["farms"]; canEdit: boolean; onChanged: () => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<WxCase["status"] | "all">(cases.some((c) => c.status === "review") ? "review" : "all");
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState("");
  const shown = useMemo(() => cases.filter((c) => filter === "all" || c.status === filter), [cases, filter]);
  const act = (c: WxCase, b: { status?: WxCase["status"]; note?: string }) => weatherApi.changeCase(token, c.id, b).then(onChanged, (e) => setErr((e as Error).message));
  return (
    <section className="wxp-cases">
      <div className="wxp-bar">
        <div className="seg" role="group" aria-label={t("상태")}>
          {(["review", "confirmed", "dismissed", "all"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(s)}>
              {({ review: t("확인 필요"), confirmed: t("맞음"), dismissed: t("관계없음"), all: t("전체") })[s]} {s !== "all" && <b>{cases.filter((c) => c.status === s).length}</b>}
            </button>
          ))}
        </div>
        {canEdit && !adding && <button type="button" className="btn-primary" onClick={() => setAdding(true)}>{t("+ 겪은 일 직접 적기")}</button>}
      </div>
      <p className="muted-s">{t("엔진은 지난 날씨 구간마다 그 농장 폐사가 평소(앞 3주)보다 뚜렷이 늘었는지 보고 후보를 만듭니다. '맞음'으로 확인한 사례가 규칙의 근거로 농장 주의사항에 함께 나갑니다.")}</p>
      {err && <p className="bh-err" role="alert">{err}</p>}
      {adding && <CaseForm token={token} rules={rules} farms={farms} onDone={() => { setAdding(false); onChanged(); }} />}
      {shown.length === 0 && <p className="muted-s">{filter === "review" ? t("확인할 후보가 없습니다.") : t("사례가 없습니다.")}</p>}
      {shown.map((c) => (
        <article key={c.id} className={`panel wxp-case st-${c.status}`}>
          <header>
            <b>{c.farm}</b>
            <span>{ymd(c.start)}~{md(c.end)}</span>
            <span className="muted-c">{c.rule ?? t("규칙 없음")} · {c.auto ? t("엔진이 찾음") : t("직접 적음")}</span>
            <span className={`wxp-chip st-${c.status}`}>{({ review: t("확인 필요"), confirmed: t("맞음"), dismissed: t("관계없음") })[c.status]}</span>
          </header>
          <p className="wxp-cond">
            {c.summary.weather ? <>{t("{n}일", { n: c.summary.weather.days })}{c.summary.weather.rh_mean != null && ` · ${t("습도 {v}%", { v: c.summary.weather.rh_mean.toFixed(0) })}`}{c.summary.weather.spread != null && ` · ${t("이슬점 차 {v}℃", { v: c.summary.weather.spread.toFixed(1) })}`}{c.summary.weather.t_min != null && ` · ${t("기온 {a}~{b}℃", { a: c.summary.weather.t_min.toFixed(0), b: (c.summary.weather.t_max ?? 0).toFixed(0) })}`}{c.summary.weather.precip_mm ? ` · ${t("비 {v}mm", { v: c.summary.weather.precip_mm.toFixed(0) })}` : ""}</> : t("날씨 자료 없음")}
            {" — "}<Effect e={c.summary.farm ?? null} />{c.summary.farm?.peak_date && ` (${t("최고 {d}", { d: md(c.summary.farm.peak_date) })})`}
          </p>
          {canEdit ? (
            <div className="wxp-case-act">
              <input defaultValue={c.note} placeholder={t("현장에서 본 것 (예: 비 그친 뒤 3일째부터 폐사 늘어 부검, 대장균)")} aria-label={t("메모")}
                onBlur={(e) => { if (e.target.value !== c.note) act(c, { note: e.target.value }); }} />
              {c.status !== "confirmed" && <button type="button" className="btn-primary btn-s" onClick={() => act(c, { status: "confirmed" })}>{t("맞음")}</button>}
              {c.status !== "dismissed" && <button type="button" className="btn-ghost btn-s" onClick={() => act(c, { status: "dismissed" })}>{t("관계없음")}</button>}
            </div>
          ) : c.note && <p className="muted-s">{c.note}</p>}
        </article>
      ))}
    </section>
  );
}

function CaseForm({ token, rules, farms, onDone }: { token: string; rules: WxRule[]; farms: WxOverview["farms"]; onDone: () => void }) {
  const t = useT();
  const [err, setErr] = useState("");
  return (
    <form className="panel wxp-editor" onSubmit={(e) => {
      e.preventDefault();
      const d = new FormData(e.currentTarget);
      weatherApi.createCase(token, { farm_id: Number(d.get("farm")), rule_id: Number(d.get("rule")) || null, start: String(d.get("start")), end: String(d.get("end")), note: String(d.get("note")) })
        .then(onDone, (x) => setErr((x as Error).message));
    }}>
      <h3>{t("겪은 일 직접 적기")}</h3>
      <p className="muted-s">{t("그 기간의 날씨와 농장 폐사는 자동으로 붙습니다.")}</p>
      <div className="wxp-grid">
        <label>{t("농장")}<select name="farm" required>{farms.map((f) => <option key={f.farm_id} value={f.farm_id}>{f.farm}</option>)}</select></label>
        <label>{t("관련 규칙")}<select name="rule"><option value="">{t("없음 (새 경험)")}</option>{rules.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
        <label>{t("시작")}<input type="date" name="start" required /></label>
        <label>{t("끝")}<input type="date" name="end" required /></label>
        <label className="wide">{t("무슨 일이 있었나")}<textarea name="note" rows={3} required placeholder={t("예: 비가 5일 이어지고 습도 90% 넘게 유지, 계사 결로 심했고 약한 닭 폐사 하루 2~3배")} /></label>
      </div>
      {err && <p className="bh-err" role="alert">{err}</p>}
      <div className="wxp-actions"><button type="submit" className="btn-primary">{t("저장")}</button><button type="button" className="btn-ghost" onClick={onDone}>{t("취소")}</button></div>
    </form>
  );
}
