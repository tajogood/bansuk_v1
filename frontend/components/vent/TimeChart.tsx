"use client";

/* 시간축 꺾은선: 쾌적 온도 띠, 여러 선, 지금 보는 시각 막대. 누르거나 끌면 그 시각으로 간다. */
import { useEffect, useRef, useState } from "react";

export type Line = { name: string; color: string; values: number[]; dash?: boolean; step?: boolean; lo?: number[]; hi?: number[] };

export default function TimeChart({ times, lines, cursor, onCursor, band, height = 210, unit, digits = 0, zero = false, label }: {
  times: string[]; lines: Line[]; cursor: number; onCursor: (i: number) => void; band?: [number, number]; height?: number; unit: string; digits?: number; zero?: boolean; label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(700);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const L = 38, R = 8, T = 8, B = 34, n = times.length;
  const all = lines.flatMap((l) => [...l.values, ...(l.lo ?? []), ...(l.hi ?? [])]);
  let lo = Math.min(...all, ...(band ?? [])), hi = Math.max(...all, ...(band ?? []));
  if (zero) lo = 0;
  const raw = (hi - lo || 1) / 4, p = 10 ** Math.floor(Math.log10(raw));
  const stepV = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  lo = Math.floor(lo / stepV) * stepV;
  hi = Math.ceil(hi / stepV) * stepV;
  if (hi === lo) hi = lo + stepV;
  const x = (i: number) => L + (i / Math.max(1, n - 1)) * (w - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (height - T - B);
  const ticks = Array.from({ length: Math.round((hi - lo) / stepV) + 1 }, (_, i) => +(lo + i * stepV).toFixed(6));
  const every = (w - L - R) / (n / 4) > 13 ? 3 : (w - L - R) / (n / 4) > 6 ? 6 : 12;
  const hrs = times.map((s, i) => [i, +s.slice(11, 13), s.slice(14, 16)] as const).filter(([, h, m]) => m === "00" && h % every === 0);
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    onCursor(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - L) / (w - L - R)) * (n - 1)))));
  };
  return (
    <div className="vt-chart" ref={box}>
      <ul>
        {lines.map((l) => <li key={l.name}><i style={{ borderTopColor: l.color, borderTopStyle: l.dash ? "dashed" : "solid" }} />{l.name} <b>{l.values[cursor]?.toFixed(digits)}{unit}</b></li>)}
      </ul>
      <svg width={w} height={height} role="img" aria-label={label} onPointerDown={at} onPointerMove={(e) => { if (e.buttons || e.pointerType === "mouse") { if (e.buttons) at(e); } }}>
        {band && <rect className="band" x={L} width={w - L - R} y={y(band[1])} height={Math.max(0, y(band[0]) - y(band[1]))} />}
        {ticks.map((v) => <g key={v}><line className="grid" x1={L} x2={w - R} y1={y(v)} y2={y(v)} /><text x={L - 6} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {hrs.map(([i, h]) => <g key={i}>{h === 0 && <line className="day" x1={x(i)} x2={x(i)} y1={T} y2={height - B + 16} />}<text x={x(i)} y={height - B + 15} textAnchor={i === 0 ? "start" : "middle"}>{h}</text>{h === 0 && <text className="date" x={x(i) + 3} y={height - 3}>{times[i].slice(5, 10).replace("-", "/")}</text>}</g>)}
        {lines.map((l) => l.lo && l.hi && <path key={`b${l.name}`} d={`${l.hi.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("")}${[...l.lo].reverse().map((v, i) => `L${x(l.lo!.length - 1 - i).toFixed(1)} ${y(v).toFixed(1)}`).join("")}Z`} fill={l.color} opacity={0.17} />)}
        {lines.map((l) => <path key={l.name} d={l.values.map((v, i) => `${i ? (l.step ? `H${x(i).toFixed(1)}V` : `L${x(i).toFixed(1)} `) : `M${x(i).toFixed(1)} `}${y(v).toFixed(1)}`).join("")} fill="none" stroke={l.color} strokeWidth={2} strokeDasharray={l.dash ? "5 4" : undefined} strokeLinejoin="round" />)}
        <line className="now" x1={x(cursor)} x2={x(cursor)} y1={T} y2={height - B} />
        {lines.map((l) => <circle key={l.name} cx={x(cursor)} cy={y(l.values[cursor] ?? lo)} r={4} fill={l.color} className="dot" />)}
      </svg>
    </div>
  );
}
