"use client";

/* 흐름 보기: 원인과 결과를 연결로 본다 (생키). 같은 데이터를 트리맵·막대·표로도 바꿔 볼 수 있다.
   - 계란 흐름: 동 → 규격 (마지막 기록일까지 7일)
   - 수수 흐름: 이 동에 들어올 때 수수 → 현재 · 폐사 · 도태 · 출하·전출
   - 이상 원인: 동 → 원인 지표 → 판정 → 확인할 것 (최근 30일, 동·일 수)
   생키에서 칸이나 선에 마우스를 올리면 그 흐름 전체(앞뒤로 이어진 길)가 강조된다. */
import { useEffect, useMemo, useState } from "react";
import EChart, { useChartColors, type ChartColors } from "@/components/viz/EChart";
import { vizApi, type BirdFlow, type FlowLink, type Flows } from "@/lib/api";
import { useT } from "@/lib/i18n";

type Mode = "eggs" | "birds" | "causes";
type View = "sankey" | "treemap" | "bar" | "table";
const VIEWS: Record<Mode, View[]> = { eggs: ["sankey", "treemap", "bar", "table"], birds: ["sankey", "bar", "table"], causes: ["sankey", "treemap", "table"] };
const fmt = (n: number) => Math.round(n).toLocaleString();
const BIRD_KEYS = [["alive", "현재"], ["died", "폐사"], ["culled", "도태"], ["shipped", "출하·전출"], ["gap", "기록 차이"]] as const;

function outcomeColor(name: string, c: ChartColors) {
  return ({ 현재: c.ok, 폐사: c.danger, 도태: c.warn, "출하·전출": c.series[2], "기록 차이": c.missing } as Record<string, string>)[name];
}
function levelColor(name: string, c: ChartColors) {
  return ({ 긴급: c.danger, 주의: c.warn, 관찰: c.observe } as Record<string, string>)[name];
}

export default function FlowWidget({ token, farmId, height }: { token: string; farmId: number; height: number }) {
  const t = useT();
  const c = useChartColors();
  const [data, setData] = useState<Flows | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("eggs");
  const [view, setView] = useState<View>("sankey");
  useEffect(() => {
    setData(null);
    vizApi.flows(token, farmId, 30).then(setData, (e) => setErr((e as Error).message));
  }, [token, farmId]);
  useEffect(() => { if (!VIEWS[mode].includes(view)) setView("sankey"); }, [mode, view]);

  const chartH = Math.max(200, height - 116);
  const body = useMemo(() => {
    if (!data) return null;
    if (mode === "eggs") return eggs(data, view, c, t, chartH);
    if (mode === "birds") return birds(data.birds, view, c, t, chartH);
    return causes(data, view, c, t, chartH);
  }, [data, mode, view, c, t, chartH]);

  const sub = !data?.as_of ? "" : mode === "eggs" && data.eggs ? t("{a} ~ {b} 합계", { a: data.eggs.since.slice(5).replace("-", "/"), b: data.as_of.slice(5).replace("-", "/") })
    : mode === "birds" ? t("지금 계군이 이 동에 들어온 뒤부터") : data.causes ? t("최근 {n}일, 이상이 있던 동·일 {k}개", { n: data.causes.days, k: data.causes.house_days }) : "";

  return (
    <div className="dw-table dw-flow">
      <div className="dw-head">
        <h3>{t("흐름 보기")} <small className="muted-c">{sub}</small></h3>
        <div className="seg" role="group" aria-label={t("보기 방식")}>
          {VIEWS[mode].map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
              {t({ sankey: "생키", treemap: "트리맵", bar: "막대", table: "표" }[v])}
            </button>
          ))}
        </div>
      </div>
      <div className="tabs-line" role="group" aria-label={t("흐름")}>
        {(["eggs", "birds", "causes"] as Mode[]).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
            {t({ eggs: "계란: 동 → 규격", birds: "수수: 생존·폐사·도태·출하", causes: "이상 원인 → 판정 → 확인할 것" }[m])}
          </button>
        ))}
      </div>
      {err ? <div className="dw-empty">{err}</div> : !data ? <div className="bh-skeleton" style={{ height: chartH }} /> : body}
    </div>
  );
}

type T = ReturnType<typeof useT>;

function empty(t: T, msg: string, h: number) {
  return <div className="dw-empty" style={{ height: h }}>{t(msg)}</div>;
}

function sankeyOption(links: FlowLink[], color: (n: string, i: number) => string | undefined, c: ChartColors, t: T, unit: string, totals?: Record<string, number>, rightPad = 120) {
  const names: string[] = [];
  for (const l of links) for (const n of [l.source, l.target]) if (!names.includes(n)) names.push(n);
  const out: Record<string, number> = {};
  const inn: Record<string, number> = {};
  for (const l of links) { out[l.source] = (out[l.source] ?? 0) + l.value; inn[l.target] = (inn[l.target] ?? 0) + l.value; }
  return {
    tooltip: {
      trigger: "item", backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 },
      formatter: (p: { dataType: string; data: { source?: string; target?: string; value?: number }; name: string; value: number }) => {
        if (p.dataType === "edge") {
          const { source = "", target = "", value = 0 } = p.data;
          const share = out[source] ? (value / out[source]) * 100 : 0;
          const share2 = inn[target] ? (value / inn[target]) * 100 : 0;
          return `<b>${t(source)} → ${t(target)}</b><br/>${fmt(value)}${unit}<br/><span style="color:${c.ink3}">${t("{a}의 {p}%", { a: t(source), p: share.toFixed(1) })} · ${t("{a}의 {p}%", { a: t(target), p: share2.toFixed(1) })}</span>`;
        }
        const v = Math.max(out[p.name] ?? 0, inn[p.name] ?? 0);
        const tot = totals?.[p.name];
        return `<b>${t(p.name)}</b><br/>${fmt(tot ?? v)}${unit}`;
      },
    },
    series: [{
      type: "sankey", left: 8, right: rightPad, top: 8, bottom: 8, nodeGap: 10, nodeWidth: 14, draggable: true, layoutIterations: 48,
      emphasis: { focus: "trajectory" },
      lineStyle: { color: "gradient", opacity: c.dark ? 0.32 : 0.28, curveness: 0.5 },
      label: { color: c.ink, fontSize: 12, width: rightPad - 12, overflow: "truncate", formatter: (p: { name: string }) => t(p.name) },
      itemStyle: { borderWidth: 0 },
      data: names.map((n, i) => ({ name: n, itemStyle: { color: color(n, i) ?? c.series[i % 8] } })),
      links: links.map((l) => ({ source: l.source, target: l.target, value: l.value })),
    }],
  };
}

function treemapOption(tree: { name: string; children: { name: string; value: number }[] }[], c: ChartColors, t: T, unit: string, color: (n: string, i: number) => string) {
  return {
    tooltip: {
      backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 },
      formatter: (p: { treePathInfo: { name: string }[]; value: number }) => {
        const path = p.treePathInfo.slice(1).map((x) => t(x.name)).join(" › ");
        return `<b>${path}</b><br/>${fmt(p.value)}${unit}`;
      },
    },
    series: [{
      type: "treemap", roam: false, nodeClick: "zoomToNode", top: 4, left: 4, right: 4, bottom: 28,
      breadcrumb: { show: true, bottom: 2, height: 20, itemStyle: { color: c.surface, borderColor: c.line, textStyle: { color: c.ink2 } } },
      label: { show: true, color: "#fff", fontSize: 12, formatter: (p: { name: string; value: number }) => `${t(p.name)}\n${fmt(p.value)}` },
      upperLabel: { show: true, height: 22, color: "#fff", fontWeight: "bold", formatter: (p: { name: string }) => t(p.name) },
      itemStyle: { borderColor: c.surface, borderWidth: 2, gapWidth: 2 },
      levels: [{ itemStyle: { borderWidth: 0, gapWidth: 4 } }, { itemStyle: { gapWidth: 1, borderColorSaturation: 0.6 }, colorSaturation: [0.35, 0.6] }],
      data: tree.map((g, i) => ({ name: g.name, itemStyle: { color: color(g.name, i) }, children: g.children })),
    }],
  };
}

function eggs(d: Flows, view: View, c: ChartColors, t: T, h: number) {
  const links = d.eggs?.links ?? [];
  if (!links.length) return empty(t, "최근 7일 계란 기록이 없습니다", h);
  const houses = [...new Set(links.map((l) => l.source))];
  const grades = [...new Set(links.map((l) => l.target))];
  const gradeColor = (g: string) => {
    const i = grades.indexOf(g);
    const pal = ["#17614a", "#2f8f6d", "#5fb38f", "#9ccfb7", "#d8b04a", "#c98a06", "#9a6b2f", "#b91c1c", "#64748b", "#94a3b8", "#475569", "#7c3aed"];
    return /파란|크랙|혈란|오란/.test(g) ? c.danger : pal[i % pal.length];
  };
  const houseColor = (n: string) => c.series[houses.indexOf(n) % 8];
  if (view === "sankey") {
    return <EChart height={h} label={t("계란 흐름: 동 → 규격")} option={sankeyOption(links, (n) => (houses.includes(n) ? houseColor(n) : gradeColor(n)), c, t, t("개"), d.eggs?.totals)} />;
  }
  if (view === "treemap") {
    const tree = houses.map((hn) => ({ name: hn, children: links.filter((l) => l.source === hn).map((l) => ({ name: l.target, value: l.value })) }));
    return <EChart height={h} label={t("계란 트리맵")} option={treemapOption(tree, c, t, t("개"), (n) => houseColor(n))} />;
  }
  if (view === "bar") {
    const opt = {
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 },
        valueFormatter: (v: number) => `${v.toFixed(1)}%` },
      legend: { bottom: 0, textStyle: { color: c.ink2, fontSize: 11.5 }, formatter: (n: string) => t(n), itemWidth: 10, itemHeight: 10 },
      grid: { left: 52, right: 12, top: 8, bottom: 52 },
      xAxis: { type: "value", max: 100, axisLabel: { color: c.ink3, formatter: "{value}%" }, splitLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "category", data: houses.map((x) => t(x)), axisLabel: { color: c.ink2 }, axisLine: { lineStyle: { color: c.line } } },
      series: grades.map((g) => ({
        name: g, type: "bar", stack: "s", itemStyle: { color: gradeColor(g) }, emphasis: { focus: "series" },
        data: houses.map((hn) => {
          const tot = links.filter((l) => l.source === hn).reduce((a, l) => a + l.value, 0);
          const v = links.find((l) => l.source === hn && l.target === g)?.value ?? 0;
          return tot ? +(v / tot * 100).toFixed(2) : 0;
        }),
      })),
    };
    return <EChart height={h} label={t("규격 비율 막대")} option={opt} />;
  }
  return (
    <div className="dw-scroll" style={{ maxHeight: h }}>
      <table className="dt">
        <thead><tr><th>{t("동")}</th>{grades.map((g) => <th key={g} className="num">{t(g)}</th>)}<th className="num">{t("합계")}</th></tr></thead>
        <tbody>
          {houses.map((hn) => {
            const row = links.filter((l) => l.source === hn);
            const tot = row.reduce((a, l) => a + l.value, 0);
            return (
              <tr key={hn}>
                <td className="strong">{hn}</td>
                {grades.map((g) => {
                  const v = row.find((l) => l.target === g)?.value ?? 0;
                  return <td key={g} className="num">{v ? <>{fmt(v)}<small className="muted-c"> {(v / tot * 100).toFixed(1)}%</small></> : "–"}</td>;
                })}
                <td className="num strong">{fmt(tot)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function birds(rows: BirdFlow[], view: View, c: ChartColors, t: T, h: number) {
  if (!rows.length) return empty(t, "계군 수수 기록이 없습니다", h);
  if (view === "sankey") {
    const links: FlowLink[] = [];
    for (const r of rows) for (const [k, name] of BIRD_KEYS) { const v = r[k]; if (v > 0) links.push({ source: r.house, target: name, value: v }); }
    const houses = rows.map((r) => r.house);
    return <EChart height={h} label={t("수수 흐름")} option={sankeyOption(links, (n) => (houses.includes(n) ? c.series[houses.indexOf(n) % 8] : outcomeColor(n, c)), c, t, t("수"),
      Object.fromEntries(rows.map((r) => [r.house, r.start])))} />;
  }
  if (view === "bar") {
    const opt = {
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 },
        valueFormatter: (v: number) => `${v.toFixed(2)}%` },
      legend: { bottom: 0, textStyle: { color: c.ink2, fontSize: 11.5 }, formatter: (n: string) => t(n), itemWidth: 10, itemHeight: 10 },
      grid: { left: 52, right: 12, top: 8, bottom: 40 },
      xAxis: { type: "value", max: 100, axisLabel: { color: c.ink3, formatter: "{value}%" }, splitLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "category", data: rows.map((r) => t(r.house)), axisLabel: { color: c.ink2 }, axisLine: { lineStyle: { color: c.line } } },
      series: BIRD_KEYS.filter(([k]) => rows.some((r) => r[k] > 0)).map(([k, name]) => ({
        name, type: "bar", stack: "s", itemStyle: { color: outcomeColor(name, c) }, emphasis: { focus: "series" },
        data: rows.map((r) => +(Math.max(0, r[k]) / r.start * 100).toFixed(3)),
      })),
    };
    return <EChart height={h} label={t("수수 흐름 막대")} option={opt} />;
  }
  return (
    <div className="dw-scroll" style={{ maxHeight: h }}>
      <table className="dt">
        <thead><tr><th>{t("동")}</th><th>{t("기준")}</th><th className="num">{t("시작")}</th>{BIRD_KEYS.map(([, n]) => <th key={n} className="num">{t(n)}</th>)}<th className="num">{t("생존율")}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.house_id}>
              <td className="strong">{r.house}</td>
              <td><small className="muted-c">{t(r.basis)} {r.since.slice(2).replace(/-/g, ".")}</small></td>
              <td className="num">{fmt(r.start)}</td>
              {BIRD_KEYS.map(([k]) => <td key={k} className="num">{r[k] ? fmt(r[k]) : "–"}</td>)}
              <td className="num strong">{(r.alive / r.start * 100).toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function causes(d: Flows, view: View, c: ChartColors, t: T, h: number) {
  const links = d.causes?.links ?? [];
  if (!links.length) return empty(t, "최근 기간에 이상 판정이 없습니다", h);
  const houses = [...new Set(links.filter((l) => l.layer === 0).map((l) => l.source))];
  const metrics = [...new Set(links.filter((l) => l.layer === 0).map((l) => l.target))];
  const mColor = (n: string) => c.series[(metrics.indexOf(n) + 2) % 8];
  if (view === "sankey") {
    return <EChart height={h} label={t("이상 원인 흐름")} option={sankeyOption(links, (n, i) => (houses.includes(n) ? c.series[houses.indexOf(n) % 8] : metrics.includes(n) ? mColor(n) : levelColor(n, c) ?? (i % 2 ? c.ink3 : c.ink2)), c, t, ` ${t("동·일")}`, undefined, 190)} />;
  }
  if (view === "treemap") {
    const tree = metrics.map((m) => ({ name: m, children: links.filter((l) => l.layer === 0 && l.target === m).map((l) => ({ name: l.source, value: l.value })) }));
    return <EChart height={h} label={t("이상 원인 트리맵")} option={treemapOption(tree, c, t, ` ${t("동·일")}`, (n) => mColor(n))} />;
  }
  return (
    <div className="dw-scroll" style={{ maxHeight: h }}>
      <table className="dt">
        <thead><tr><th>{t("동")}</th>{metrics.map((m) => <th key={m} className="num">{t(m)}</th>)}<th className="num">{t("합계")}</th></tr></thead>
        <tbody>
          {houses.map((hn) => {
            const row = links.filter((l) => l.layer === 0 && l.source === hn);
            return (
              <tr key={hn}>
                <td className="strong">{hn}</td>
                {metrics.map((m) => <td key={m} className="num">{row.find((l) => l.target === m)?.value ?? "–"}</td>)}
                <td className="num strong">{row.reduce((a, l) => a + l.value, 0)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="dw-foot muted-c">{t("숫자는 이상 판정이 나온 날 수입니다 (한 동이 하루에 여러 지표로 걸리면 지표마다 셉니다).")}</p>
    </div>
  );
}
