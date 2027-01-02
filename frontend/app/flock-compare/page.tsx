"use client";

/* 계군 비교: 고른 계군들을 주령에 맞춰 겹쳐 본다. x축은 늘 주령, y축은 고른 지표.
   비교 기준은 출처 있는 DB 기준만 쓰고, 단가·수익은 다루지 않는다. 계산은 backend services/flockcompare.py */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import NeedLogin from "@/components/NeedLogin";
import RefSource from "@/components/RefSource";
import LineChart, { type Series } from "@/components/viz/LineChart";
import { flockCompareApi, loadSession, type CompareEvent, type CompareFlock, type CompareOption, type FlockCompare } from "@/lib/api";
import { saveCsv } from "@/lib/csv";
import { isBansukRole, pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "../shipping.css";
import "./compare.css";

type Pick = { key: string; slot: number }; // slot = 색 번호. 다른 계군을 빼도 색이 바뀌지 않는다
type Span = "all" | "rearing" | "laying";
const LAY_FROM = 18; // 산란기 보기: 누적을 시작하는 주령과 같다
const EMPTY: FlockCompare = { metrics: [], flocks: [], references: [] };
const ymd = (s: string) => s.slice(2).replaceAll("-", ".");
const color = (slot: number) => `var(--bs-c${slot})`;
const free = (ps: Pick[]) => [0, 1, 2, 3, 4, 5, 6, 7].find((i) => !ps.some((p) => p.slot === i)) ?? 0;
const toPicks = (keys: string[]) => keys.map((key, slot) => ({ key, slot }));

export default function FlockComparePage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [opts, setOpts] = useState<{ max: number; flocks: CompareOption[] } | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [d, setD] = useState<FlockCompare | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [metric, setMetric] = useState("lay");
  const [diff, setDiff] = useState(false);
  const [span, setSpan] = useState<Span>("all");
  const [at, setAt] = useState<number | null>(null);
  const [hi, setHi] = useState<string | number | null>(null);
  const [q, setQ] = useState("");
  const [farm, setFarm] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [ev, setEv] = useState<{ flock: string; e: CompareEvent } | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setReady(true);
    if (!s) return;
    const u = new URLSearchParams(window.location.search);
    if (u.get("m")) setMetric(u.get("m")!);
    flockCompareApi.options(s.token).then((o) => {
      setOpts(o);
      const have = new Set(o.flocks.map((f) => f.key));
      const keys = (u.get("keys") ?? "").split(",").filter((x) => have.has(x)).slice(0, o.max);
      // 처음 열면 이 농장에서 지금 알을 낳는 계군부터 보여 준다. 컨설팅사는 농장이 많아 직접 고른다
      const fid = isBansukRole(s.user.role) ? Number(u.get("farm")) : pickFarm(s, Number(u.get("farm")));
      if (fid) setFarm(fid);
      const first = keys.length ? keys : o.flocks.filter((f) => f.farm_id === fid && !f.rearing).slice(0, 4).map((f) => f.key);
      setPicks(toPicks(first));
      setChoosing(first.length < 2);
    }, (e) => setErr((e as Error).message));
  }, []);

  const keyText = picks.map((p) => p.key).join(",");
  useEffect(() => {
    if (!session || !opts) return;
    const u = new URL(window.location.href);
    if (keyText) u.searchParams.set("keys", keyText);
    else u.searchParams.delete("keys");
    u.searchParams.set("m", metric);
    window.history.replaceState(window.history.state, "", u);
  }, [session, opts, keyText, metric]);
  useEffect(() => {
    if (!session || !opts) return;
    if (!keyText) return setD(EMPTY);
    let live = true;
    flockCompareApi.get(session.token, keyText.split(",")).then((x) => { if (live) { setD(x); setErr(null); } }, (e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [session, opts, keyText]);

  const farms = useMemo(() => [...new Map((opts?.flocks ?? []).map((f) => [f.farm_id, f.farm])).entries()].sort((a, b) => a[1].localeCompare(b[1], "ko")), [opts]);
  const list = useMemo(() => {
    const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (opts?.flocks ?? []).filter((f) => (!farm || f.farm_id === farm)
      && w.every((x) => [f.farm, f.house, f.code, f.breed, f.program, f.placed_on].join(" ").toLowerCase().includes(x)));
  }, [opts, q, farm]);

  // 고른 것 가운데 아직 받지 못했거나 이미 뺀 계군은 그리지 않는다
  const flocks = useMemo(() => picks.map((p) => ({ p, f: d?.flocks.find((x) => x.key === p.key) })).filter((x): x is { p: Pick; f: CompareFlock } => !!x.f), [picks, d]);
  const many = new Set(flocks.map((x) => x.f.farm)).size > 1;
  const name = (f: { farm: string; house: string | null; placed_on: string }, withFarm = many) => `${withFarm ? `${f.farm} ` : ""}${f.house ?? ""} ${t("{d} 입추", { d: ymd(f.placed_on) })}`.trim();
  const m = d?.metrics.find((x) => x.key === metric) ?? d?.metrics[0];
  const canDiff = !!m?.ref && flocks.some((x) => Object.values(x.f.std).some((s) => s[m.key] != null));
  const asDiff = diff && canDiff;
  const val = (f: CompareFlock, w: number, k: string) => f.weeks[w]?.[k] ?? null;
  const gap = (f: CompareFlock, w: number, k: string) => { const a = val(f, w, k), b = f.std[w]?.[k]; return a == null || b == null ? null : a - b; };

  const weeks = useMemo(() => {
    if (!m) return [];
    const ws = flocks.flatMap((x) => Object.entries(x.f.weeks).filter(([, v]) => v[m.key] != null).map(([w]) => Number(w)))
      .filter((w) => span === "all" || (span === "laying" ? w >= LAY_FROM : w < LAY_FROM));
    if (!ws.length) return [];
    const a = Math.min(...ws);
    return Array.from({ length: Math.max(...ws) - a + 1 }, (_, i) => a + i);
  }, [flocks, m, span]);

  const series = useMemo<Series[]>(() => {
    if (!m) return [];
    const out: Series[] = flocks.map(({ p, f }) => ({ id: f.key, name: name(f), color: color(p.slot), values: weeks.map((w) => (asDiff ? gap(f, w, m.key) : val(f, w, m.key))) }));
    if (!asDiff && m.ref) {
      for (const r of d?.references ?? []) {
        const own = flocks.filter((x) => x.f.reference_id === r.id);
        const values = weeks.map((w) => own.map((x) => x.f.std[w]?.[m.key]).find((v) => v != null) ?? null);
        if (values.some((v) => v != null)) out.push({ id: `ref${r.id}`, name: t("기준 · {b}", { b: r.name }), color: "var(--bs-ink-3, #7b8780)", dashed: true, values });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flocks, m, weeks, asDiff, d, many, t]);
  const [yMin, yMax] = useMemo(() => {
    const v = series.flatMap((s) => s.values).filter((x): x is number => x != null);
    if (!v.length) return [0, 1];
    const a = Math.min(...v, ...(asDiff ? [0] : [])), b = Math.max(...v, ...(asDiff ? [0] : []));
    const pad = (b - a || Math.abs(b) || 1) * 0.06;
    return [asDiff ? a - pad : Math.max(0, a - pad), b + pad];
  }, [series, asDiff]);

  // 표의 주령: 직접 고르지 않으면 꽉 찬 한 주를 가진 계군이 가장 많은 주령, 같으면 늦은 쪽
  const full7 = (w: number) => flocks.filter((x) => x.f.weeks[w]?.days === 7 && val(x.f, w, m?.key ?? "") != null).length;
  const common = useMemo(() => weeks.filter((w) => full7(w) === flocks.length),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [weeks, flocks, m]);
  const week = at != null && weeks.includes(at) ? at : weeks.length ? weeks.reduce((a, w) => (full7(w) >= full7(a) ? w : a)) : null;

  if (!ready) return null;
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  const staff = isBansukRole(session.user.role);
  const full = picks.length >= (opts?.max ?? 8);
  const toggle = (key: string) => setPicks((ps) => (ps.some((p) => p.key === key) ? ps.filter((p) => p.key !== key) : full ? ps : [...ps, { key, slot: free(ps) }]));
  const fmt = (v: number | null, dg: number, sign = false) => {
    if (v == null) return "–";
    const r = Number(v.toFixed(dg)) || 0; // -0.0 으로 보이지 않게
    return `${sign && r > 0 ? "+" : ""}${r.toLocaleString(undefined, { minimumFractionDigits: dg, maximumFractionDigits: dg })}`;
  };
  const noCum = flocks.filter((x) => x.f.cum_from == null && Object.keys(x.f.weeks).some((w) => Number(w) > LAY_FROM));
  const holes = flocks.filter((x) => x.f.missing > 0);
  const KIND: Record<CompareEvent["kind"], string> = { vacc: t("접종"), case: t("부검"), med: t("투약") };
  const x0 = weeks[0] ?? 0, x1 = weeks.at(-1) ?? 0;
  const left = (age: number) => (x1 > x0 ? Math.min(100, Math.max(0, ((age / 7 - x0 - 0.5) / (x1 - x0)) * 100)) : 50); // 그래프의 점은 그 주의 가운데
  const inView = (e: CompareEvent) => Math.floor(e.age_days / 7) >= x0 && Math.floor(e.age_days / 7) <= x1;
  const csv = () => saveCsv(`${t("계군 비교")}.csv`, [
    [t("농장"), t("계사"), t("계군번호"), t("입추일"), t("프로그램"), t("주령"), t("기록 일수"), ...(d?.metrics ?? []).map((x) => `${t(x.label)}${x.unit ? ` (${t(x.unit)})` : ""}`)],
    ...flocks.flatMap(({ f }) => Object.keys(f.weeks).map(Number).sort((a, b) => a - b).map((w) => [f.farm, f.house, f.code, f.placed_on, f.program, w, f.weeks[w].days, ...(d?.metrics ?? []).map((x) => val(f, w, x.key))])),
  ]);

  return (
    <div className="bh dx fcmp">
      <header className="bh-head">
        <div>
          <h1>{t("계군 비교")}</h1>
          <div className="ph-meta"><span>{t("입추한 때가 달라도 같은 주령끼리 겹쳐 봅니다")}</span></div>
        </div>
      </header>
      {err && <p className="bh-err">{err}</p>}

      <section className="panel fcmp-pick">
        <div className="fcmp-chips">
          {picks.map((p) => {
            const o = opts?.flocks.find((x) => x.key === p.key);
            return o && (
              <span key={p.key} className="fcmp-chip" onMouseEnter={() => setHi(p.key)} onMouseLeave={() => setHi(null)}>
                <i style={{ background: color(p.slot) }} />{name(o, farms.length > 1)}
                <button type="button" onClick={() => toggle(p.key)} aria-label={t("{n} 빼기", { n: name(o) })}>×</button>
              </span>
            );
          })}
          {!picks.length && opts && <span className="fcmp-hint">{t("아래에서 비교할 계군을 고르세요")}</span>}
        </div>
        <details open={choosing} onToggle={(e) => setChoosing(e.currentTarget.open)}>
          <summary>{t("계군 고르기 ({n}/{m})", { n: picks.length, m: opts?.max ?? 8 })}</summary>
          <div className="fcmp-find">
            {farms.length > 1 && (
              <select value={farm} onChange={(e) => setFarm(Number(e.target.value))} aria-label={t("농장")}>
                <option value={0}>{t("모든 농장")}</option>
                {farms.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
              </select>
            )}
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={staff ? t("농장·계사·품종·프로그램으로 찾기") : t("계사·품종·입추일로 찾기")} aria-label={t("계군 찾기")} />
          </div>
          {opts && !list.length ? <p className="sh-empty">{opts.flocks.length ? t("찾는 계군이 없습니다.") : t("일일 기록이 한 주 넘게 쌓인 계군이 아직 없습니다.")}</p> : (
            <ul className="fcmp-list">
              {list.map((f) => {
                const on = picks.some((p) => p.key === f.key);
                return (
                  <li key={f.key}>
                    <label className={on ? "is-on" : full ? "is-off" : ""}>
                      <input type="checkbox" checked={on} disabled={!on && full} onChange={() => toggle(f.key)} />
                      <b>{farms.length > 1 && !farm ? `${f.farm} ` : ""}{f.house ?? "–"}</b>
                      <span>{t("{d} 입추", { d: ymd(f.placed_on) })}</span>
                      <span>{t("{a}~{b}주령 기록", { a: f.from_week, b: f.to_week })}</span>
                      <small>{[f.rearing ? t("육성") : null, f.breed, f.program, f.left_on ? t("컨설팅 끝, 보관 기록") : f.closed ? t("종료") : t("사육 중")].filter(Boolean).join(" · ")}</small>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      </section>

      {!d ? <div className="bh-skeleton" style={{ height: 380 }} /> : flocks.length > 0 && m && (
        <>
          <section className="panel">
            <div className="fcmp-metrics" role="group" aria-label={t("지표")}>
              {d.metrics.map((x) => <button key={x.key} type="button" aria-pressed={x.key === m.key} onClick={() => setMetric(x.key)}>{t(x.label)}</button>)}
            </div>
            <div className="fcmp-tools">
              <div className="seg" role="group" aria-label={t("주령 범위")}>
                {(["all", "rearing", "laying"] as Span[]).map((s) => <button key={s} type="button" aria-pressed={span === s} onClick={() => setSpan(s)}>{{ all: t("전체"), rearing: t("육성기"), laying: t("산란기") }[s]}</button>)}
              </div>
              {canDiff && (
                <div className="seg" role="group" aria-label={t("보는 값")}>
                  <button type="button" aria-pressed={!asDiff} onClick={() => setDiff(false)}>{t("값")}</button>
                  <button type="button" aria-pressed={asDiff} onClick={() => setDiff(true)}>{t("기준과의 차이")}</button>
                </div>
              )}
              {m.ref && <RefSource refs={d.references.filter((r) => flocks.some((x) => x.f.reference_id === r.id && Object.values(x.f.std).some((s) => s[m.key] != null)))} manageLink={staff} />}
            </div>
            {!weeks.length ? <p className="sh-empty">{t("이 범위에는 {m} 기록이 없습니다.", { m: t(m.label) })}</p> : (
              <>
                <LineChart dates={weeks.map(String)} series={series} highlight={hi} onHighlight={setHi} height={340} yMin={yMin} yMax={yMax} digits={m.digits}
                  unit={asDiff && m.unit === "%" ? "%p" : t(m.unit)} fmtDate={(w) => t("{n}주", { n: w })} tipDate={(w) => t("{n}주령", { n: w })}
                  label={t("주령별 {m}", { m: t(m.label) })} />
                <ul className="fcmp-legend">
                  {series.map((s) => <li key={s.id} onMouseEnter={() => setHi(s.id)} onMouseLeave={() => setHi(null)}><i className={s.dashed ? "is-dash" : ""} style={{ "--c": s.color } as CSSProperties} />{s.name}</li>)}
                </ul>
                {flocks.some((x) => x.f.events.some(inView)) && (
                  <div className="fcmp-ev">
                    <div className="fcmp-evkey">{(["vacc", "case", "med"] as const).map((k) => <span key={k}><i className={`k-${k}`} />{KIND[k]}</span>)}</div>
                    {flocks.map(({ p, f }) => (
                      <div key={f.key} className="fcmp-evrow">
                        <b style={{ background: color(p.slot) }} title={name(f)} />
                        <div>
                          {f.events.filter(inView).map((e, i) => (
                            <button key={i} type="button" className={`k-${e.kind}`} style={{ left: `${left(e.age_days)}%` }} title={`${KIND[e.kind]} ${e.text}`}
                              aria-label={`${name(f)} ${e.date} ${KIND[e.kind]} ${e.text}`} aria-pressed={ev?.e === e} onClick={() => setEv(ev?.e === e ? null : { flock: name(f), e })} />
                          ))}
                        </div>
                      </div>
                    ))}
                    {ev && <p className="fcmp-evtext">{ev.flock}: {ymd(ev.e.date)} ({t("{d}일령", { d: ev.e.age_days })}) {KIND[ev.e.kind]}{ev.e.text && `, ${ev.e.text}`}</p>}
                  </div>
                )}
              </>
            )}
            {(noCum.length > 0 || holes.length > 0) && ["hh_eggs", "mort_cum"].includes(m.key) && (
              <p className="fcmp-note">
                {noCum.length > 0 && t("{n}은 산란 초기 기록이 없어 누적을 내지 않습니다.", { n: noCum.map((x) => name(x.f)).join(", ") })}{" "}
                {holes.length > 0 && t("일보가 빠진 날이 있는 계군은 누적이 실제보다 적게 나옵니다: {n}", { n: holes.map((x) => `${name(x.f)} ${t("{n}일", { n: x.f.missing })}`).join(", ") })}
              </p>
            )}
          </section>

          {week != null && (
            <section className="panel">
              <div className="panel-head">
                <h2>{t("{n}주령일 때 성적", { n: week })}</h2>
                <button type="button" className="btn-ghost" onClick={csv}>{t("표 내려받기")}</button>
              </div>
              <label className="fcmp-week">
                <span>{t("주령")}</span>
                <input type="range" min={x0} max={x1} value={week} onChange={(e) => setAt(Number(e.target.value))} aria-valuetext={t("{n}주령", { n: week })} />
                <b>{t("{n}주", { n: week })}</b>
                {common.length > 0 && <small>{t("모두 기록이 있는 구간 {a}~{b}주령", { a: common[0], b: common.at(-1)! })}</small>}
              </label>
              <div className="sh-scroll">
                <table className="sh-table fcmp-table">
                  <thead><tr><th>{t("계군")}</th><th className="num">{t("수수")}</th>{d.metrics.map((x) => <th key={x.key} className={`num${x.key === m.key ? " is-cur" : ""}`}>{t(x.label)}</th>)}</tr></thead>
                  <tbody>
                    {flocks.map(({ p, f }) => (
                      <tr key={f.key} onMouseEnter={() => setHi(f.key)} onMouseLeave={() => setHi(null)}>
                        <td><i className="fcmp-dot" style={{ background: color(p.slot) }} />{name(f)}{f.weeks[week] && f.weeks[week].days !== 7 && <small> {t("{n}일 기록", { n: f.weeks[week].days ?? 0 })}</small>}{f.program && <em>{f.program}</em>}</td>
                        <td className="num">{fmt(val(f, week, "birds"), 0)}</td>
                        {d.metrics.map((x) => {
                          const g = gap(f, week, x.key), v = val(f, week, x.key);
                          return <td key={x.key} className={`num${x.key === m.key ? " is-cur" : ""}`}>{fmt(v, x.digits)}{v != null && x.unit && <small>{t(x.unit)}</small>}{g != null && <em>{fmt(g, x.digits, true)}</em>}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="fcmp-note">{t("작은 숫자는 같은 주령 기준과의 차이입니다. 주간 값은 그 주 합계끼리 나눈 값이고, 누적은 {n}주령 수수로 나눈 값입니다. 사료요구율은 산란율 50%가 넘은 주부터 냅니다.", { n: LAY_FROM })}</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
