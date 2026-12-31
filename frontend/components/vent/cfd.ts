/* 전산유체역학(CFD) 풀이기: 공기의 속도·압력·온도·습기·CO2 를 3차원 격자에서 시간에 따라 푼다. 핵심 루프는 wasm/cfd.c.

   식      비압축 나비에–스토크스 + 부시네스크 부력 + 온도·습기·CO2 수송 (유한체적, 시간은 양함수)
   격자    축마다 칸 크기를 다르게 (벽과 입기창 쪽을 촘촘하게)
   압력    투영법. 폭·높이는 고유벡터, 길이는 삼중대각으로 한 번에 정확히 푼다 (칸마다 질량이 맞는다)
   이류    제한자를 쓴 2차 풍상 (van Leer). LES 는 중앙차분에 가까운 limitedLinear
   난류    고른다. 상용 프로그램에도 들어 있는 공개된 모델이고 상수는 원문 그대로다
             zero  0방정식            ν_t = 0.03874·|V|·l                   Chen & Xu 1998
             ke    표준 k-ε           Cμ .09, C1 1.44, C2 1.92, σ 1/1.3     Launder & Spalding 1974
             rng   RNG k-ε            Cμ .0845, C1 1.42, C2 1.68, η0 4.38   Yakhot 외 1992
             sst   k-ω SST                                                  Menter 외 2003
             les   LES (WALE)         Cw .325                               Nicoud & Ducros 1999
           벽은 로그 법칙(벽함수). k-ε, SST 는 부력이 난류를 키우거나 누르는 항을 넣는다
   경계    서버의 15분 계산이 준 풍량·정압·축열 (barn.ts)
   가로판  층 바닥과 분뇨벨트. 막힌 판은 그 면의 속도를 0 으로, 구멍 난 판은 압력손실 K = (1/(0.62·구멍 비율))² - 1 로 둔다. 이때 압력은 켤레기울기로 푼다
   검증    scripts/check-cfd.mjs */
import { KERNEL } from "./kernel.ts";

export type Model = "laminar" | "zero" | "ke" | "rng" | "sst" | "les";
const ID: Record<Model, number> = { laminar: 0, zero: 1, ke: 2, rng: 3, sst: 4, les: 5 };
export type Inflow = { cell: number; q: number; t: number; w: number; c: number; u: [number, number, number]; k: number; e: number };
type Buf = Float32Array;
type Kernel = {
  setup: (base: number, nx: number, ny: number, nz: number) => number; ptr: (id: number) => number; which: () => number;
  option: (model: number, slip: number, fields: number, nu: number, pr: number, buoy: number, tref: number) => void;
  prepare: (cap: number, cfl: number, floor: number) => number; transport: (f: number, dt: number) => void; sources: (dt: number) => void; diverge: (s: number) => void; project: (dt: number) => number; shelve: (on: number) => void; average: (s: number) => void;
};
const G = 9.81, FREE = 1 << 20;
let compiled: WebAssembly.Module | null = null;

/** 대칭 삼중대각의 고윳값과 고유벡터 (야코비). q[행*n+열], 열이 고유벡터 */
function eigen(a: Float64Array, n: number) {
  const q = new Float64Array(n * n);
  for (let i = 0; i < n; i++) q[i * n + i] = 1;
  for (let sweep = 0; sweep < 40; sweep++) {
    let off = 0, dia = 0;
    for (let i = 0; i < n; i++) { dia += a[i * n + i] ** 2; for (let j = 0; j < i; j++) off += a[i * n + j] ** 2; }
    if (off < 1e-22 * dia) break;
    for (let r = 0; r < n - 1; r++) for (let s = r + 1; s < n; s++) {
      const v = a[r * n + s];
      if (Math.abs(v) < 1e-300) continue;
      const th = (a[s * n + s] - a[r * n + r]) / (2 * v), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), z = t * c;
      for (let i = 0; i < n; i++) { const x = a[i * n + r], y = a[i * n + s]; a[i * n + r] = c * x - z * y; a[i * n + s] = z * x + c * y; }
      for (let i = 0; i < n; i++) { const x = a[r * n + i], y = a[s * n + i]; a[r * n + i] = c * x - z * y; a[s * n + i] = z * x + c * y; const e = q[i * n + r], f = q[i * n + s]; q[i * n + r] = c * e - z * f; q[i * n + s] = z * e + c * f; }
    }
  }
  return q;
}

export const even = (n: number, len: number) => Array<number>(n).fill(len / n);
/** 양 끝이 촘촘한 칸 크기. b 가 클수록 끝이 잘다 (끝 칸 ≒ 가운데 칸 / cosh²b) */
export const graded = (n: number, len: number, b: number) => { const at = (i: number) => (0.5 * (1 + Math.tanh(b * ((2 * i) / n - 1)) / Math.tanh(b))) * len; return Array.from({ length: n }, (_, i) => at(i + 1) - at(i)); };

export class Flow {
  readonly nx: number; readonly ny: number; readonly nz: number; readonly n: number;
  readonly dx: number[]; readonly dy: number[]; readonly dz: number[];
  /** 칸 가장자리와 가운데 */
  readonly ex: number[]; readonly ey: number[]; readonly ez: number[]; readonly cx: number[]; readonly cy: number[]; readonly cz: number[];
  /** 평균값: 속도 셋, 온도 ℃, 습기 kg/kg, CO2 ppm, 난류에너지 k, 소산 ε(또는 ω) */
  readonly mean: Buf[]; time = 0; averaged = 0;
  readonly U: Buf; readonly V: Buf; readonly W: Buf; // 칸 사이 면 속도 (경계면 포함)
  readonly drag: Buf; readonly heat: Buf; readonly wet: Buf; readonly gas: Buf; readonly ua: Buf; readonly tw: Buf; // 저항 /m, 열 K/s, 습기 1/s, ppm/s, 벽 열전달 1/s, 벽 바깥 온도
  private readonly shelf: Buf;
  readonly wall: Buf; readonly rhs: Buf; readonly nut: Buf;
  inflows: Inflow[] = []; outs: { cell: number; q: number }[] = [];
  model: Model = "rng"; tref = 20; nu = 1.5e-5; prandtl = 0.71; beta = 0; slipZ = false; fields = 0xff;
  private two: Buf[][]; private c: Kernel;

  constructor(dx: number[], dy: number[], dz: number[]) {
    const nx = (this.nx = dx.length), ny = (this.ny = dy.length), nz = (this.nz = dz.length);
    this.n = nx * ny * nz; this.dx = dx; this.dy = dy; this.dz = dz;
    const edges = (d: number[]) => d.reduce((a, x) => { a.push(a[a.length - 1] + x); return a; }, [0]), mids = (e: number[]) => e.slice(1).map((x, i) => (x + e[i]) / 2);
    this.ex = edges(dx); this.ey = edges(dy); this.ez = edges(dz); this.cx = mids(this.ex); this.cy = mids(this.ey); this.cz = mids(this.ez);
    compiled ??= new WebAssembly.Module(Uint8Array.from(atob(KERNEL), (x) => x.charCodeAt(0)));
    const memory = new WebAssembly.Memory({ initial: 32 });
    this.c = new WebAssembly.Instance(compiled, { env: { memory } }).exports as unknown as Kernel;
    const need = this.c.setup(FREE, nx, ny, nz);
    if (need > memory.buffer.byteLength) memory.grow(Math.ceil((need - memory.buffer.byteLength) / 65536));
    const f32 = (id: number, len = this.n) => new Float32Array(memory.buffer, this.c.ptr(id), len), f64 = (id: number, len: number) => new Float64Array(memory.buffer, this.c.ptr(id), len);
    this.two = [0, 1].map((t) => Array.from({ length: 8 }, (_, q) => f32(t * 8 + q)));
    this.mean = Array.from({ length: 8 }, (_, q) => f32(16 + q));
    this.U = f32(24, (nx + 1) * ny * nz); this.V = f32(25, nx * (ny + 1) * nz); this.W = f32(26, nx * ny * (nz + 1));
    this.nut = f32(27); this.wall = f32(29); this.drag = f32(30); this.heat = f32(31); this.wet = f32(32); this.gas = f32(33); this.ua = f32(34); this.tw = f32(35); this.rhs = f32(36); this.shelf = f32(51, nx * (ny + 1) * nz);
    [dx, dy, dz].forEach((d, a) => { f32(37 + a, d.length).set(d); const h = f32(40 + a, d.length + 1); for (let i = 1; i < d.length; i++) h[i] = (d[i] + d[i - 1]) / 2; h[0] = d[0]; h[d.length] = d[d.length - 1]; });
    // 압력: D^-1 L 을 대칭으로 바꿔 대각화한다
    [dy, dz].forEach((d, a) => {
      const m = d.length, s = new Float64Array(m * m);
      for (let i = 1; i < m; i++) { const h = 2 / (d[i] + d[i - 1]); s[i * m + i] -= h / d[i]; s[(i - 1) * m + i - 1] -= h / d[i - 1]; s[i * m + i - 1] = s[(i - 1) * m + i] = h / Math.sqrt(d[i] * d[i - 1]); }
      const q = eigen(s, m), order = Array.from({ length: m }, (_, i) => i).sort((x, y) => s[y * m + y] - s[x * m + x]); // 0 (고른 압력)이 맨 앞
      const F = f32(43 + 2 * a, m * m), B = f32(44 + 2 * a, m * m), e = f64(47 + a, m);
      order.forEach((o, r) => { e[r] = r ? s[o * m + o] : 0; for (let i = 0; i < m; i++) { F[r * m + i] = q[i * m + o] * Math.sqrt(d[i]); B[i * m + r] = q[i * m + o] / Math.sqrt(d[i]); } });
    });
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) this.wall[c] = Math.min(this.cx[i], this.ex[nx] - this.cx[i], this.cy[j], this.ey[ny] - this.cy[j], nz > 1 ? Math.min(this.cz[k], this.ez[nz] - this.cz[k]) : 1e9);
    this.f[6].fill(1e-3); this.f[7].fill(1e-3);
  }

  /** 지금 값: 속도 셋, 온도, 습기, CO2, k, ε(ω) */
  get f() { return this.two[this.c.which()]; }
  at(i: number, j: number, k: number) { return i + this.nx * (j + this.ny * k); }
  vol(c: number) { return this.dx[c % this.nx] * this.dy[Math.floor(c / this.nx) % this.ny] * this.dz[Math.floor(c / (this.nx * this.ny))]; }

  /** 벽면의 드나듦. side: 0 앞(x0) 1 뒤(x1) 2 바닥 3 천장 4 왼벽 5 오른벽, q>0 이면 들어옴 ㎥/s. size: 구멍의 크기(난류 길이) */
  port(side: number, i: number, j: number, k: number, q: number, s?: { t: number; w: number; c: number; u?: [number, number, number]; size?: number; turb?: number }) {
    const { nx, ny, nz } = this, c = this.at(i, j, k);
    if (side < 2) this.U[(side ? nx : 0) + (nx + 1) * (j + ny * k)] += ((side ? -1 : 1) * q) / (this.dy[j] * this.dz[k]);
    else if (side < 4) this.V[i + nx * ((side === 3 ? ny : 0) + (ny + 1) * k)] += ((side === 3 ? -1 : 1) * q) / (this.dx[i] * this.dz[k]);
    else this.W[i + nx * (j + ny * (side === 5 ? nz : 0))] += ((side === 5 ? -1 : 1) * q) / (this.dx[i] * this.dy[j]);
    if (q > 0 && s) {
      const u = s.u ?? [0, 0, 0], v = Math.max(0.02, Math.hypot(...u)), tk = 1.5 * ((s.turb ?? 0.1) * v) ** 2, eps = (0.1643 * tk ** 1.5) / (0.07 * (s.size ?? 0.3)); // 난류 세기 10%
      this.inflows.push({ cell: c, q, t: s.t, w: s.w, c: s.c, u, k: tk, e: this.model === "sst" ? eps / (0.09 * tk) : eps });
    } else if (q < 0) this.outs.push({ cell: c, q: -q });
  }

  /** 높이 j 의 면(아래 칸 j-1, 위 칸 j)에 가로 판을 둔다. open[k]: 폭 방향 칸마다 뚫린 비율, [from, to]: 길이 방향 범위 m */
  deck(j: number, open: number[], from = 0, to = Infinity) {
    const { nx, ny, nz } = this, on = this.cx.map((x) => x >= from && x <= to);
    open.forEach((o, k) => { const v = o < 0.03 ? -1 : o > 0.97 ? 0 : ((1 / (0.62 * o)) ** 2 - 1) / (this.dy[j] + this.dy[j - 1]); for (let i = 0; i < nx; i++) if (on[i]) this.shelf[i + nx * (j + (ny + 1) * k)] = v; });
    for (let k = 0, c = 0; k < nz; k++) for (let q = 0; q < ny; q++) for (let i = 0; i < nx; i++, c++) if (on[i] && open[k] < 0.5) this.wall[c] = Math.min(this.wall[c], Math.abs(this.cy[q] - this.ey[j]));
    this.c.shelve(1);
  }

  /** 난류값을 처음부터 어림해 둔다 */
  seed(speed: number, size: number) { const k = 1.5 * (0.1 * speed) ** 2 + 1e-5, e = (0.1643 * k ** 1.5) / (0.07 * size); this.f[6].fill(k); this.f[7].fill(this.model === "sst" ? e / (0.09 * k) : e); }

  /** 한 걸음. 돌려주는 값은 걸음 크기(초) */
  step(cap = 1, cfl = 0.8): number {
    const c = this.c;
    c.option(ID[this.model], this.slipZ ? 1 : 0, this.fields, this.nu, this.prandtl, this.beta || G / (273.15 + this.tref), this.tref);
    let floor = 0;
    for (const o of this.inflows) floor = Math.max(floor, (2 * o.q) / this.vol(o.cell));
    const dt = c.prepare(cap, cfl, floor), old = this.f, now = this.two[1 - c.which()], two = this.model === "ke" || this.model === "rng" || this.model === "sst";
    for (let q = 0; q < (two ? 8 : 6); q++) c.transport(q, dt);
    for (const o of this.inflows) { const r = (dt * o.q) / this.vol(o.cell), v = [o.u[0], o.u[1], o.u[2], o.t, o.w, o.c, o.k, o.e]; for (let q = 0; q < 8; q++) now[q][o.cell] += r * v[q]; }
    for (const o of this.outs) { const r = (dt * o.q) / this.vol(o.cell); for (let q = 0; q < 8; q++) now[q][o.cell] -= r * old[q][o.cell]; }
    c.sources(dt);
    c.project(dt);
    this.time += dt;
    return dt;
  }

  /** 칸마다 남은 발산의 가장 큰 값 1/s */
  leakiness() { this.c.diverge(1); let a = 0; for (let i = 0; i < this.n; i++) a = Math.max(a, Math.abs(this.rhs[i])); return a; }
  /** 흔들리는 흐름의 평균 (최근 span 초쯤) */
  average(dt: number, span = Infinity) { this.averaged += dt; this.c.average(dt / Math.min(this.averaged, span)); }

  /** 다른 격자의 결과에서 이어 받는다 (가운데 값끼리 삼선형) */
  take(o: Flow) {
    const w = (from: number[], to: number[]) => to.map((x) => { let i = 0; while (i < from.length - 2 && from[i + 1] < x) i++; const t = from.length > 1 ? Math.max(0, Math.min(1, (x - from[i]) / (from[i + 1] - from[i]))) : 0; return [i, Math.min(from.length - 1, i + 1), t] as const; });
    const X = w(o.cx, this.cx), Y = w(o.cy, this.cy), Z = w(o.cz, this.cz), src = o.averaged ? o.mean : o.f;
    for (let q = 0; q < 8; q++) {
      const a = src[q], b = this.f[q];
      for (let k = 0, c = 0; k < this.nz; k++) for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++, c++) {
        const [x0, x1, tx] = X[i], [y0, y1, ty] = Y[j], [z0, z1, tz] = Z[k], g = (x: number, y: number, z: number) => a[x + o.nx * (y + o.ny * z)];
        const l = (y: number, z: number) => g(x0, y, z) * (1 - tx) + g(x1, y, z) * tx;
        b[c] = (l(y0, z0) * (1 - ty) + l(y1, z0) * ty) * (1 - tz) + (l(y0, z1) * (1 - ty) + l(y1, z1) * ty) * tz;
      }
    }
  }
}
