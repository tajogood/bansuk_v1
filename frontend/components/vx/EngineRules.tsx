"use client";

/* 엔진 규칙: 점검 규칙(템플릿+기준값), 추천 규칙(R1~R17), 엔진 기준값을 사용자가 직접 관리한다.
   켜기·끄기, 수준·기준값·이유 고치기, 수의사 검토 표시, 기본값 되돌리기, 변경 이력, 새 규칙 만들기, 저장 전 미리보기. */
import { Tip } from "@/components/help/Help";
import { useCallback, useEffect, useMemo, useState } from "react";
import { engineApi, type RuleIn } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { k, tr, useLang, useT } from "@/lib/i18n";
import type { EngineRule, EngineRules as Data, MatchSpec, RuleChange, RulePreview, RuleTemplate } from "@/lib/types";
import { ROUTES } from "@/lib/vaccines";
import { fmtDate, ValidationList } from "./parts";
import { RuleSentence, TemplateGuide } from "./RuleGuide";

const LEVEL: Record<string, string> = { error: k("위험"), warn: k("확인 필요"), info: k("참고") };
const SOURCE: Record<string, string> = { manual: k("매뉴얼"), general: k("일반 지식"), bansuk: k("직접 만듦") };
const KIND: Record<string, string> = { any: k("모든 종류"), live_any: k("생독·벡터"), live: k("생독"), inactivated: k("사독"), other: k("약품"), vector: k("벡터") };
const ACTION: Record<string, string> = { create: k("만듦"), edit: k("고침"), review: k("검토"), reset: k("기본값으로") };
const FIELD: Record<string, string> = { enabled: k("켜기"), level: k("수준"), params: k("기준값"), title: k("이름"), title_en: k("영문 이름"), reason: k("이유"), reason_en: k("영문 이유") };
const VAX_DISEASES = ["nd", "ib", "ibd", "ilt", "ae", "apv", "eds", "lpai", "mg_ms", "fowl_pox", "fowl_typhoid", "marek", "coccidiosis", "ciav", "coryza", "reo"];

function useTitle() {
  const lang = useLang();
  return (r: { title: string; title_en: string | null }) => (lang === "en" ? r.title_en || r.title : r.title);
}

function matchText(m: MatchSpec | undefined): string {
  if (!m) return tr("모든 항목");
  const p: string[] = [];
  if (m.diseases?.length) p.push(m.diseases.map((d) => label(DISEASES, d)).join("·"));
  if (m.keywords?.length) p.push(m.keywords.join("/"));
  if (m.kind && m.kind !== "any") p.push(tr(KIND[m.kind] ?? m.kind));
  if (m.min_age != null || m.max_age != null) p.push(tr("{a}~{b}일령", { a: m.min_age ?? "", b: m.max_age ?? "" }));
  return p.join(" ") || tr("모든 항목");
}

/** 기준값을 한 줄로 */
function summary(r: { template: string; params: Record<string, unknown> }): string {
  const p = r.params as Record<string, never>;
  const n = (x: unknown) => (x == null ? "" : String(x));
  switch (r.template) {
    case "age_window":
      return `${matchText(p.match)} · ${p.min_age != null ? tr("{n}일령부터", { n: p.min_age }) : ""}${p.min_age != null && p.max_age != null ? " " : ""}${p.max_age != null ? tr("{n}일령까지", { n: p.max_age }) : ""}`;
    case "forbidden_window":
      return `${matchText(p.match)} · ${tr("{a}~{b}일령 금지", { a: n(p.min_age), b: n(p.max_age) })}`;
    case "required":
      return `${matchText(p.match)} · ${p.min_age != null || p.max_age != null ? tr("{a}~{b}일령에", { a: n(p.min_age), b: n(p.max_age) }) + " " : ""}${tr("{n}회 이상", { n: p.min_count ?? 1 })}${p.only_if_present ? " · " + tr("있을 때만") : ""}`;
    case "min_gap":
      return `${matchText(p.a)}${p.b ? " ↔ " + matchText(p.b) : ""} · ${tr("{n}일 이상", { n: n(p.min_days) })}`;
    case "before_first":
      return `${matchText(p.a)} → ${matchText(p.b)}`;
    case "priming":
      return `${((p.diseases as string[]) ?? []).map((d) => label(DISEASES, d)).join("·")} · ${tr("{n}일 전 생독", { n: n(p.min_days) })}`;
    case "route": {
      const a = (p.allowed as string[]) ?? [], f = (p.forbidden as string[]) ?? [];
      return `${matchText(p.match)} · ${a.length ? tr("허용") + " " + a.map((x) => label(ROUTES, x)).join("·") : ""}${f.length ? tr("금지") + " " + f.map((x) => label(ROUTES, x)).join("·") : ""}`;
    }
    case "drug_window":
      return `${matchText(p.vaccine)} · ${matchText(p.drug)} ${tr("앞 {a}일~뒤 {b}일", { a: n(p.before_days), b: n(p.after_days) })}`;
    case "nth_dose":
      return `${matchText(p.match)} · ${tr("{n}차는 {d}일령까지", { n: n(p.n), d: n(p.max_age) })}`;
    case "max_interval":
      return `${matchText(p.match)} · ${tr("{n}일 이하 간격", { n: n(p.max_days) })}`;
    case "builtin_injections":
      return tr("하루 {n}번까지", { n: n(p.max_per_day) });
    default:
      return tr("형식 검사");
  }
}

/* ---------- 입력 부품 ---------- */

function Num({ value, onChange, ph }: { value: unknown; onChange: (v: number | undefined) => void; ph?: string }) {
  return (
    <input type="number" inputMode="numeric" min={0} value={value == null ? "" : String(value)} placeholder={ph}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
  );
}

function Chips({ all, value, onChange, lab }: { all: string[]; value: string[]; onChange: (v: string[]) => void; lab: (c: string) => string }) {
  return (
    <div className="cs-chips er-chips">
      {all.map((c) => (
        <button key={c} type="button" aria-pressed={value.includes(c)} onClick={() => onChange(value.includes(c) ? value.filter((x) => x !== c) : [...value, c])}>
          {lab(c)}
        </button>
      ))}
    </div>
  );
}

function MatchEditor({ value, onChange, kinds, optional }: { value: MatchSpec | undefined; onChange: (v: MatchSpec | undefined) => void; kinds: string[]; optional?: boolean }) {
  const t = useT();
  const v = value ?? {};
  const set = (p: Partial<MatchSpec>) => onChange({ ...v, ...p });
  if (optional && !value)
    return (
      <button type="button" className="er-ghost er-small" onClick={() => onChange({ kind: "any" })}>
        {t("+ 대상 정하기")}
      </button>
    );
  return (
    <div className="er-match">
      <Chips all={VAX_DISEASES} value={v.diseases ?? []} onChange={(d) => set({ diseases: d })} lab={(c) => label(DISEASES, c)} />
      <div className="er-row">
        <label>
          {t("종류")}
          <select value={v.kind ?? "any"} onChange={(e) => set({ kind: e.target.value })}>
            {kinds.map((x) => (
              <option key={x} value={x}>
                {t(KIND[x] ?? x)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("이름에 들어간 말 (쉼표로)")}
          <input value={(v.keywords ?? []).join(", ")} onChange={(e) => set({ keywords: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
        </label>
      </div>
      <div className="er-row">
        <label>
          {t("이 일령부터만")}
          <Num value={v.min_age} onChange={(n) => set({ min_age: n })} />
        </label>
        <label>
          {t("이 일령까지만")}
          <Num value={v.max_age} onChange={(n) => set({ max_age: n })} />
        </label>
      </div>
      {optional && (
        <button type="button" className="er-ghost er-small" onClick={() => onChange(undefined)}>
          {t("대상 비우기")}
        </button>
      )}
    </div>
  );
}

/* ---------- 규칙 편집 시트 ---------- */

type Draft = { template: string; level: "error" | "warn" | "info"; enabled: boolean; title: string; title_en: string; reason: string; reason_en: string; params: Record<string, unknown> };

function RuleSheet({ token, data, rule, onClose, onSaved }: { token: string; data: Data; rule: EngineRule | null; onClose: () => void; onSaved: (m: string) => void }) {
  const t = useT();
  const editable = data.templates.filter((x) => !x.key.startsWith("builtin"));
  const [d, setD] = useState<Draft>(() =>
    rule
      ? { template: rule.template, level: rule.level, enabled: rule.enabled, title: rule.title, title_en: rule.title_en ?? "", reason: rule.reason ?? "", reason_en: rule.reason_en ?? "", params: structuredClone(rule.params) }
      : { template: "age_window", level: "warn", enabled: true, title: "", title_en: "", reason: "", reason_en: "", params: { match: { kind: "any" } } },
  );
  const [why, setWhy] = useState("");
  const [review, setReview] = useState(!!rule?.reviewed_by);
  const [note, setNote] = useState(rule?.review_note ?? "");
  const [pv, setPv] = useState<RulePreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tpl: RuleTemplate | undefined = data.templates.find((x) => x.key === d.template);
  const set = (p: Partial<Draft>) => {
    setD({ ...d, ...p });
    setPv(null);
  };
  const setP = (key: string, val: unknown) => set({ params: { ...d.params, [key]: val } });

  const preview = async () => {
    setErr(null);
    try {
      setPv(await engineApi.preview(token, { template: d.template, params: d.params, level: d.level, title: d.title, reason: d.reason || null }));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      const body: RuleIn = { level: d.level, enabled: d.enabled, title: d.title, title_en: d.title_en || null, reason: d.reason || null, reason_en: d.reason_en || null, change_reason: why || null };
      if (!tpl?.key.startsWith("builtin") || tpl.fields.length) body.params = d.params;
      if (rule) {
        const wasReviewed = !!rule.reviewed_by;
        if (review !== wasReviewed || (review && note !== (rule.review_note ?? ""))) {
          body.review = review;
          body.review_note = note || null;
        }
        await engineApi.save(token, body, rule.id);
      } else {
        await engineApi.save(token, { ...body, template: d.template });
      }
      onSaved(t("규칙을 저장했습니다"));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    if (!rule) return;
    try {
      await engineApi.reset(token, rule.id, why);
      onSaved(t("기본값으로 되돌렸습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const remove = async () => {
    if (!rule || !confirm(t("이 규칙을 지울까요? 이력도 함께 지워집니다."))) return;
    try {
      await engineApi.remove(token, rule.id);
      onSaved(t("규칙을 지웠습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet er-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{rule ? t("규칙 고치기") : t("새 점검 규칙")}</h2>
        {rule && (
          <p className="cs-muted">
            <span className={`er-src src-${rule.source}`}>{t(SOURCE[rule.source])}</span> {rule.template_label} · <code>{rule.code}</code>
          </p>
        )}
        {!rule && (
          <label>
            {t("규칙 종류")}
            <select value={d.template} onChange={(e) => set({ template: e.target.value, params: {} })}>
              {editable.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {tpl && (
          <TemplateGuide template={tpl.key} onExample={rule ? undefined : (e) => set({ title: e.title, level: e.level, reason: e.reason, params: structuredClone(e.params) })} />
        )}
        <label>
          {t("이름")}
          <input value={d.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <fieldset>
          <legend>{t("수준")}</legend>
          <div className="cs-chips">
            {(["error", "warn", "info"] as const).map((l) => (
              <button key={l} type="button" aria-pressed={d.level === l} className={`er-lv lv-${l}`} onClick={() => set({ level: l })}>
                {t(LEVEL[l])}
              </button>
            ))}
          </div>
        </fieldset>
        {tpl && tpl.fields.length > 0 && (
          <fieldset className="er-params">
            <legend>{t("기준값")}</legend>
            {tpl.fields.map((f) => (
              <div key={f.key} className="er-field">
                {f.type !== "bool" && <span className="er-flabel">{f.label}</span>}
                {f.type === "match" && (
                  <MatchEditor value={d.params[f.key] as MatchSpec | undefined} kinds={data.kinds} optional={f.key === "b"} onChange={(v) => setP(f.key, v)} />
                )}
                {f.type === "int" && <Num value={d.params[f.key]} onChange={(v) => setP(f.key, v)} />}
                {f.type === "routes" && (
                  <Chips all={data.routes} value={(d.params[f.key] as string[]) ?? []} onChange={(v) => setP(f.key, v)} lab={(c) => label(ROUTES, c)} />
                )}
                {f.type === "diseases" && (
                  <Chips all={VAX_DISEASES} value={(d.params[f.key] as string[]) ?? []} onChange={(v) => setP(f.key, v)} lab={(c) => label(DISEASES, c)} />
                )}
                {f.type === "bool" && (
                  <label className="er-check">
                    <input type="checkbox" checked={!!d.params[f.key]} onChange={(e) => setP(f.key, e.target.checked)} />
                    {f.label}
                  </label>
                )}
              </div>
            ))}
            {tpl.fields.some((f) => f.type === "match") && <p className="cs-muted er-match-hint">{t("대상 고르기: 질병을 여러 개 고르면 그중 하나라도 들어간 접종이 해당됩니다. 종류·이름·일령을 함께 정하면 그것도 모두 맞아야 합니다.")}</p>}
          </fieldset>
        )}
        {tpl && <RuleSentence template={tpl.key} params={d.params} level={d.level} />}
        <label>
          {t("이유 (점검 결과 뒤에 붙습니다)")}
          <textarea rows={2} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />
        </label>
        <details className="er-en">
          <summary>{t("영어 문구")}</summary>
          <label>
            {t("영문 이름")}
            <input value={d.title_en} onChange={(e) => set({ title_en: e.target.value })} />
          </label>
          <label>
            {t("영문 이유")}
            <textarea rows={2} value={d.reason_en} onChange={(e) => set({ reason_en: e.target.value })} />
          </label>
        </details>
        {rule && (
          <fieldset className="er-review">
            <legend>{t("수의사 검토")}</legend>
            <label className="er-check">
              <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
              {t("이 규칙을 검토했습니다")}
            </label>
            {review && <input placeholder={t("검토 메모 (선택)")} value={note} onChange={(e) => setNote(e.target.value)} />}
            <small className="cs-muted">{t("규칙을 고치면 검토 표시가 풀립니다.")}</small>
          </fieldset>
        )}
        <label>
          {t("바꾸는 이유 (이력에 남습니다)")}
          <input value={why} onChange={(e) => setWhy(e.target.value)} />
        </label>

        {tpl && !tpl.key.startsWith("builtin") && (
          <div className="er-preview">
            <button type="button" className="er-ghost" onClick={preview}>
              {t("미리보기: 지금 프로그램들에 걸리는 곳")}
            </button>
            {pv && (
              <div>
                <p>
                  <b>{pv.total ? t("{n}곳에 걸립니다", { n: pv.total }) : t("걸리는 프로그램이 없습니다")}</b>
                </p>
                {pv.programs
                  .filter((p) => p.hits.length)
                  .map((p) => (
                    <div key={p.program_id} className="er-pvprog">
                      <h4>
                        {p.label} {p.status === "draft" && <span className="cs-muted">({t("초안")})</span>}
                      </h4>
                      <ValidationList list={p.hits} />
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
        {err && <p className="warn warn-error">{err}</p>}
        <div className="cs-actions">
          {rule?.builtin && rule.customized && (
            <button type="button" className="er-ghost" onClick={reset}>
              {t("기본값으로")}
            </button>
          )}
          {rule && !rule.builtin && (
            <button type="button" className="cs-danger" onClick={remove}>
              {t("지우기")}
            </button>
          )}
          <span className="cs-spacer" />
          <button type="button" className="er-ghost" onClick={onClose}>
            {t("닫기")}
          </button>
          <button type="button" className="er-ghost cs-primary" disabled={busy || !d.title.trim()} onClick={save}>
            {t("저장")}
          </button>
        </div>
      </div>
    </div>
  );
}

function fmtVal(k2: string, v: unknown, tpl?: string): string {
  if (v == null || v === "") return "—";
  if (k2 === "enabled") return v ? tr("켜짐") : tr("꺼짐");
  if (k2 === "level") return tr(LEVEL[String(v)] ?? String(v));
  if (k2 === "params") {
    if (tpl && tpl !== "suggest" && tpl !== "setting") return summary({ template: tpl, params: v as Record<string, unknown> });
    return Object.entries(v as Record<string, unknown>).map(([a, b]) => `${a}=${b}`).join(", ");
  }
  return String(v);
}

function HistorySheet({ token, rule, onClose }: { token: string; rule: EngineRule; onClose: () => void }) {
  const t = useT();
  const title = useTitle();
  const [rows, setRows] = useState<RuleChange[] | null>(null);
  useEffect(() => {
    engineApi.history(token, rule.id).then((r) => setRows(r.changes)).catch(() => setRows([]));
  }, [token, rule.id]);
  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet er-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{t("{r} 변경 이력", { r: title(rule) })}</h2>
        {!rows ? (
          <p className="cs-muted">{t("불러오는 중…")}</p>
        ) : !rows.length ? (
          <p className="cs-muted">{t("아직 바뀐 적이 없습니다 (기본값 그대로).")}</p>
        ) : (
          <ol className="er-hist">
            {rows.map((c) => (
              <li key={c.id}>
                <div className="er-hhead">
                  <b>{t(ACTION[c.action])}</b> <span className="cs-muted">{c.created_by ?? "—"} · {c.created_at ? fmtDate(c.created_at.slice(0, 10)) : ""}</span>
                </div>
                {c.fields.map((f) => (
                  <div key={f} className="er-hfield">
                    <span>{t(FIELD[f] ?? f)}</span> <s>{fmtVal(f, c.before[f], rule.template)}</s> → <span>{fmtVal(f, c.after[f], rule.template)}</span>
                  </div>
                ))}
                {c.reason && <div className="er-hwhy">“{c.reason}”</div>}
              </li>
            ))}
          </ol>
        )}
        <div className="cs-actions">
          <span className="cs-spacer" />
          <button type="button" className="er-ghost cs-primary" onClick={onClose}>
            {t("닫기")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- 목록 ---------- */

function Toggle({ on, onChange, title }: { on: boolean; onChange: (v: boolean) => void; title: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={title} className="er-switch" onClick={() => onChange(!on)} />;
}

function RuleBadges({ r }: { r: EngineRule }) {
  const t = useT();
  return (
    <span className="er-badges">
      <span className={`er-src src-${r.source}`}>{t(SOURCE[r.source])}</span>
      {r.reviewed_by ? (
        <span className="er-rev is-ok" title={r.review_note ?? ""}>
          ✓ {t("{n} 검토", { n: r.reviewed_by })}
        </span>
      ) : (
        <span className="er-rev">{t("검토 전")}</span>
      )}
      {r.customized && <span className="er-mod">{t("고침")}</span>}
    </span>
  );
}

type Filter = "all" | "manual" | "general" | "bansuk" | "off" | "unreviewed" | "changed";

export default function EngineRules({ token, flash }: { token: string; flash: (m: string) => void }) {
  const t = useT();
  const title = useTitle();
  const lang = useLang();
  const [data, setData] = useState<Data | null>(null);
  const [view, setView] = useState<"checks" | "suggests" | "settings">("checks");
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<EngineRule | "new" | null>(null);
  const [hist, setHist] = useState<EngineRule | null>(null);
  const [sv, setSv] = useState<Record<number, Record<string, unknown>>>({});
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    engineApi.rules(token).then(setData).catch((e) => setErr((e as Error).message));
  }, [token]);
  useEffect(load, [load]);

  const checks = useMemo(() => {
    if (!data) return [];
    const s = q.trim().toLowerCase();
    return data.checks.filter((r) => {
      if (filter === "off" && r.enabled) return false;
      if (filter === "unreviewed" && r.reviewed_by) return false;
      if (filter === "changed" && !r.customized && r.builtin) return false;
      if ((filter === "manual" || filter === "general" || filter === "bansuk") && r.source !== filter) return false;
      return !s || `${r.title} ${r.title_en ?? ""} ${r.reason ?? ""} ${r.code}`.toLowerCase().includes(s);
    });
  }, [data, filter, q]);

  const quick = async (r: EngineRule, body: RuleIn, msg: string) => {
    try {
      await engineApi.save(token, body, r.id);
      flash(msg);
      load();
    } catch (e) {
      flash((e as Error).message);
    }
  };

  if (err) return <p className="warn warn-error">{err}</p>;
  if (!data) return <p className="cs-muted">{t("불러오는 중…")}</p>;
  const n = data.checks;
  const stat = { on: n.filter((r) => r.enabled).length, reviewed: n.filter((r) => r.reviewed_by).length, custom: n.filter((r) => !r.builtin).length };

  return (
    <section className="er">
      <div className="er-intro">
        <p className="er-legend">
          <span>{t("수준")}<Tip term="rule_level" /></span>
          <span>{t("출처")}<Tip term="rule_source" /></span>
          <span>{t("검토")}<Tip text={t("수의사가 규칙 내용을 확인했다는 표시입니다. 규칙을 고치면 풀려 다시 검토하게 됩니다.")} /></span>
        </p>
        <p>
          {t("점검·추천은 이 규칙들을 엔진이 해석해서 만듭니다. 규칙을 고치면 프로그램 편집기·추천 화면의 점검이 바로 바뀌고, 바꾼 내용은 이력에 남습니다.")}
        </p>
        <p className="cs-muted">
          {t("점검 규칙 {a}개 중 {b}개 켜짐 · 수의사 검토 {c}개 · 직접 만든 규칙 {d}개", { a: n.length, b: stat.on, c: stat.reviewed, d: stat.custom })}
        </p>
      </div>
      <div className="er-seg" role="tablist">
        {(
          [
            ["checks", t("점검 규칙 {n}", { n: data.checks.length })],
            ["suggests", t("추천 규칙 {n}", { n: data.suggests.length })],
            ["settings", t("엔진 기준값")],
          ] as const
        ).map(([key, l]) => (
          <button key={key} role="tab" aria-selected={view === key} onClick={() => setView(key)}>
            {l}
          </button>
        ))}
      </div>

      {view === "checks" && (
        <>
          <div className="er-tools">
            <div className="cs-chips">
              {(
                [
                  ["all", t("전체")],
                  ["manual", t("매뉴얼")],
                  ["general", t("일반 지식")],
                  ["bansuk", t("직접 만듦")],
                  ["unreviewed", t("검토 전")],
                  ["changed", t("고친 규칙")],
                  ["off", t("꺼진 규칙")],
                ] as const
              ).map(([key, l]) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {l}
                </button>
              ))}
            </div>
            <input className="er-search" placeholder={t("규칙 찾기")} value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="button" className="er-ghost cs-primary" onClick={() => setEdit("new")}>
              {t("+ 새 규칙")}
            </button>
          </div>
          <ul className="er-list">
            {checks.map((r) => (
              <li key={r.id} className={r.enabled ? "" : "is-off"}>
                <Toggle on={r.enabled} title={title(r)} onChange={(v) => quick(r, { enabled: v }, v ? t("규칙을 켰습니다") : t("규칙을 껐습니다"))} />
                <div className="er-main">
                  <div className="er-head">
                    <span className={`er-lvtag lv-${r.level}`}>{t(LEVEL[r.level])}</span>
                    <b>{title(r)}</b>
                    <RuleBadges r={r} />
                  </div>
                  <div className="er-sum">
                    <span className="er-tpl">{r.template_label}</span> {summary(r)}
                  </div>
                  {(r.reason || r.reason_en) && <div className="er-reason">{(lang === "en" && r.reason_en) || r.reason}</div>}
                </div>
                <div className="er-acts">
                  <button type="button" className="er-ghost" onClick={() => setEdit(r)}>
                    {t("고치기")}
                  </button>
                  <button type="button" className="er-ghost" onClick={() => setHist(r)}>
                    {t("이력 {n}", { n: r.changes })}
                  </button>
                </div>
              </li>
            ))}
            {!checks.length && <li className="cs-muted er-empty">{t("조건에 맞는 규칙이 없습니다")}</li>}
          </ul>
        </>
      )}

      {view === "suggests" && (
        <>
          <p className="cs-muted">{t("추천 규칙은 상황 신호(유행·모체항체·농장 특성)를 보고 프로그램 변경을 제안합니다. 끄면 그 제안이 나오지 않고, 숫자는 제안하는 일령·간격입니다.")}</p>
          <ul className="er-list">
            {data.suggests.map((r) => {
              const cur = { ...r.params, ...(sv[r.id] ?? {}) };
              const dirty = !!sv[r.id] && Object.keys(sv[r.id]).some((x) => sv[r.id][x] !== r.params[x]);
              return (
                <li key={r.id} className={r.enabled ? "" : "is-off"}>
                  <Toggle on={r.enabled} title={title(r)} onChange={(v) => quick(r, { enabled: v }, v ? t("규칙을 켰습니다") : t("규칙을 껐습니다"))} />
                  <div className="er-main">
                    <div className="er-head">
                      <code className="er-code">{r.code}</code>
                      <b>{title(r)}</b>
                      <RuleBadges r={r} />
                    </div>
                    {Object.keys(r.params).length > 0 && (
                      <div className="er-inline">
                        {Object.keys(r.params).map((pk) => (
                          <label key={pk}>
                            {t(PARAM_KO[pk] ?? pk)}
                            <Num value={cur[pk]} onChange={(v) => setSv({ ...sv, [r.id]: { ...(sv[r.id] ?? {}), [pk]: v } })} />
                          </label>
                        ))}
                        {dirty && (
                          <button type="button" className="er-ghost cs-primary" onClick={async () => {
                            await quick(r, { params: cur }, t("규칙을 저장했습니다"));
                            setSv({ ...sv, [r.id]: {} });
                          }}>
                            {t("저장")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="er-acts">
                    {r.customized && (
                      <button type="button" className="er-ghost" onClick={async () => {
                        await engineApi.reset(token, r.id);
                        flash(t("기본값으로 되돌렸습니다"));
                        load();
                      }}>
                        {t("기본값으로")}
                      </button>
                    )}
                    <button type="button" className="er-ghost" onClick={() => setHist(r)}>
                      {t("이력 {n}", { n: r.changes })}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {view === "settings" && data.settings && (
        <SettingsForm token={token} rule={data.settings} fields={data.setting_fields} onSaved={(m) => { flash(m); load(); }} onHistory={() => setHist(data.settings!)} />
      )}

      {edit && (
        <RuleSheet token={token} data={data} rule={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); flash(m); load(); }} />
      )}
      {hist && <HistorySheet token={token} rule={hist} onClose={() => setHist(null)} />}
    </section>
  );
}

const PARAM_KO: Record<string, string> = {
  oil_age: k("조기 오일 일령"), extra_age: k("추가접종 일령"), delay_days: k("늦추는 일수"), age: k("접종 일령"), to_age: k("앞당길 일령"), normal_age: k("평소 일령"),
  age1: k("1회차 일령"), age2: k("2회차 일령"), live_age: k("생독 일령"), after_days: k("마지막 접종 뒤 (일)"),
};

function SettingsForm({ token, rule, fields, onSaved, onHistory }: { token: string; rule: EngineRule; fields: Data["setting_fields"]; onSaved: (m: string) => void; onHistory: () => void }) {
  const t = useT();
  const [v, setV] = useState<Record<string, unknown>>(rule.params);
  const [why, setWhy] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const dirty = fields.some((f) => v[f.key] !== rule.params[f.key]);
  const save = async () => {
    setErr(null);
    try {
      await engineApi.save(token, { params: v, change_reason: why || null }, rule.id);
      setWhy("");
      onSaved(t("기준값을 저장했습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="er-settings">
      <p className="cs-muted">{t("상황 신호를 만들 때 쓰는 기준입니다. 예: 최근 며칠의 부검·검사를 볼지, 전체 농장에서 몇 건이면 유행으로 볼지, 모체항체를 높다·낮다로 볼 역가.")}</p>
      <div className="er-grid">
        {fields.map((f) => (
          <label key={f.key}>
            <span>{f.label}</span>
            <input type="number" step="any" min={0} value={v[f.key] == null ? "" : String(v[f.key])} onChange={(e) => setV({ ...v, [f.key]: e.target.value === "" ? f.default : Number(e.target.value) })} />
            {v[f.key] !== f.default && <small className="cs-muted">{t("기본 {n}", { n: f.default })}</small>}
          </label>
        ))}
      </div>
      <label>
        {t("바꾸는 이유 (이력에 남습니다)")}
        <input value={why} onChange={(e) => setWhy(e.target.value)} />
      </label>
      {err && <p className="warn warn-error">{err}</p>}
      <div className="er-acts">
        <button type="button" className="er-ghost" onClick={onHistory}>
          {t("이력 {n}", { n: rule.changes })}
        </button>
        <button type="button" className="er-ghost cs-primary" disabled={!dirty} onClick={save}>
          {t("저장")}
        </button>
      </div>
    </div>
  );
}
