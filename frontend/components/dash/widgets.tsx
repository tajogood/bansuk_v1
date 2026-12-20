"use client";

/* 대시보드 항목 위젯: 생산일보 항목 하나(또는 묶음)를 그리는 카드들.
   값은 Board 가 한 번에 받아 온 SeriesData(날짜별 농장 합계·동별 값)에서 꺼낸다. */
import { useState } from "react";
import LineChart, { Sparkline } from "@/components/viz/LineChart";
import type { CatalogMetric, SeriesData } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { rolling7 } from "@/lib/rolling";
import { shiftISO as shiftDays, spanLabel } from "@/lib/format";
import SmoothToggle, { useSmooth } from "@/components/viz/SmoothToggle";

type Vals = (number | string | null)[];
const nums = (v: Vals) => v.map((x) => (typeof x === "number" ? x : null));

export function fmtNum(v: number | null | undefined, digits: number) {
  if (v == null || !Number.isFinite(v)) return "–";
  return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 마지막 기록일 기준 최근 7일과 그 전 7일 (항목의 숫자 카드 방식대로) */
export function window7(values: Vals, mode: CatalogMetric["kpi"]) {
  const v = nums(values);
  let end = v.length - 1;
  while (end >= 0 && v[end] == null) end--;
  if (end < 0) return { cur: null, prev: null, last: -1 };
  const take = (a: number, b: number) => v.slice(Math.max(0, a), b + 1).filter((x): x is number => x != null);
  if (mode === "last") return { cur: v[end], prev: v[end - 7] ?? null, last: end };
  const c = take(end - 6, end);
  const p = take(end - 13, end - 7);
  const agg = (xs: number[]) => (xs.length ? (mode === "sum7" ? xs.reduce((a, b) => a + b, 0) : xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return { cur: agg(c), prev: agg(p), last: end };
}

export function KpiWidget({ m, data }: { m: CatalogMetric; data: SeriesData }) {
  const t = useT();
  const s = data.data[m.key];
  if (!s) return <div className="dw-empty">{t("값이 없습니다")}</div>;
  const { cur, prev, last } = window7(s.farm, m.kpi);
  const d = cur != null && prev != null ? cur - prev : null;
  const good = d == null || m.better == null || d === 0 ? "" : (d > 0) === (m.better === "up") ? "good" : "bad";
  // 숫자가 어느 날짜들의 값인지: 7일 평균·합계는 구간, 마지막 기록은 그날
  const endD = last >= 0 ? data.dates[last] : null;
  const span = endD ? spanLabel(endD, m.kpi === "last" ? 1 : 7) : null;
  const prevSpan = endD ? spanLabel(shiftDays(endD, -7), m.kpi === "last" ? 1 : 7) : null;
  const sub = m.kpi === "sum7" ? t("7일 합계") : m.kpi === "last" ? t("마지막 기록") : t("7일 평균");
  return (
    <div className="dw-kpi">
      <span className="kpi-label">{t(m.label)}{span && <small className="dw-span" title={t("{a} 값", { a: span })}>{span}</small>}</span>
      <span className="kpi-row">
        <strong>{fmtNum(cur, m.digits)}{m.unit && <small>{t(m.unit)}</small>}</strong>
        <Sparkline values={nums(s.farm).slice(-30)} w={88} h={30} color="var(--bs-spark)" />
      </span>
      <em className={`dw-delta ${good}`} title={prevSpan ? t("비교: {a}", { a: prevSpan }) : undefined}>
        {d == null ? sub : `${d > 0 ? "▲" : d < 0 ? "▼" : ""} ${fmtNum(Math.abs(d), m.digits)}${m.unit === "%" ? "%p" : m.unit ? t(m.unit) : ""} ${t("지난주 대비")}`}
      </em>
      {d != null && <small className="dw-sub">{sub}</small>}
    </div>
  );
}

export function TrendWidget({ m, data, height }: { m: CatalogMetric; data: SeriesData; height: number }) {
  const t = useT();
  const [hi, setHi] = useState<string | number | null>(null);
  const [mode, setMode] = useState<"houses" | "farm">("houses");
  const [smooth, setSmooth] = useSmooth();
  const s = data.data[m.key];
  const sm = (v: (number | null)[]) => (smooth ? rolling7(v) : v);
  if (!s) return <div className="dw-empty">{t("값이 없습니다")}</div>;
  const series = mode === "farm" || !Object.keys(s.houses).length
    ? [{ id: 0, name: t("농장 전체"), values: sm(nums(s.farm)), color: "var(--bs-barn)" }]
    : data.houses.filter((h) => s.houses[String(h.id)]).map((h) => {
      const ci = Math.max(0, data.houses.findIndex((x) => x.id === h.id));
      return { id: h.id, name: h.name, values: sm(nums(s.houses[String(h.id)])), color: `var(--bs-c${ci % 8})` };
    });
  return (
    <div className="dw-trend">
      <div className="dw-head">
        <h3>{t("{m} 추이", { m: t(m.label) })} <small className="muted-c">{t("{n}일", { n: data.dates.length })}{smooth ? ` · ${t("7일 이동평균 (점마다 그날까지 7일)")}` : ""}</small></h3>
        <SmoothToggle on={smooth} set={setSmooth} />
        {Object.keys(s.houses).length > 0 && m.agg !== "text" && (
          <div className="seg" role="group" aria-label={t("보기")}>
            <button type="button" aria-pressed={mode === "houses"} onClick={() => setMode("houses")}>{t("동별")}</button>
            <button type="button" aria-pressed={mode === "farm"} onClick={() => setMode("farm")}>{t("농장 전체")}</button>
          </div>
        )}
      </div>
      <LineChart dates={data.dates} series={series} highlight={hi} onHighlight={setHi} height={Math.max(140, height - 84)}
        tipDate={smooth ? (d) => t("{a} 평균", { a: spanLabel(d) }) : undefined}
        unit={m.unit === "%" ? "%" : ""} label={t("{m} 추이", { m: t(m.label) })} />
      {series.length > 1 && (
        <div className="legend dw-legend">
          {series.map((x) => (
            <span key={x.id} className={`legend-item${hi === x.id ? " is-on" : ""}`} onMouseEnter={() => setHi(x.id)} onMouseLeave={() => setHi(null)}>
              <i style={{ background: x.color }} />{x.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 동별 표: 고른 항목들의 최근 7일 값(항목 방식대로) */
export function HousesWidget({ metrics, data }: { metrics: CatalogMetric[]; data: SeriesData }) {
  const t = useT();
  const cols = metrics.filter((m) => data.data[m.key] && m.kind === "num");
  if (!cols.length) return <div className="dw-empty">{t("보여 줄 항목이 없습니다")}</div>;
  return (
    <div className="dw-table">
      <div className="dw-head"><h3>{t("동별 현황")} <small className="muted-c">{t("최근 7일")}</small></h3></div>
      <div className="dw-scroll">
        <table className="dt">
          <thead>
            <tr><th>{t("동")}</th>{cols.map((m) => <th key={m.key} className="num">{t(m.label)}{m.unit && <small> {t(m.unit)}</small>}</th>)}</tr>
          </thead>
          <tbody>
            {data.houses.map((h) => {
              const any = cols.some((m) => data.data[m.key].houses[String(h.id)]);
              if (!any) return null;
              return (
                <tr key={h.id}>
                  <td className="strong">{h.name}</td>
                  {cols.map((m) => {
                    const hv = data.data[m.key].houses[String(h.id)];
                    return <td key={m.key} className="num">{hv ? fmtNum(window7(hv, m.kpi).cur, m.digits) : "–"}</td>;
                  })}
                </tr>
              );
            })}
            <tr className="bf-total">
              <td className="strong">{t("농장 전체")}</td>
              {cols.map((m) => <td key={m.key} className="num strong">{fmtNum(window7(data.data[m.key].farm, m.kpi).cur, m.digits)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

const GRADE_COLORS = ["#17614a", "#2f8f6d", "#5fb38f", "#9ccfb7", "#d8b04a", "#c98a06", "#9a6b2f", "#b91c1c", "#64748b", "#94a3b8", "#475569", "#7c3aed"];

/** 계란 규격·등급 분포: 이 농장 일보에 있는 등급만 (최근 7일 합계) */
export function GradesWidget({ grades, data }: { grades: CatalogMetric[]; data: SeriesData }) {
  const t = useT();
  const rows = grades
    .map((m) => ({ m, sum: window7(data.data[m.key]?.farm ?? [], "sum7").cur ?? 0 }))
    .filter((r) => r.sum > 0);
  const total = rows.reduce((a, r) => a + r.sum, 0);
  if (!total) return <div className="dw-empty">{t("등급 기록이 없습니다")}</div>;
  return (
    <div className="dw-grades">
      <div className="dw-head"><h3>{t("계란 규격·등급")} <small className="muted-c">{t("최근 7일 합계")}</small></h3></div>
      <div className="dw-gbar" role="img" aria-label={t("계란 규격·등급")}>
        {rows.map((r, i) => <i key={r.m.key} style={{ flex: r.sum, background: GRADE_COLORS[i % GRADE_COLORS.length] }} title={`${t(r.m.label)} ${((r.sum / total) * 100).toFixed(1)}%`} />)}
      </div>
      <table className="dt dw-gtable">
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.m.key}>
              <td><i className="dw-sw" style={{ background: GRADE_COLORS[i % GRADE_COLORS.length] }} />{t(r.m.label)}</td>
              <td className="num">{fmtNum(r.sum / 7, 0)}<small className="muted-c"> {t("개/일")}</small></td>
              <td className="num strong">{((r.sum / total) * 100).toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 글자 항목(사료 회사·종류): 동별 지금 값과 언제부터인지 */
export function TextsWidget({ metrics, data }: { metrics: CatalogMetric[]; data: SeriesData }) {
  const t = useT();
  const cols = metrics.filter((m) => data.data[m.key]);
  if (!cols.length) return <div className="dw-empty">{t("값이 없습니다")}</div>;
  const cur = (v: Vals) => {
    let i = v.length - 1;
    while (i >= 0 && (v[i] == null || v[i] === "")) i--;
    if (i < 0) return null;
    const val = v[i];
    let j = i;
    while (j > 0 && (v[j - 1] === val || v[j - 1] == null)) j--;
    return { val: String(val), since: data.dates[j] };
  };
  return (
    <div className="dw-table">
      <div className="dw-head"><h3>{cols.map((m) => t(m.label)).join(" · ")}</h3></div>
      <div className="dw-scroll">
        <table className="dt">
          <thead><tr><th>{t("동")}</th>{cols.map((m) => <th key={m.key}>{t(m.label)}</th>)}</tr></thead>
          <tbody>
            {data.houses.map((h) => {
              const cells = cols.map((m) => cur(data.data[m.key].houses[String(h.id)] ?? []));
              if (cells.every((c) => !c)) return null;
              return (
                <tr key={h.id}>
                  <td className="strong">{h.name}</td>
                  {cells.map((c, k) => (
                    <td key={k}>{c ? <>{c.val}<small className="muted-c"> {t("{d}부터", { d: c.since.slice(5).replace("-", "/") })}</small></> : "–"}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}


/* 7일 평균 비교: 동마다 이번 7일·지난 7일·4주 전 7일 평균과 최근 8주 흐름.
   기준일은 이 농장 마지막 기록일. 폐사처럼 세는 항목은 7일 합계로 비교한다. */
export function WeeklyWidget({ metrics, data }: { metrics: CatalogMetric[]; data: SeriesData }) {
  const t = useT();
  const ORDER = ["lay_rate", "total_eggs", "egg_weight", "mortality", "feed_per_bird_g", "fcr", "water_feed_ratio"];
  const rank = (k: string) => (ORDER.indexOf(k) < 0 ? 99 : ORDER.indexOf(k));
  const opts = metrics.filter((m) => data.data[m.key] && m.kind === "num" && m.kpi !== "none" && m.kpi !== "last")
    .sort((a, b) => rank(a.key) - rank(b.key));
  const [key, setKey] = useState<string | null>(null);
  const m = opts.find((x) => x.key === key) ?? opts[0];
  if (!m) return <div className="dw-empty">{t("비교할 항목이 없습니다")}</div>;
  const s = data.data[m.key];
  const sum = m.kpi === "sum7";
  const farm = nums(s.farm);
  let end = farm.length - 1;
  while (end >= 0 && farm[end] == null) end--;
  const week = (v: Vals, k: number) => {
    const xs = nums(v).slice(Math.max(0, end - 7 * k - 6), end - 7 * k + 1).filter((x): x is number => x != null);
    if (xs.length < 4) return null;
    const tot = xs.reduce((a, b) => a + b, 0);
    return sum ? tot : tot / xs.length;
  };
  const rows = [
    ...data.houses.filter((h) => s.houses[String(h.id)]).map((h) => ({ id: String(h.id), name: h.name, v: s.houses[String(h.id)], total: false })),
    { id: "farm", name: t("농장 전체"), v: s.farm, total: true },
  ].map((r) => ({ ...r, w: Array.from({ length: 8 }, (_, k) => week(r.v, k)) }))
    .filter((r) => r.w[0] != null || r.w[1] != null);
  const tone = (d: number | null) => (d == null || !m.better || d === 0 ? "" : (d > 0) === (m.better === "up") ? "good" : "bad");
  const unit = m.unit === "%" ? "%p" : m.unit ? t(m.unit) : "";
  const fmtD = (d: number | null) => (d == null ? "–" : `${d > 0 ? "▲" : d < 0 ? "▼" : ""} ${fmtNum(Math.abs(d), m.digits)}${unit}`);
  const endDate = end >= 0 ? data.dates[end] : null;
  const wk = (k: number) => (endDate ? <small className="dw-span">{spanLabel(shiftDays(endDate, -7 * k))}</small> : null);
  return (
    <div className="dw-table dw-weekly">
      <div className="dw-head">
        <h3>{t("7일 평균 비교")} <small className="muted-c">{sum ? t("7일 합계") : t("7일 평균")}{endDate ? ` · ${t("{d}까지", { d: endDate.slice(5).replace("-", "/") })}` : ""}</small></h3>
      </div>
      <div className="tabs-line" role="group" aria-label={t("항목")}>
        {opts.map((x) => (
          <button key={x.key} type="button" aria-pressed={x.key === m.key} onClick={() => setKey(x.key)}>{t(x.label)}</button>
        ))}
      </div>
      <div className="dw-scroll">
        <table className="dt">
          <thead>
            <tr>
              <th>{t("동")}</th>
              <th className="num">{t("이번 7일")}{wk(0)}</th>
              <th className="num">{t("지난 7일")}{wk(1)}</th>
              <th className="num">{t("변화")}</th>
              <th className="num">{t("4주 전 7일")}{wk(4)}</th>
              <th className="num">{t("4주 사이 변화")}</th>
              <th>{t("최근 8주")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const d1 = r.w[0] != null && r.w[1] != null ? r.w[0] - r.w[1] : null;
              const d4 = r.w[0] != null && r.w[4] != null ? r.w[0] - r.w[4] : null;
              return (
                <tr key={r.id} className={r.total ? "bf-total" : undefined}>
                  <td className="strong">{r.name}</td>
                  <td className="num strong">{fmtNum(r.w[0], m.digits)}{m.unit && <small className="muted-c"> {t(m.unit)}</small>}</td>
                  <td className="num">{fmtNum(r.w[1], m.digits)}</td>
                  <td className={`num dw-delta ${tone(d1)}`}>{fmtD(d1)}</td>
                  <td className="num">{fmtNum(r.w[4], m.digits)}</td>
                  <td className={`num dw-delta ${tone(d4)}`}>{fmtD(d4)}</td>
                  <td><Sparkline values={[...r.w].reverse()} w={96} h={24} color="var(--bs-spark)" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="dw-foot muted-c">{t("주마다 7일씩 끊어 평균을 냅니다. 기록이 4일 미만인 주는 비웁니다.")}</p>
    </div>
  );
}
