"use client";
import { go } from "@/lib/base";

/* 계사 한눈에 (트리맵). 칸 크기 = 사육 수수, 칸 색 = 고른 지표.
   - 범위: 한 농장(동), 그룹(농장 › 동), 반석 전체(그룹 › 농장 › 동, 큰 트리맵)
   - 색: 상태 · 산란율(7일) · 지난주 대비 · 폐사율(7일)
   - 누르면 그 묶음으로 확대, 맨 아래 경로로 돌아가기. 농장 범위가 아니면 칸을 두 번 누르면 그 농장 화면으로
   - 같은 데이터를 막대(지표 순서)·표로도 본다 */
import { useEffect, useMemo, useState } from "react";
import EChart, { useChartColors, type ChartColors } from "@/components/viz/EChart";
import { vizApi, type VizHouse } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { LEVEL_LABEL } from "@/lib/status";

type ColorBy = "level" | "lay7" | "lay_change" | "mort_rate7";
type View = "treemap" | "bar" | "table";

function hex(c: string): [number, number, number] | null {
  const m = c.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a: string, b: string, t: number) {
  const x = hex(a), y = hex(b);
  if (!x || !y) return t < 0.5 ? a : b;
  const k = Math.max(0, Math.min(1, t));
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(",")})`;
}
const NEUTRAL = "#8a97a0";

function colorOf(h: VizHouse, by: ColorBy, c: ChartColors, range: [number, number]): string {
  if (by === "level") return ({ ok: c.ok, observe: c.observe, warn: c.warn, danger: c.danger, missing: c.missing } as Record<string, string>)[h.level] ?? c.missing;
  const v = h[by];
  if (v == null) return c.missing;
  if (by === "lay_change") return v < 0 ? mix(NEUTRAL, c.danger, -v / 3) : mix(NEUTRAL, c.ok, v / 3);
  if (by === "mort_rate7") return mix(c.ok, c.danger, v / Math.max(0.3, range[1]));
  const [lo, hi] = range;
  return mix(c.danger, c.ok, hi > lo ? (v - lo) / (hi - lo) : 1);
}

export default function HouseTreemap({ token, scope, height, title }: { token: string; scope: string; height: number; title?: string }) {
  const t = useT();
  const c = useChartColors();
  const [rows, setRows] = useState<VizHouse[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [by, setBy] = useState<ColorBy>("level");
  const [view, setView] = useState<View>("treemap");
  useEffect(() => {
    setRows(null);
    vizApi.houses(token, scope).then((r) => setRows(r.houses), (e) => setErr((e as Error).message));
  }, [token, scope]);
  const farmScope = scope.startsWith("farm:");
  const multiGroup = scope === "all";

  const range = useMemo<[number, number]>(() => {
    const vs = (rows ?? []).map((h) => (by === "level" ? null : h[by])).filter((v): v is number => v != null);
    return vs.length ? [Math.min(...vs), Math.max(...vs)] : [0, 1];
  }, [rows, by]);

  const fmtV = (h: VizHouse) => {
    if (by === "level") return t(h.level === "missing" ? "미입력" : LEVEL_LABEL[h.level]);
    const v = h[by];
    if (v == null) return "–";
    return by === "lay_change" ? `${v > 0 ? "+" : ""}${v.toFixed(1)}%p` : by === "mort_rate7" ? `${v.toFixed(2)}%` : `${v.toFixed(1)}%`;
  };

  const option = useMemo(() => {
    if (!rows) return null;
    const leaf = (h: VizHouse) => ({
      name: farmScope ? h.house : `${h.house}`, value: Math.max(1, h.birds ?? 1), id: `h${h.house_id}`, farm_id: h.farm_id, row: h,
      itemStyle: { color: colorOf(h, by, c, range) },
    });
    const byFarm = (hs: VizHouse[]) => {
      const fs = new Map<number, VizHouse[]>();
      hs.forEach((h) => fs.set(h.farm_id, [...(fs.get(h.farm_id) ?? []), h]));
      return [...fs.values()].map((xs) => ({ name: xs[0].farm, id: `f${xs[0].farm_id}`, farm_id: xs[0].farm_id, itemStyle: { color: "#56656f" }, children: xs.map(leaf) }));
    };
    let data: unknown[];
    if (farmScope) data = rows.map(leaf);
    else if (!multiGroup) data = byFarm(rows);
    else {
      const gs = new Map<string, VizHouse[]>();
      rows.forEach((h) => gs.set(h.group, [...(gs.get(h.group) ?? []), h]));
      data = [...gs.entries()].map(([g, hs]) => ({ name: g, id: `g${g}`, itemStyle: { color: "#34424c" }, children: byFarm(hs) }));
    }
    const tip = (p: { data: { row?: VizHouse }; treePathInfo: { name: string }[]; value: number }) => {
      const h = p.data.row;
      const path = p.treePathInfo.slice(1).map((x) => x.name).join(" › ");
      if (!h) return `<b>${path}</b><br/>${t("사육 {n}수", { n: Math.round(p.value).toLocaleString() })}`;
      const L = (k: string, v: string) => `<tr><td style="color:${c.ink3};padding-right:10px">${t(k)}</td><td style="text-align:right">${v}</td></tr>`;
      return `<b>${path}</b> <span style="color:${c.ink3}">${h.age_weeks ?? "–"}${t("주")}</span><table style="margin-top:4px">`
        + L("상태", t(h.level === "missing" ? "미입력" : LEVEL_LABEL[h.level]) + (h.stale && h.level !== "missing" && h.as_of ? ` <span style="color:${c.ink3}">(${t("마지막 기록 {d} 기준", { d: h.as_of.slice(5).replace("-", "/") })})</span>` : ""))
        + L("사육 수수", (h.birds ?? 0).toLocaleString())
        + (h.kind === "laying" ? L("산란율 7일", h.lay7 != null ? `${h.lay7.toFixed(1)}%` : "–") + L("지난주 대비", h.lay_change != null ? `${h.lay_change > 0 ? "+" : ""}${h.lay_change.toFixed(1)}%p` : "–") : L("구분", t("육성")))
        + L("폐사 7일", `${h.mort7}${t("수")}${h.mort_rate7 != null ? ` (${h.mort_rate7.toFixed(2)}%)` : ""}`)
        + `</table>${farmScope ? "" : `<div style="color:${c.ink3};margin-top:4px">${t("두 번 누르면 농장 화면")}</div>`}`;
    };
    return {
      tooltip: { backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 }, formatter: tip },
      series: [{
        type: "treemap", roam: false, nodeClick: farmScope ? false : "zoomToNode", top: 4, left: 4, right: 4, bottom: farmScope ? 4 : 28,
        breadcrumb: { show: !farmScope, bottom: 2, height: 20, itemStyle: { color: c.surface, borderColor: c.line, textStyle: { color: c.ink2 } } },
        label: {
          show: true, fontSize: 12, color: "#fff", overflow: "truncate",
          formatter: (p: { name: string; data: { row?: VizHouse } }) => (p.data.row ? `${p.name}\n${fmtV(p.data.row)}` : p.name),
        },
        upperLabel: { show: !farmScope, height: 22, color: "#fff", fontWeight: "bold" },
        itemStyle: { borderColor: c.surface, borderWidth: 1, gapWidth: 1 },
        // 묶음 이름 띠는 테두리 색으로 칠해진다: 그룹은 짙은 회청, 농장은 그보다 밝게
        levels: farmScope ? [{ itemStyle: { gapWidth: 3, borderWidth: 0 } }]
          : multiGroup
            ? [{ itemStyle: { borderWidth: 0, gapWidth: 6 } },
              { itemStyle: { borderColor: "#34424c", borderWidth: 3, gapWidth: 3 }, upperLabel: { show: true } },
              { itemStyle: { borderColor: "#5b6b76", borderWidth: 2, gapWidth: 1 }, upperLabel: { show: true } },
              { itemStyle: { borderColor: c.surface, borderWidth: 1, gapWidth: 1 } }]
            : [{ itemStyle: { borderWidth: 0, gapWidth: 6 } },
              { itemStyle: { borderColor: "#5b6b76", borderWidth: 2, gapWidth: 1 }, upperLabel: { show: true } },
              { itemStyle: { borderColor: c.surface, borderWidth: 1, gapWidth: 1 } }],
        data,
      }],
    };
  }, [rows, by, c, range, farmScope, multiGroup, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const barOption = useMemo(() => {
    if (!rows) return null;
    const metric: Exclude<ColorBy, "level"> = by === "level" ? "lay7" : by;
    const xs = rows.filter((h) => h[metric] != null).sort((a, b) => (b[metric] as number) - (a[metric] as number));
    return {
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 } },
      grid: { left: farmScope ? 48 : 120, right: 16, top: 8, bottom: 24 },
      xAxis: { type: "value", axisLabel: { color: c.ink3 }, splitLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "category", inverse: true, data: xs.map((h) => (farmScope ? h.house : `${h.farm} ${h.house}`)), axisLabel: { color: c.ink2, fontSize: 11 } },
      series: [{ type: "bar", data: xs.map((h) => ({ value: h[metric], itemStyle: { color: colorOf(h, metric, c, range) } })), barMaxWidth: 18 }],
    };
  }, [rows, by, c, range, farmScope]);

  const h = Math.max(220, height - 140);
  const go = (p: unknown) => {
    const d = (p as { data?: { farm_id?: number } }).data;
    if (!farmScope && d?.farm_id) go(`/?farm=${d.farm_id}`);
  };
  const legend = by === "level" ? t("색: 정상 · 관찰 · 주의 · 긴급 · 미입력")
    : by === "lay_change" ? t("색: 빨강일수록 지난주보다 낮고, 초록일수록 높음 (±3%p에서 가장 진함)")
    : by === "mort_rate7" ? t("색: 빨강일수록 7일 폐사율이 높음") : t("색: 빨강일수록 7일 산란율이 낮음 (보이는 동끼리 비교)");

  return (
    <div className="dw-table dw-tree">
      <div className="dw-head">
        <h3>{title ?? t("계사 한눈에")} <small className="muted-c">{t("칸 크기 = 사육 수수")}</small></h3>
        <div className="seg" role="group" aria-label={t("보기 방식")}>
          {(["treemap", "bar", "table"] as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{t({ treemap: "트리맵", bar: "막대", table: "표" }[v])}</button>
          ))}
        </div>
      </div>
      <div className="tabs-line" role="group" aria-label={t("색 기준")}>
        {(["level", "lay7", "lay_change", "mort_rate7"] as ColorBy[]).map((k) => (
          <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k)}>
            {t({ level: "상태", lay7: "산란율 7일", lay_change: "지난주 대비", mort_rate7: "폐사율 7일" }[k])}
          </button>
        ))}
      </div>
      {err ? <div className="dw-empty">{err}</div> : !rows ? <div className="bh-skeleton" style={{ height: h }} />
        : !rows.length ? <div className="dw-empty" style={{ height: h }}>{t("계사 기록이 없습니다")}</div>
        : view === "treemap" && option ? <EChart height={h} label={t("계사 트리맵")} option={option} onEvents={{ dblclick: go }} />
        : view === "bar" && barOption ? <EChart height={h} label={t("계사 막대")} option={barOption} onEvents={{ dblclick: go }} />
        : (
          <div className="dw-scroll" style={{ maxHeight: h }}>
            <table className="dt">
              <thead><tr>{!farmScope && <th>{t("농장")}</th>}<th>{t("동")}</th><th>{t("상태")}</th><th className="num">{t("사육 수수")}</th><th className="num">{t("산란율 7일")}</th><th className="num">{t("지난주 대비")}</th><th className="num">{t("폐사 7일")}</th></tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.house_id}>
                    {!farmScope && <td>{x.farm}</td>}
                    <td className="strong">{x.house}</td>
                    <td><span className={`st-pill is-${x.level}`}>{t(x.level === "missing" ? "미입력" : LEVEL_LABEL[x.level])}</span></td>
                    <td className="num">{(x.birds ?? 0).toLocaleString()}</td>
                    <td className="num">{x.lay7 != null ? `${x.lay7.toFixed(1)}%` : "–"}</td>
                    <td className={`num dw-delta ${x.lay_change == null ? "" : x.lay_change < 0 ? "bad" : "good"}`}>{x.lay_change != null ? `${x.lay_change > 0 ? "▲" : x.lay_change < 0 ? "▼" : ""} ${Math.abs(x.lay_change).toFixed(1)}%p` : "–"}</td>
                    <td className="num">{x.mort7}{x.mort_rate7 != null && <small className="muted-c"> {x.mort_rate7.toFixed(2)}%</small>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {view !== "table" && rows && rows.length > 0 && <p className="dw-foot muted-c">{legend}{!farmScope && view === "treemap" ? ` · ${t("누르면 확대, 아래 경로로 돌아가기")}` : ""}</p>}
    </div>
  );
}
