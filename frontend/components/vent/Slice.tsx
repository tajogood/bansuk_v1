"use client";

/* 자른 면을 펴서 크게: CFD 칸마다의 값을 색으로, 바람을 화살표로. 케이지 자리는 옅은 테두리. */
import { useEffect, useRef, useState } from "react";
import type { VentSpec } from "@/lib/api";
import { cageRows, type Field } from "./barn.ts";
import { colorOf, show, type Metric, type Range } from "./color";

export type Plane = "flat" | "long" | "cross";

export default function Slice({ spec, field, plane, pos, metric, range, label }: { spec: VentSpec; field: Field; plane: Plane; pos: number; metric: Metric; range: Range; label: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; s: string } | null>(null);
  const [size, setSize] = useState(0);
  const { nx, ny, nz } = field, { length: L, width: W, height: H } = spec;
  const cols = plane === "cross" ? nz : nx, rows = plane === "flat" ? nz : ny;
  const cut = Math.min((plane === "flat" ? ny : plane === "long" ? nz : nx) - 1, Math.floor(pos * (plane === "flat" ? ny : plane === "long" ? nz : nx)));
  const cell = (a: number, b: number) => (plane === "flat" ? a + nx * (cut + ny * b) : plane === "long" ? a + nx * (b + ny * cut) : cut + nx * (b + ny * a));

  useEffect(() => {
    const el = cv.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = cv.current, w = el?.clientWidth ?? 0, h = el?.clientHeight ?? 0;
    if (!el || !w) return;
    const dpr = Math.min(2, window.devicePixelRatio);
    el.width = w * dpr; el.height = h * dpr;
    const c = el.getContext("2d")!, small = document.createElement("canvas"), v = field[metric];
    small.width = cols; small.height = rows;
    const s = small.getContext("2d")!, img = s.createImageData(cols, rows);
    for (let b = 0; b < rows; b++) for (let a = 0; a < cols; a++) { const y = plane === "flat" ? b : rows - 1 - b, [r, g, bl] = colorOf(metric, v[cell(a, y)], range), o = (b * cols + a) * 4; img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = bl; img.data[o + 3] = 255; }
    s.putImageData(img, 0, 0);
    c.scale(dpr, dpr);
    c.imageSmoothingQuality = "high";
    c.drawImage(small, 0, 0, w, h);
    const g = cageRows(spec), X = plane === "cross" ? w / W : w / L, Y = plane === "flat" ? h / W : h / H;
    c.strokeStyle = "rgba(10,20,16,.38)"; c.lineWidth = 1;
    if (plane === "cross") g.at.forEach((z) => { for (let t = 0; t < g.tiers; t++) { const th = (g.y1 - g.y0) / g.tiers, y = g.y0 + th * t; c.strokeRect((z - g.wide / 2) * X, h - (y + th * 0.86) * Y, g.wide * X, th * 0.78 * Y); } });
    else if (plane === "flat") { if (pos * H < g.y1) g.at.forEach((z) => c.strokeRect(g.x0 * X, (z - g.wide / 2) * Y, (g.x1 - g.x0) * X, g.wide * Y)); }
    else c.strokeRect(g.x0 * X, h - g.y1 * Y, (g.x1 - g.x0) * X, (g.y1 - g.y0) * Y);
    if (!field.real) return;
    // 바람: 화살표 길이는 빠르기의 제곱근 (느린 곳도 보이게)
    const gx = Math.max(1, Math.round(cols / (w / 26))), gy = Math.max(1, Math.round(rows / (h / 17)));
    c.strokeStyle = c.fillStyle = "rgba(8,16,14,.72)";
    for (let b = gy >> 1; b < rows; b += gy) for (let a = gx >> 1; a < cols; a += gx) {
      const n = cell(a, b), p = plane === "cross" ? field.w[n] : field.u[n], q = plane === "flat" ? field.w[n] : -field.v[n], m = Math.hypot(p, q);
      if (m < 0.03) continue;
      const len = Math.min(24, 5 + 12 * Math.sqrt(m)), ux = p / m, uy = q / m, x = ((a + 0.5) / cols) * w, y = plane === "flat" ? ((b + 0.5) / rows) * h : h - ((b + 0.5) / rows) * h, ex = x + ux * len / 2, ey = y + uy * len / 2;
      c.beginPath(); c.moveTo(x - ux * len / 2, y - uy * len / 2); c.lineTo(ex, ey); c.stroke();
      c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex - ux * 4.5 - uy * 2.2, ey - uy * 4.5 + ux * 2.2); c.lineTo(ex - ux * 4.5 + uy * 2.2, ey - uy * 4.5 - ux * 2.2); c.fill();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, plane, cut, metric, range, size, spec]);

  const over = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, a = Math.min(cols - 1, Math.floor((x / r.width) * cols)), b0 = Math.min(rows - 1, Math.floor((y / r.height) * rows)), b = plane === "flat" ? b0 : rows - 1 - b0;
    if (a >= 0 && b >= 0) setTip({ x: Math.min(r.width - 80, x + 12), y: Math.max(0, y - 32), s: show(metric, field[metric][cell(a, b)]) });
  };
  return (
    <figure className={`vs vs-${plane}`}>
      <figcaption>{label}</figcaption>
      <div onPointerMove={over} onPointerDown={over} onPointerLeave={() => setTip(null)}>
        <canvas ref={cv} role="img" aria-label={label} style={plane === "cross" ? { aspectRatio: `${W} / ${H}` } : undefined} />
        {tip && <span className="vt-chip" style={{ left: tip.x, top: tip.y }}>{tip.s}</span>}
      </div>
    </figure>
  );
}
