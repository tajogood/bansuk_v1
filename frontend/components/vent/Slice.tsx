"use client";

/* 자른 면을 펴서 크게: CFD 칸마다의 값을 색으로, 바람을 화살표로. 케이지 자리는 옅은 테두리. */
import { useEffect, useRef, useState } from "react";
import { cageRows, profile, type Barn, type Box, type Field } from "./barn.ts";
import { PART, colorOf, show, type Metric, type Range } from "./color";

export type Plane = "flat" | "long" | "cross";

export default function Slice({ spec, field, plane, pos, metric, range, label }: { spec: Barn; field: Field; plane: Plane; pos: number; metric: Metric; range: Range; label: string }) {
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
    // 구조물
    const zs = pos * W, ys = pos * H, cross = plane === "cross", ink = "rgba(10,20,16,.55)";
    const rect = (o: Box, fill: string | null, line: string) => {
      if (plane === "long" && !(zs >= o.z0 && zs <= o.z1)) return;
      if (plane === "flat" && !(ys >= o.y0 && ys < o.y1)) return;
      const x = cross ? o.z0 * X : o.x0 * X, a = cross ? (o.z1 - o.z0) * X : (o.x1 - o.x0) * X, y = plane === "flat" ? o.z0 * Y : h - o.y1 * Y, b = plane === "flat" ? (o.z1 - o.z0) * Y : (o.y1 - o.y0) * Y;
      if (fill) { c.fillStyle = fill; c.fillRect(x, y, a, b); }
      c.strokeStyle = line; c.lineWidth = 1.2; c.strokeRect(x, y, a, b);
    };
    if (!cross) for (const o of g.cages) rect(o, null, ink);
    for (const o of g.nests) rect(o, "rgba(150,100,55,.75)", ink);
    for (const o of g.solids) rect(o, "rgba(70,80,90,.8)", ink);
    if (plane !== "flat") {
      for (const o of g.belts) { if (!cross && !(zs >= o.z0 && zs <= o.z1)) continue; c.fillStyle = PART.manure; c.fillRect(cross ? o.z0 * X : o.x0 * X, h - o.y * Y - 1.5, cross ? (o.z1 - o.z0) * X : (o.x1 - o.x0) * X, 3); }
      for (const o of g.perches) { if (!cross && !(zs >= o.z0 && zs <= o.z1)) continue; c.fillStyle = "#6b4a28"; c.fillRect(cross ? o.z0 * X : o.x0 * X, h - o.y0 * Y - 2, cross ? (o.z1 - o.z0) * X : (o.x1 - o.x0) * X, 4); }
    }
    if (cross) {
      const path = (l: [number, number][], color: string, w: number) => { c.strokeStyle = color; c.lineWidth = w; c.beginPath(); l.forEach(([y, z], i) => c[i ? "lineTo" : "moveTo"](z * X, h - y * Y)); c.stroke(); };
      for (const [i, o] of g.cages.entries()) {
        const f = profile(g, o, i % 2 ? 1 : -1);
        path([...f.front, ...f.lid, ...f.back, ...f.floor], ink, 1.2); path(f.tray, ink, 1.2); path(f.eggs, PART.egg, 2.5); path(f.trough, "#f2f6f8", 2.2);
        if (f.board) path(f.board, "#f2f6f8", 1.6);
      }
      c.save(); c.setLineDash([5, 4]);
      for (const y of g.walks) { const e = [0, ...g.at.flatMap((z) => [z - g.wide / 2, z + g.wide / 2]), W]; for (let k = 0; k < e.length; k += 2) path([[y, e[k]], [y, e[k + 1]]], "#16211c", 2.4); }
      c.restore();
      for (let q = 0; q < spec.levels; q++) for (const { z } of g.feeders) { const y = h - ((q * H) / spec.levels) * Y; c.fillStyle = PART.pan; c.beginPath(); c.moveTo((z - 0.2) * X, y - 0.3 * Y); c.lineTo((z + 0.2) * X, y - 0.3 * Y); c.lineTo((z + 0.13) * X, y - 0.15 * Y); c.lineTo((z - 0.13) * X, y - 0.15 * Y); c.fill(); }
    }
    // 층 바닥: 막힌 곳은 굵은 선, 구멍 난 판은 점선
    if (plane !== "flat") for (let q = 1; q < spec.levels; q++) {
      const y = h - ((H * q) / spec.levels) * Y;
      c.save(); c.strokeStyle = "#16211c"; c.lineWidth = 3;
      if (spec.deck === "walk" && spec.deck_open >= 3) c.setLineDash([5, 4]);
      const z0 = pos * W, edges = spec.deck === "side" ? [[0, g.side], [W - g.side, W]] : [0, ...g.at.flatMap((z) => [z - g.wide / 2, z + g.wide / 2]), W].reduce<number[][]>((a, v, i, l) => (i % 2 ? a : [...a, [v, l[i + 1]]]), []);
      for (const [a, b] of edges) { if (plane === "long" && !(z0 >= a && z0 <= b)) continue; c.beginPath(); c.moveTo(plane === "cross" ? a * X : 0, y); c.lineTo(plane === "cross" ? b * X : w, y); c.stroke(); }
      c.restore();
    }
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
