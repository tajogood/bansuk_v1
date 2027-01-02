"use client";

/* 계사 일정표: 동마다 지난 계군과 비운 기간, 앞으로의 입추·출하·청소 예정을 한 줄에 본다.
   지난 일은 계군 기록에서 저절로 나오고, 예정만 여기서 만든다: 아래 줄을 끌어 만들고, 막대를 끌어 옮기고, 끝을 끌어 늘린다. */
import { useEffect, useMemo, useRef, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import { housePlanApi, loadSession, type HousePlanIn, type HousePlanItem, type HouseSchedule, type PlanKind } from "@/lib/api";
import { opsFarms, pickFarm } from "@/lib/currentFarm";
import { ageOf } from "@/lib/format";
import { useLang, useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "../shipping.css";
import "./plan.css";

const DAY = 86400000;
const num = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY);
const iso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
const KINDS: PlanKind[] = ["in", "out", "clean", "work"];
type Span = "near" | "year" | "all";
type Draft = HousePlanIn & { id?: number };
type Drag = { mode: "new" | "move" | "from" | "to"; house: number; grab: number; a: number; b: number; plan?: HousePlanItem; moved: boolean };

function useKind() {
  const t = useT();
  return (k: PlanKind) => ({ in: t("입추·전입"), out: t("출하·전출"), clean: t("청소·소독"), work: t("수리·공사") })[k];
}

export default function HousePlanPage() {
  const t = useT();
  const lang = useLang();
  const kind = useKind();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [d, setD] = useState<HouseSchedule | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [span, setSpan] = useState<Span>("year");
  const [edit, setEdit] = useState<Draft | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
    setReady(true);
  }, []);
  useEffect(() => {
    if (!session || !farmId) return;
    setD(null);
    setErr(null);
    housePlanApi.get(session.token, farmId).then(setD, (e) => setErr((e as Error).message));
  }, [session, farmId, lang]);
  const has = !!d;
  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(box.current);
    return () => o.disconnect();
  }, [has]);

  const today = d ? num(d.today) : 0;
  const [lo, hi] = useMemo(() => {
    if (!d) return [0, 1];
    const last = Math.max(today, ...d.houses.flatMap((h) => h.plans.map((p) => num(p.end))));
    if (span === "near") return [today - 30, Math.max(today + 120, Math.min(last + 14, today + 200))];
    if (span === "year") return [today - 180, Math.max(today + 240, Math.min(last + 14, today + 400))];
    return [d.first ? num(d.first) - 7 : today - 365, Math.max(today + 120, last + 14)];
  }, [d, span, today]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;

  const NAME = width < 640 ? 76 : 132;
  const wide = Math.max(width - NAME, span === "near" ? 620 : 760);
  const px = wide / (hi - lo);
  const X = (n: number) => (n - lo) * px;
  const bar = (a: number, b: number) => ({ left: X(Math.max(a, lo)), width: Math.max(3, X(Math.min(b + 1, hi)) - X(Math.max(a, lo))) });
  const months: number[] = [];
  for (let m = new Date(lo * DAY), i = 0; i < 400; i++) {
    const n = Math.round(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + i, 1) / DAY);
    if (n > hi) break;
    if (n >= lo) months.push(n);
  }
  // 예정이 글자 폭 때문에 겹치면 아래 줄로 내린다
  const lanes = (ps: HousePlanItem[]) => {
    const ends: number[] = [], at = new Map<number, number>();
    for (const p of [...ps].sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)) {
      const x = X(num(p.start));
      let k = ends.findIndex((e) => e <= x);
      if (k < 0) k = ends.length;
      ends[k] = Math.max(x + 78, X(num(p.end) + 1) + 3);
      at.set(p.id, k);
    }
    return { at, n: Math.max(1, ends.length) };
  };
  const every = Math.max(1, Math.ceil(46 / (30.4 * px)));
  const can = !!d?.can_edit;
  const at = (e: React.PointerEvent) => Math.floor((e.clientX - (e.currentTarget as HTMLElement).closest(".hcal-track")!.getBoundingClientRect().left) / px) + lo;

  const run = async (p: Promise<HouseSchedule>) => {
    try {
      setD(await p);
      setErr(null);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  const body = (p: Draft): HousePlanIn => ({ house_id: p.house_id, kind: p.kind, start: p.start, end: p.end, count: p.count ?? null, note: p.note?.trim() || null, done: !!p.done });
  const put = (p: Draft) => run(p.id ? housePlanApi.update(session.token, farmId, p.id, body(p)) : housePlanApi.add(session.token, farmId, body(p)));
  const down = (e: React.PointerEvent, house: number, mode: Drag["mode"], plan?: HousePlanItem) => {
    if (!can || e.button) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).closest<HTMLElement>(".hcal-track")!.setPointerCapture(e.pointerId);
    const n = at(e);
    setDrag({ mode, house, plan, grab: n, a: plan ? num(plan.start) : n, b: plan ? num(plan.end) : n, moved: false });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const n = at(e), s = drag.plan ? num(drag.plan.start) : drag.grab, f = drag.plan ? num(drag.plan.end) : drag.grab, k = n - drag.grab;
    const [a, b] = drag.mode === "new" ? [Math.min(n, drag.grab), Math.max(n, drag.grab)] : drag.mode === "move" ? [s + k, f + k] : drag.mode === "from" ? [Math.min(n, f), f] : [s, Math.max(n, s)];
    if (a !== drag.a || b !== drag.b) setDrag({ ...drag, a, b, moved: true });
  };
  const up = () => {
    if (!drag) return;
    const g = drag;
    setDrag(null);
    if (g.mode === "new") {
      const h = d!.houses.find((x) => x.house_id === g.house)!;
      const full = h.stays.some((s) => num(s.from) <= g.a && (!s.to || num(s.to) >= g.a)) && !h.plans.some((p) => p.kind === "out" && !p.done && num(p.end) < g.a);
      setEdit({ house_id: g.house, kind: full ? "out" : g.b > g.a ? "clean" : "in", start: iso(g.a), end: iso(g.b), count: null, note: null, done: false });
    } else if (!g.moved) setEdit({ ...g.plan!, house_id: g.house });
    else {
      const next = { ...g.plan!, start: iso(g.a), end: iso(g.b) };
      setD({ ...d!, houses: d!.houses.map((h) => (h.house_id === g.house ? { ...h, plans: h.plans.map((p) => (p.id === next.id ? next : p)) } : h)) });
      put({ ...next, house_id: g.house }).then((ok) => { if (!ok) housePlanApi.get(session.token, farmId).then(setD); });
    }
  };
  const warnText = (w: HouseSchedule["warnings"][number]) => ({
    in_full: t("{d} 입추 예정인데 그때 닭이 있습니다. 출하 예정을 먼저 넣으세요.", { d: w.date }),
    out_empty: t("{d} 출하 예정인데 그때 닭이 없습니다.", { d: w.date }),
    short_gap: t("{d} 입추까지 {n}일 비웁니다. 지난 {k}번 가운데 가장 짧았던 것이 {m}일입니다.", { d: w.date, n: w.days ?? 0, k: w.n ?? 0, m: w.low ?? 0 }),
    no_clean: t("{d} 입추 전에 청소 예정이 없습니다.", { d: w.date }),
    work_full: t("{d} {k} 예정인데 그때 닭이 있습니다.", { d: w.date, k: w.kind ? kind(w.kind) : "" }),
    late: t("{d} {k} 예정일이 지났습니다. 끝났으면 표시하고, 미뤄졌으면 날짜를 옮기세요.", { d: w.date, k: w.kind ? kind(w.kind) : "" }),
  })[w.code];
  const coming = (d?.houses ?? []).flatMap((h) => h.plans.filter((p) => !p.done).map((p) => ({ ...p, house: h.house, house_id: h.house_id }))).sort((a, b) => a.start.localeCompare(b.start));
  const kinds = [...new Set((d?.houses ?? []).map((h) => h.kind))];

  return (
    <main className="sh hcal">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("계사 일정표")}</h1>
          <p>{t("동마다 언제 채우고 비웠는지, 앞으로 언제 채울지 봅니다")}</p>
        </div>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => setFarmId(Number(e.target.value))} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>
      {err && <p className="warn warn-error" role="alert">{err}</p>}
      {!d ? !err && <div className="bh-skeleton" style={{ height: 320 }} /> : !d.houses.length ? <p className="sh-empty">{t("등록된 계사가 없습니다")}</p> : (
        <>
          {d.warnings.length > 0 && (
            <ul className="hcal-warn">{d.warnings.map((w, i) => <li key={i} className={`is-${w.level}`}><b>{w.house}</b> {warnText(w)}</li>)}</ul>
          )}
          <section className="sh-card">
            <div className="hcal-tools">
              <div className="seg" role="group" aria-label={t("기간")}>
                {([["near", t("가까운 넉 달")], ["year", t("1년")], ["all", t("전체 기록")]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={span === k} onClick={() => setSpan(k)}>{l}</button>)}
              </div>
              {can && <button type="button" className="btn-primary" onClick={() => setEdit({ house_id: d.houses[0].house_id, kind: "in", start: d.today, end: d.today, count: null, note: null, done: false })}>+ {t("예정 추가")}</button>}
            </div>
            <div className="hcal-box" ref={box}>
              <div className="hcal-chart" style={{ width: NAME + wide }}>
                <div className="hcal-row hcal-axis" style={{ gridTemplateColumns: `${NAME}px ${wide}px` }}>
                  <span />
                  <div className="hcal-months">
                    {months.map((m) => { const s = iso(m), mo = Number(s.slice(5, 7)); return (mo - 1) % every ? null : <span key={m} style={{ left: X(m) }}>{mo === 1 || m === months[0] ? t("{y}년 {m}월", { y: s.slice(2, 4), m: mo }) : t("{m}월", { m: mo })}</span>; })}
                  </div>
                </div>
                {d.houses.map((h) => { const lane = lanes(h.plans); return (
                  <div key={h.house_id} className="hcal-row" style={{ gridTemplateColumns: `${NAME}px ${wide}px` }}>
                    <div className="hcal-name"><b>{h.house}</b><small>{h.empty_since ? t("{n}일째 빔", { n: today - num(h.empty_since) + 1 }) : h.kind === "rearing" ? t("육성") : t("산란")}</small></div>
                    <div className={`hcal-track${can ? " can" : ""}`} style={{ height: 42 + lane.n * 24 }} onPointerDown={(e) => down(e, h.house_id, "new")} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
                      {months.map((m) => <i key={m} className="hcal-grid" style={{ left: X(m) }} />)}
                      {h.stays.filter((s) => (!s.to || num(s.to) >= lo) && num(s.from) <= hi).map((s) => {
                        const a = num(s.from), b = s.to ? num(s.to) : today, w = bar(a, b);
                        return (
                          <div key={`${s.flock_id}-${s.from}`} className={`hcal-stay is-${h.kind}${s.to ? "" : " is-open"}`} style={w}
                            title={`${s.code ?? ""}\n${s.from} ~ ${s.to ?? t("지금")}\n${t("{a}에 들어와 {b}", { a: ageOf(s.age_in), b: s.to ? t("{x}에 나감", { x: ageOf(s.age_out) }) : t("지금 {x}", { x: ageOf(s.age_in + today - a) }) })}\n${t("{n}수", { n: s.count.toLocaleString() })}`}>
                            {w.width > 60 && <span>{s.code ?? s.from}{w.width > 190 && <em>{ageOf(s.to ? s.age_out : s.age_in + today - a)}</em>}</span>}
                          </div>
                        );
                      })}
                      {[...h.gaps, ...(h.empty_since ? [{ from: h.empty_since, to: d.today, days: today - num(h.empty_since) + 1, cleans: 0 }] : [])].filter((g) => num(g.to) >= lo && num(g.from) <= hi).map((g) => {
                        const w = bar(num(g.from), num(g.to));
                        return <div key={g.from} className="hcal-gap" style={w} title={`${g.from} ~ ${g.to}, ${t("{n}일 비움", { n: g.days })}`}>{w.width > 30 && t("{n}일", { n: g.days })}</div>;
                      })}
                      {h.cleans.filter((c) => num(c) >= lo && num(c) <= hi && !h.stays.some((s) => s.from <= c && (!s.to || s.to >= c))).map((c) => <i key={c} className="hcal-clean" style={{ left: X(num(c)) }} title={t("{d} 소독 기록", { d: c })} />)}
                      {h.guess && num(h.guess.date) <= hi && (
                        <div className="hcal-guess" style={{ left: X(today), width: X(num(h.guess.date)) - X(today) }} title={t("이 농장에서 지난 {n}번 내보낸 때의 가운데 값이 {a}입니다. 그대로면 {d}쯤입니다.", { n: h.guess.n, a: ageOf(h.guess.age_days), d: h.guess.date })}><span>{t("{d}쯤", { d: md(h.guess.date) })}</span></div>
                      )}
                      {h.plans.filter((p) => num(p.end) >= lo && num(p.start) <= hi).map((p) => {
                        const g = drag?.plan?.id === p.id ? drag : null, w = bar(g ? g.a : num(p.start), g ? g.b : num(p.end)), tag = w.width < 64; // 짧은 예정은 글자가 들어가게 넓히고, 실제 길이는 안쪽 띠로
                        return (
                          <div key={p.id} className={`hcal-plan is-${p.kind}${p.done ? " is-done" : ""}${p.late ? " is-late" : ""}${g ? " is-drag" : ""}${tag ? " is-tag" : ""}`} style={{ left: w.left, width: tag ? undefined : w.width, top: 38 + (lane.at.get(p.id) ?? 0) * 24 }}
                            role="button" tabIndex={0} aria-label={`${h.house} ${kind(p.kind)} ${p.start}`} title={`${kind(p.kind)} ${p.start}${p.end !== p.start ? ` ~ ${p.end}` : ""}${p.note ? `\n${p.note}` : ""}`}
                            onPointerDown={(e) => down(e, h.house_id, "move", p)} onKeyDown={(e) => { if (can && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setEdit({ ...p, house_id: h.house_id }); } }}>
                            {tag && <i style={{ width: w.width }} />}
                            {can && !tag && <u onPointerDown={(e) => down(e, h.house_id, "from", p)} />}
                            <span>{kind(p.kind).split("·")[0]} {md(g ? iso(g.a) : p.start)}</span>
                            {can && !tag && <u className="to" onPointerDown={(e) => down(e, h.house_id, "to", p)} />}
                          </div>
                        );
                      })}
                      {drag?.mode === "new" && drag.house === h.house_id && <div className="hcal-plan is-new" style={bar(drag.a, drag.b)}><span>{md(iso(drag.a))}{drag.b > drag.a ? ` ~ ${md(iso(drag.b))}` : ""}</span></div>}
                      <i className="hcal-today" style={{ left: X(today) }} />
                    </div>
                  </div>
                ); })}
              </div>
            </div>
            <ul className="hcal-legend">
              <li><i className="k-laying" />{t("산란동 계군")}</li>
              {kinds.includes("rearing") && <li><i className="k-rearing" />{t("육성 계군")}</li>}
              <li><i className="k-gap" />{t("비운 기간")}</li>
              <li><i className="k-dis" />{t("소독한 날")}</li>
              {KINDS.map((k) => <li key={k}><i className={`k-${k}`} />{kind(k)} {t("예정")}</li>)}
              {d.houses.some((h) => h.guess) && <li><i className="k-guess" />{t("지난 계군대로면 내보낼 때")}</li>}
            </ul>
            {can && <p className="sh-empty">{t("계사 줄의 아래쪽 빈 곳을 누르거나 끌면 예정이 생깁니다. 막대는 끌어서 옮기고, 양 끝을 끌면 길이가 바뀝니다. 실제로 입추하거나 출하해 계군 기록이 생기면 그 예정은 저절로 끝난 것으로 바뀝니다.")}</p>}
          </section>

          <div className="hcal-two">
            <section className="sh-card">
              <h2>{t("다가오는 예정")}</h2>
              {!coming.length ? <p className="sh-empty">{t("잡아 둔 예정이 없습니다")}</p> : (
                <ul className="hcal-list">
                  {coming.map((p) => (
                    <li key={p.id}>
                      <span className={`hcal-dot k-${p.kind}`} />
                      <div><b>{p.house} {kind(p.kind)}</b><small>{p.start}{p.end !== p.start ? ` ~ ${p.end}` : ""}{p.count ? `, ${t("{n}수", { n: p.count.toLocaleString() })}` : ""}{p.note ? `, ${p.note}` : ""}</small></div>
                      <em className={p.late ? "neg" : ""}>{num(p.start) > today ? t("{n}일 뒤", { n: num(p.start) - today }) : p.late ? t("{n}일 지남", { n: today - num(p.end) }) : t("진행 중")}</em>
                      {can && <button type="button" className="hcal-edit" onClick={() => setEdit(p)}>{t("고치기")}</button>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="sh-card">
              <h2>{t("이 농장은 보통")} <small>{t("지난 계군 기록에서 계산한 가운데 값입니다")}</small></h2>
              {kinds.map((k) => {
                const u = d.usual[k];
                return (
                  <dl key={k} className="hcal-usual">
                    <dt>{k === "rearing" ? t("육성동") : t("산란동")}</dt>
                    <dd>{u?.gap ? <><b>{t("{n}일 비웁니다", { n: u.gap.value })}</b><small>{t("{n}번 기록, {a}~{b}일", { n: u.gap.n, a: u.gap.low, b: u.gap.high })}</small></> : <small>{t("비운 기록이 두 번 이상 있어야 계산합니다")}</small>}</dd>
                    <dd>{u?.out_age ? <><b>{k === "rearing" ? t("{a}에 옮깁니다", { a: ageOf(u.out_age.value) }) : t("{a}에 내보냅니다", { a: ageOf(u.out_age.value) })}</b><small>{t("{n}번 기록, {a}~{b}", { n: u.out_age.n, a: ageOf(u.out_age.low), b: ageOf(u.out_age.high) })}</small></> : <small>{t("나간 기록이 두 번 이상 있어야 계산합니다")}</small>}</dd>
                  </dl>
                );
              })}
            </section>
          </div>
        </>
      )}
      {edit && d && (
        <Editor draft={edit} houses={d.houses} onClose={() => setEdit(null)}
          onSave={async (p) => { if (await put(p)) setEdit(null); }}
          onRemove={async (id) => { if (await run(housePlanApi.remove(session.token, farmId, id))) setEdit(null); }} err={err} />
      )}
    </main>
  );
}

function Editor({ draft, houses, onClose, onSave, onRemove, err }: { draft: Draft; houses: HouseSchedule["houses"]; onClose: () => void; onSave: (p: Draft) => Promise<void>; onRemove: (id: number) => Promise<void>; err: string | null }) {
  const t = useT();
  const kind = useKind();
  const [v, setV] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const set = (p: Partial<Draft>) => setV((x) => ({ ...x, ...p }));
  const go = async (f: () => Promise<void>) => { setBusy(true); await f(); setBusy(false); };
  return (
    <div className="pd-backdrop" onMouseDown={onClose}>
      <form className="pd" role="dialog" aria-modal="true" aria-label={t("계사 예정")} onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); go(() => onSave(v)); }}>
        <header className="pd-head"><h2>{v.id ? t("예정 고치기") : t("예정 추가")}</h2><button type="button" className="pd-x" onClick={onClose} aria-label={t("닫기")}>×</button></header>
        <div className="seg hcal-kinds" role="group" aria-label={t("무엇을")}>{KINDS.map((k) => <button key={k} type="button" aria-pressed={v.kind === k} onClick={() => set({ kind: k })}>{kind(k)}</button>)}</div>
        <label className="pd-field"><span>{t("계사")}</span><select value={v.house_id} onChange={(e) => set({ house_id: Number(e.target.value) })}>{houses.map((h) => <option key={h.house_id} value={h.house_id}>{h.house}</option>)}</select></label>
        <div className="hcal-dates">
          <label className="pd-field"><span>{t("시작")}</span><input type="date" required value={v.start} onChange={(e) => set({ start: e.target.value, end: v.end < e.target.value || v.end === v.start ? e.target.value : v.end })} /></label>
          <label className="pd-field"><span>{t("끝")}</span><input type="date" required min={v.start} value={v.end} onChange={(e) => set({ end: e.target.value })} /></label>
        </div>
        {(v.kind === "in" || v.kind === "out") && <label className="pd-field"><span>{t("수수 (선택)")}</span><input type="number" inputMode="numeric" min={1} value={v.count ?? ""} onChange={(e) => set({ count: e.target.value ? Number(e.target.value) : null })} /></label>}
        <label className="pd-field"><span>{t("메모 (선택)")}</span><input value={v.note ?? ""} maxLength={300} onChange={(e) => set({ note: e.target.value })} /></label>
        {v.id && <label className="hcal-done"><input type="checkbox" checked={!!v.done} onChange={(e) => set({ done: e.target.checked })} /> {t("끝났음")}</label>}
        {err && <p className="pd-err">{err}</p>}
        <footer className="pd-foot">
          {v.id && <button type="button" className={`btn-ghost hcal-del${sure ? " is-sure" : ""}`} disabled={busy} onClick={() => (sure ? go(() => onRemove(v.id!)) : setSure(true))}>{sure ? t("정말 지우기") : t("지우기")}</button>}
          <button type="button" className="btn-ghost" onClick={onClose}>{t("취소")}</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? t("저장 중") : t("저장")}</button>
        </footer>
      </form>
    </div>
  );
}
