"use client";

/* ECharts 감싸개: 생키·트리맵·막대처럼 상호작용이 많은 그림에 쓴다.
   - 필요한 차트만 불러온다 (용량 절약)
   - 테마(밝기·색 테마)가 바뀌면 CSS 변수에서 색을 다시 읽어 다시 그린다
   - 칸 크기가 바뀌면 따라 맞춘다 */
import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { BarChart, SankeyChart, TreemapChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption, ECharts } from "echarts/core";

echarts.use([SankeyChart, TreemapChart, BarChart, GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, SVGRenderer]);

export type ChartColors = {
  ink: string; ink2: string; ink3: string; line: string; surface: string; barn: string; canvas: string;
  series: string[]; ok: string; observe: string; warn: string; danger: string; missing: string; dark: boolean;
};

export function readColors(): ChartColors {
  const body = typeof document !== "undefined" ? getComputedStyle(document.body) : null;
  const v = (n: string, f: string) => (body?.getPropertyValue(n).trim() || f);
  return {
    ink: v("--bs-ink", "#17241d"), ink2: v("--bs-ink-2", "#4a5b51"), ink3: v("--bs-ink-3", "#7d8c83"),
    line: v("--bs-line", "#dfe5eb"), surface: v("--bs-surface-solid", "#ffffff"), barn: v("--bs-barn", "#17614a"),
    canvas: v("--bs-canvas", "#f4f6f8"),
    series: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => v(`--bs-c${i}`, ["#1f6b4f", "#d99a00", "#3a7ca5", "#b5523b", "#6d5ba8", "#4f8f3a", "#8a6d3b", "#2a9d8f"][i])),
    ok: v("--st-ok", "#15803d"), observe: v("--st-observe", "#a16207"), warn: v("--st-warn", "#c2410c"),
    danger: v("--st-danger", "#b91c1c"), missing: v("--st-missing", "#64748b"),
    dark: typeof document !== "undefined" && document.documentElement.dataset.theme === "dark",
  };
}

/** 테마가 바뀔 때마다 새 색을 돌려준다 */
export function useChartColors(): ChartColors {
  const [c, setC] = useState<ChartColors>(() => readColors());
  useEffect(() => {
    const sync = () => window.setTimeout(() => setC(readColors()), 30);
    sync();
    window.addEventListener("bansuk-theme", sync);
    return () => window.removeEventListener("bansuk-theme", sync);
  }, []);
  return c;
}

export default function EChart({ option, height, onEvents, label }: {
  option: EChartsCoreOption;
  height: number;
  onEvents?: Record<string, (p: unknown) => void>;
  label: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const events = useRef(onEvents);
  events.current = onEvents;

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "svg" });
    chart.current = c;
    const names = new Set<string>();
    const bind = () => {
      for (const n of names) c.off(n);
      names.clear();
      for (const n of Object.keys(events.current ?? {})) {
        names.add(n);
        c.on(n, (p) => events.current?.[n]?.(p));
      }
    };
    bind();
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    // 툴팁을 body에 붙여 카드 경계에 잘리지 않게 (모든 차트 공통)
    const tt = (option as { tooltip?: unknown }).tooltip;
    const fix = (x: unknown) => (x && typeof x === "object" ? { appendTo: "body", ...(x as object) } : x);
    const opt = tt ? { ...option, tooltip: Array.isArray(tt) ? tt.map(fix) : fix(tt) } : option;
    chart.current?.setOption(opt, { notMerge: true });
  }, [option]);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    for (const n of Object.keys(onEvents ?? {})) {
      c.off(n);
      c.on(n, (p) => events.current?.[n]?.(p));
    }
  }, [onEvents ? Object.keys(onEvents).join(",") : ""]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="echart" style={{ height }} role="img" aria-label={label} />;
}
