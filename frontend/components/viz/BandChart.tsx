"use client";

/* 평소 범위 차트: 실제값 선, 기대값 점선, 정상 범위 음영 띠, 범위를 벗어난 날의 점.
   마우스를 올리면 그날의 실제·예상·범위와 판정이 나온다. SVG, 외부 라이브러리 없음. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { StatPoint } from "@/lib/api";

const FLAG_COLOR: Record<string, string> = { warn: "var(--bs-yolk, #e8a900)", danger: "var(--bs-bad, #b42318)", drift: "var(--bs-yolk, #e8a900)" };

function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

export default function BandChart({ points, unit, height = 300, digits = 1, labels, label }: {
  points: StatPoint[];
  unit: string;
  height?: number;
  digits?: number;
  labels: { actual: string; expected: string; range: string; flag: Record<string, string> };
  label?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const pad = { l: 48, r: 14, t: 12, b: 28 };
  const iw = w - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const n = points.length;

  const { lo, hi, ticks } = useMemo(() => {
    // 범위는 실제값 중심으로 잡는다: 튀는 날 하나 때문에 띠가 납작해지지 않도록 위아래 2%는 잘라 본다
    const vals = points.flatMap((p) => [p.value, p.expected ?? null, p.lo ?? null, p.hi ?? null]).filter((v): v is number => v != null && Number.isFinite(v));
    if (!vals.length) return { lo: 0, hi: 1, ticks: [0, 1] };
    const s = [...vals].sort((a, b) => a - b);
    const q = (f: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(f * (s.length - 1))))];
    const acts = points.map((p) => p.value);
    let a = Math.min(q(0.02), ...acts);
    let b = Math.max(q(0.98), ...acts);
    const m = (b - a) * 0.08 || 1;
    a -= m;
    b += m;
    if (unit === "수" || unit === "%") a = Math.max(0, a);
    return { lo: a, hi: b, ticks: niceTicks(a, b) };
  }, [points, unit]);

  const x = (i: number) => pad.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => pad.t + ih - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * ih;

  const line = (get: (p: StatPoint) => number | null | undefined) => {
    let d = "";
    let pen = false;
    points.forEach((p, i) => {
      const v = get(p);
      if (v == null || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const band = useMemo(() => {
    // 띠는 끊긴 구간마다 따로 닫는다
    let out = "";
    let seg: number[] = [];
    const flush = () => {
      if (seg.length > 1) {
        const top = seg.map((i) => `${x(i).toFixed(1)},${y(points[i].hi as number).toFixed(1)}`);
        const bot = [...seg].reverse().map((i) => `${x(i).toFixed(1)},${y(points[i].lo as number).toFixed(1)}`);
        out += `M${top.join("L")}L${bot.join("L")}Z`;
      }
      seg = [];
    };
    points.forEach((p, i) => (p.lo != null && p.hi != null ? seg.push(i) : flush()));
    flush();
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, w, height, lo, hi]);

  const xTicks = useMemo(() => {
    const k = Math.max(2, Math.min(8, Math.floor(iw / 90)));
    return Array.from({ length: k }, (_, j) => Math.round((j / (k - 1)) * (n - 1)));
  }, [iw, n]);
  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (n === 0 || px < pad.l - 6 || px > w - pad.r + 6) return setHover(null);
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - pad.l) / iw) * (n - 1)))));
  };
  const f = (v: number | null | undefined) => (v == null ? "–" : `${v.toFixed(digits)}${unit}`);
  const hp = hover !== null ? points[hover] : null;
  const flip = hover !== null && x(hover) > w - 240;

  return (
    <div className="lc bc" ref={wrap} style={{ height }}>
      <svg width={w} height={height} onMouseMove={move} onMouseLeave={() => setHover(null)} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="lc-grid" x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} />
            <text className="lc-ytick" x={pad.l - 8} y={y(t)} dy="0.32em" textAnchor="end">{t}{unit === "%" ? "%" : ""}</text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} className="lc-xtick" x={x(i)} y={height - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
            {points[i] ? points[i].date.slice(5).replace("-", "/") : ""}
          </text>
        ))}
        <path d={band} className="bc-band" />
        <path d={line((p) => p.expected)} className="bc-exp" fill="none" />
        <path d={line((p) => p.value)} className="bc-act" fill="none" />
        {points.map((p, i) => p.flag ? (
          <circle key={p.date} cx={x(i)} cy={y(p.value)} r={p.flag === "drift" ? 3.6 : 5}
            className={`bc-flag bc-${p.flag}`} style={{ stroke: FLAG_COLOR[p.flag], fill: p.flag === "drift" ? "var(--bs-surface-solid, #fff)" : FLAG_COLOR[p.flag] }} />
        ) : null)}
        {hover !== null && hp && (
          <g>
            <line className="lc-rule" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} />
            <circle cx={x(hover)} cy={y(hp.value)} r={5} style={{ fill: "var(--bs-surface-solid, #fff)", stroke: "var(--bs-barn, #1f6b4f)" }} strokeWidth={2.4} />
          </g>
        )}
      </svg>
      {hp && hover !== null && (
        <div className="lc-tip" style={{ left: flip ? undefined : x(hover) + 14, right: flip ? w - x(hover) + 14 : undefined }}>
          <div className="lc-tip-date">{hp.date}</div>
          <div className="lc-tip-row"><span className="lc-tip-name">{labels.actual}</span><b>{f(hp.value)}</b></div>
          {hp.expected != null && <div className="lc-tip-row"><span className="lc-tip-name">{labels.expected}</span><b>{f(hp.expected)}</b></div>}
          {hp.lo != null && hp.hi != null && <div className="lc-tip-row"><span className="lc-tip-name">{labels.range}</span><b>{f(hp.lo)} ~ {f(hp.hi)}</b></div>}
          {hp.flag && <div className={`bc-tip-flag bc-${hp.flag}`}>{labels.flag[hp.flag]}</div>}
        </div>
      )}
    </div>
  );
}
