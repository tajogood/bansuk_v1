/* 마우스로 놓고 옮기고 늘리는 계산. 평면도, 단면도, 3D 가 함께 쓴다. 길이는 m, x 앞→팬 쪽, z 왼벽→오른벽, y 바닥→위 */
import type { BarnItem, BarnKind, VentSpec } from "@/lib/api";
import { barnOf, cageRows, r2, wallOf } from "../vent/barn.ts";
import { KIND, make } from "./kinds";

export const PAD = 5; // 사일로를 둘 수 있는 계사 바깥
const snap = (v: number) => r2(Math.round(v * 10) / 10), mid = (a: number, v: number, b: number) => (a > b ? (a + b) / 2 : Math.max(a, Math.min(b, v)));
const ROUND: BarnKind[] = ["sensor", "camera", "fan", "silo"], THIN: BarnKind[] = ["cage", "feed", "water", "light"];
export const canLen = (k: BarnKind) => !ROUND.includes(k);
export const canWid = (k: BarnKind) => !ROUND.includes(k) && !THIN.includes(k);
export const canLift = (k: BarnKind) => !["cage", "feed", "water", "silo"].includes(k);
/** 그림에서 급이·급수라인은 높이가 정해져 있다 */
export const lowOf = (i: BarnItem) => (i.kind === "feed" ? 0.2 : i.kind === "water" ? 0.4 : i.y);

/** 벽 안에 들어오게, 팬은 가까운 벽에 붙게 */
export function hold(s: VentSpec, i: BarnItem, x: number, z: number): { x: number; z: number } {
  const L = s.length, W = s.width;
  if (i.kind === "silo") return { x: snap(mid(-PAD, x, L + PAD)), z: snap(mid(-PAD, z, W + PAD)) };
  if (i.kind === "fan") { const w = wallOf(s, x, z); return w === "end" ? { x: L, z: snap(mid(i.wid / 2, z, W - i.wid / 2)) } : { x: snap(mid(i.wid / 2, x, L - i.wid / 2)), z: w === "left" ? 0 : W }; }
  const a = Math.min(i.len, L) / 2, b = Math.min(i.wid, W) / 2;
  return { x: r2(mid(a, x, L - a)), z: r2(mid(b, z, W - b)) };
}
export const lift = (s: VentSpec, i: BarnItem, y: number) => snap(mid(0, y, s.height - Math.min(i.hei, s.height)));

/** 맞출 만한 자리(가운데, 통로 가운데, 다른 물건과 나란히)에 붙인다. 붙은 줄을 함께 돌려준다 */
export function near(v: number, list: number[], tol: number): [number, number | null] {
  const k = list.reduce<number | null>((a, x) => (Math.abs(x - v) < tol && (a === null || Math.abs(x - v) < Math.abs(a - v)) ? x : a), null);
  return k === null ? [snap(v), null] : [r2(k), k];
}
export function marks(s: VentSpec, items: BarnItem[], kind: BarnKind, id: string | null) {
  const g = cageRows(barnOf({ ...s, floors: 1, items })), rest = items.filter((i) => i.id !== id && i.kind !== "silo" && i.kind !== "fan"), dot = ["device", "etc"].includes(KIND[kind].group);
  return {
    x: [s.length / 2, ...rest.filter((i) => i.kind === kind || (dot && KIND[i.kind].group === "device")).map((i) => i.x)],
    z: [s.width / 2, ...(kind === "cage" ? [] : g.lanes.map(([a, b]) => (a + b) / 2)), ...rest.filter((i) => i.kind !== "cage" && i.kind !== "door").map((i) => i.z)],
    y: [0, ...(s.housing === "cage" ? Array.from({ length: g.tiers }, (_, t) => g.bands[0][0] + g.pitch * (t + 0.5)) : []), ...rest.filter((i) => i.kind === kind).map((i) => i.y + i.hei / 2)],
  };
}

export type Edge = "x0" | "x1" | "z0" | "z1" | "y1";
/** 끝의 네모를 끌어 길이·폭·높이를 바꾼다. 맞은편 끝은 그대로 */
export function stretch(s: VentSpec, i: BarnItem, e: Edge, v: number): Partial<BarnItem> {
  const p = snap(v);
  if (e === "y1") return { hei: r2(mid(0.1, p - i.y, s.height - i.y)) };
  const along = e[0] === "x", c = along ? i.x : i.z, n = (along ? i.len : i.wid) / 2, size = along ? s.length : s.width;
  const a = e[1] === "0" ? mid(0, p, c + n - 0.1) : c - n, b = e[1] === "1" ? mid(c - n + 0.1, p, size) : c + n;
  return along ? { x: r2((a + b) / 2), len: r2(b - a) } : { z: r2((a + b) / 2), wid: r2(b - a) };
}

/** 누른 곳(a)에서 뗀 곳(b)까지 끌어 새로 놓는 물건. 끌지 않았으면 처음 크기로 놓는다 */
export function draw(s: VentSpec, kind: BarnKind, a: [number, number] | null, b: [number, number], y?: number): BarnItem {
  const i = { ...make(kind, s, 0), x: b[0], z: b[1] }, c = KIND[kind];
  if (kind === "cage") { const g = cageRows(barnOf({ ...s, items: undefined })); i.y = r2(g.bands[0][0]); i.wid = r2(g.wide); i.hei = r2(g.bands[0][1] - g.bands[0][0]); }
  const dx = a ? Math.abs(b[0] - a[0]) : 0, dz = a ? Math.abs(b[1] - a[1]) : 0;
  if (c.len === "long") { if (a && dx > 1) { i.x = (a[0] + b[0]) / 2; i.len = r2(dx); i.z = a[1]; } else i.x = s.length / 2; }
  else if (kind === "egg" || kind === "wall") { if (a && dz > 0.5) { i.z = (a[1] + b[1]) / 2; i.wid = r2(dz); i.x = a[0]; } }
  else if (kind === "box" && a && dx > 0.5 && dz > 0.5) { i.x = (a[0] + b[0]) / 2; i.z = (a[1] + b[1]) / 2; i.len = r2(dx); i.wid = r2(dz); }
  if (y !== undefined && canLift(kind) && c.y > 0) i.y = lift(s, i, y - i.hei / 2);
  return { ...i, ...hold(s, i, i.x, i.z) };
}
