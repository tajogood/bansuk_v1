"use client";

/* 평소 범위 차트: 실제값 선, 기대값 점선, 정상 범위 음영 띠, 범위를 벗어난 날의 점.
   마우스를 올리면 그날의 실제·예상·범위와 판정이 나온다. SVG, 외부 라이브러리 없음. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { StatEvent, StatPoint } from "@/lib/api";

const DAY = 86400000;
const dnum = (d: string) => Math.round(new Date(d + "T00:00:00Z").getTime() / DAY);

const FLAG_COLOR: Record<string, string> = { warn: "var(--st-warn, #c2410c)", danger: "var(--st-danger, #b91c1c)", drift: "var(--st-warn, #c2410c)" };

function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

export default function BandChart({ points, unit, height = 300, digits = 1, labels, label, events = [], span, hoverDate, onHoverDate, compact = false }: {
  points: StatPoint[];
  unit: string;
  height?: number;
  digits?: number;
  labels: { actual: string; expected: string; range: string; flag: Record<string, string>; event?: Record<string, string> };
  label?: string;
  /** 접종·투약·전입: 세로선(투약은 기간 음영)으로 표시하고 그날 설명에 함께 보여 준다 */
  events?: StatEvent[];
  /** x축 날짜 범위 [처음, 끝]. 여러 차트를 위아래로 맞출 때 같은 값을 준다 */
  span?: [string, string];
  /** 함께 보기: 한 차트에 마우스를 올리면 다른 차트도 같은 날을 가리킨다 */
  hoverDate?: string | null;
  onHoverDate?: (d: string | null) => void;
  compact?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [hoverLocal, setHoverLocal] = useState<number | null>(null);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const pad = { l: 48, r: 14, t: events.length ? 18 : 12, b: compact ? 22 : 28 };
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

  // x 는 날짜 기준 (빠진 날이 있어도 위아래 차트의 날짜가 맞도록)
  const d0 = dnum(span?.[0] ?? points[0]?.date ?? "2000-01-01");
  const d1 = dnum(span?.[1] ?? points[n - 1]?.date ?? "2000-01-02");
  const xd = (dd: number) => pad.l + (d1 === d0 ? iw / 2 : ((dd - d0) / (d1 - d0)) * iw);
  const dn = useMemo(() => points.map((p) => dnum(p.date)), [points]);
  const x = (i: number) => xd(dn[i]);
  const nearest = (dd: number) => {
    let best = -1, bd = 1e9;
    dn.forEach((v, i) => { const g = Math.abs(v - dd); if (g < bd) { bd = g; best = i; } });
    return bd <= 1 ? best : -1;
  };
  const hover = hoverDate !== undefined ? (hoverDate ? (() => { const i = nearest(dnum(hoverDate)); return i >= 0 ? i : null; })() : null) : hoverLocal;
  const setHover = (i: number | null) => {
    setHoverLocal(i);
    onHoverDate?.(i === null ? null : points[i]?.date ?? null);
  };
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
  }, [points, w, height, lo, hi, d0, d1]);

  const xTicks = useMemo(() => {
    const k = Math.max(2, Math.min(8, Math.floor(iw / 90)));
    return Array.from({ length: k }, (_, j) => Math.round(d0 + (j / (k - 1)) * (d1 - d0)));
  }, [iw, d0, d1]);
  const isoOf = (dd: number) => new Date(dd * DAY).toISOString().slice(0, 10);
  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (n === 0 || px < pad.l - 6 || px > w - pad.r + 6) return setHover(null);
    const i = nearest(Math.round(d0 + ((px - pad.l) / iw) * (d1 - d0)));
    setHover(i >= 0 ? i : null);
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
        {xTicks.map((dd, j) => (
          <text key={dd} className="lc-xtick" x={xd(dd)} y={height - 8} textAnchor={j === 0 ? "start" : j === xTicks.length - 1 ? "end" : "middle"}>
            {isoOf(dd).slice(5).replace("-", "/")}
          </text>
        ))}
        {events.map((e, k) => {
          const a = dnum(e.date), b = e.end ? dnum(e.end) : a;
          if (b < d0 || a > d1) return null;
          const xa = xd(Math.max(a, d0)), xb = xd(Math.min(b, d1));
          return (
            <g key={k} className={`bc-ev bc-ev-${e.kind}`}>
              {e.kind === "med" && xb > xa && <rect x={xa} y={pad.t} width={xb - xa} height={ih} className="bc-ev-span" />}
              <line x1={xa} x2={xa} y1={pad.t - 4} y2={pad.t + ih} className="bc-ev-line" />
              <path d={`M${xa - 4},${pad.t - 10}L${xa + 4},${pad.t - 10}L${xa},${pad.t - 3}Z`} className="bc-ev-mark"><title>{`${e.date} ${labels.event?.[e.kind] ?? e.kind}: ${e.label}`}</title></path>
            </g>
          );
        })}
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
          {events.filter((e) => { const v = dnum(hp.date); return dnum(e.date) <= v && v <= dnum(e.end ?? e.date); }).map((e, k) => (
            <div key={k} className="bc-tip-ev">{labels.event?.[e.kind] ?? e.kind}: {e.label}</div>
          ))}
        </div>
      )}
    </div>
  );
}
