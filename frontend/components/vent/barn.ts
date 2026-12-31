/* 계사 한 층의 모양: 케이지 줄, 팬 자리, 칸 나누기. 3D 그림과 CFD 가 같은 것을 쓴다. 좌표는 앞 끝 x=0, 바닥 y=0, 왼벽 z=0. */
import type { VentSpec, VentStep } from "@/lib/api";
import { Flow } from "./cfd.ts";

export type Spot = { x: number; y: number; z: number; wall: "end" | "left" | "right" };
type Size = Pick<VentSpec, "length" | "width" | "height" | "fans">;

/** 팬 자리: 끝 벽에 가로세로 간격이 고르게. 넘치면 뒤쪽 옆벽으로. 앞에 있는 것부터 켠다 (가운데 → 바깥, 위아래 번갈아) */
export function fanSpots(s: Size, fanMm: number): Spot[] {
  const { length: L, width: W, height: H } = s, D = (fanMm / 1000) * 1.08;
  const cols = Math.max(1, Math.floor((W - 0.3) / D)), rows = Math.max(1, Math.floor((H - 0.2) / D));
  const n = Math.min(s.fans, cols * rows);
  let best = 1, gap = Infinity;
  for (let r = Math.ceil(n / cols); r <= rows; r++) { const g = Math.abs(W / Math.ceil(n / r) - H / r); if (g < gap - 1e-6) { gap = g; best = r; } }
  const out: Spot[] = [];
  let left = n;
  for (let r = 0; r < best; r++) { const c = Math.ceil(left / (best - r)); left -= c; for (let i = 0; i < c; i++) out.push({ x: L, y: ((r + 0.5) * H) / best, z: ((i + 0.5) * W) / c, wall: "end" }); }
  out.sort((a, b) => Math.abs(a.z - W / 2) - Math.abs(b.z - W / 2) || a.y - b.y);
  for (let i = 0; out.length < s.fans; i++) for (const wall of ["left", "right"] as const) if (out.length < s.fans) out.push({ x: L - D * (Math.floor(i / rows) + 0.7), y: ((i % rows) + 0.5) * (H / rows), z: wall === "left" ? 0 : W, wall });
  return out;
}

export function cageRows(s: VentSpec) {
  const cage = s.housing === "cage", rows = cage ? Math.max(1, Math.round((s.width - 1.2) / 2.9)) : 1;
  const wide = cage ? Math.min(1.7, (s.width - 1.2) / rows - 1) : s.width - 1;
  return { rows, wide, at: Array.from({ length: rows }, (_, r) => ((r + 0.5) * s.width) / rows), y0: cage ? 0.25 : 0, y1: cage ? 0.25 + s.height * 0.82 : 0.35, x0: s.length * 0.07, x1: s.length * 0.93, tiers: cage ? s.tiers : 1 };
}

const RHO = 1.2, CP = 1006, HFG = 2.45e6, CO2 = 0.185;
const over = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));
export const psat = (t: number) => 610.94 * Math.exp((17.625 * t) / (t + 243.04));
export const rhOf = (t: number, w: number) => Math.min(100, (100 * ((w * 101325) / (0.622 + w))) / psat(t));
const wOf = (t: number, rh: number) => { const p = (psat(t) * rh) / 100; return (0.622 * p) / (101325 - p); };
/** 닭 (총열, 현열) — backend services/ventilation.py 의 shares 와 같은 식 */
const shares = (cage: boolean, t0: number) => { const t = Math.max(0, Math.min(40, t0)), k = 1000 + 20 * (20 - t); return [k / 1000, Math.max(0, cage ? 0.67 * k - 9.8e-8 * t ** 6 : 0.64 * k - 0.24 * t * t) / 1000]; };

/** 서버가 준 한 시각의 조건 (backend _pack 의 bc) */
export function readBc(b: number[]) {
  return { to: b[0], wo: b[1], ts: b[2], ws: b[3], tsa: b[4], q: b[5], leak: b[6], base: b[7], floorW: b[8], steelW: b[9], low: { q: b[10], t: b[11], w: b[12], c: b[13] }, top: { q: b[14], t: b[15], w: b[16], c: b[17] }, heatLow: b[18], heatTop: b[19] };
}

export type House = { flow: Flow; feed: () => void; until: number; heatIn: () => number; heatOut: () => number };

/** 격자와 경계조건을 세운다. roof: 이 층 위가 지붕인지. fine: 칸 크기 배수 (1 = 길이 1m × 높이 0.28m × 폭 0.5m 안팎) */
export function house(s: VentSpec, st: VentStep, roof: boolean, fanMm: number, fine = 1, from?: Flow): House {
  const { length: L, width: W, height: H } = s, b = readBc(st.bc), cage = s.housing === "cage";
  const bays = Math.max(4, Math.round(L / 3)), nx = Math.round(bays * 3 * fine), ny = Math.max(8, Math.round((H / 0.28) * fine)), nz = Math.max(10, Math.round((W / 0.5) * fine));
  const f = new Flow({ nx, ny, nz, L, H, W }), { dx, dy, dz, vol } = f;
  const [, , , T, X, C] = f.f, side = !st.end;

  // 케이지: 칸에서 케이지가 차지하는 몫만큼 저항과 열을 준다
  const g = cageRows(s), fill = new Float32Array(f.n);
  let sum = 0;
  const fx = Array.from({ length: nx }, (_, i) => over(i * dx, (i + 1) * dx, g.x0, g.x1) / dx), fy = Array.from({ length: ny }, (_, j) => over(j * dy, (j + 1) * dy, g.y0, g.y1) / dy);
  const fz = Array.from({ length: nz }, (_, k) => g.at.reduce((a, z) => a + over(k * dz, (k + 1) * dz, z - g.wide / 2, z + g.wide / 2), 0) / dz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const c = f.at(i, j, k), v = fx[i] * fy[j] * fz[k]; fill[c] = v; sum += v; f.drag[c] = 0.5 * v; }

  // 벽과 지붕으로 드나드는 열
  const wall = (c: number, u: number, area: number, t: number) => { const h = (u * area) / (RHO * CP * vol); if (h <= 0) return; f.tw[c] = (f.tw[c] * f.ua[c] + t * h) / (f.ua[c] + h); f.ua[c] += h; };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { wall(f.at(0, j, k), s.u_wall, dy * dz, b.to); wall(f.at(nx - 1, j, k), s.u_wall, dy * dz, b.to); }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { wall(f.at(i, j, 0), s.u_wall, dx * dy, b.to); wall(f.at(i, j, nz - 1), s.u_wall, dx * dy, b.to); }
  if (roof) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) wall(f.at(i, ny - 1, k), s.u_roof, dx * dz, b.tsa);

  // 시작: 빠른 계산의 72칸 값 (평균이 처음부터 맞아 자리 잡는 시간이 짧다)
  if (from && from.n === f.n) for (let q = 0; q < 6; q++) f.f[q].set(from.f[q]);
  const was = from && from.n === f.n;
  let shift = [0, 0, 0];
  if (was) { let m = 0, h = 0; for (let c = 0; c < f.n; c++) { m += T[c] / f.n; h += X[c] / f.n; } shift = [st.cells.reduce((a, x) => a + x, 0) / 72 - m, wOf(st.mean, st.rh) - h, 0]; for (let c = 0; c < f.n; c++) { T[c] += shift[0]; X[c] = Math.max(0, X[c] + shift[1]); } } else {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = f.at(i, j, k), e = Math.min(1, 2 * Math.min((k + 0.5) / nz, 1 - (k + 0.5) / nz)), n = Math.min(11, Math.floor((i / nx) * 12)) * 6 + Math.min(2, Math.floor((j / ny) * 3)) * 2 + (e > 0.5 ? 1 : 0);
      T[c] = st.cells[n]; X[c] = wOf(st.cells[n], st.cells_rh[n]); C[c] = st.co2;
    }
  }
  f.tref = st.mean;

  // 드나드는 공기
  const out = { t: b.to, w: b.wo, c: 420 }, fresh = side ? out : { t: b.ts, w: b.ws, c: 420 };
  const up = (p: typeof b.low, floor: boolean) => {
    if (Math.abs(p.q) < 1e-4) return;
    const half = Math.max(1, Math.round(Math.max(0.5, s.shaft_area / 2) / (dx * dz))), ends = [Math.max(1, Math.round(1.5 / dx)), nx - 1 - Math.max(1, Math.round(1.5 / dx))];
    const enter = floor ? p.q > 0 : p.q < 0, v = Math.abs(p.q) / Math.max(0.5, s.shaft_area);
    for (const i of ends) for (let n = 0; n < half; n++) { const k = Math.max(0, Math.min(nz - 1, Math.floor(nz / 2) + (n % 2 ? 1 : -1) * Math.ceil(n / 2))); f.port(floor ? 2 : 3, i, floor ? 0 : ny - 1, k, ((enter ? 1 : -1) * Math.abs(p.q)) / (2 * half), { t: p.t, w: p.w, c: p.c, u: [0, floor ? v : -v, 0] }); }
  };
  up(b.low, true); up(b.top, false);
  const extra = Math.max(0, b.top.q) + Math.max(0, -b.low.q) - Math.max(0, b.low.q) - Math.max(0, -b.top.q);
  const main = Math.max(0, b.q - b.leak + extra), leak = b.q + extra - main;
  for (const w of [4, 5]) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) f.port(w, i, j, w === 4 ? 0 : nz - 1, leak / (2 * nx * ny), out);
  if (side) {
    // 측벽 입기창: 3m 마다 하나, 처마 바로 아래에서 천장 쪽으로 비스듬히
    const area = Math.max(0.05, (s.side_area * st.opening) / 100), v = main / (0.62 * area), j = Math.min(ny - 2, Math.round((0.88 * H) / dy)), cells: number[] = [];
    for (let n = 0; n < bays; n++) { const x = ((n + 0.5) * L) / bays, w = L / bays / 6, one = Math.floor(x / dx), before = cells.length; for (let i = 0; i < nx; i++) if (Math.abs((i + 0.5) * dx - x) < w) cells.push(i); if (cells.length === before) cells.push(one); }
    for (const i of cells) { f.port(4, i, j, 0, main / (2 * cells.length), { ...fresh, u: [0, v * 0.26, v * 0.966] }); f.port(5, i, j, nz - 1, main / (2 * cells.length), { ...fresh, u: [0, v * 0.26, -v * 0.966] }); }
  } else {
    const j0 = Math.round(ny * 0.06), j1 = Math.round(ny * 0.88), many = (j1 - j0) * nz, face = many * dy * dz, v = Math.max(main / face, main / (0.62 * Math.max(1, (s.inlet_area * st.opening) / 100)));
    for (let k = 0; k < nz; k++) for (let j = j0; j < j1; j++) f.port(0, 0, j, k, main / many, { ...fresh, u: [v, 0, 0] });
  }
  // 도는 팬이 있는 칸으로 빠져나간다
  const on = fanSpots(s, fanMm).slice(0, Math.max(1, Math.ceil(st.fans))), D = fanMm / 1000;
  for (const p of on) {
    const hit: [number, number][] = [], end = p.wall === "end", na = end ? nz : nx, da = end ? dz : dx, pa = end ? p.z : p.x;
    for (let j = 0; j < ny; j++) for (let a = 0; a < na; a++) if (Math.hypot((a + 0.5) * da - pa, (j + 0.5) * dy - p.y) < D / 2) hit.push([a, j]);
    if (!hit.length) hit.push([Math.min(na - 1, Math.floor(pa / da)), Math.min(ny - 1, Math.floor(p.y / dy))]);
    for (const [a, j] of hit) f.port(end ? 1 : p.wall === "left" ? 4 : 5, end ? nx - 1 : a, j, end ? a : p.wall === "left" ? 0 : nz - 1, -b.q / on.length / hit.length);
  }

  const unit = 1 / (RHO * CP * vol), ground = ((b.floorW + b.heatLow) * unit) / (nx * nz), sky = (b.heatTop * unit) / (nx * nz);
  const feed = () => {
    const t = f.f[3];
    for (let c = 0; c < f.n; c++) {
      const v = fill[c] / sum;
      if (!v) { f.heat[c] = 0; continue; }
      const [tot, sen] = shares(cage, t[c]);
      f.heat[c] = (b.base * sen + b.steelW) * v * unit;
      f.wet[c] = (b.base * Math.max(0.05, tot - sen) * v) / HFG / RHO / vol;
      f.gas[c] = (b.base * tot * v * CO2) / 3.6 / vol;
    }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { f.heat[f.at(i, 0, k)] += ground; f.heat[f.at(i, ny - 1, k)] += sky; }
  };
  feed();
  const heatIn = () => { let a = 0; for (let c = 0; c < f.n; c++) a += f.heat[c] / unit; return a; };
  const heatOut = () => { const t = f.averaged ? f.mean[3] : f.f[3]; let a = 0; for (let c = 0; c < f.n; c++) a += (f.ua[c] * (t[c] - f.tw[c])) / unit; for (const o of f.outs) a += RHO * CP * o.q * t[o.cell]; for (const o of f.inflows) a -= RHO * CP * o.q * o.t; return a; };
  return { flow: f, feed, heatIn, heatOut, until: Math.max(100, Math.min(240, ((1.2 * L * W * H) / Math.max(1, b.q)))) };
}

/** 그림에 쓰는 값의 격자. 값은 칸 가운데 */
export type Field = { nx: number; ny: number; nz: number; temp: Float32Array; rh: Float32Array; speed: Float32Array; co2: Float32Array; u: Float32Array; v: Float32Array; w: Float32Array; bird: Uint8Array; real: boolean };
export type Report = { key: string; field: Field; progress: number; done: boolean; cells: number; lo: number; hi: number; avg: number; gap: number };

export function fieldOf(h: House): { field: Field; lo: number; hi: number; avg: number } {
  const f = h.flow, m = f.averaged ? f.mean : f.f, n = f.n, z = () => new Float32Array(n);
  const out: Field = { nx: f.m.nx, ny: f.m.ny, nz: f.m.nz, temp: Float32Array.from(m[3]), rh: z(), speed: z(), co2: Float32Array.from(m[5]), u: Float32Array.from(m[0]), v: Float32Array.from(m[1]), w: Float32Array.from(m[2]), bird: new Uint8Array(n), real: true };
  const birds: number[] = [];
  for (let c = 0; c < n; c++) { out.rh[c] = rhOf(m[3][c], m[4][c]); out.speed[c] = Math.sqrt(m[0][c] ** 2 + m[1][c] ** 2 + m[2][c] ** 2); if (f.drag[c] > 0.2) { out.bird[c] = 1; birds.push(m[3][c]); } }
  birds.sort((a, b) => a - b);
  return { field: out, lo: birds[Math.floor(birds.length * 0.01)] ?? 0, hi: birds[Math.floor(birds.length * 0.99)] ?? 0, avg: birds.reduce((a, b) => a + b, 0) / Math.max(1, birds.length) };
}

/** CFD 가 끝나기 전이나 재생하는 동안 쓰는 72칸 값 */
export function quickField(st: VentStep): Field {
  const nx = 24, ny = 6, nz = 8, n = nx * ny * nz, z = () => new Float32Array(n), o: Field = { nx, ny, nz, temp: z(), rh: z(), speed: z(), co2: z(), u: z(), v: z(), w: z(), bird: new Uint8Array(n).fill(1), real: false };
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
    const q = (i >> 1) * 6 + (j >> 1) * 2 + (k > 1 && k < 6 ? 1 : 0);
    o.temp[c] = st.cells[q]; o.rh[c] = st.cells_rh[q]; o.co2[c] = st.co2; o.u[c] = o.speed[c] = st.end ? st.v : (st.v * (i + 0.5)) / nx;
  }
  return o;
}
