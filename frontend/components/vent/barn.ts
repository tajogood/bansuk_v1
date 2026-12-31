/* 계사 한 층의 모양: 케이지 줄, 팬 자리, 칸 나누기. 3D 그림과 CFD 가 같은 것을 쓴다. 좌표는 앞 끝 x=0, 바닥 y=0, 왼벽 z=0. */
import type { VentSpec, VentStep } from "@/lib/api";
import { even, Flow, graded, type Model } from "./cfd.ts";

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

/** 한 공간인 여러 층을 높은 계사 하나로 본 것. levels: 층수, hens: 층마다 수수, deck: 층 바닥의 모양 */
export type Barn = VentSpec & { levels: number; hens: number[]; deck: "none" | "walk" | "side" };
export const isShared = (s: VentSpec) => s.floors > 1 && s.floor_kind !== "sealed";
export function barnOf(s: VentSpec): Barn {
  if (!isShared(s)) return { ...s, levels: 1, hens: [s.birds], deck: "none" };
  const n = s.floors, hens = Array.from({ length: n }, (_, f) => s.floor_birds?.[f] ?? s.birds);
  return { ...s, height: s.height * n, fans: s.fans * n, side_area: s.side_area * n, inlet_area: s.inlet_area * n, pad_area: s.pad_area * n, birds: hens.reduce((a, b) => a + b, 0), floors: 1, levels: n, hens, deck: s.floor_kind === "side" ? "side" : "walk" };
}

/** 층이 여럿이면 층마다 고르게 달고, 켜는 차례는 층을 돌아가며 */
export function spotsOf(s: Barn, fanMm: number): Spot[] {
  if (s.levels === 1) return fanSpots(s, fanMm);
  const h = s.height / s.levels, one = fanSpots({ ...s, height: h, fans: s.fans / s.levels }, fanMm);
  return one.flatMap((p) => Array.from({ length: s.levels }, (_, f) => ({ ...p, y: p.y + f * h })));
}

/** 케이지 줄과 높이. bands: 층마다 [아래, 위]. 양옆 바닥 구조면 가운데를 비우고 양옆에만 둔다 */
export function cageRows(s: Barn) {
  const cage = s.housing === "cage", W = s.width, h = s.height / s.levels, gap = s.deck === "side" ? Math.min(W - 2, s.void_width) : 0;
  const lay = (from: number, w: number) => { const n = cage ? Math.max(1, Math.round((w - (gap ? 0.6 : 1.2)) / 2.9)) : 1, wide = cage ? Math.max(0.6, Math.min(1.7, (w - (gap ? 0.6 : 1.2)) / n - 1)) : w - (gap ? 0.4 : 1); return { wide, at: Array.from({ length: n }, (_, r) => from + ((r + 0.5) * w) / n) }; };
  const side = (W - gap) / 2, parts = gap ? [lay(0, side), lay(W - side, side)] : [lay(0, W)];
  const at = parts.flatMap((p) => p.at), wide = parts[0].wide;
  return { at, wide, side, gap, bands: Array.from({ length: s.levels }, (_, f): [number, number] => (cage ? [f * h + 0.25, f * h + 0.25 + h * 0.82] : [f * h, f * h + 0.35])), x0: s.length * 0.07, x1: s.length * 0.93, tiers: cage ? s.tiers : 1 };
}

/** 층 바닥이 폭 방향 [a,b] 구간을 얼마나 뚫어 두는지 (0 막힘 ~ 1 없음) */
export function deckOpen(s: Barn, a: number, b: number): number {
  const g = cageRows(s), w = b - a;
  if (s.deck === "side") return over(a, b, g.side, s.width - g.side) / w;
  const cages = g.at.reduce((x, z) => x + over(a, b, z - g.wide / 2, z + g.wide / 2), 0) / w; // 케이지는 층을 지나 이어지고 바닥은 복도에만
  return cages + (1 - cages) * (s.deck_open / 100);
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

export type House = { flow: Flow; feed: () => void; until: number; levels: number; gap: () => number };

/** 해석 해상도. fine: 길이 1m 을 1 로 본 촘촘함, wall: 벽 쪽을 얼마나 더 잘게 나누는지 */
export const GRIDS = [{ fine: 0.7, wall: 0.4 }, { fine: 1, wall: 0.7 }, { fine: 1.4, wall: 0.9 }, { fine: 2, wall: 1 }] as const;
export function meshOf(s: Barn, level: number): [number[], number[], number[]] {
  const { fine, wall } = GRIDS[level], bays = Math.max(4, Math.round(s.length / 3));
  return [even(Math.round(bays * 3 * fine), s.length), Array.from({ length: s.levels }, () => graded(Math.max(8, Math.round((s.height / s.levels / 0.28) * fine)), s.height / s.levels, wall)).flat(), graded(Math.max(10, Math.round((s.width / 0.5) * fine)), s.width, wall)];
}

/** 격자와 경계조건을 세운다. roof: 이 층 위가 지붕인지. from: 이어 받을 앞선 결과 (다른 격자여도 된다), same: 그 결과가 같은 조건의 것인지 */
export function house(one: VentSpec, st: VentStep, roof: boolean, fanMm: number, level = 1, model: Model = "rng", from?: Flow, same = false): House {
  const s = barnOf(one), { length: L, width: W, height: H } = s, tall = H / s.levels, storeys = Array.from({ length: s.levels }, (_, q) => q * tall), b = readBc(st.bc), cage = s.housing === "cage", side = !st.end;
  const f = new Flow(...meshOf(s, level)), { nx, ny, nz, dx, dy, dz, ex, ey, ez, cx, cy, cz } = f;
  f.model = model;
  const vol = new Float32Array(f.n);
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) vol[c] = dx[i] * dy[j] * dz[k];

  // 케이지: 칸에서 케이지가 차지하는 몫만큼 저항과 열을 준다
  const g = cageRows(s), fill = new Float32Array(f.n);
  let sum = 0;
  const most = Math.max(1, ...s.hens), fx = dx.map((d, i) => over(ex[i], ex[i + 1], g.x0, g.x1) / d), part = (j: number, q: number) => over(ey[j], ey[j + 1], ...g.bands[q]) / dy[j];
  const fy = dy.map((_, j) => g.bands.reduce((a, _b, q) => a + part(j, q), 0)), hy = dy.map((_, j) => g.bands.reduce((a, _b, q) => a + (part(j, q) * s.hens[q]) / most, 0)), // 자리와 닭(층마다 수수에 견줘)
     fz = dz.map((d, k) => g.at.reduce((a, z) => a + over(ez[k], ez[k + 1], z - g.wide / 2, z + g.wide / 2), 0) / d);
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) { const v = fx[i] * fy[j] * fz[k]; f.drag[c] = 0.5 * v; fill[c] = fx[i] * hy[j] * fz[k] * vol[c]; sum += fill[c]; }
  for (const y of storeys.slice(1)) f.deck(ey.findIndex((e) => Math.abs(e - y) < 1e-6 * H + 1e-6), dz.map((_, k) => deckOpen(s, ez[k], ez[k + 1])));

  // 벽과 지붕으로 드나드는 열
  const wall = (c: number, u: number, area: number, t: number) => { const h = (u * area) / (RHO * CP * vol[c]); if (h <= 0) return; f.tw[c] = (f.tw[c] * f.ua[c] + t * h) / (f.ua[c] + h); f.ua[c] += h; };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { wall(f.at(0, j, k), s.u_wall, dy[j] * dz[k], b.to); wall(f.at(nx - 1, j, k), s.u_wall, dy[j] * dz[k], b.to); }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { wall(f.at(i, j, 0), s.u_wall, dx[i] * dy[j], b.to); wall(f.at(i, j, nz - 1), s.u_wall, dx[i] * dy[j], b.to); }
  if (roof) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) wall(f.at(i, ny - 1, k), s.u_roof, dx[i] * dz[k], b.tsa);

  // 시작: 앞선 결과가 있으면 이어서, 없으면 빠른 계산의 72칸 값 (평균이 처음부터 맞아 자리 잡는 시간이 짧다)
  const [, , , T, X, C] = f.f;
  f.seed(1, H);
  if (from) f.take(from);
  if (from && from.model !== model) f.seed(1, H);
  if (from && !same) {
    let m = 0, h = 0, a = 0;
    for (let c = 0; c < f.n; c++) { m += T[c] * vol[c]; h += X[c] * vol[c]; a += vol[c]; }
    const dt = st.cells.reduce((p, x) => p + x, 0) / 72 - m / a, dw = wOf(st.mean, st.rh) - h / a;
    for (let c = 0; c < f.n; c++) { T[c] += dt; X[c] = Math.max(0, X[c] + dw); }
  } else if (!from) for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
    const n = Math.min(11, Math.floor((cx[i] / L) * 12)) * 6 + Math.min(2, Math.floor((cy[j] / H) * 3)) * 2 + (Math.min(cz[k], W - cz[k]) > W / 4 ? 1 : 0);
    T[c] = st.cells[n]; X[c] = wOf(st.cells[n], st.cells_rh[n]); C[c] = st.co2;
  }
  f.tref = st.mean;

  // 드나드는 공기: 네모난 구멍 하나를 칸들에 넓이만큼 나눈다
  type Air = { t: number; w: number; c: number; u?: [number, number, number]; size?: number };
  const span = (e: number[], a: number, z: number) => { const o: [number, number][] = []; for (let i = 0; i < e.length - 1; i++) { const x = over(e[i], e[i + 1], a, z); if (x > (z - a) * 1e-6) o.push([i, x]); } return o; };
  const hole = (wallNo: number, a: [number, number], v: [number, number], q: number, air?: Air) => {
    const A = span(wallNo < 2 ? ez : ex, ...a), B = span(wallNo === 2 || wallNo === 3 ? ez : ey, ...v), all = A.reduce((x, y) => x + y[1], 0) * B.reduce((x, y) => x + y[1], 0);
    for (const [m, p] of A) for (const [n, r] of B) { const part = (q * p * r) / all; if (wallNo < 2) f.port(wallNo, wallNo ? nx - 1 : 0, n, m, part, air); else if (wallNo < 4) f.port(wallNo, m, wallNo === 3 ? ny - 1 : 0, n, part, air); else f.port(wallNo, m, n, wallNo === 5 ? nz - 1 : 0, part, air); }
  };
  const out: Air = { t: b.to, w: b.wo, c: 420 }, fresh: Air = side ? out : { t: b.ts, w: b.ws, c: 420 };
  const shaft = (p: typeof b.low, floor: boolean) => {
    if (Math.abs(p.q) < 1e-4) return;
    const area = Math.max(0.5, s.shaft_area), wide = Math.min(W * 0.8, Math.max(0.8, area / 2)), deep = area / 2 / wide, enter = floor ? p.q > 0 : p.q < 0, v = Math.abs(p.q) / area;
    for (const x of [1.5, L - 1.5]) hole(floor ? 2 : 3, [x - deep / 2, x + deep / 2], [W / 2 - wide / 2, W / 2 + wide / 2], ((enter ? 1 : -1) * Math.abs(p.q)) / 2, { t: p.t, w: p.w, c: p.c, u: [0, floor ? v : -v, 0], size: 1 });
  };
  shaft(b.low, true); shaft(b.top, false);
  const extra = Math.max(0, b.top.q) + Math.max(0, -b.low.q) - Math.max(0, b.low.q) - Math.max(0, -b.top.q);
  // 빈 층(팬이 모두 멈춤)은 입기창을 닫으므로 벽 틈으로만 드나든다
  const shut = st.fans <= 0, main = shut ? 0 : Math.max(0, b.q - b.leak + extra), leak = b.q + extra - main;
  for (const w of [4, 5]) hole(w, [0, L], [0, H], leak / 2, out);
  if (shut) for (const w of [4, 5]) hole(w, [0, L], [0, H], -b.q / 2);
  else if (side) {
    // 측벽 입기창: 3m 마다 하나 (폭 1.2m), 처마 바로 아래에서 천장 쪽으로 비스듬히. 열린 틈은 칸보다 좁으므로 실제 분출 속도의 운동량을 싣는다
    const bays = Math.max(4, Math.round(L / 3)), area = Math.max(0.05, (s.side_area * st.opening) / 100), v = main / (0.62 * area), cut = 1 / s.levels, gap = Math.max(0.02, (area * cut) / (2 * bays) / 1.2);
    for (const y of storeys) for (let n = 0; n < bays; n++) for (const w of [4, 5]) { const x = ((n + 0.5) * L) / bays; hole(w, [x - 0.6, x + 0.6], [y + 0.88 * tall - 0.15, y + 0.88 * tall + 0.15], (main * cut) / (2 * bays), { ...fresh, u: [0, v * 0.26, v * (w === 4 ? 0.966 : -0.966)], size: gap }); }
  } else for (const y of storeys) hole(0, [0, W], [y + tall * 0.06, y + tall * 0.88], main / s.levels, { ...fresh, u: [Math.max(main / (W * H * 0.82), main / (0.62 * Math.max(1, (s.inlet_area * st.opening) / 100))), 0, 0], size: 1 });
  // 도는 팬: 날개 지름과 넓이가 같은 네모
  const on = spotsOf(s, fanMm).slice(0, Math.ceil(st.fans)), r = (fanMm / 1000) * 0.443;
  for (const p of on) { const a = p.wall === "end" ? p.z : p.x, lim = p.wall === "end" ? W : L; hole(p.wall === "end" ? 1 : p.wall === "left" ? 4 : 5, [Math.max(0, a - r), Math.min(lim, a + r)], [Math.max(0, p.y - r), Math.min(H, p.y + r)], -b.q / on.length); }

  const unit = 1 / (RHO * CP), feed = () => {
    const t = f.f[3];
    for (let c = 0; c < f.n; c++) {
      const v = sum ? fill[c] / sum / vol[c] : 0;
      if (!v) { f.heat[c] = 0; continue; }
      const [tot, sen] = shares(cage, t[c]);
      f.heat[c] = (b.base * sen + b.steelW) * v * unit;
      f.wet[c] = (b.base * Math.max(0.05, tot - sen) * v) / HFG / RHO;
      f.gas[c] = (b.base * tot * v * CO2) / 3.6;
    }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { f.heat[f.at(i, 0, k)] += ((b.floorW + b.heatLow) * unit) / (L * W * dy[0]); f.heat[f.at(i, ny - 1, k)] += (b.heatTop * unit) / (L * W * dy[ny - 1]); }
  };
  feed();
  const heatIn = () => { let a = 0; for (let c = 0; c < f.n; c++) a += (f.heat[c] * vol[c]) / unit; return a; };
  const heatOut = () => { const t = f.averaged ? f.mean[3] : f.f[3]; let a = 0; for (let c = 0; c < f.n; c++) a += (f.ua[c] * vol[c] * (t[c] - f.tw[c])) / unit; for (const o of f.outs) a += RHO * CP * o.q * t[o.cell]; for (const o of f.inflows) a -= RHO * CP * o.q * o.t; return a; };
  // 든 열과 나간 열의 차이. 닭이 없는 층은 든 열이 거의 없으므로 ㎡당 20W 를 가장 작은 잣대로 둔다
  const gap = () => { const a = heatIn(); return Math.abs(heatOut() - a) / Math.max(Math.abs(a), 20 * L * W); };
  return { flow: f, feed, gap, levels: s.levels, until: Math.max(100, Math.min(240, (1.2 * L * W * H) / Math.max(1, b.q))) };
}

/** 그림에 쓰는 값의 격자. 고른 칸으로 다시 나눠 둔다. 값은 칸 가운데 */
export type Field = { nx: number; ny: number; nz: number; temp: Float32Array; rh: Float32Array; speed: Float32Array; co2: Float32Array; u: Float32Array; v: Float32Array; w: Float32Array; real: boolean };
export type Report = { floors: [number, number, number][]; key: string; field: Field; progress: number; done: boolean; cells: number; lo: number; hi: number; avg: number; gap: number; left: number };

export function fieldOf(h: House): { field: Field; lo: number; hi: number; avg: number; floors: [number, number, number][] } {
  const f = h.flow, m = f.averaged ? f.mean : f.f, nx = Math.min(180, f.nx), ny = Math.min(28 * Math.max(1, Math.round(f.ny / 40)), Math.round(f.ny * 1.4)), nz = Math.min(60, Math.round(f.nz * 1.3)), n = nx * ny * nz, z = () => new Float32Array(n);
  const o: Field = { nx, ny, nz, temp: z(), rh: z(), speed: z(), co2: z(), u: z(), v: z(), w: z(), real: true };
  const w = (c: number[], len: number, k: number) => Array.from({ length: k }, (_, q) => { const x = ((q + 0.5) * len) / k; let i = 0; while (i < c.length - 2 && c[i + 1] < x) i++; return [i, Math.max(0, Math.min(1, (x - c[i]) / (c[i + 1] - c[i])))] as const; });
  const X = w(f.cx, f.ex[f.nx], nx), Y = w(f.cy, f.ey[f.ny], ny), Z = w(f.cz, f.ez[f.nz], nz), sy = f.nx, sz = f.nx * f.ny, into = [o.u, o.v, o.w, o.temp, o.rh, o.co2];
  for (let q = 0; q < 6; q++) {
    const a = m[q], b = into[q];
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
      const [x, tx] = X[i], [y, ty] = Y[j], [zz, tz] = Z[k], p = x + sy * y + sz * zz, l = (s: number) => a[s] + (a[s + 1] - a[s]) * tx;
      const lo = l(p) + (l(p + sy) - l(p)) * ty, hi = l(p + sz) + (l(p + sz + sy) - l(p + sz)) * ty;
      b[c] = lo + (hi - lo) * tz;
    }
  }
  for (let c = 0; c < n; c++) { o.rh[c] = rhOf(o.temp[c], o.rh[c]); o.speed[c] = Math.sqrt(o.u[c] ** 2 + o.v[c] ** 2 + o.w[c] ** 2); }
  // 닭이 있는 칸: 부피로 무게를 주고 양 끝 1%를 뺀다
  const birds: [number, number, number][] = [], lv = h.levels;
  let all = 0, sum = 0;
  for (let c = 0; c < f.n; c++) if (f.drag[c] > 0.2) { const v = f.vol(c); birds.push([m[3][c], v, Math.floor((f.cy[Math.floor(c / f.nx) % f.ny] / f.ey[f.ny]) * lv)]); all += v; sum += v * m[3][c]; }
  birds.sort((a, b) => a[0] - b[0]);
  const cut = (p: number, q = -1) => { const at = q < 0 ? birds : birds.filter((b) => b[2] === q), full = at.reduce((a, b) => a + b[1], 0); let a = 0; for (const [t, v] of at) if ((a += v) >= full * p) return t; return at.length ? at[at.length - 1][0] : 0; };
  return { field: o, floors: Array.from({ length: lv }, (_, q): [number, number, number] => { const at = birds.filter((b) => b[2] === q), v = at.reduce((a, b) => a + b[1], 0); return [cut(0.01, q), cut(0.99, q), at.reduce((a, b) => a + b[0] * b[1], 0) / Math.max(1e-9, v)]; }), lo: cut(0.01), hi: cut(0.99), avg: sum / Math.max(1e-9, all) };
}

/** CFD 가 끝나기 전이나 재생하는 동안 쓰는 72칸 값 */
export function quickField(st: VentStep): Field {
  const nx = 24, ny = 6, nz = 8, n = nx * ny * nz, z = () => new Float32Array(n), o: Field = { nx, ny, nz, temp: z(), rh: z(), speed: z(), co2: z(), u: z(), v: z(), w: z(), real: false };
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
    const q = (i >> 1) * 6 + (j >> 1) * 2 + (k > 1 && k < 6 ? 1 : 0);
    o.temp[c] = st.cells[q]; o.rh[c] = st.cells_rh[q]; o.co2[c] = st.co2; o.u[c] = o.speed[c] = st.end ? st.v : (st.v * (i + 0.5)) / nx;
  }
  return o;
}
