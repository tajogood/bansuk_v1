/* 계사 한 층의 모양: 케이지 줄, 팬 자리, 칸 나누기. 3D 그림과 CFD 가 같은 것을 쓴다. 좌표는 앞 끝 x=0, 바닥 y=0, 왼벽 z=0. */
import type { BarnItem, VentSpec, VentStep } from "@/lib/api";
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
/** 복도에만 바닥이 있는 구조는 케이지에만 있다 (평사의 층은 바닥이 다 있거나 양옆에만 있다) */
export const isShared = (s: VentSpec) => s.floors > 1 && (s.floor_kind === "side" || (s.floor_kind === "walk" && s.housing === "cage"));
export function barnOf(s: VentSpec): Barn {
  if (!isShared(s)) return { ...s, levels: 1, hens: [s.birds], deck: "none" };
  const n = s.floors, hens = Array.from({ length: n }, (_, f) => s.floor_birds?.[f] ?? s.birds);
  return { ...s, height: s.height * n, fans: s.fans * n, side_area: s.side_area * n, inlet_area: s.inlet_area * n, pad_area: s.pad_area * n, birds: hens.reduce((a, b) => a + b, 0), floors: 1, levels: n, hens, deck: s.floor_kind === "side" ? "side" : "walk" };
}

/** 팬을 달 벽: 뒤끝이나 옆벽 가운데 가까운 쪽 */
export const wallOf = (s: Pick<VentSpec, "length" | "width">, x: number, z: number): Spot["wall"] => { const d = [s.length - x, z, s.width - z], k = d.indexOf(Math.min(...d)); return (["end", "left", "right"] as const)[k]; };

/** 층이 여럿이면 층마다 고르게 달고, 켜는 차례는 층을 돌아가며 */
export function spotsOf(s: Barn, fanMm: number): Spot[] {
  const mine = s.items?.filter((i) => i.kind === "fan") ?? [];
  if (mine.length) { // 직접 놓은 팬: 가장 가까운 벽에 붙는다. 켜는 차례는 놓은 차례
    const h = s.height / s.levels, one = mine.map((i): Spot => { const w = wallOf(s, i.x, i.z); return { x: w === "end" ? s.length : i.x, y: i.y + i.hei / 2, z: w === "end" ? i.z : w === "left" ? 0 : s.width, wall: w }; });
    return one.flatMap((p) => Array.from({ length: s.levels }, (_, f) => ({ ...p, y: p.y + f * h })));
  }
  if (s.levels === 1) return fanSpots(s, fanMm);
  const h = s.height / s.levels, one = fanSpots({ ...s, height: h, fans: s.fans / s.levels }, fanMm);
  return one.flatMap((p) => Array.from({ length: s.levels }, (_, f) => ({ ...p, y: p.y + f * h })));
}

/** 케이지 앞으로 나온 급이통과 달걀받이 m */
const OUT = 0.14;
/** 단면(폭 × 높이)에서의 네모. q: 몇 층 */
export type Box = { z0: number; z1: number; y0: number; y1: number; q: number; x0: number; x1: number; r?: number; id?: string };
export type Row = { z: number; x0: number; x1: number; id?: string };
/** 계사 안 구조물. 3D 그림, 단면 그림, CFD 가 모두 이것을 쓴다.
    cages: 케이지(닭 자리), belts: 케이지 밑 분뇨벨트, nests: 산란상, perches: 횃대, litter: 바닥 닭 자리, feeders: 급이라인, waters: 급수라인, solids: 칸막이 따위, aisle: 가장 좁은 통로 폭 m, lanes: 통로마다 [왼, 오른]
    at: 줄의 가운데 z, wide: 줄의 폭, bands: 층마다 케이지가 있는 높이 */
export function cageRows(s: Barn) {
  const cage = s.housing === "cage", A = cage && s.cage_form === "a", W = s.width, h = s.height / s.levels, gap = s.deck === "side" ? Math.min(W - 2, s.void_width) : 0;
  const T = cage ? s.tiers : 1, side = (W - gap) / 2, parts = gap ? [[0, side], [W - side, side]] : [[0, W]], w0 = parts[0][1];
  // 치수의 근거. 직립식: 케이지 깊이 60cm, 단 간격 56~59cm, 급이통까지 한 줄 141~156cm, 통로 85~100cm (축산기술연구소 직립식 케이지 계사, 케이지 제조사 제원).
  // 계단식: 깊이 35~42cm, 3단 폭 2.1m·높이 1.5m, 4단 폭 2.4m·높이 1.95m (제조사 제원)에 맞춘 단 간격 45cm, 단마다 24cm 물러남
  const deep = A ? 0.4 : 0.6, back = A ? 0 : 0.03, full = 2 * (deep + back) + (A ? 0.48 * (T - 1) : 0), lane = 0.95 + 2 * OUT;
  const n = !cage ? 1 : s.rows ? Math.max(1, Math.round(s.rows / parts.length)) : Math.max(1, Math.floor((w0 - lane) / (full + lane) + 0.15));
  const far: [number, number] = [s.length * (cage ? 0.05 : 0.02), s.length * (cage ? 0.95 : 0.98)], my = (k: string) => s.items!.filter((i) => i.kind === k).sort((a, b) => a.z - b.z), ends = (i: { x: number; len: number }): [number, number] => [Math.max(0, i.x - i.len / 2), Math.min(s.length, i.x + i.len / 2)];
  const wide = !cage ? w0 : s.items ? full : Math.max(0.6, Math.min(full, (w0 - (0.6 + 2 * OUT) * (n + 1)) / n)), room = cage ? (w0 - n * wide) / (n + 1) : 0;
  const rows: Row[] = !cage ? [] : s.items ? my("cage").map((i) => ({ z: i.z, x0: ends(i)[0], x1: ends(i)[1], id: i.id })) : parts.flatMap(([from]) => Array.from({ length: n }, (_, r) => ({ z: from + room * (r + 1) + wide * (r + 0.5), x0: far[0], x1: far[1] })));
  const at = rows.map((r) => r.z), sides = [0, ...at.flatMap((z) => [z - wide / 2, z + wide / 2]), W], lanes = sides.reduce<[number, number][]>((a, v, i) => (i % 2 ? a : [...a, [v, sides[i + 1]]]), []).filter(([a, b]) => b - a > 0.3);
  const between = at.slice(1).map((z, i) => z - at[i] - wide), aisle = cage ? Math.max(0, (between.length ? Math.min(...between) : room) - 2 * OUT) : 0;
  const base = A ? 0.15 : 0.18, pitch = Math.min(A ? 0.45 : 0.59, (h - base - 0.15) / T), d = Math.min(deep, wide / 2 - back), step = A && T > 1 ? (wide / 2 - d) / (T - 1) : 0;
  const cages: Box[] = [], belts: { y: number; z0: number; z1: number; q: number; x0: number; x1: number }[] = [], nests: Box[] = [], perches: Box[] = [], litter: Box[] = [], feeders: Row[] = [], waters: Row[] = [];
  const bands = Array.from({ length: s.levels }, (_, q): [number, number] => (cage ? [q * h + base, q * h + base + pitch * T] : [q * h, q * h + 0.35]));
  for (let q = 0; q < s.levels; q++) for (const [r, { z, x0, x1 }] of rows.entries()) for (let t = 0; t < T; t++) {
    const y0 = bands[q][0] + pitch * t;
    // 계단식: 위 단일수록 가운데로 물러난다. 직립식: 같은 자리에 쌓이고 단마다 밑에 벨트가 있다
    const out = wide / 2 - step * t;
    cages.push({ z0: z - out, z1: z - out + d, y0, y1: y0 + pitch, q, x0, x1, r }, { z0: z + out - d, z1: z + out, y0, y1: y0 + pitch, q, x0, x1, r });
    if (!A) belts.push({ y: y0, z0: z - wide / 2, z1: z + wide / 2, q, x0, x1 });
  }
  const [x0, x1] = far, P = { x0, x1 };
  if (s.items) for (let q = 0; q < s.levels; q++) {
    const y = q * h, box = (i: { id: string; x: number; z: number; y: number; len: number; wid: number; hei: number }): Box => ({ z0: Math.max(0, i.z - i.wid / 2), z1: Math.min(W, i.z + i.wid / 2), y0: y + i.y, y1: y + i.y + i.hei, q, x0: ends(i)[0], x1: ends(i)[1], id: i.id });
    if (!cage) { nests.push(...my("nest").map(box)); perches.push(...my("perch").map(box)); for (const [from, w] of parts) litter.push({ z0: from, z1: from + w, y0: y, y1: y + 0.35, q, ...P }); }
    if (!q) for (const [k, into] of [["feed", feeders], ["water", waters]] as const) into.push(...my(k).map((i) => ({ z: i.z, x0: ends(i)[0], x1: ends(i)[1], id: i.id })));
  } else if (!cage) for (let q = 0; q < s.levels; q++) for (const [from, w] of parts) {
    const left = from < 1e-6, right = from + w > W - 1e-6, room = w > 5, y = q * h, nw = 1.3, pw = 1.6;
    let a = from, b = from + w;
    if (room && left && s.nests !== "none") { nests.push({ z0: a, z1: a + nw, y0: y + 0.5, y1: y + 1.5, q, ...P }); a += nw; }
    if (room && right && s.nests === "both") { nests.push({ z0: b - nw, z1: b, y0: y + 0.5, y1: y + 1.5, q, ...P }); b -= nw; }
    if (room && s.perch) { if (right) { perches.push({ z0: b - pw, z1: b, y0: y + 0.7, y1: y + 1.05, q, ...P }); b -= pw; } else { perches.push({ z0: a, z1: a + pw, y0: y + 0.7, y1: y + 1.05, q, ...P }); a += pw; } }
    litter.push({ z0: a, z1: b, y0: y, y1: y + 0.35, q, ...P });
    if (!q) { const k = Math.max(1, Math.round((b - a) / 4)), zs = Array.from({ length: k }, (_, i) => a + ((i + 0.5) * (b - a)) / k); feeders.push(...zs.map((z) => ({ z, ...P }))); waters.push(...zs.slice(1).map((z, i) => ({ z: (z + zs[i]) / 2, ...P }))); }
  }
  // 막는 것: 칸막이와 그 밖의 구조물
  const solids: Box[] = (s.items ?? []).filter((i) => i.kind === "wall" || i.kind === "box").map((i) => ({ z0: Math.max(0, i.z - i.wid / 2), z1: Math.min(W, i.z + i.wid / 2), y0: i.q * h + i.y, y1: i.q * h + i.y + i.hei, q: i.q, x0: ends(i)[0], x1: ends(i)[1], id: i.id }));
  // 높이 쌓은 직립식은 4단마다 통로에 구멍 난 발판이 있다 (축산 시설기준: 3~5단마다 고정식 복도)
  const walks = cage && !A && T > 5 ? Array.from({ length: s.levels }, (_, q) => Array.from({ length: Math.ceil(T / 4) - 1 }, (_, k) => bands[q][0] + pitch * 4 * (k + 1))).flat() : [];
  return { at, rows, lanes, wide, side, gap, bands, aisle, pitch, step, walks, cages, belts, nests, perches, litter, feeders, waters, solids, x0, x1, tiers: T, stair: A };
}

/** 케이지 한 단의 옆모습. 점은 [높이, z]. out: 앞이 보는 쪽(±1). 바닥은 7° 기울어 달걀이 앞의 받이로 구른다 */
type Line = [number, number][];
export function profile(g: ReturnType<typeof cageRows>, c: Box, out: number) {
  const edge = out > 0 ? c.z1 : c.z0, d = c.z1 - c.z0, y = c.y0 + (g.stair ? 0.04 : Math.min(0.14, g.pitch * 0.24)), top = c.y1 - 0.015, tall = top - y, up = d * 0.123, P = (h: number, inside: number): [number, number] => [h, edge - out * inside];
  const front: Line = [P(y, 0), P(top, 0)], lid: Line = [P(top, 0), P(top, d)], back: Line = [P(top, d), P(y + up, d)], floor: Line = [P(y + up, d), P(y, 0)];
  const tray: Line = [P(y, 0), P(y - 0.016, -0.125), P(y + 0.03, -OUT)], eggs: Line = [P(y + 0.006, -0.015), P(y - 0.007, -0.11)], trough: Line = [P(y + tall * 0.56, -0.008), P(y + tall * 0.32, -0.03), P(y + tall * 0.3, -0.075), P(y + tall * 0.52, -0.125)];
  // 계단식: 위 단의 분뇨가 아래 단에 떨어지지 않게 겹친 자리에 댄 비스듬한 판
  const board: Line | null = g.stair && g.step && g.step < d ? [P(c.y0 + 0.028, 0), P(c.y0 - 0.02, d - g.step + 0.03)] : null;
  return { front, lid, back, floor, tray, eggs, trough, board: c.y0 > g.bands[c.q][0] + 0.01 ? board : null, y, d, edge };
}

/** 층 바닥이 폭 방향 [a,b] 구간을 얼마나 뚫어 두는지 (0 막힘 ~ 1 없음) */
export function deckOpen(s: Barn, a: number, b: number): number {
  const g = cageRows(s), w = b - a;
  if (s.deck === "side") return over(a, b, g.side, s.width - g.side) / w;
  const cages = g.at.reduce((x, z) => x + over(a, b, z - g.wide / 2, z + g.wide / 2), 0) / w; // 케이지는 층을 지나 이어지고 바닥은 복도에만
  return cages + (1 - cages) * (s.deck_open / 100);
}

/** 여러 자리(cuts)에 칸 가장자리가 꼭 맞게 나눈다. 칸은 size 에 가깝게 */
function fitted(cuts: number[], len: number, size: number): number[] {
  const e = [0, ...cuts.filter((x) => x > 1e-6 && x < len - 1e-6), len].sort((a, b) => a - b).filter((x, i, l) => !i || x - l[i - 1] > 0.12);
  e[e.length - 1] = len;
  return e.slice(1).flatMap((x, i) => { const w = x - e[i], n = Math.max(1, Math.round(w / size)); return even(n, w); });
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

export type House = { flow: Flow; feed: () => void; until: number; levels: number; place: Float32Array; gap: () => number };

/** 해석 해상도. fine: 길이 1m 을 1 로 본 촘촘함, wall: 벽 쪽을 얼마나 더 잘게 나누는지 */
export const GRIDS = [{ fine: 0.7, wall: 0.4 }, { fine: 1, wall: 0.7 }, { fine: 1.4, wall: 0.9 }, { fine: 2, wall: 1 }] as const;
export function meshOf(s: Barn, level: number): [number[], number[], number[]] {
  const { fine, wall } = GRIDS[level], bays = Math.max(4, Math.round(s.length / 3)), xs = even(Math.round(bays * 3 * fine), s.length), h = s.height / s.levels, storey = Array.from({ length: s.levels });
  if (s.housing !== "cage") return [xs, storey.map(() => graded(Math.max(8, Math.round((h / 0.28) * fine)), h, wall)).flat(), graded(Math.max(10, Math.round((s.width / 0.5) * fine)), s.width, wall)];
  // 케이지: 단과 통로의 경계에 칸을 맞춘다
  const g = cageRows(s), tiers = Array.from({ length: g.tiers + 1 }, (_, t) => g.bands[0][0] + g.pitch * t), zs = g.at.flatMap((z) => [z - g.wide / 2, z, z + g.wide / 2]);
  return [xs, storey.map(() => fitted(tiers, h, 0.32 / fine)).flat(), fitted(zs, s.width, 0.5 / fine)];
}

/** 격자와 경계조건을 세운다. roof: 이 층 위가 지붕인지. from: 이어 받을 앞선 결과 (다른 격자여도 된다), same: 그 결과가 같은 조건의 것인지 */
export function house(one: VentSpec, st: VentStep, roof: boolean, fanMm: number, level = 1, model: Model = "rng", from?: Flow, same = false): House {
  const s = barnOf(one), { length: L, width: W, height: H } = s, tall = H / s.levels, storeys = Array.from({ length: s.levels }, (_, q) => q * tall), b = readBc(st.bc), cage = s.housing === "cage", side = !st.end;
  const f = new Flow(...meshOf(s, level)), { nx, ny, nz, dx, dy, dz, ex, ey, ez, cx, cy, cz } = f;
  f.model = model;
  const vol = new Float32Array(f.n);
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) vol[c] = dx[i] * dy[j] * dz[k];

  // 구조물: 칸에서 차지하는 몫만큼 바람을 막고, 닭 자리에는 열·습기·CO2 를 준다
  const g = cageRows(s), fill = new Float32Array(f.n), place = new Float32Array(f.n), most = Math.max(1, ...s.hens);
  let sum = 0;
  const put = (o: Box, drag: number, hens: boolean) => { const fx = dx.map((d, i) => over(ex[i], ex[i + 1], o.x0, o.x1) / d); for (let k = 0; k < nz; k++) { const a = over(ez[k], ez[k + 1], o.z0, o.z1) / dz[k]; if (a) for (let j = 0; j < ny; j++) { const b = (a * over(ey[j], ey[j + 1], o.y0, o.y1)) / dy[j]; if (b) for (let i = 0; i < nx; i++) { const c = f.at(i, j, k), v = b * fx[i]; f.drag[c] += drag * v; if (hens) { place[c] += v; const w = (v * vol[c] * s.hens[o.q]) / most; fill[c] += w; sum += w; } } } } };
  for (const o of [...g.cages, ...g.litter]) put(o, 0.5, true);
  for (const o of g.perches) put(o, 0.6, true);
  for (const o of g.nests) put(o, 12, false); // 산란상은 막힌 상자에 가깝다
  for (const o of g.solids) put(o, 40 / Math.max(0.1, Math.min(o.z1 - o.z0, o.x1 - o.x0)), false); // 칸막이: 얇아도 거의 막는다
  const level_ = (y: number) => ey.reduce((a, e, i) => (Math.abs(e - y) < Math.abs(ey[a] - y) ? i : a), 0);
  const cutX = [...new Set([g.x0, g.x1, ...g.rows.flatMap((r) => [r.x0, r.x1])])].sort((a, b) => a - b);
  for (const y of new Set(g.belts.map((p) => p.y))) for (let i = 0; i + 1 < cutX.length; i++) {
    const a = cutX[i], b = cutX[i + 1], row = g.belts.filter((p) => p.y === y && p.x0 <= a + 1e-6 && p.x1 >= b - 1e-6), walk = g.walks.some((w) => Math.abs(w - y) < 1e-6) ? s.deck_open / 100 : 1;
    f.deck(level_(y), dz.map((d, k) => (1 - row.reduce((q, p) => q + over(ez[k], ez[k + 1], p.z0, p.z1), 0) / d) * walk), a, b);
  }
  for (const y of storeys.slice(1)) f.deck(level_(y), dz.map((_, k) => deckOpen(s, ez[k], ez[k + 1])));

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

  // 벨트 사이 케이지의 앞은 열려 있어 더운 공기가 위로 나가고 찬 공기가 아래로 든다 (열린 문의 부력 교환: 폭 1m 에 Cd/3·h·√(gβΔT·h), 그물이라 Cd 0.5).
  // 한 단이 칸 하나면 이 맞바람이 격자에 안 잡히므로 식으로 넣고, 세 칸 이상이면 풀이에 맡긴다
  const doors: [number, number, number][] = [], miss = g.belts.length ? Math.max(0, Math.min(1, 1.5 - 0.5 * Math.round(g.pitch / Math.min(...dy.filter((_, j) => cy[j] > g.bands[0][0] && cy[j] < g.bands[0][1]))))) : 0;
  if (miss) for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const c = f.at(i, j, k); if (place[c] < 0.5) continue; for (const d of [-1, 1]) { const m = c + d * nx * ny; if (k + d >= 0 && k + d < nz && place[m] < 0.2) doors.push([c, m, ((miss * 0.5) / 3) * dy[j] * dx[i] * Math.sqrt((9.81 / 293) * g.pitch)]); } }

  const unit = 1 / (RHO * CP), feed = () => {
    const t = f.f[3];
    for (let c = 0; c < f.n; c++) {
      const v = sum ? fill[c] / sum / vol[c] : 0;
      if (!v) { f.heat[c] = f.wet[c] = f.gas[c] = 0; continue; }
      const [tot, sen] = shares(cage, t[c]);
      f.heat[c] = (b.base * sen + b.steelW) * v * unit;
      f.wet[c] = (b.base * Math.max(0.05, tot - sen) * v) / HFG / RHO;
      f.gas[c] = (b.base * tot * v * CO2) / 3.6;
    }
    for (const [c, m, a] of doors) { const q = a * Math.sqrt(Math.abs(t[c] - t[m])); for (const [to, v] of [[f.heat, t], [f.wet, f.f[4]], [f.gas, f.f[5]]]) { const x = q * (v[m] - v[c]); to[c] += x / vol[c]; to[m] -= x / vol[m]; } }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { f.heat[f.at(i, 0, k)] += ((b.floorW + b.heatLow) * unit) / (L * W * dy[0]); f.heat[f.at(i, ny - 1, k)] += (b.heatTop * unit) / (L * W * dy[ny - 1]); }
  };
  feed();
  const heatIn = () => { let a = 0; for (let c = 0; c < f.n; c++) a += (f.heat[c] * vol[c]) / unit; return a; };
  const heatOut = () => { const t = f.averaged ? f.mean[3] : f.f[3]; let a = 0; for (let c = 0; c < f.n; c++) a += (f.ua[c] * vol[c] * (t[c] - f.tw[c])) / unit; for (const o of f.outs) a += RHO * CP * o.q * t[o.cell]; for (const o of f.inflows) a -= RHO * CP * o.q * o.t; return a; };
  // 든 열과 나간 열의 차이. 닭이 없는 층은 든 열이 거의 없으므로 ㎡당 20W 를 가장 작은 잣대로 둔다
  const gap = () => { const a = heatIn(); return Math.abs(heatOut() - a) / Math.max(Math.abs(a), 20 * L * W); };
  return { flow: f, feed, gap, place, levels: s.levels, until: Math.max(100, Math.min(240, (1.2 * L * W * H) / Math.max(1, b.q))) };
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
  for (let c = 0; c < f.n; c++) if (h.place[c] > 0.02) { const v = f.vol(c) * h.place[c]; birds.push([m[3][c], v, Math.floor((f.cy[Math.floor(c / f.nx) % f.ny] / f.ey[f.ny]) * lv)]); all += v; sum += v * m[3][c]; }
  birds.sort((a, b) => a[0] - b[0]);
  const cut = (p: number, q = -1) => { const at = q < 0 ? birds : birds.filter((b) => b[2] === q), full = at.reduce((a, b) => a + b[1], 0); let a = 0; for (const [t, v] of at) if ((a += v) >= full * p) return t; return at.length ? at[at.length - 1][0] : 0; };
  return { field: o, floors: Array.from({ length: lv }, (_, q): [number, number, number] => { const at = birds.filter((b) => b[2] === q), v = at.reduce((a, b) => a + b[1], 0); return [cut(0.01, q), cut(0.99, q), at.reduce((a, b) => a + b[0] * b[1], 0) / Math.max(1e-9, v)]; }), lo: cut(0.01), hi: cut(0.99), avg: sum / Math.max(1e-9, all) };
}

/** 통로에서 볼 때 서는 곳: 가운데에 가장 가까운 통로의 [왼, 오른] z */
export function laneOf(s: Barn, g: ReturnType<typeof cageRows>): [number, number] {
  const all: [number, number][] = s.housing === "cage" && g.lanes.length ? g.lanes : g.litter.length ? [[g.litter[0].z0, g.litter[0].z1]] : [[0, s.width]], mid = ([a, b]: [number, number]) => Math.abs((a + b) / 2 - s.width / 2);
  return all.reduce((a, b) => (mid(b) < mid(a) ? b : a));
}
export const cellAt = (F: Field, s: { length: number; width: number; height: number }, x: number, y: number, z: number) => { const c = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n))); return c(x / s.length, F.nx) + F.nx * (c(y / s.height, F.ny) + F.ny * c(z / s.width, F.nz)); };
export type TierStat = { temp: number; lo: number; hi: number; rh: number; speed: number; co2: number };
/** 케이지 층(단)마다 닭 자리의 값. q: 건물의 몇 번째 층 */
export function tierStats(F: Field, s: Barn, q: number): TierStat[] {
  const g = cageRows(s);
  if (s.housing !== "cage") return [];
  return Array.from({ length: g.tiers }, (_, t): TierStat | null => {
    const y = g.bands[q][0] + g.pitch * (t + 0.5), o = { temp: 0, lo: Infinity, hi: -Infinity, rh: 0, speed: 0, co2: 0 };
    let n = 0;
    for (const c of g.cages) if (c.q === q && Math.abs((c.y0 + c.y1) / 2 - y) < 1e-3) for (let i = 0; i < 40; i++) { const k = cellAt(F, s, c.x0 + ((i + 0.5) / 40) * (c.x1 - c.x0), y, (c.z0 + c.z1) / 2), v = F.temp[k]; o.temp += v; o.rh += F.rh[k]; o.speed += F.speed[k]; o.co2 += F.co2[k]; o.lo = Math.min(o.lo, v); o.hi = Math.max(o.hi, v); n++; }
    return n ? { ...o, temp: o.temp / n, rh: o.rh / n, speed: o.speed / n, co2: o.co2 / n } : null;
  }).filter((x) => x !== null);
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

/* ---------- 3D 계사 편집 ---------- */
/** 구조(크기·방식·줄 수)에서 자동으로 놓이는 것을 하나씩 옮길 수 있는 물건으로 바꾼다 */
export function seedItems(spec: VentSpec): BarnItem[] {
  const s = barnOf({ ...spec, items: undefined }), g = cageRows(s), out: BarnItem[] = [], put = (kind: BarnItem["kind"], b: { x0: number; x1: number; z: number; y: number; wid: number; hei: number }) => out.push({ id: `${kind}${out.length + 1}`, kind, name: "", x: r2((b.x0 + b.x1) / 2), z: r2(b.z), y: r2(b.y), len: r2(b.x1 - b.x0), wid: r2(b.wid), hei: r2(b.hei), q: 0, auto: true });
  for (const r of g.rows) put("cage", { ...r, y: g.bands[0][0], wid: g.wide, hei: g.bands[0][1] - g.bands[0][0] });
  for (const [k, list] of [["nest", g.nests], ["perch", g.perches]] as const) for (const b of list.filter((x) => !x.q)) put(k, { x0: b.x0, x1: b.x1, z: (b.z0 + b.z1) / 2, y: b.y0, wid: b.z1 - b.z0, hei: b.y1 - b.y0 });
  for (const r of g.feeders) put("feed", { ...r, y: 0.15, wid: 0.4, hei: 0.5 });
  for (const r of g.waters) put("water", { ...r, y: 0.4, wid: 0.1, hei: 0.1 });
  return out;
}
export const r2 = (v: number) => Math.round(v * 100) / 100;
/** 구조물: 구조를 바꾸면 자동으로 다시 놓는 것들 */
export const STRUCT = ["cage", "nest", "perch", "feed", "water"] as const;
