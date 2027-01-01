"use client";

/* 마우스로 배치하는 두 그림. 평면도(위에서 봄)는 앞뒤·좌우를, 단면도(앞에서 봄)는 좌우·높이를 정한다.
   빈 곳은 끌어서 밀고 휠로 키운다. 글자와 손잡이는 키워도 화면에서 같은 크기로 보인다. */
import { useEffect, useRef, useState, type PointerEvent as Ptr, type ReactNode } from "react";
import type { BarnItem, BarnKind, VentSpec } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { barnOf, cageRows, spotsOf, wallOf } from "../vent/barn.ts";
import { KIND } from "./kinds";
import { canLen, canLift, canWid, draw, hold, lift, lowOf, marks, near, PAD, stretch, type Edge } from "./move";

export type Draft = { spec: VentSpec; items: BarnItem[]; sel: string | null; tool: BarnKind | null; ghost: BarnItem | null; fanMm: number; onSel: (id: string | null) => void; onMove: (id: string, p: Partial<BarnItem>) => void; onGrab: () => void; onDrop: () => void; onGhost: (i: BarnItem | null) => void; onAdd: (i: BarnItem) => void };
type XY = [number, number];
type Hand = { down: (p: XY, e: Ptr, u: number) => void; move: (p: XY, e: Ptr, u: number) => void; up: (p: XY, e: Ptr, u: number) => void; leave: () => void };

function Board({ box: [x0, y0, x1, y1], label, tall, tool, hand, arrow, className, children }: { box: [number, number, number, number]; label: string; tall?: [number, number]; tool: boolean; hand: Hand; arrow: (dx: number, dy: number) => void; className: string; children: (u: number) => ReactNode }) {
  const t = useT(), wrap = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), pan = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const [w, setW] = useState(0), [v, setV] = useState<{ k: number; cx: number; cy: number } | null>(null);
  useEffect(() => { const el = wrap.current!, ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, []);
  const bw = x1 - x0, bh = y1 - y0, h = Math.round(Math.max(tall?.[0] ?? 0, Math.min(tall?.[1] ?? 1e4, (w * bh) / bw))), fit = Math.min(w / bw, h / bh) || 1;
  const k = v?.k ?? 1, s = fit * k, u = 1 / s, room = (a: number, b: number, size: number, c: number) => (size * u >= b - a ? (a + b) / 2 : Math.max(a + (size * u) / 2, Math.min(b - (size * u) / 2, c)));
  const cx = room(x0, x1, w, v?.cx ?? 0), cy = room(y0, y1, h, v?.cy ?? 0), vx = cx - (w * u) / 2, vy = cy - (h * u) / 2;
  const at = (e: { clientX: number; clientY: number }): XY => { const r = svg.current!.getBoundingClientRect(); return [vx + (e.clientX - r.left) * u, vy + (e.clientY - r.top) * u]; };
  const zoom = (f: number, p?: XY) => { const n = Math.max(1, Math.min(10, k * f)), q = p ?? [cx, cy], m = k / n; setV(n === 1 ? null : { k: n, cx: q[0] + (cx - q[0]) * m, cy: q[1] + (cy - q[1]) * m }); };
  const wheel = useRef<(e: WheelEvent) => void>(() => undefined);
  useEffect(() => { wheel.current = (e) => { e.preventDefault(); if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) setV({ k, cx: cx + e.deltaX * u, cy }); else zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.006), at(e)); }; });
  useEffect(() => { const el = svg.current!, f = (e: WheelEvent) => wheel.current(e); el.addEventListener("wheel", f, { passive: false }); return () => el.removeEventListener("wheel", f); }, []);
  return (
    <div className={`bp-wrap ${className}${tool ? " is-tool" : ""}`} ref={wrap}>
      <svg ref={svg} width={w} height={h} viewBox={`${vx} ${vy} ${Math.max(w * u, 1e-3)} ${Math.max(h * u, 1e-3)}`} tabIndex={0} role="application" aria-label={label}
        onKeyDown={(e) => { const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, XY>)[e.key]; if (!d) return; e.preventDefault(); const m = e.shiftKey ? 1 : 0.1; arrow(d[0] * m, d[1] * m); }}
        onPointerDown={(e) => { if (e.button) return; svg.current!.focus({ preventScroll: true }); svg.current!.setPointerCapture(e.pointerId); const on = (e.target as Element).closest("[data-id]"); if (!on && !tool) pan.current = { x: e.clientX, y: e.clientY, cx, cy }; hand.down(at(e), e, u); }}
        onPointerMove={(e) => { const p = pan.current; if (p && k > 1) setV({ k, cx: p.cx - (e.clientX - p.x) * u, cy: p.cy - (e.clientY - p.y) * u }); hand.move(at(e), e, u); }}
        onPointerUp={(e) => { pan.current = null; hand.up(at(e), e, u); }} onPointerCancel={() => { pan.current = null; hand.leave(); }} onPointerLeave={(e) => { if (!e.buttons) hand.leave(); }}>
        {w > 0 && children(u)}
      </svg>
      <span className="bp-zoom"><button type="button" onClick={() => zoom(1 / 1.6)} disabled={k === 1} aria-label={t("작게")}>−</button><button type="button" onClick={() => zoom(1.6)} aria-label={t("크게")}>+</button></span>
    </div>
  );
}

/** 그림을 키우고 줄여도 늘 같은 크기로 보이는 글자 */
const Txt = ({ u, x, y, size, children, ...o }: { u: number; x: number; y: number; size: number; children: ReactNode; className?: string; textAnchor?: "middle" | "end"; strokeWidth?: number }) => <text transform={`translate(${x} ${y}) scale(${u})`} fontSize={size} {...o}>{children}</text>;

type Grip = { id: string; edge: Edge | null; dx: number; dy: number };
const Handle = ({ id, edge, x, y, u }: { id: string; edge: Edge; x: number; y: number; u: number }) => <g data-id={id} data-edge={edge} className={`bp-grip is-${edge[0] === "x" ? "ew" : edge[0] === "y" ? "ns" : "z"}`}><rect x={x - 11 * u} y={y - 11 * u} width={22 * u} height={22 * u} fill="transparent" stroke="none" /><rect x={x - 5 * u} y={y - 5 * u} width={10 * u} height={10 * u} rx={2 * u} /></g>;
const grabbed = (e: Ptr) => { const g = (e.target as Element).closest<SVGGElement>("[data-id]"); return g ? { id: g.dataset.id!, edge: (g.dataset.edge as Edge) ?? null } : null; };

export function Plan(d: Draft) {
  const t = useT(), { spec, items, sel, tool, ghost, fanMm } = d, { length: L, width: W } = spec, grip = useRef<Grip | null>(null), from = useRef<XY | null>(null);
  const [lines, setLines] = useState<[number | null, number | null]>([null, null]), [busy, setBusy] = useState(false);
  const one = barnOf({ ...spec, floors: 1, items }), g = cageRows(one), spots = spotsOf(one, fanMm), own = items.some((i) => i.kind === "fan"), lanes = spec.housing === "cage" ? g.lanes : [];
  const out = tool === "silo" || items.some((i) => i.kind === "silo");
  const pull = (kind: BarnKind, id: string | null, p: XY, u: number): XY => { const m = marks(spec, items, kind, id), [x, a] = near(p[0], KIND[kind].len === "long" ? [] : m.x, 7 * u), [z, b] = near(p[1], m.z, 7 * u); setLines([a, b]); return [x, z]; };
  const end = () => { grip.current = null; from.current = null; setLines([null, null]); setBusy(false); };
  const hand: Hand = {
    // 놓는 자리는 늘 지금 누른 곳에서 바로 셈한다 (따라다니던 그림은 한 박자 늦을 수 있다)
    down: (p, e, u) => {
      if (tool) { from.current = pull(tool, null, p, u); return; }
      const o = grabbed(e), i = o && items.find((x) => x.id === o.id);
      if (!o || !i) { d.onSel(null); return; }
      d.onSel(i.id); d.onGrab(); grip.current = { ...o, dx: p[0] - i.x, dy: p[1] - i.z }; setBusy(true);
    },
    move: (p, _e, u) => {
      if (tool) { const q = pull(tool, null, p, u); d.onGhost(draw(spec, tool, from.current, q)); return; }
      const k = grip.current, i = k && items.find((x) => x.id === k.id);
      if (!k || !i) return;
      if (k.edge) { d.onMove(i.id, stretch(spec, i, k.edge, k.edge[0] === "x" ? p[0] : p[1])); return; }
      const [x, z] = pull(i.kind, i.id, [p[0] - k.dx, p[1] - k.dy], u); d.onMove(i.id, hold(spec, i, KIND[i.kind].len === "long" && canLen(i.kind) && i.len > L * 0.97 ? i.x : x, z));
    },
    up: (p, _e, u) => { if (tool) d.onAdd(draw(spec, tool, from.current, pull(tool, null, p, u))); else if (grip.current) d.onDrop(); end(); },
    leave: () => { if (grip.current) d.onDrop(); d.onGhost(null); end(); },
  };
  const rank = (i: BarnItem) => (sel === i.id ? 9 : { struct: 0, line: 2, device: 4, etc: 1 }[KIND[i.kind].group]);
  const draft = (i: BarnItem, u: number, soft = false) => {
    const c = KIND[i.kind], dot = i.kind === "sensor" || i.kind === "silo" || i.kind === "stir" || i.kind === "camera", R = i.kind === "silo" ? i.wid / 2 : (i.kind === "sensor" ? 8 : 7) * u, wall = i.kind === "fan" ? wallOf(spec, i.x, i.z) : null;
    const a = Math.max(wall ? (wall === "end" ? 0 : i.wid) : i.len, (wall ? 9 : 4) * u), b = Math.max(wall ? (wall === "end" ? i.wid : 0) : i.wid, (wall ? 9 : 4) * u), A = Math.max(a, 18 * u), B = Math.max(b, 16 * u), on = sel === i.id;
    return (
      <g key={i.id} data-id={soft ? undefined : i.id} className={`bp-item${on ? " is-sel" : ""}${soft ? " is-ghost" : ""}`} style={{ strokeWidth: 2 * u }}>
        <title>{i.name || t(c.name)}</title>
        {dot ? <><circle cx={i.x} cy={i.z} r={Math.max(R, 13 * u)} fill="transparent" stroke="none" /><circle cx={i.x} cy={i.z} r={R} fill={c.color} /></> : <><rect x={i.x - A / 2} y={i.z - B / 2} width={A} height={B} fill="transparent" stroke="none" /><rect x={i.x - a / 2} y={i.z - b / 2} width={a} height={b} rx={2 * u} fill={c.color} fillOpacity={i.kind === "cage" || i.kind === "perch" ? 0.5 : 0.92} /></>}
        {i.kind === "sensor" && <Txt u={u} x={i.x} y={i.z - 12 * u} size={12.5} className="bp-name" textAnchor="middle" strokeWidth={3}>{i.name || t("센서")}</Txt>}
      </g>
    );
  };
  const show = ghost ?? items.find((i) => i.id === sel) ?? null;
  return (
    <Board tool={!!tool} className="bp-plan" label={t("계사 평면도")} tall={[190, 330]} box={[out ? -PAD - 1 : -3, out && items.concat(ghost ?? []).some((i) => i.kind === "silo" && i.z < 0) ? -PAD - 1 : -2.6, L + 4, W + (out && items.concat(ghost ?? []).some((i) => i.kind === "silo" && i.z > W) ? PAD + 1 : 2)]} hand={hand} arrow={(dx, dz) => { const i = items.find((x) => x.id === sel); if (i) d.onMove(i.id, hold(spec, i, i.x + dx, i.z + dz)); }}>
      {(u) => <>
        <defs><pattern id="bp-grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5" className="bp-grid" strokeWidth={u} /></pattern></defs>
        <rect x={0} y={0} width={L} height={W} className="bp-floor" strokeWidth={2 * u} />
        <rect x={0} y={0} width={L} height={W} fill="url(#bp-grid)" pointerEvents="none" />
        {Array.from({ length: Math.floor(L / 10) + 1 }, (_, n) => <Txt u={u} key={n} x={n * 10} y={-6 * u} size={11.5} textAnchor="middle">{n * 10}</Txt>)}
        {lanes.map(([a, b], n) => <Txt u={u} key={n} x={6 * u} y={(a + b) / 2 + 4 * u} size={11} className={b - a < 0.9 ? "is-bad" : ""}>{(b - a).toFixed(1)}m</Txt>)}
        {!own && spots.map((p, n) => <rect key={n} x={p.wall === "end" ? L : p.x - 0.6} y={p.wall === "end" ? p.z - 0.6 : p.wall === "left" ? -7 * u : W} width={p.wall === "end" ? 7 * u : 1.2} height={p.wall === "end" ? 1.2 : 7 * u} className="bp-fan" />)}
        {[...items].sort((a, b) => rank(a) - rank(b)).map((i) => draft(i, u))}
        {ghost && draft(ghost, u, true)}
        {lines[0] !== null && <path d={`M${lines[0]} 0V${W}`} className="bp-line" strokeWidth={1.3 * u} strokeDasharray={`${5 * u} ${4 * u}`} />}
        {lines[1] !== null && <path d={`M0 ${lines[1]}H${L}`} className="bp-line" strokeWidth={1.3 * u} strokeDasharray={`${5 * u} ${4 * u}`} />}
        {show && show.kind !== "silo" && (busy || ghost) && (() => {
          const long = KIND[show.kind].len === "long", x = long ? show.x - show.len / 2 : show.x, tag = (px: number, py: number, s: string) => <Txt u={u} x={px} y={py} size={13} className="bp-dim" textAnchor="middle" strokeWidth={4}>{s}</Txt>;
          return <g pointerEvents="none"><path d={`M0 ${show.z}H${x}M${show.x} 0V${show.z}`} className="bp-rule" strokeWidth={1.4 * u} />{x > 40 * u && tag(x / 2, show.z - 6 * u, `${x.toFixed(1)}m`)}{tag(show.x + 24 * u, Math.max(show.z / 2, 14 * u), `${show.z.toFixed(1)}m`)}{long && tag(show.x, show.z + 20 * u, t("길이 {n}m", { n: show.len.toFixed(1) }))}</g>;
        })()}
        {!tool && items.filter((i) => i.id === sel).map((i) => <g key={i.id}>
          {canLen(i.kind) && i.len > 24 * u && (["x0", "x1"] as const).map((e, n) => <Handle key={e} id={i.id} edge={e} u={u} x={i.x + (n ? 1 : -1) * (Math.max(i.len / 2, 2 * u) + 7 * u)} y={i.z} />)}
          {canWid(i.kind) && i.wid > 24 * u && (["z0", "z1"] as const).map((e, n) => <Handle key={e} id={i.id} edge={e} u={u} x={i.x} y={i.z + (n ? 1 : -1) * (Math.max(i.wid / 2, 2 * u) + 7 * u)} />)}
        </g>)}
      </>}
    </Board>
  );
}

export function Section(d: Draft) {
  const t = useT(), { spec, items, sel, tool, ghost, fanMm } = d, { width: W, height: H } = spec, rise = W * 0.14, grip = useRef<Grip | null>(null), on = useRef(false);
  const [lines, setLines] = useState<[number | null, number | null]>([null, null]), [busy, setBusy] = useState(false);
  const one = barnOf({ ...spec, floors: 1, items }), g = cageRows(one), spots = spotsOf(one, fanMm), own = items.some((i) => i.kind === "fan");
  // 그림의 아래가 바닥이 되게 높이는 거꾸로 센다
  const pull = (kind: BarnKind, id: string | null, z: number, y: number, u: number): XY => { const m = marks(spec, items, kind, id), [a, p] = near(z, m.z, 7 * u), [b, q] = near(y, canLift(kind) ? m.y : [], 6 * u); setLines([p, q]); return [a, b]; };
  const end = () => { grip.current = null; on.current = false; setLines([null, null]); setBusy(false); };
  const mine = (i: BarnItem, z: number, y: number): Partial<BarnItem> => ({ ...(i.kind === "fan" && i.x < spec.length ? {} : hold(spec, i, i.x, z)), ...(canLift(i.kind) ? { y: lift(spec, i, y - i.hei / 2) } : {}) });
  const fresh = (z: number, y: number) => { const at = draw(spec, tool!, null, [spec.length / 2, z], y); return tool === "fan" ? { ...at, x: spec.length, z: hold(spec, at, spec.length, z).z } : tool === "door" ? { ...at, x: 0.1 } : tool === "panel" ? { ...at, x: 1 } : at; };
  const hand: Hand = {
    down: (p, e) => {
      if (tool) { on.current = true; return; }
      const o = grabbed(e), i = o && items.find((x) => x.id === o.id);
      if (!o || !i) { d.onSel(null); return; }
      d.onSel(i.id); d.onGrab(); grip.current = { ...o, dx: p[0] - i.z, dy: -p[1] - (i.y + i.hei / 2) }; setBusy(true);
    },
    move: (p, _e, u) => {
      if (tool) { if (tool !== "silo") d.onGhost(fresh(...pull(tool, null, p[0], -p[1], u))); return; }
      const k = grip.current, i = k && items.find((x) => x.id === k.id);
      if (!k || !i) return;
      if (k.edge) { d.onMove(i.id, stretch(spec, i, k.edge, k.edge === "y1" ? -p[1] : p[0])); return; }
      const [z, y] = pull(i.kind, i.id, p[0] - k.dx, -p[1] - k.dy, u); d.onMove(i.id, mine(i, z, y));
    },
    up: (p, _e, u) => { if (tool && tool !== "silo") d.onAdd(fresh(...pull(tool, null, p[0], -p[1], u))); else if (grip.current) d.onDrop(); end(); },
    leave: () => { if (grip.current) d.onDrop(); d.onGhost(null); end(); },
  };
  const rank = (i: BarnItem) => (sel === i.id ? 9 : i.kind === "cage" ? 0 : i.kind === "fan" ? -1 : i.kind === "door" ? -2 : { struct: 1, line: 2, device: 4, etc: 0 }[KIND[i.kind].group]);
  const draft = (i: BarnItem, u: number, soft = false) => {
    const c = KIND[i.kind], y = lowOf(i), hei = i.kind === "feed" ? 0.25 : i.hei, round = i.kind === "sensor" || i.kind === "fan" || i.kind === "stir", wall = i.kind === "fan" && i.x < spec.length, a = Math.max(wall ? 0 : i.wid, 6 * u), b = Math.max(hei, 6 * u), A = Math.max(a, 18 * u), B = Math.max(b, 18 * u), cy = -(y + hei / 2), r = g.rows.findIndex((x) => x.id === i.id);
    return (
      <g key={i.id} data-id={soft ? undefined : i.id} className={`bp-item${sel === i.id ? " is-sel" : ""}${soft ? " is-ghost" : ""}`} style={{ strokeWidth: 2 * u }}>
        <title>{i.name || t(c.name)}</title>
        {i.kind === "cage" && r >= 0 && !soft ? g.cages.filter((q) => q.r === r).map((q, n) => <rect key={n} x={q.z0} y={-q.y1} width={q.z1 - q.z0} height={q.y1 - q.y0} fill={c.color} fillOpacity={0.35} className="bp-cell" strokeWidth={(sel === i.id ? 2 : 1) * u} />)
          : round && !wall ? <><circle cx={i.z} cy={cy} r={Math.max(i.kind === "sensor" ? 0 : i.hei / 2, 12 * u)} fill="transparent" stroke="none" /><circle cx={i.z} cy={cy} r={i.kind === "sensor" ? 8 * u : i.hei / 2} fill={c.color} fillOpacity={i.kind === "fan" && sel !== i.id ? 0.16 : 0.95} /></>
            : <><rect x={i.z - A / 2} y={cy - B / 2} width={A} height={B} fill="transparent" stroke="none" /><rect x={i.z - a / 2} y={cy - b / 2} width={a} height={b} rx={2 * u} fill={c.color} fillOpacity={i.kind === "wall" || i.kind === "box" || i.kind === "egg" || i.kind === "door" ? 0.45 : 0.92} /></>}
        {i.kind === "sensor" && sel === i.id && <Txt u={u} x={i.z} y={cy - 12 * u} size={12.5} className="bp-name" textAnchor="middle" strokeWidth={3}>{i.name || t("센서")}</Txt>}
      </g>
    );
  };
  const show = ghost ?? items.find((i) => i.id === sel) ?? null;
  return (
    <Board tool={!!tool} className="bp-cut" label={t("계사 단면도")} box={[-1, -(H + rise) - 0.5, W + 1, 0.9]} hand={hand} arrow={(dz, dy) => { const i = items.find((x) => x.id === sel); if (i) d.onMove(i.id, mine(i, i.z + dz, i.y + i.hei / 2 - dy)); }}>
      {(u) => <>
        <path d={`M0 0V${-H}L${W / 2} ${-H - rise}L${W} ${-H}V0Z`} className="bp-floor" strokeWidth={2 * u} />
        {Array.from({ length: Math.floor(H) }, (_, n) => <g key={n} pointerEvents="none"><path d={`M0 ${-n - 1}H${W}`} className="bp-grid" strokeWidth={u} /><Txt u={u} x={-5 * u} y={-n - 1 + 4 * u} size={11} textAnchor="end">{n + 1}</Txt></g>)}
        <Txt u={u} x={0} y={15 * u} size={11.5}>{t("왼벽")}</Txt><Txt u={u} x={W} y={15 * u} size={11.5} textAnchor="end">{t("오른벽")}</Txt>
        {!own && spots.filter((p) => p.wall === "end").map((p, n) => <circle key={n} cx={p.z} cy={-p.y} r={fanMm / 2000} className="bp-fan" />)}
        {items.filter((i) => i.kind !== "silo").sort((a, b) => rank(a) - rank(b)).map((i) => draft(i, u))}
        {ghost && ghost.kind !== "silo" && draft(ghost, u, true)}
        {lines[0] !== null && <path d={`M${lines[0]} 0V${-H}`} className="bp-line" strokeWidth={1.3 * u} strokeDasharray={`${5 * u} ${4 * u}`} />}
        {lines[1] !== null && lines[1] > 0 && <path d={`M0 ${-lines[1]}H${W}`} className="bp-line" strokeWidth={1.3 * u} strokeDasharray={`${5 * u} ${4 * u}`} />}
        {show && show.kind !== "silo" && (busy || ghost) && (() => { const y = lowOf(show) + show.hei / 2; return <g pointerEvents="none"><path d={`M0 ${-y}H${show.z}M${show.z} 0V${-y}`} className="bp-rule" strokeWidth={1.4 * u} /><Txt u={u} x={show.z / 2} y={-y - 6 * u} size={13} className="bp-dim" textAnchor="middle" strokeWidth={4}>{show.z.toFixed(1)}m</Txt>{canLift(show.kind) && <Txt u={u} x={show.z + 8 * u} y={-y / 2 + 4 * u} size={13} className="bp-dim" strokeWidth={4}>{t("높이 {n}m", { n: show.y.toFixed(1) })}</Txt>}</g>; })()}
        {!tool && items.filter((i) => i.id === sel && canWid(i.kind)).map((i) => <g key={i.id}>{i.wid > 20 * u && (["z0", "z1"] as const).map((e, n) => <g key={e} className="is-flat"><Handle id={i.id} edge={e} u={u} x={i.z + (n ? 1 : -1) * (i.wid / 2 + 7 * u)} y={-(i.y + i.hei / 2)} /></g>)}{i.hei > 14 * u && <Handle id={i.id} edge="y1" u={u} x={i.z} y={-(i.y + i.hei) - 7 * u} />}</g>)}
      </>}
    </Board>
  );
}
