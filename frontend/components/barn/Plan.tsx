"use client";

/* 평면도: 위에서 본 계사. 물건을 끌어 옮기고, 화살표 키로 조금씩 움직인다. 왼쪽이 앞 끝, 오른쪽이 팬 쪽. */
import { useRef, useState } from "react";
import type { BarnItem, VentSpec } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cageRows, barnOf, r2, spotsOf, wallOf } from "../vent/barn.ts";
import { KIND } from "./kinds";

export default function Plan({ spec, items, sel, floor, fanMm, onSel, onMove }: { spec: VentSpec; items: BarnItem[]; sel: string | null; floor: number; fanMm: number; onSel: (id: string | null) => void; onMove: (id: string, p: Partial<BarnItem>) => void }) {
  const t = useT(), svg = useRef<SVGSVGElement>(null), drag = useRef<{ id: string; dx: number; dz: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const { length: L, width: W } = spec, pad = 5, one = barnOf({ ...spec, floors: 1, items }), g = cageRows(one), spots = spotsOf(one, fanMm), hasFans = items.some((i) => i.kind === "fan");
  const flat = (e: { clientX: number; clientY: number }) => { const m = svg.current!.getScreenCTM()!.inverse(), p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m); return [p.x, p.y] as const; };
  const step = 0.1, snap = (v: number) => r2(Math.round(v / step) * step);
  const hold = (i: BarnItem, x: number, z: number): Partial<BarnItem> => {
    if (i.kind === "silo") return { x: snap(Math.max(-pad, Math.min(L + pad, x))), z: snap(Math.max(-pad, Math.min(W + pad, z))) };
    if (i.kind === "fan") { const w = wallOf(spec, x, z); return w === "end" ? { x: L, z: snap(Math.max(0.5, Math.min(W - 0.5, z))) } : { x: snap(Math.max(0.5, Math.min(L - 0.5, x))), z: w === "left" ? 0 : W }; }
    const a = Math.min(i.len, L) / 2, b = Math.min(i.wid, W) / 2;
    return { x: snap(Math.max(a, Math.min(L - a, x))), z: snap(Math.max(b, Math.min(W - b, z))) };
  };
  const key = (e: React.KeyboardEvent) => {
    const i = items.find((x) => x.id === sel), d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!i || !d) return;
    e.preventDefault();
    const m = e.shiftKey ? 1 : 0.1; onMove(i.id, hold(i, i.x + d[0] * m, i.z + d[1] * m));
  };
  const shown = items.filter((i) => i.q === floor || ["cage", "nest", "perch", "feed", "water", "fan", "silo"].includes(i.kind));
  const rank = (i: BarnItem) => (sel === i.id ? 9 : { struct: 0, line: 2, device: 4, etc: 1 }[KIND[i.kind].group]);
  const gaps = spec.housing === "cage" ? g.lanes : [];
  return (
    <div className="bp">
      <div className="bp-top"><span>{t("앞 끝")}</span><span className="bp-hint">{t("끌어서 옮기고, 화살표 키로 10cm씩 움직입니다")}</span><span className="bp-zoom"><button type="button" onClick={() => setZoom(Math.max(1, zoom / 1.6))} aria-label={t("작게")}>−</button><button type="button" onClick={() => setZoom(Math.min(8, zoom * 1.6))} aria-label={t("크게")}>+</button></span><span>{t("팬 쪽")}</span></div>
      <div className="bp-scroll">
        <svg ref={svg} viewBox={`${-pad} ${-pad} ${L + 2 * pad} ${W + 2 * pad}`} style={{ width: `${zoom * 100}%` }} tabIndex={0} onKeyDown={key} role="application" aria-label={t("계사 평면도")}
          onPointerDown={(e) => { if (e.target === e.currentTarget || (e.target as Element).classList.contains("bp-floor")) onSel(null); }}
          onPointerMove={(e) => { const d = drag.current, i = d && items.find((x) => x.id === d.id); if (!d || !i) return; const [x, z] = flat(e); onMove(i.id, hold(i, x - d.dx, z - d.dz)); }}
          onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
          <defs><pattern id="bp-grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5" className="bp-grid" /></pattern></defs>
          <rect x={0} y={0} width={L} height={W} className="bp-floor" />
          <rect x={0} y={0} width={L} height={W} fill="url(#bp-grid)" pointerEvents="none" />
          {Array.from({ length: Math.floor(L / 10) + 1 }, (_, n) => <text key={n} x={n * 10} y={-1.2} className="bp-num" textAnchor="middle">{n * 10}</text>)}
          {gaps.map(([a, b], n) => <text key={n} x={1} y={(a + b) / 2 + 0.35} className={b - a < 0.9 ? "bp-gap is-bad" : "bp-gap"}>{(b - a).toFixed(1)}m</text>)}
          {!hasFans && spots.map((p, n) => <rect key={n} x={p.wall === "end" ? L : p.x - 0.6} y={p.wall === "end" ? p.z - 0.6 : p.wall === "left" ? -0.5 : W} width={p.wall === "end" ? 0.5 : 1.2} height={p.wall === "end" ? 1.2 : 0.5} className="bp-fan" />)}
          {[...shown].sort((a, b) => rank(a) - rank(b)).map((i) => {
            const c = KIND[i.kind], round = i.kind === "sensor" || i.kind === "silo" || i.kind === "stir" || i.kind === "camera", R = i.kind === "silo" ? i.wid / 2 : i.kind === "sensor" ? 0.65 : 0.5;
            const a = i.kind === "fan" ? (wallOf(spec, i.x, i.z) === "end" ? 0.7 : i.wid) : Math.max(i.len, 0.3), b = i.kind === "fan" ? (wallOf(spec, i.x, i.z) === "end" ? i.wid : 0.7) : Math.max(i.wid, 0.3);
            const grab = (e: React.PointerEvent) => { e.stopPropagation(); onSel(i.id); svg.current!.focus({ preventScroll: true }); const [x, z] = flat(e); drag.current = { id: i.id, dx: x - i.x, dz: z - i.z }; svg.current!.setPointerCapture(e.pointerId); };
            return (
              <g key={i.id} className={`bp-item${sel === i.id ? " is-sel" : ""}`} onPointerDown={grab}>
                <title>{i.name || t(c.name)}</title>
                {round ? <circle cx={i.x} cy={i.z} r={R} fill={c.color} /> : <rect x={i.x - a / 2} y={i.z - b / 2} width={a} height={b} rx={0.12} fill={c.color} fillOpacity={i.kind === "cage" || i.kind === "perch" ? 0.55 : 0.9} />}
                {(i.kind === "sensor" || i.kind === "silo") && i.name && <text x={i.x} y={i.z - R - 0.35} className="bp-name" textAnchor="middle">{i.name}</text>}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
