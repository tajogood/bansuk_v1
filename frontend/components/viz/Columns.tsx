"use client";

/* 월별 막대: 묶음 막대 + 선택적 선(예: 마진). 마우스를 올린 달의 값을 위에 보여 준다. */
import { useEffect, useRef, useState } from "react";

export type ColSeries = { id: string; name: string; color: string; values: (number | null)[] };

export default function Columns({ labels, bars, line, height = 240, fmt = (v) => v.toLocaleString(), fmtLabel = (l) => l, stacked = false }: {
  stacked?: boolean;
  labels: string[];
  bars: ColSeries[];
  line?: ColSeries;
  height?: number;
  fmt?: (v: number) => string;
  fmtLabel?: (l: string) => string;
}) {
  const [hi, setHi] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const pad = { l: 56, r: 12, t: 16, b: 28 };
  const sums = labels.map((_, i) => bars.reduce((a, b) => a + (b.values[i] ?? 0), 0));
  const all = [...(stacked ? sums : bars.flatMap((b) => b.values)), ...(line?.values ?? [])].filter((v): v is number => v != null);
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const span = max - min || 1;
  const nice = (() => {
    const raw = span / 4;
    const p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  })();
  const top = Math.ceil(max / nice) * nice;
  const bot = Math.floor(min / nice) * nice;
  const y = (v: number) => pad.t + ((top - v) / (top - bot || 1)) * (H - pad.t - pad.b);
  const n = labels.length;
  const cw = (W - pad.l - pad.r) / n;
  const bw = stacked ? Math.min(40, cw * 0.6) : Math.min(22, (cw * 0.72) / bars.length);
  const ticks: number[] = [];
  for (let v = bot; v <= top + 1e-9; v += nice) ticks.push(v);
  // 기본으로 보여 줄 달: 값이 있는 마지막 달
  const lastWith = (() => {
    for (let i = n - 1; i >= 0; i--) if (bars.some((b) => b.values[i]) || line?.values[i]) return i;
    return n - 1;
  })();
  const cur = hi ?? lastWith;

  return (
    <div className="cols" ref={box}>
      <div className="cols-read" aria-live="polite">
        <strong>{fmtLabel(labels[cur] ?? "")}</strong>
        {[...bars, ...(line ? [line] : [])].map((s) => (
          <span key={s.id}><i style={{ background: s.color }} />{s.name} <b>{s.values[cur] == null ? "–" : fmt(s.values[cur]!)}</b></span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" onMouseLeave={() => setHi(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--bs-line-2, #eef1ec)" strokeWidth={v === 0 ? 1.5 : 1} />
            <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--bs-ink-3, #7b8780)">{fmt(v)}</text>
          </g>
        ))}
        {labels.map((l, i) => {
          const x0 = pad.l + i * cw;
          return (
            <g key={l} onMouseEnter={() => setHi(i)}>
              <rect x={x0} y={pad.t} width={cw} height={H - pad.t - pad.b} fill={hi === i ? "var(--bs-hover, #f5f7f4)" : "transparent"} />
              {stacked && (() => {
                let acc = 0;
                return bars.map((b) => {
                  const v = b.values[i];
                  if (!v) return null;
                  const y1 = y(acc), y2 = y(acc + v);
                  acc += v;
                  return <rect key={b.id} x={x0 + (cw - bw) / 2} y={y2} width={bw} height={Math.max(1, y1 - y2 - 1)} fill={b.color} opacity={hi == null || hi === i ? 1 : 0.55} />;
                });
              })()}
              {!stacked && bars.map((b, j) => {
                const v = b.values[i];
                if (v == null) return null;
                const bx = x0 + (cw - bw * bars.length) / 2 + j * bw;
                return <rect key={b.id} x={bx + 1} y={Math.min(y(v), y(0))} width={bw - 2} height={Math.max(1, Math.abs(y(v) - y(0)))} rx={2} fill={b.color} opacity={hi == null || hi === i ? 1 : 0.55} />;
              })}
              <text x={x0 + cw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill={i === cur ? "var(--bs-ink, #18221d)" : "var(--bs-ink-3, #7b8780)"} fontWeight={i === cur ? 600 : 400}>{fmtLabel(l)}</text>
            </g>
          );
        })}
        {line && (
          <>
            <polyline fill="none" stroke={line.color} strokeWidth={2.2} strokeLinejoin="round" pointerEvents="none"
              points={line.values.map((v, i) => (v == null ? null : `${pad.l + i * cw + cw / 2},${y(v)}`)).filter(Boolean).join(" ")} />
            {line.values.map((v, i) => v == null ? null : <circle key={i} cx={pad.l + i * cw + cw / 2} cy={y(v)} r={i === cur ? 4 : 2.5} fill={v < 0 ? "var(--bs-bad, #b42318)" : line.color} stroke="var(--bs-surface, #fff)" strokeWidth={1.5} pointerEvents="none" />)}
          </>
        )}
      </svg>
    </div>
  );
}
