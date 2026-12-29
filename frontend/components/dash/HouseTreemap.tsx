"use client";
import { go } from "@/lib/base";
import { ageShort } from "@/lib/format";

/* 계사 한눈에 (트리맵). 칸 크기 = 사육 수수, 칸 색 = 고른 지표.
   - 범위: 한 농장(동), 그룹(농장 › 동), 반석 전체(그룹 › 농장 › 동, 큰 트리맵)
   - 산란동과 육성사는 따로 본다 (위 '산란동 · 육성' 전환). 산란동 화면에서 아직 산란 전인 계군은 '산란 전 N주'로 무늬를 넣어 구분
   - 색: 산란동 = 상태 · 산란율(7일) · 지난주 대비 · 폐사율(7일) / 육성 = 상태 · 체중 · 수당 사료(7일) · 폐사율(7일)
   - 누르면 그 묶음으로 확대, 맨 아래 경로로 돌아가기. 농장 범위가 아니면 칸을 두 번 누르면 그 농장 화면으로
   - 같은 데이터를 막대(지표 순서)·표로도 본다 */
import { useEffect, useMemo, useState } from "react";
import EChart, { useChartColors, type ChartColors } from "@/components/viz/EChart";
import { vizApi, type VizHouse } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { LEVEL_LABEL } from "@/lib/status";

type ColorBy = "level" | "lay7" | "lay_change" | "mort_rate7" | "bw" | "feed_g7";
type Section = "laying" | "rearing";
const TABS: Record<Section, ColorBy[]> = { laying: ["level", "lay7", "lay_change", "mort_rate7"], rearing: ["level", "bw", "feed_g7", "mort_rate7"] };
const TAB_LABEL: Record<ColorBy, string> = { level: "상태", lay7: "산란율 7일", lay_change: "지난주 대비", mort_rate7: "폐사율 7일", bw: "체중", feed_g7: "수당 사료 7일" };
const stageOf = (h: VizHouse) => h.stage ?? (h.kind === "laying" ? "laying" : "rearing");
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
  if (stageOf(h) === "prelay" && (by === "lay7" || by === "lay_change")) return NEUTRAL;
  const v = h[by];
  if (v == null) return c.missing;
  // 체중: 기준표가 있으면 기준 대비(±10%에서 가장 진함), 없으면 회색 (주령이 달라 동끼리 비교하지 않는다)
  if (by === "bw") return h.bw_vs_std == null ? NEUTRAL : h.bw_vs_std < 0 ? mix(NEUTRAL, c.danger, -h.bw_vs_std / 10) : mix(NEUTRAL, c.ok, h.bw_vs_std / 10);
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
  const [section, setSection] = useState<Section>("laying");
  const [all, setAll] = useState<VizHouse[] | null>(null);
  useEffect(() => {
    setAll(null);
    vizApi.houses(token, scope).then((r) => setAll(r.houses), (e) => setErr((e as Error).message));
  }, [token, scope]);
  const nRear = (all ?? []).filter((h) => stageOf(h) === "rearing").length;
  const nLay = (all ?? []).length - nRear;
  useEffect(() => {
    if (!all) { setRows(null); return; }
    setRows(all.filter((h) => (stageOf(h) === "rearing") === (section === "rearing")));
  }, [all, section]);
  useEffect(() => { if (!TABS[section].includes(by)) setBy("level"); }, [section]); // eslint-disable-line react-hooks/exhaustive-deps
  const farmScope = scope.startsWith("farm:");
  const multiGroup = scope === "all";

  const range = useMemo<[number, number]>(() => {
    const vs = (rows ?? []).filter((h) => !(stageOf(h) === "prelay" && (by === "lay7" || by === "lay_change")) && by !== "bw")
      .map((h) => (by === "level" ? null : h[by])).filter((v): v is number => v != null);
    return vs.length ? [Math.min(...vs), Math.max(...vs)] : [0, 1];
  }, [rows, by]);

  const fmtV = (h: VizHouse) => {
    if (by === "level") return t(h.level === "missing" ? "미입력" : LEVEL_LABEL[h.level]);
    if (stageOf(h) === "prelay" && (by === "lay7" || by === "lay_change")) return t("산란 전 {n}주", { n: h.age_weeks ?? "–" });
    const v = h[by];
    if (v == null) return "–";
    if (by === "bw") return `${Math.round(v).toLocaleString()}g${h.bw_vs_std != null ? ` (${h.bw_vs_std > 0 ? "+" : ""}${h.bw_vs_std.toFixed(1)}%)` : ""}`;
    if (by === "feed_g7") return `${v.toFixed(0)}g`;
    return by === "lay_change" ? `${v > 0 ? "+" : ""}${v.toFixed(1)}%p` : by === "mort_rate7" ? `${v.toFixed(2)}%` : `${v.toFixed(1)}%`;
  };

  const option = useMemo(() => {
    if (!rows) return null;
    const leaf = (h: VizHouse) => ({
      name: farmScope ? h.house : `${h.house}`, value: Math.max(1, h.birds ?? 1), id: `h${h.house_id}`, farm_id: h.farm_id, row: h,
      itemStyle: { color: colorOf(h, by, c, range),
        ...(stageOf(h) === "prelay" && (by === "lay7" || by === "lay_change")
          ? { decal: { symbol: "rect", dashArrayX: [1, 0], dashArrayY: [3, 5], rotation: -Math.PI / 4, color: "rgba(255,255,255,.18)" } } : {}) },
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
      return `<b>${path}</b> <span style="color:${c.ink3}">${ageShort(h.age_weeks, h.age_days)}${h.flock_code ? ` · ${h.flock_code}` : ""}</span><table style="margin-top:4px">`
        + L("상태", t(h.level === "missing" ? "미입력" : LEVEL_LABEL[h.level]) + (h.stale && h.level !== "missing" && h.as_of ? ` <span style="color:${c.ink3}">(${t("마지막 기록 {d} 기준", { d: h.as_of.slice(5).replace("-", "/") })})</span>` : ""))
        + L("사육 수수", (h.birds ?? 0).toLocaleString())
        + (stageOf(h) === "laying" ? L("산란율 7일", h.lay7 != null ? `${h.lay7.toFixed(1)}%` : "–") + L("지난주 대비", h.lay_change != null ? `${h.lay_change > 0 ? "+" : ""}${h.lay_change.toFixed(1)}%p` : "–")
          : L("구분", t(stageOf(h) === "prelay" ? "산란 전" : "육성"))
            + L("체중", h.bw != null ? `${Math.round(h.bw).toLocaleString()}g${h.uniformity != null ? ` · ${t("균일도")} ${Math.round(h.uniformity)}%` : ""}${h.bw_date ? ` <span style="color:${c.ink3}">(${h.bw_date.slice(5).replace("-", "/")})</span>` : ""}` : "–")
            + (h.bw_std != null ? L("기준 체중", `${Math.round(h.bw_std).toLocaleString()}g (${(h.bw_vs_std ?? 0) > 0 ? "+" : ""}${(h.bw_vs_std ?? 0).toFixed(1)}%) <span style="color:${c.ink3}">${h.bw_std_name ?? ""}</span>`) : "")
            + L("수당 사료 7일", h.feed_g7 != null ? `${h.feed_g7.toFixed(0)}g` : "–"))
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
    const metric: Exclude<ColorBy, "level"> = by === "level" ? (section === "rearing" ? "bw" : "lay7") : by;
    const xs = rows.filter((h) => h[metric] != null && !(stageOf(h) === "prelay" && (metric === "lay7" || metric === "lay_change"))).sort((a, b) => (b[metric] as number) - (a[metric] as number));
    return {
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12.5 } },
      grid: { left: farmScope ? 48 : 120, right: 16, top: 8, bottom: 24 },
      xAxis: { type: "value", axisLabel: { color: c.ink3 }, splitLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "category", inverse: true, data: xs.map((h) => (farmScope ? h.house : `${h.farm} ${h.house}`)), axisLabel: { color: c.ink2, fontSize: 11 } },
      series: [{ type: "bar", data: xs.map((h) => ({ value: h[metric], itemStyle: { color: colorOf(h, metric, c, range) } })), barMaxWidth: 18 }],
    };
  }, [rows, by, c, range, farmScope, section]);

  const h = Math.max(220, height - 140);
  const go = (p: unknown) => {
    const d = (p as { data?: { farm_id?: number } }).data;
    if (!farmScope && d?.farm_id) go(`/?farm=${d.farm_id}`);
  };
  const legend = by === "level" ? t("색: 정상 · 관찰 · 주의 · 긴급 · 미입력")
    : by === "lay_change" ? t("색: 빨강일수록 지난주보다 낮고, 초록일수록 높음 (±3%p에서 가장 진함)")
    : by === "mort_rate7" ? t("색: 빨강일수록 7일 폐사율이 높음")
    : by === "bw" ? (rows?.some((h) => h.bw_vs_std != null)
      ? t("색: 계군 기준표의 그 주령 체중과 비교 (빨강 = 가벼움, 초록 = 무거움, ±10%에서 가장 진함 · 기준이 없으면 회색)")
      : t("색: 체중 기준표가 등록되어 있지 않아 비교하지 않습니다 (회색). 비교 기준 관리에서 체중 기준을 넣으면 색이 들어갑니다"))
    : by === "feed_g7" ? t("색: 빨강일수록 7일 수당 사료가 적음 (보이는 동끼리 비교)")
    : t("색: 빨강일수록 7일 산란율이 낮음 (보이는 동끼리 비교)") + (rows?.some((h) => stageOf(h) === "prelay") ? ` · ${t("빗금 = 아직 산란 전")}` : "");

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
      <div className="tabs-line" role="group" aria-label={t("계사 구분")}>
        {(["laying", "rearing"] as Section[]).map((k) => (
          <button key={k} type="button" aria-pressed={section === k} onClick={() => setSection(k)}>
            {t(k === "laying" ? "산란동" : "육성사")} <small className="muted-c">{all ? (k === "laying" ? nLay : nRear) : ""}</small>
          </button>
        ))}
      </div>
      <div className="seg" role="group" aria-label={t("색 기준")} style={{ margin: "8px 0 4px" }}>
        {TABS[section].map((k) => (
          <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k)}>{t(TAB_LABEL[k])}</button>
        ))}
      </div>
      {err ? <div className="dw-empty">{err}</div> : !rows ? <div className="bh-skeleton" style={{ height: h }} />
        : !rows.length ? <div className="dw-empty" style={{ height: h }}>{t(section === "rearing" ? "지금 육성 중인 계사가 없습니다" : "계사 기록이 없습니다")}</div>
        : view === "treemap" && option ? <EChart height={h} label={t("계사 트리맵")} option={option} onEvents={{ dblclick: go }} />
        : view === "bar" && barOption ? <EChart height={h} label={t("계사 막대")} option={barOption} onEvents={{ dblclick: go }} />
        : (
          <div className="dw-scroll" style={{ maxHeight: h }}>
            <table className="dt">
              <thead><tr>{!farmScope && <th>{t("농장")}</th>}<th>{t("동")}</th><th>{t("상태")}</th><th className="num">{t("사육 수수")}</th><th className="num">{t("주령")}</th>{section === "laying"
                ? <><th className="num">{t("산란율 7일")}</th><th className="num">{t("지난주 대비")}</th></>
                : <><th className="num">{t("체중")}</th><th className="num">{t("균일도")}</th><th className="num">{t("기준 체중")}</th><th className="num">{t("수당 사료 7일")}</th></>}<th className="num">{t("폐사 7일")}</th></tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.house_id}>
                    {!farmScope && <td>{x.farm}</td>}
                    <td className="strong">{x.house}</td>
                    <td><span className={`st-pill is-${x.level}`}>{t(x.level === "missing" ? "미입력" : LEVEL_LABEL[x.level])}</span></td>
                    <td className="num">{(x.birds ?? 0).toLocaleString()}</td>
                    <td className="num">{ageShort(x.age_weeks, x.age_days)}</td>
                    {section === "laying" ? (stageOf(x) === "prelay"
                      ? <td className="num muted-c" colSpan={2}>{t("산란 전")}</td>
                      : <>
                        <td className="num">{x.lay7 != null ? `${x.lay7.toFixed(1)}%` : "–"}</td>
                        <td className={`num dw-delta ${x.lay_change == null ? "" : x.lay_change < 0 ? "bad" : "good"}`}>{x.lay_change != null ? `${x.lay_change > 0 ? "▲" : x.lay_change < 0 ? "▼" : ""} ${Math.abs(x.lay_change).toFixed(1)}%p` : "–"}</td>
                      </>) : <>
                      <td className="num">{x.bw != null ? `${Math.round(x.bw).toLocaleString()}g` : "–"}{x.bw_date && <small className="muted-c"> {x.bw_date.slice(5).replace("-", "/")}</small>}</td>
                      <td className="num">{x.uniformity != null ? `${Math.round(x.uniformity)}%` : "–"}</td>
                      <td className={`num dw-delta ${x.bw_vs_std == null ? "" : x.bw_vs_std < 0 ? "bad" : "good"}`}>{x.bw_std != null ? `${Math.round(x.bw_std).toLocaleString()}g (${(x.bw_vs_std ?? 0) > 0 ? "+" : ""}${(x.bw_vs_std ?? 0).toFixed(1)}%)` : "–"}</td>
                      <td className="num">{x.feed_g7 != null ? `${x.feed_g7.toFixed(0)}g` : "–"}</td>
                    </>}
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
