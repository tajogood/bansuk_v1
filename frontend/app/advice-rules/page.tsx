"use client";

/* 조언 규칙 (컨설팅사): 농장 대시보드의 포스트잇에 무슨 말을 언제 할지 정하는 곳.
   - 오늘 나간 조언: 관리 농장마다 오늘 붙은 메모와 농장의 답
   - 규칙: 생산일보·날씨·일정 조건 → 할 말. 고치고, 끄고, 새로 만들고, 지난 60일 기록에 시험한다 */
import { useCallback, useEffect, useMemo, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import { adviceApi, loadSession, type AdviceCond, type AdviceLevel, type AdviceMetrics, type AdviceNote, type AdvicePreview, type AdviceRule, type AdviceRuleIn } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "@/components/weather.css";
import "../weather/weather-page.css";
import "./rules.css";

type Data = { rules: AdviceRule[]; metrics: AdviceMetrics; can_edit: boolean };
type T = (s: string, v?: Record<string, string | number>) => string;
const LEVEL: Record<AdviceLevel, string> = { danger: "급함", warn: "주의", info: "참고" };
const GROUP: Record<AdviceRule["group"], string> = { advice: "오늘의 조언", care: "깜빡하기 쉬운 것", entry: "일보를 저장한 직후" };
const ORIGIN: Record<AdviceRule["origin"], string> = { official: "공식 자료", general: "일반 상식·농장 기록", consultant: "우리가 만든 규칙" };
const OP: Record<AdviceCond["op"], string> = { ">=": "이상", "<=": "이하", ">": "초과", "<": "미만", "==": "같음" };
const EMPTY: AdviceRuleIn = { title: "", group: "advice", level: "warn", why: "", todo: "", house_kind: "all", months: [], conditions: [{ m: "water_level", op: ">=", v: 1 }], min_days: 1, quiet_days: 3, source: "", enabled: true };

function condText(c: AdviceCond, ms: AdviceMetrics, t: T) {
  const m = ms[c.m];
  const name = t(m?.label ?? c.m).replace(/ \((0 평소|1이면).*\)$/, "");
  if (c.m.endsWith("_level")) return c.v === 0 ? t("{m} 없음", { m: name }) : t("{m} {v} 이상", { m: name, v: t(c.v >= 2 ? "위험" : "주의") });
  if (m?.label.includes("1이면")) return name;
  return `${name} ${c.v.toLocaleString()}${m?.unit ? t(m.unit) : ""} ${t(OP[c.op])}`;
}
function months(ms: number[], t: T) {
  if (!ms.length) return "";
  const s = [...ms].sort((a, b) => a - b);
  const wrap = s.includes(1) && s.includes(12) && s.length < 12;
  return wrap ? t("{a}~{b}월", { a: s.find((m) => m >= 6)!, b: s.filter((m) => m < 6).at(-1)! }) : t("{a}~{b}월", { a: s[0], b: s.at(-1)! });
}

export default function AdviceRulesPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<"today" | "rules">("today");
  const [data, setData] = useState<Data | null>(null);
  const [today, setToday] = useState<{ farm_id: number; farm: string; notes: AdviceNote[] }[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { setSession(loadSession()); setReady(true); }, []);
  const token = session?.token ?? "";
  const load = useCallback(() => {
    if (!token) return;
    adviceApi.rules(token).then(setData, (e) => setErr((e as Error).message));
    adviceApi.overview(token).then((x) => setToday(x.farms), (e) => setErr((e as Error).message));
  }, [token]);
  useEffect(load, [load]);
  if (!ready) return null;
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  return (
    <div className="bh wxp">
      <header className="bh-head">
        <div>
          <h1>{t("조언 규칙")}</h1>
          <div className="ph-meta"><span>{t("생산일보, 날씨 예보, 일정을 규칙에 대어 매일 아침 농장에 메모를 붙입니다")}</span></div>
        </div>
      </header>
      {err && <p className="bh-err" role="alert">{err}</p>}
      <div className="seg wxp-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "today"} onClick={() => setTab("today")}>{t("오늘 나간 조언")}</button>
        <button role="tab" aria-selected={tab === "rules"} onClick={() => setTab("rules")}>{t("규칙")} <b>{data?.rules.filter((r) => r.enabled).length ?? "–"}</b></button>
      </div>
      {tab === "today" ? <Today farms={today} /> : data && <Rules token={token} data={data} farms={today ?? []} onChanged={load} />}
    </div>
  );
}

function Today({ farms }: { farms: { farm_id: number; farm: string; notes: AdviceNote[] }[] | null }) {
  const t = useT();
  if (!farms) return <div className="bh-skeleton" style={{ height: 240 }} />;
  if (!farms.length) return <p className="sh-empty">{t("오늘 나간 조언이 없습니다. 조언은 아침 5시부터 만들어집니다.")}</p>;
  const A = { found: t("문제가 있었음"), ok: t("이상 없었음"), done: t("했음") };
  return (
    <div className="adr-farms">
      {farms.map((f) => (
        <section key={f.farm_id} className="panel">
          <div className="panel-head"><h2>{f.farm}</h2><a className="link-s" href={`/?farm=${f.farm_id}`}>{t("농장 대시보드")}</a></div>
          <ul className="adr-notes">
            {f.notes.map((n) => (
              <li key={n.id}>
                <span className={`wxp-chip lv-${n.level}`}>{t(LEVEL[n.level])}</span>
                <div>
                  <b>{n.houses.map((h) => h.name).filter(Boolean).join("·")} {n.title}</b>
                  <small>{n.houses.map((h) => h.facts[0]).filter(Boolean).slice(0, 2).join(" / ")}</small>
                </div>
                <span className={n.answer ? "adr-ans" : "muted-c"}>{n.answer ? A[n.answer] : t("답 없음")}{n.answer_note && `: ${n.answer_note}`}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Rules({ token, data, farms, onChanged }: { token: string; data: Data; farms: { farm_id: number; farm: string }[]; onChanged: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [only, setOnly] = useState<"all" | "review" | "off">("all");
  const [err, setErr] = useState("");
  const act = (r: AdviceRule, a: "review" | "on" | "off" | "reset") => adviceApi.act(token, r.id, a).then(onChanged, (e) => setErr((e as Error).message));
  const need = data.rules.filter((r) => r.enabled && !r.reviewed_at).length;
  const shown = data.rules.filter((r) => (only === "all" ? true : only === "off" ? !r.enabled : r.enabled && !r.reviewed_at));
  return (
    <div className="wxp-rules">
      <div className="wxp-bar">
        <p className="muted-s">{t("기본 규칙은 공개된 사양 지침과 방역 기준으로 만들어 바로 쓰고 있습니다. 수의사가 읽고 맞으면 '확인했음'을, 아니면 고치거나 꺼 주세요.")}</p>
        {data.can_edit && editing !== "new" && <button type="button" className="btn-primary" onClick={() => setEditing("new")}>{t("+ 새 규칙")}</button>}
      </div>
      <div className="seg" role="group" aria-label={t("보기")}>
        <button type="button" aria-pressed={only === "all"} onClick={() => setOnly("all")}>{t("전체")}</button>
        <button type="button" aria-pressed={only === "review"} onClick={() => setOnly("review")}>{t("확인 전")} <b>{need}</b></button>
        <button type="button" aria-pressed={only === "off"} onClick={() => setOnly("off")}>{t("꺼짐")} <b>{data.rules.filter((r) => !r.enabled).length}</b></button>
      </div>
      {err && <p className="bh-err" role="alert">{err}</p>}
      {editing === "new" && <Editor token={token} metrics={data.metrics} farms={farms} init={EMPTY} onDone={() => { setEditing(null); onChanged(); }} />}
      {(["advice", "care", "entry"] as const).map((g) => {
        const rs = shown.filter((r) => r.group === g);
        return rs.length > 0 && (
          <section key={g} className="adr-group">
            <h2>{t(GROUP[g])} <small>{rs.length}</small></h2>
            {rs.map((r) => editing === r.id ? (
              <Editor key={r.id} token={token} metrics={data.metrics} farms={farms} rule={r}
                init={{ title: r.title, group: r.group === "care" ? "care" : "advice", level: r.level, why: r.why, todo: r.todo.join("\n"), house_kind: r.house_kind, months: r.months, conditions: r.conditions, min_days: r.min_days, quiet_days: r.quiet_days, source: r.source, enabled: r.enabled }}
                onDone={() => { setEditing(null); onChanged(); }} />
            ) : (
              <article key={r.id} className={`panel wxp-rule ${r.enabled ? "" : "is-off"}`}>
                <header>
                  <span className={`wxp-chip lv-${r.level}`}>{t(LEVEL[r.level])}</span>
                  <h3>{r.title}</h3>
                  {data.can_edit && (
                    <span className="adr-btns">
                      {r.enabled && !r.reviewed_at && <button type="button" className="btn-ghost btn-s" onClick={() => act(r, "review")}>{t("확인했음")}</button>}
                      <button type="button" className="btn-ghost btn-s" onClick={() => act(r, r.enabled ? "off" : "on")}>{r.enabled ? t("끄기") : t("켜기")}</button>
                      <button type="button" className="btn-ghost btn-s" onClick={() => setEditing(r.id)}>{t("고치기")}</button>
                    </span>
                  )}
                </header>
                <p className="wxp-cond">{[...r.conditions.map((c) => condText(c, data.metrics, t)), r.min_days > 1 ? t("{n}일 이어질 때", { n: r.min_days }) : "", r.house_kind === "all" ? "" : r.house_kind === "laying" ? t("산란동") : t("육성동"), months(r.months, t)].filter(Boolean).join(" + ")}</p>
                {(r.why || r.todo.length > 0) && <details className="adr-more"><summary>{t("농장에 보이는 글")}</summary>{r.why && <p>{r.why}</p>}<ul className="wx-guide">{r.todo.map((x) => <li key={x}>{x}</li>)}</ul></details>}
                <p className="adr-foot">
                  <span>{t(ORIGIN[r.origin])}{r.source && ": "}{r.source_url ? <a href={r.source_url} target="_blank" rel="noreferrer">{r.source}</a> : r.source}</span>
                  {r.changed && <span>{t("기본값에서 고침")}{data.can_edit && <button type="button" className="link-btn" onClick={() => act(r, "reset")}>{t("되돌리기")}</button>}</span>}
                  {r.score && r.score.sent > 0 && <span>{t("최근 90일 {n}번 나감, 문제 있었음 {a}, 이상 없었음 {b}", { n: r.score.sent, a: r.score.found, b: r.score.ok })}{r.score.checked > 0 && `, ${t("수치가 돌아온 것 {a}/{b}", { a: r.score.recovered, b: r.score.checked })}`}</span>}
                </p>
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function Editor({ token, metrics, farms, init, rule, onDone }: { token: string; metrics: AdviceMetrics; farms: { farm_id: number; farm: string }[]; init: AdviceRuleIn; rule?: AdviceRule; onDone: () => void }) {
  const t = useT();
  const [f, setF] = useState<AdviceRuleIn>(init);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pv, setPv] = useState<AdvicePreview | null>(null);
  const [farm, setFarm] = useState<number | "">("");
  const groups = useMemo(() => { const g: Record<string, string[]> = {}; for (const [k, m] of Object.entries(metrics)) (g[m.group] ??= []).push(k); return g; }, [metrics]);
  const set = <K extends keyof AdviceRuleIn>(k: K, v: AdviceRuleIn[K]) => setF((x) => ({ ...x, [k]: v }));
  const cond = (i: number, c: Partial<AdviceCond>) => set("conditions", f.conditions.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const testable = f.conditions.every((c) => metrics[c.m]?.testable);
  const money = f.conditions.some((c) => !metrics[c.m]); // 손익 규칙: 조건 이름은 농장주에게만 보이는 값이라 목록에 없다
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(""); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <form className="panel wxp-editor" onSubmit={(e) => { e.preventDefault(); run(async () => { if (rule) await adviceApi.edit(token, rule.id, f); else await adviceApi.create(token, f); onDone(); }); }}>
      <h3>{rule ? t("규칙 고치기") : t("새 규칙")}</h3>
      <div className="wxp-grid">
        <label className="wide">{t("농장에 할 말 (메모 제목)")}<input required maxLength={120} value={f.title} placeholder={t("예: 급수 라인부터 확인하세요")} onChange={(e) => set("title", e.target.value)} /></label>
        {!rule?.builtin && <label>{t("붙일 곳")}<select value={f.group} onChange={(e) => set("group", e.target.value as "advice")}><option value="advice">{t(GROUP.advice)}</option><option value="care">{t(GROUP.care)}</option></select></label>}
        <label>{t("수준")}<select value={f.level} onChange={(e) => set("level", e.target.value as AdviceLevel)}>{(["danger", "warn", "info"] as const).map((l) => <option key={l} value={l}>{t(LEVEL[l])}</option>)}</select></label>
        <label>{t("어느 동")}<select value={f.house_kind} onChange={(e) => set("house_kind", e.target.value as "all")}><option value="all">{t("모든 동")}</option><option value="laying">{t("산란동")}</option><option value="rearing">{t("육성동")}</option></select></label>
        <label>{t("며칠 이어지면")}<input type="number" min={1} max={14} value={f.min_days} onChange={(e) => set("min_days", Number(e.target.value) || 1)} /></label>
        <label>{t("농장이 답한 뒤 쉬는 날")}<input type="number" min={0} max={60} value={f.quiet_days} onChange={(e) => set("quiet_days", Number(e.target.value) || 0)} /></label>
      </div>
      <fieldset className="wxp-conds">
        <legend>{t("조건 (모두 맞을 때)")}</legend>
        {f.conditions.map((c, i) => (
          <div key={i} className="wxp-cond-row">
            <select className="adr-m" aria-label={t("항목")} value={c.m} disabled={money} onChange={(e) => cond(i, { m: e.target.value })}>
              {money && <option value={c.m}>{t("손익 (농장주 전용)")}</option>}
              {Object.entries(groups).map(([g, ks]) => <optgroup key={g} label={t(g)}>{ks.map((k) => <option key={k} value={k}>{t(metrics[k].label)}</option>)}</optgroup>)}
            </select>
            <select aria-label={t("비교")} value={c.op} onChange={(e) => cond(i, { op: e.target.value as AdviceCond["op"] })}>{(Object.keys(OP) as AdviceCond["op"][]).map((o) => <option key={o} value={o}>{t(OP[o])}</option>)}</select>
            <input aria-label={t("값")} type="number" step="any" value={c.v} onChange={(e) => cond(i, { v: Number(e.target.value) })} />
            <span className="muted-c">{metrics[c.m]?.unit && t(metrics[c.m].unit)}</span>
            {f.conditions.length > 1 && <button type="button" className="btn-ghost btn-s" onClick={() => set("conditions", f.conditions.filter((_, j) => j !== i))}>{t("빼기")}</button>}
          </div>
        ))}
        {f.conditions.length < 8 && !money && <button type="button" className="btn-ghost btn-s" onClick={() => set("conditions", [...f.conditions, { m: "wx_tmax", op: ">=", v: 30 }])}>{t("+ 조건")}</button>}
      </fieldset>
      <fieldset className="wxp-months">
        <legend>{t("어느 달에 (고르지 않으면 일 년 내내)")}</legend>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <button type="button" key={m} aria-pressed={f.months.includes(m)} onClick={() => set("months", f.months.includes(m) ? f.months.filter((x) => x !== m) : [...f.months, m])}>{t("{m}월", { m })}</button>)}
      </fieldset>
      <label className="wide">{t("왜 그런지 (농장주가 펼쳐 읽는 글)")}<textarea rows={3} value={f.why} onChange={(e) => set("why", e.target.value)} /></label>
      <label className="wide">{t("할 일 (한 줄에 하나씩, 앞의 3개가 메모에 보임)")}<textarea rows={4} value={f.todo} onChange={(e) => set("todo", e.target.value)} /></label>
      <label className="wide">{t("근거 (자료 이름이나 경험)")}<input maxLength={200} value={f.source} onChange={(e) => set("source", e.target.value)} /></label>
      {err && <p className="bh-err" role="alert">{err}</p>}
      <div className="wxp-actions">
        <button type="submit" className="btn-primary" disabled={busy}>{t("저장")}</button>
        <span className="wxp-pv">
          <select aria-label={t("시험할 농장")} value={farm} onChange={(e) => setFarm(e.target.value ? Number(e.target.value) : "")}>
            <option value="">{t("모든 관리 농장")}</option>
            {farms.map((x) => <option key={x.farm_id} value={x.farm_id}>{x.farm}</option>)}
          </select>
          <button type="button" className="btn-ghost" disabled={busy || !testable} title={testable ? undefined : t("일정·재고처럼 지금 상태로 보는 조건은 지난 기록으로 시험할 수 없습니다")} onClick={() => run(async () => setPv(await adviceApi.preview(token, { ...f, farm_id: farm || null })))}>{t("지난 60일에 시험")}</button>
        </span>
        <button type="button" className="btn-ghost" onClick={onDone}>{t("취소")}</button>
        {rule && !rule.builtin && <button type="button" className="btn-ghost wxp-danger" disabled={busy} onClick={() => { if (window.confirm(t("이 규칙을 지울까요? 되돌릴 수 없습니다."))) run(async () => { await adviceApi.remove(token, rule.id); onDone(); }); }}>{t("지우기")}</button>}
      </div>
      {pv && (
        <div className="wxp-preview">
          <p><b>{t("지난 {d}일 동안 {n}번 나갔을 규칙입니다", { d: pv.days, n: pv.total })}</b> · {t("농장 한 곳에 한 달 {n}번꼴", { n: pv.per_farm_month })}</p>
          <ul>{pv.episodes.slice(0, 30).map((e, i) => <li key={i}><b>{e.farm} {e.house}</b> {e.date.slice(5).replace("-", "/")}{e.days > 1 && ` (${t("{n}일", { n: e.days })})`}<span className="muted-c"> · {e.facts[0]}</span></li>)}</ul>
        </div>
      )}
    </form>
  );
}
