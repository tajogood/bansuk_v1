"use client";
import { withBase } from "@/lib/base";
import { ageOf } from "@/lib/format";

/* 혈청 패턴: 농장과 상관없이 항원 하나의 항체가가 일령에 따라 어떻게 움직이는지.
   - 일령별 평균 역가군: 검사 하나가 점 하나, 4주 구간의 중앙값 선과 가운데 50% 띠 (보통 이 범위)
   - 분포의 변화: 구간마다 역가군별 시료 비율 (진할수록 많다)
   - 균일도(CV)·앞뒤 차이, 그리고 같은 일령대와 다른 검사를 골라 '눈여겨볼 검사'로 */
import { useEffect, useMemo, useRef, useState } from "react";
import { labApi, loadSession } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import { MAX_GROUP, antigenName } from "@/lib/lab";
import { Tip } from "@/components/help/Help";
import { GradePill, bandName, gradeName } from "@/components/lab/SeroDist";
import type { SeroBaselineRow, SeroTest, Session } from "@/lib/types";
import "../sero.css";
import FarmFilter, { type FarmOpt } from "@/components/lab/FarmFilter";
import NeedLogin from "@/components/NeedLogin";

const BIN = 4; // 주
// 음성이 정상인 항원: 항체가 나오면 신호
const EXPECT_NEG = new Set(["sg_agg", "alv_elisa", "rev_elisa", "se_elisa"]);

type Origin = "" | "managed" | "test_only" | "client";
type Bin = { lo: number; hi: number; tests: SeroTest[]; q1: number; med: number; q3: number };
type Flag = { t: SeroTest; reasons: { code: string; text: string }[] };

const wk = (t: SeroTest) => (t.age_days == null ? null : t.age_days / 7);
function quant(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}
const f1 = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? "—" : v.toFixed(1));
const md = (d: string | null) => (d ? d.slice(2).replace(/-/g, ".") : "—");


function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; body: React.ReactNode } | null>(null);
  const show = (e: React.MouseEvent | React.FocusEvent, body: React.ReactNode) => {
    const r = box.current?.getBoundingClientRect();
    const tr = (e.target as Element).getBoundingClientRect();
    if (!r) return;
    setTip({ x: tr.left + tr.width / 2 - r.left, y: tr.top - r.top, body });
  };
  return { box, tip, show, hide: () => setTip(null) };
}

function ChartTip({ tip }: { tip: { x: number; y: number; body: React.ReactNode } | null }) {
  if (!tip) return null;
  return <div className="sx-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.body}</div>;
}

function TestTip({ t }: { t: SeroTest }) {
  const tt = useT();
  return (
    <>
      <b>{t.farm}{t.house ? ` · ${t.house}` : ""}</b>
      <span>{md(t.sampled_on)} · {t.age_days != null ? ageOf(t.age_days) : tt("일령 모름")}</span>
      <span>{tt("평균 {m} · {n}수", { m: f1(t.mean), n: t.n })} · {tt("분포")} <GradePill g={t.grade} small /></span>
      {t.front?.mean != null && t.back?.mean != null && <span>{tt("앞 {a} · 뒤 {b}", { a: f1(t.front.mean), b: f1(t.back.mean) })}</span>}
    </>
  );
}

const open = (sid: number) => window.open(withBase(`/lab/?id=${sid}`), "_blank");

/* ── 일령별 평균 역가군 ─────────────────────────────────────────── */
function AgeScatter({ tests, others, bins, flagged, top }: { tests: SeroTest[]; others: SeroTest[]; bins: Bin[]; flagged: Set<number>; top: number }) {
  const t = useT();
  const { box, tip, show, hide } = useTip();
  const pts = tests.filter((x) => x.mean != null && x.age_days != null);
  const back = others.filter((x) => x.mean != null && x.age_days != null);
  // 농장 하나를 볼 때: 같은 계군의 검사를 일령 순으로 잇는다
  const lines = useMemo(() => {
    if (!back.length && !others.length) return [];
    const m = new Map<string, SeroTest[]>();
    pts.forEach((x) => { const k = x.flock || `${x.who}|${x.house ?? ""}`; m.set(k, [...(m.get(k) ?? []), x]); });
    return [...m.entries()].filter(([, xs]) => xs.length > 1).map(([k, xs]) => ({ k, xs: [...xs].sort((a, b) => a.age_days! - b.age_days!) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tests, others]);
  const maxW = Math.max(20, Math.ceil(Math.max(...pts.map((x) => wk(x)!), ...back.map((x) => wk(x)!), 0) / 10) * 10);
  const W = 920, H = 342, L = 44, R = 16, T = 26, B = 40;
  const X = (w: number) => L + (w / maxW) * (W - L - R);
  const Y = (v: number) => T + (1 - v / top) * (H - T - B);
  const use = bins.filter((b) => b.tests.length >= 3);
  const mid = (b: Bin) => X((b.lo + b.hi) / 2);
  const band = use.length > 1 ? `M${use.map((b) => `${mid(b)},${Y(b.q3)}`).join(" L")} L${[...use].reverse().map((b) => `${mid(b)},${Y(b.q1)}`).join(" L")} Z` : null;
  const med = use.length > 1 ? `M${use.map((b) => `${mid(b)},${Y(b.med)}`).join(" L")}` : null;
  const yt = Array.from({ length: Math.floor(top / 2) + 1 }, (_, i) => i * 2);
  const xt = Array.from({ length: Math.floor(maxW / 10) + 1 }, (_, i) => i * 10);
  // 선 끝에 다는 계군 이름: 겹치면 아래로 민다. 선이 많으면 달지 않고 점을 눌러 본다
  const tags = lines.length <= 8 ? lines.map((l) => { const z = l.xs[l.xs.length - 1]; return { k: l.k, x: X(wk(z)!), y: Y(z.mean!), text: z.flock || z.house || "" }; }).sort((a, b) => a.y - b.y) : [];
  tags.forEach((g, i) => { for (const p of tags.slice(0, i)) if (Math.abs(p.x - g.x) < 130 && g.y - p.y < 13) g.y = p.y + 13; });
  return (
    <div className="sx-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("일령별 평균 역가군")}>
        {yt.map((v) => <g key={v}><line className="sx-grid" x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} /><text className="sx-ax" x={L - 8} y={Y(v) + 4} textAnchor="end">{v}</text></g>)}
        {xt.map((w) => <text key={w} className="sx-ax" x={X(w)} y={H - B + 18} textAnchor="middle">{w}</text>)}
        <text className="sx-ax-t" x={(L + W - R) / 2} y={H - 4} textAnchor="middle">{t("주령")}</text>
        <text className="sx-ax-t" x={12} y={11} textAnchor="start">{t("역가군")}</text>
        {band && <path className="sx-band" d={band} />}
        {med && <path className="sx-med" d={med} />}
        {back.map((x) => <circle key={`o${x.sid}`} className="sx-dot is-other" cx={X(wk(x)!)} cy={Y(x.mean!)} r={3.5} />)}
        {lines.map((l) => <path key={l.k} className="sx-flock" d={`M${l.xs.map((x) => `${X(wk(x)!)},${Y(x.mean!)}`).join(" L")}`} />)}
        {tags.map((g) => { const left = g.x > W - R - 120; return <text key={g.k} className="sx-flock-t" x={g.x + (left ? -9 : 9)} y={g.y + (left ? -8 : 4)} textAnchor={left ? "end" : "start"}>{g.text}</text>; })}
        {pts.map((x) => {
          const f = flagged.has(x.sid);
          return (
            <circle
              key={x.sid} className={`sx-dot${f ? " is-flag" : ""}`} cx={X(wk(x)!)} cy={Y(x.mean!)} r={f ? 5.5 : 4.5}
              tabIndex={0} role="button" aria-label={`${x.farm} ${x.sampled_on ?? ""} ${f1(x.mean)}`}
              onMouseEnter={(e) => show(e, <TestTip t={x} />)} onFocus={(e) => show(e, <TestTip t={x} />)} onMouseLeave={hide} onBlur={hide}
              onClick={() => open(x.sid)} onKeyDown={(e) => e.key === "Enter" && open(x.sid)}
            />
          );
        })}
      </svg>
      <ChartTip tip={tip} />
    </div>
  );
}

/* ── 분포의 변화 (구간 × 역가군) ──────────────────────────────── */
function Ridge({ bins, top }: { bins: Bin[]; top: number }) {
  const t = useT();
  const { box, tip, show, hide } = useTip();
  const cols = bins.filter((b) => b.tests.length);
  if (!cols.length) return null;
  const G = top;
  const share = cols.map((b) => {
    const tot = Array.from({ length: G + 1 }, () => 0);
    b.tests.forEach((x) => x.counts.forEach((c, i) => { if (i <= G) tot[i] += c; }));
    const n = tot.reduce((a, c) => a + c, 0) || 1;
    return { b, tot, n, p: tot.map((c) => c / n) };
  });
  const maxP = Math.max(...share.flatMap((s) => s.p), 0.01);
  const cw = Math.max(26, Math.min(64, 860 / cols.length)), ch = 16, L = 40, T = 8;
  const W = L + cw * cols.length + 8, H = T + ch * (G + 1) + 44;
  return (
    <div className="sx-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("일령 구간별 역가군 분포")} style={{ maxWidth: W }}>
        {Array.from({ length: G + 1 }, (_, g) => (g % 2 === 0 ? <text key={g} className="sx-ax" x={L - 8} y={T + (G - g) * ch + ch / 2 + 4} textAnchor="end">{g}</text> : null))}
        {share.map((s, i) => (
          <g key={i}>
            {s.p.map((p, g) => p > 0 && (
              <rect
                key={g} className="sx-cell" x={L + i * cw + 1} y={T + (G - g) * ch + 1} width={cw - 2} height={ch - 2} rx={3}
                style={{ fillOpacity: 0.1 + 0.85 * (p / maxP) }} tabIndex={-1}
                onMouseEnter={(e) => show(e, <><b>{t("{a}~{b}주령 · 역가군 {g}", { a: s.b.lo, b: s.b.hi - 1, g })}</b><span>{t("{p}% ({c}수 / {n}수)", { p: Math.round(p * 100), c: s.tot[g], n: s.n })}</span></>)}
                onMouseLeave={hide}
              />
            ))}
            <text className="sx-ax" x={L + i * cw + cw / 2} y={T + ch * (G + 1) + 16} textAnchor="middle">{s.b.lo}</text>
            <text className="sx-ax sx-dim" x={L + i * cw + cw / 2} y={T + ch * (G + 1) + 30} textAnchor="middle">{s.b.tests.length}</text>
          </g>
        ))}
      </svg>
      <p className="sx-cap">{t("아래 숫자: 구간 시작 주령 / 검사 수. 칸이 진할수록 그 역가군의 시료가 많습니다.")}</p>
      <ChartTip tip={tip} />
    </div>
  );
}

/* ── 앞·뒤 차이 ────────────────────────────────────────────────── */
function FrontBack({ tests, top }: { tests: SeroTest[]; top: number }) {
  const t = useT();
  const { box, tip, show, hide } = useTip();
  const pts = tests.filter((x) => x.front?.mean != null && x.back?.mean != null);
  const S = 300, P = 36;
  const Z = (v: number) => P + (v / top) * (S - P - 10);
  const Zy = (v: number) => S - P - (v / top) * (S - P - 10) + 10;
  if (!pts.length) return <p className="muted-s">{t("앞·뒤를 나눠 채혈한 검사가 없습니다.")}</p>;
  return (
    <div className="sx-chart sx-sq" ref={box}>
      <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label={t("앞쪽 평균과 뒤쪽 평균")}>
        <path className="sx-band" d={`M${Z(0)},${Zy(1.5)} L${Z(top - 1.5)},${Zy(top)} L${Z(top)},${Zy(top)} L${Z(top)},${Zy(top - 1.5)} L${Z(1.5)},${Zy(0)} L${Z(0)},${Zy(0)} Z`} />
        <line className="sx-med" x1={Z(0)} y1={Zy(0)} x2={Z(top)} y2={Zy(top)} />
        {[0, Math.round(top / 2), top].map((v) => <g key={v}><text className="sx-ax" x={Z(v)} y={S - P + 16} textAnchor="middle">{v}</text><text className="sx-ax" x={P - 6} y={Zy(v) + 4} textAnchor="end">{v}</text></g>)}
        <text className="sx-ax-t" x={(S + P) / 2} y={S - 4} textAnchor="middle">{t("앞쪽 평균")}</text>
        <text className="sx-ax-t" x={P + 10} y={Zy(top) + 4}>{t("뒤쪽 평균")}</text>
        {pts.map((x) => {
          const far = Math.abs(x.front!.mean! - x.back!.mean!) >= 1.5;
          return (
            <circle key={x.sid} className={`sx-dot${far ? " is-flag" : ""}`} cx={Z(x.front!.mean!)} cy={Zy(x.back!.mean!)} r={far ? 5 : 4}
              onMouseEnter={(e) => show(e, <TestTip t={x} />)} onMouseLeave={hide} onClick={() => open(x.sid)} />
          );
        })}
      </svg>
      <p className="sx-cap">{t("대각선 띠(차이 1.5군 이내) 밖의 점은 앞·뒤가 크게 다른 검사입니다.")}</p>
      <ChartTip tip={tip} />
    </div>
  );
}

/* ── 분포 등급 ──────────────────────────────────────────────────── */
const GRADES = ["good", "normal", "bad"] as const;
function GradeMix({ bins }: { bins: Bin[] }) {
  const t = useT();
  const cols = bins.map((b) => {
    const g = b.tests.map((x) => x.grade.grade).filter(Boolean);
    return { b, n: g.length, c: GRADES.map((k) => g.filter((v) => v === k).length) };
  }).filter((x) => x.n);
  if (!cols.length) return <p className="muted-s">{t("등급을 매길 수 있는 검사가 없습니다.")}</p>;
  return (
    <>
      <ul className="sx-mix" aria-label={t("일령 구간별 분포 등급 비율")}>
        {cols.map(({ b, n, c }) => (
          <li key={b.lo}>
            <span className="sx-bars-k">{t("{a}~{b}주", { a: b.lo, b: b.hi - 1 })}</span>
            <span className="sx-mix-track">
              {GRADES.map((k, i) => c[i] ? <span key={k} className={`g-${k}`} style={{ flex: c[i] }} title={`${gradeName(k, t)} ${c[i]}`} /> : null)}
            </span>
            <b className={c[2] / n >= 0.3 ? "is-bad" : ""}>{t("{n}건 중 나쁨 {b}", { n, b: c[2] })}</b>
          </li>
        ))}
      </ul>
      <ul className="sx-legend sx-mix-key" aria-hidden>
        {GRADES.map((k) => <li key={k}><i className={`g-${k}`} />{gradeName(k, t)}</li>)}
      </ul>
    </>
  );
}

/* ── 비교 기준 (등급·줄 색의 기준값과 이력) ───────────────────────── */
type BaseData = Awaited<ReturnType<typeof labApi.seroBaselines>>;
function Baselines({ data }: { data: BaseData | null }) {
  const t = useT();
  if (!data) return <div className="bh-skeleton" style={{ height: 120 }} />;
  if (data.expect_neg) return <p className="muted-s">{t("이 항원은 음성이 정상이라 흩어짐 기준 대신 양성 수로 봅니다.")}</p>;
  if (!data.current.length) return <p className="muted-s">{t("아직 비교할 검사가 모자라 기준이 없습니다.")}</p>;
  const ymd = (d: string | null) => (d ? d.slice(2, 10).replaceAll("-", ".") : "—");
  const old = data.history.filter((h) => !h.current).reverse().slice(0, 12);
  const row = (b: SeroBaselineRow, i: number) => (
    <tr key={i}>
      <td>{b.level === "test" ? t("검사 전체 (등급)") : t("표 한 줄 (흩어짐 색)")}</td>
      <td>{bandName(b.band, t)}</td>
      <td>{ymd(b.from)}~{ymd(b.to)}</td>
      <td className="num">{b.n}</td>
      <td className="num"><span className="sx-cut is-lo">≤ {b.lo.toFixed(2)}</span></td>
      <td className="num"><span className="sx-cut is-hi">&gt; {b.hi.toFixed(2)}</span></td>
      <td>{b.computed_at ? b.computed_at.slice(2, 16).replace("T", " ").replaceAll("-", ".") : "—"}</td>
    </tr>
  );
  return (
    <>
      <div className="sx-tablewrap">
        <table className="sx-base">
          <thead><tr><th>{t("단위")}</th><th>{t("일령대")}</th><th>{t("기간")}</th><th className="num">{t("건수")}</th><th className="num">{t("좋음 (흩어짐)")}</th><th className="num">{t("나쁨 (흩어짐)")}</th><th>{t("계산한 때")}</th></tr></thead>
          <tbody>{data.current.map(row)}</tbody>
        </table>
      </div>
      <details className="sx-hist">
        <summary>{t("지난 기준 {n}개", { n: old.length })}</summary>
        {old.length ? (
          <table className="sx-base"><tbody>{old.map(row)}</tbody></table>
        ) : <p className="muted-s">{t("기준값이 바뀌면 여기에 이전 값이 쌓입니다.")}</p>}
      </details>
    </>
  );
}

export default function SeroPatternsPage() {
  const t = useT();
  const lang = useLang();
  const [session, setSession] = useState<Session | null>(null);
  const [data, setData] = useState<{ antigens: { code: string; tests: number }[]; tests: SeroTest[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ag, setAg] = useState<string>("");
  const [origin, setOrigin] = useState<Origin>("");
  const [farm, setFarm] = useState(() => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("farm") ?? ""));
  const [year, setYear] = useState<"all" | "this">("this");
  const [showAll, setShowAll] = useState(false);
  const [base, setBase] = useState<BaseData | null>(null);
  useEffect(() => setSession(loadSession()), []);
  useEffect(() => {
    if (!session) return;
    setData(null);
    labApi.seroPatterns(session.token, year === "this" ? `${new Date().getFullYear()}-01-01` : undefined)
      .then((d) => { setData(d); setAg((a) => (a && d.antigens.some((x) => x.code === a) ? a : d.antigens[0]?.code ?? "")); })
      .catch((e) => setErr(e.message));
  }, [session, lang, year]);

  useEffect(() => {
    if (!session || !ag) return;
    setBase(null);
    labApi.seroBaselines(session.token, ag).then(setBase).catch(() => setBase(null));
  }, [session, ag, lang]);
  // pool: 비교에 쓰는 모든 농장의 검사. tests: 화면에 진하게 보이는 것 (농장을 고르면 그 농장만)
  const pool = useMemo(() => (data?.tests ?? []).filter((x) => x.antigen === ag && (!origin || x.origin === origin)), [data, ag, origin]);
  const tests = useMemo(() => (farm ? pool.filter((x) => x.who === farm) : pool), [pool, farm]);
  const others = useMemo(() => (farm ? pool.filter((x) => x.who !== farm) : []), [pool, farm]);
  const farmOpts = useMemo<FarmOpt[]>(() => {
    const m = new Map<string, FarmOpt>();
    (data?.tests ?? []).forEach((x) => {
      if (origin && x.origin !== origin) return;
      const o = m.get(x.who) ?? { key: x.who, name: x.who_name, n: 0 };
      if (x.antigen === ag) o.n += 1;
      m.set(x.who, o);
    });
    return [...m.values()].sort((a, b) => Number(!a.n) - Number(!b.n) || a.name.localeCompare(b.name, "ko"));
  }, [data, ag, origin]);
  const farmName = (data?.tests ?? []).find((x) => x.who === farm)?.who_name ?? t("고른 농장");
  // 항원 옆 숫자는 지금 거른 조건의 검사 수
  const antN = useMemo(() => {
    const m = new Map<string, number>();
    (data?.tests ?? []).forEach((x) => { if ((!origin || x.origin === origin) && (!farm || x.who === farm)) m.set(x.antigen, (m.get(x.antigen) ?? 0) + 1); });
    return m;
  }, [data, origin, farm]);
  const pickFarm = (k: string) => {
    setFarm(k);
    if (!k || !data) return;
    const own = data.tests.filter((x) => x.who === k);
    if (!own.some((x) => x.antigen === ag)) { // 이 항원을 검사한 적 없는 농장이면 가장 많이 검사한 항원으로
      const best = data.antigens.map((a) => [a.code, own.filter((x) => x.antigen === a.code).length] as const).sort((a, b) => b[1] - a[1])[0];
      if (best?.[1]) setAg(best[0]);
    }
  };
  useEffect(() => {
    const u = new URL(window.location.href);
    if (farm) u.searchParams.set("farm", farm); else u.searchParams.delete("farm");
    window.history.replaceState(window.history.state, "", u);
  }, [farm]);
  const top = MAX_GROUP; // 역가군 축은 항상 0~18
  const binsOf = (list: SeroTest[]): Bin[] => {
    const m = new Map<number, SeroTest[]>();
    list.forEach((x) => { const w = wk(x); if (w != null) { const k = Math.floor(w / BIN) * BIN; m.set(k, [...(m.get(k) ?? []), x]); } });
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([lo, ts]) => {
      const ms = ts.map((x) => x.mean).filter((v): v is number => v != null);
      return { lo, hi: lo + BIN, tests: ts, q1: quant(ms, 0.25), med: quant(ms, 0.5), q3: quant(ms, 0.75) };
    });
  };
  const bins = useMemo(() => binsOf(pool), [pool]); // 비교 기준은 늘 모든 농장
  const own = useMemo(() => binsOf(tests), [tests]);
  const flags = useMemo<Flag[]>(() => {
    const out: Flag[] = [];
    const binOf = (x: SeroTest) => bins.find((b) => b.tests.includes(x));
    const negOK = EXPECT_NEG.has(ag);
    tests.forEach((x) => {
      const r: Flag["reasons"] = [];
      const b = binOf(x);
      if (b && b.tests.length >= 5 && x.mean != null && !negOK) {
        const iqr = b.q3 - b.q1;
        const lim = Math.max(1.5 * iqr, 1.5);
        if (x.mean > b.q3 + lim) r.push({ code: "high", text: t("같은 일령대보다 높음 (보통 {a}~{b})", { a: f1(b.q1), b: f1(b.q3) }) });
        if (x.mean < b.q1 - lim) r.push({ code: "low", text: t("같은 일령대보다 낮음 (보통 {a}~{b})", { a: f1(b.q1), b: f1(b.q3) }) });
      }
      if (negOK && x.neg != null && x.neg < 1) r.push({ code: "pos", text: t("음성이어야 할 항원에서 항체 {p}%", { p: Math.round((1 - x.neg) * 100) }) });
      const g = x.grade;
      if (!negOK && g.split) r.push({ code: "split", text: t("두 무리로 갈림 ({a}~{b}군 / {c}~{d}군)", { a: g.split.lo[0], b: g.split.lo[1], c: g.split.hi[0], d: g.split.hi[1] }) });
      else if (!negOK && g.why === "spread") r.push({ code: "cv", text: t("넓게 퍼짐 (흩어짐 큰 쪽 {p}%)", { p: Math.max(1, 100 - (g.pct ?? 100)) }) });
      if (x.front?.mean != null && x.back?.mean != null && Math.abs(x.front.mean - x.back.mean) >= 1.5)
        r.push({ code: "fb", text: t("앞·뒤 차이 {d}군", { d: f1(Math.abs(x.front.mean - x.back.mean)) }) });
      if (r.length) out.push({ t: x, reasons: r });
    });
    return out.sort((a, b) => b.reasons.length - a.reasons.length || (b.t.sampled_on ?? "").localeCompare(a.t.sampled_on ?? ""));
  }, [tests, bins, ag, t]);
  const flagged = useMemo(() => new Set(flags.map((f) => f.t.sid)), [flags]);
  const farmsN = useMemo(() => new Set(tests.map((x) => x.who)).size, [tests]);
  const samples = useMemo(() => tests.reduce((a, x) => a + x.n, 0), [tests]);
  const gradeN = useMemo(() => GRADES.map((k) => tests.filter((x) => x.grade.grade === k).length), [tests]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  return (
    <div className="bh sx">
      <header className="bh-head">
        <div>
          <h1>{t("혈청 패턴")}</h1>
          <div className="ph-meta"><span>{t("항원마다 항체가가 일령에 따라 어떻게 움직이는지 봅니다. 농장을 고르면 전체 농장과 견줘 볼 수 있습니다. 점을 누르면 그 성적서가 열립니다.")}</span></div>
        </div>
        <div className="seg" role="radiogroup" aria-label={t("기간")}>
          <button type="button" aria-pressed={year === "this"} onClick={() => setYear("this")}>{t("올해")}</button>
          <button type="button" aria-pressed={year === "all"} onClick={() => setYear("all")}>{t("전체 기간")}</button>
        </div>
      </header>
      {err && <p className="bh-err">{err}</p>}
      {!data ? <div className="bh-skeleton" style={{ height: 480 }} /> : !data.antigens.length ? (
        <p className="muted-s">{t("혈청 검사 결과가 아직 없습니다.")}</p>
      ) : (
        <>
          <div className="sx-ants" role="radiogroup" aria-label={t("항원")}>
            {data.antigens.map((a) => (
              <button key={a.code} type="button" aria-pressed={ag === a.code} disabled={!antN.get(a.code) && ag !== a.code} onClick={() => setAg(a.code)}>
                {antigenName(a.code)}<small>{antN.get(a.code) ?? 0}</small>
              </button>
            ))}
          </div>
          <div className="sx-bar">
            <FarmFilter options={farmOpts} value={farm} name={farmName} onChange={pickFarm} />
            <div className="seg" role="radiogroup" aria-label={t("의뢰처 구분")}>
              {([["", "전체"], ["managed", "관리 농장"], ["test_only", "검사만 농장"], ["client", "기관"]] as const).map(([k, l]) => (
                <button key={k} type="button" aria-pressed={origin === k} onClick={() => { setOrigin(k); if (k && farm && !data.tests.some((x) => x.who === farm && x.origin === k)) setFarm(""); }}>{t(l)}</button>
              ))}
            </div>
            <span className="sx-sum">{farm ? t("검사 {a}건 · 시료 {c}수", { a: tests.length, c: samples.toLocaleString() }) : t("검사 {a}건 · 농장 {b}곳 · 시료 {c}수", { a: tests.length, b: farmsN, c: samples.toLocaleString() })}</span>
            {gradeN.some(Boolean) && (
              <span className="sx-gsum">{GRADES.map((k, i) => <span key={k}><GradePill g={{ grade: k } as SeroTest["grade"]} small /> {gradeN[i]}</span>)}</span>
            )}
          </div>

          <section className="panel sx-main">
            <header className="sx-h">
              <div>
                <h2>{t("일령별 평균 역가군")}<Tip term="mean_titre" /></h2>
                <p>{farm ? t("진한 점이 {f}의 검사이고, 가는 선은 같은 계군을 이은 것입니다. 흐린 점과 띠·중앙값은 모든 농장입니다.", { f: farmName }) : t("점 하나가 검사 하나입니다. 선은 4주 구간의 중앙값, 띠는 가운데 50% (보통 이 범위). 주황 점은 아래 '눈여겨볼 검사'.")}</p>
              </div>
              <ul className="sx-legend" aria-hidden>
                <li><i className="sx-lg-dot" />{farm ? farmName : t("검사")}</li>
                {farm && <li><i className="sx-lg-dot is-other" />{t("다른 농장")}</li>}
                <li><i className="sx-lg-flag" />{t("눈여겨볼 검사")}</li>
                <li><i className="sx-lg-line" />{t("중앙값")}</li>
                <li><i className="sx-lg-band" />{t("가운데 50%")}</li>
              </ul>
            </header>
            {tests.length ? <AgeScatter tests={tests} others={others} bins={bins} flagged={flagged} top={top} /> : <p className="muted-s">{t("맞는 검사가 없습니다.")}</p>}
          </section>

          <section className="panel">
            <header className="sx-h"><div><h2>{t("분포가 어떻게 바뀌나")}<Tip term="titre_group" /></h2><p>{t("4주 구간마다 역가군별 시료 비율. 일령이 늘면서 덩어리가 위로 올라가면 접종·감염으로 항체가 생긴 것입니다.")}</p></div></header>
            <Ridge bins={own} top={top} />
          </section>
          <div className="sx-two">
              <section className="panel">
                <header className="sx-h"><div><h2>{t("분포 등급")}<Tip term="sero_grade" /></h2><p>{t("4주 구간마다 좋음·보통·나쁨 비율. 시료가 얼마나 모여 있는지를 같은 항원의 다른 검사들과 견준 순위입니다.")}</p></div></header>
                <GradeMix bins={own} />
              </section>
              <section className="panel">
                <header className="sx-h"><div><h2>{t("앞·뒤 차이")}<Tip term="front_back" /></h2><p>{t("계사 앞쪽과 뒤쪽 시료의 평균을 나란히.")}</p></div></header>
                <FrontBack tests={tests} top={top} />
              </section>
          </div>

          <section className="panel">
            <header className="sx-h">
              <div>
                <h2>{t("눈여겨볼 검사")} <span className="sx-count">{flags.length}</span></h2>
                <p>{EXPECT_NEG.has(ag) ? t("이 항원은 음성이 정상이라 항체가 나온 검사를 고릅니다.") : t("같은 일령대(4주 구간)의 다른 검사와 비교해 많이 높거나 낮은 것, 두 무리로 갈리거나 넓게 퍼진 것(분포 등급 나쁨), 앞·뒤가 크게 다른 것.")}</p>
              </div>
            </header>
            {flags.length === 0 ? <p className="muted-s">{t("눈에 띄는 검사가 없습니다.")}</p> : (
              <ul className="sx-flags">
                {flags.slice(0, 40).map((f) => (
                  <li key={f.t.sid}>
                    <a href={`/lab/?id=${f.t.sid}`}>
                      <span className="sx-f-who"><b>{f.t.farm}</b>{f.t.house ? <small>{f.t.house}</small> : null}</span>
                      <span className="sx-f-when">{md(f.t.sampled_on)}<small>{f.t.age_days != null ? ageOf(f.t.age_days) : ""}</small></span>
                      <Mini counts={f.t.counts} top={top} />
                      <span className="sx-f-mean">{f1(f.t.mean)}<small>{t("평균")}</small></span>
                      <GradePill g={f.t.grade} small />
                      <span className="sx-f-why">{f.reasons.map((r) => <em key={r.code} className={`is-${r.code}`}>{r.text}</em>)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <header className="sx-h">
              <div>
                <h2>{t("비교 기준")}<Tip term="sero_grade" /></h2>
                <p>{t("등급과 흩어짐 색을 정하는 기준값입니다. 최근 2년 결과(모자라면 전체 기간)로 일령대마다 따로 잡고, 결과가 늘거나 날이 바뀌면 다시 계산합니다. 발행한 성적서는 발행 때 기준으로 고정됩니다.")}</p>
              </div>
            </header>
            <Baselines data={base} />
          </section>

          <details className="panel sx-table" open={showAll} onToggle={(e) => setShowAll((e.target as HTMLDetailsElement).open)}>
            <summary>{t("모든 검사 표로 보기 ({n}건)", { n: tests.length })}</summary>
            {showAll && (
              <table>
                <thead><tr><th>{t("채혈일")}</th><th>{t("농장")}</th><th>{t("계사")}</th><th>{t("일령")}</th><th>{t("시료수")}</th><th>{t("분포")}</th><th>{t("평균")}<Tip term="mean_titre" /></th><th>{t("분포 등급")}<Tip term="sero_grade" /></th><th>{t("앞")}</th><th>{t("뒤")}</th></tr></thead>
                <tbody>
                  {[...tests].reverse().map((x) => (
                    <tr key={x.sid} className={flagged.has(x.sid) ? "is-flag" : ""}>
                      <td><a href={`/lab/?id=${x.sid}`}>{md(x.sampled_on)}</a></td><td>{x.farm}</td><td>{x.house ?? "—"}</td>
                      <td>{x.age_days ?? "—"}</td><td>{x.n}</td><td><Mini counts={x.counts} top={top} /></td><td><b>{f1(x.mean)}</b></td>
                      <td><GradePill g={x.grade} small /></td><td>{f1(x.front?.mean)}</td><td>{f1(x.back?.mean)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        </>
      )}
    </div>
  );
}

/** 작은 분포 막대 (역가군별 시료 수) */
function Mini({ counts, top }: { counts: number[]; top: number }) {
  const max = Math.max(...counts, 1);
  const w = 4, gap = 1.5, H = 22;
  return (
    <svg className="sx-mini" width={(top + 1) * (w + gap)} height={H} aria-hidden>
      {Array.from({ length: top + 1 }, (_, i) => {
        const h = ((counts[i] ?? 0) / max) * (H - 2);
        return <rect key={i} x={i * (w + gap)} y={H - Math.max(h, 1)} width={w} height={Math.max(h, 1)} rx={1} className={counts[i] ? "on" : "off"} />;
      })}
    </svg>
  );
}
