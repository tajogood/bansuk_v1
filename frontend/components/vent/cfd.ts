/* 전산유체역학(CFD) 풀이기: 계사 한 층의 공기 속도·압력·온도·습기·CO2 를 3차원 격자에서 시간에 따라 푼다.

   식      비압축 나비에–스토크스 + 부시네스크 부력 + 온도·습기·CO2 수송 (유한체적, 시간은 양함수)
   압력    투영법. 폭·높이는 코사인 변환, 길이는 삼중대각으로 한 번에 정확히 푼다 (칸마다 질량이 맞는다)
   이류    van Leer 제한자를 쓴 2차 풍상
   난류    실내 기류용 0방정식 모델: ν_t = 0.03874·|V|·l, l 은 벽까지 거리 (Chen & Xu 1998, Energy and Buildings 28:137-144)
   케이지  다공질 저항 -½·C·|V|·V, C = 0.5 /m (Tong 외 2019, 터널 계사 현장 측정에 가장 잘 맞은 값)
   입기    칸보다 좁은 틈으로 든 공기는 칸 평균이 아니라 실제 분출 속도의 운동량을 싣는다 (운동량법)
   경계    건물 전체의 풍량·정압·축열은 서버의 15분 계산에서 받는다. 이 풀이기는 그 시각의 공기가 어떻게 흐르고 섞이는지를 푼다
   검증    scripts/check-cfd.mjs — 자연대류 정사각 공동 표준해(de Vahl Davis 1983), 질량·열 수지, 격자 줄이기 */

import { KERNEL } from "./kernel.ts";

type Kernel = {
  transport: (a: number, b: number, K: number, U: number, V: number, W: number, tmp: number, nx: number, ny: number, nz: number, rx: number, ry: number, rz: number, kx: number, ky: number, kz: number) => void;
  poisson: (r: number, a: number, p: number, Cy: number, Cz: number, ey: number, ez: number, cp: number, nx: number, ny: number, nz: number, ix2: number) => void;
};
let compiled: WebAssembly.Module | null = null;

export type Inflow = { cell: number; q: number; t: number; w: number; c: number; u: [number, number, number] };
export type Mesh = { nx: number; ny: number; nz: number; L: number; H: number; W: number };
type Buf = Float32Array;
const PR = 0.9, NU = 1.5e-5, G = 9.81;

export class Flow {
  readonly m: Mesh; readonly n: number; readonly dx: number; readonly dy: number; readonly dz: number; readonly vol: number;
  /** 칸 가운데 값: 속도 셋, 온도 ℃, 습기 kg/kg, CO2 ppm */
  f: Buf[]; mean: Buf[]; time = 0; averaged = 0;
  /** 칸 사이 면을 지나는 속도 (경계면 포함) */
  U: Buf; V: Buf; Wf: Buf;
  drag: Buf; heat: Buf; wet: Buf; gas: Buf; ua: Buf; tw: Buf; // 칸마다: 저항 /m, 열 K/s, 습기 1/s, ppm/s, 벽 열전달 1/s, 벽 바깥 온도
  inflows: Inflow[] = []; outs: { cell: number; q: number }[] = [];
  tref = 20; nu = NU; laminar = 0; beta = 0; // laminar>0 이면 난류 모델을 끄고 그 점성으로 (표준문제용)
  prandtl = 0.71; slipZ = false;
  private K: Buf; private lw: Buf; private g: Buf[]; private p: Buf; private rhs: Buf; private a: Buf; private Cy: Buf; private Cz: Buf; private ey: Float64Array; private ez: Float64Array; private line: Float64Array; private tmp: Buf;
  private wasm: Kernel;

  constructor(m: Mesh) {
    this.m = m;
    const { nx, ny, nz } = m;
    this.n = nx * ny * nz;
    this.dx = m.L / nx; this.dy = m.H / ny; this.dz = m.W / nz; this.vol = this.dx * this.dy * this.dz;
    // C 로 짠 핵심과 기억 공간을 같이 쓴다
    const faces = (nx + 1) * ny * nz + nx * (ny + 1) * nz + nx * ny * (nz + 1);
    const bytes = 65536 + 4 * (this.n * 29 + faces + ny * ny + nz * nz + nx + 64) + 8 * (ny + nz + 2 * nx + 8);
    const memory = new WebAssembly.Memory({ initial: Math.ceil(bytes / 65536) + 1 });
    compiled ??= new WebAssembly.Module(Uint8Array.from(atob(KERNEL), (x) => x.charCodeAt(0)));
    this.wasm = new WebAssembly.Instance(compiled, { env: { memory } }).exports as unknown as Kernel;
    let at = 65536;
    const f64 = (n: number) => { const a = new Float64Array(memory.buffer, at, n); at += 8 * n; return a; };
    this.ey = f64(ny); this.ez = f64(nz); this.line = f64(2 * nx);
    const f32 = (n: number) => { const a = new Float32Array(memory.buffer, at, n); at += 4 * n; return a; };
    const z = () => f32(this.n);
    this.f = [z(), z(), z(), z(), z(), z()]; this.g = this.f.map(z); this.mean = this.f.map(z);
    this.U = f32((nx + 1) * ny * nz); this.V = f32(nx * (ny + 1) * nz); this.Wf = f32(nx * ny * (nz + 1));
    this.Cy = f32(ny * ny); this.Cz = f32(nz * nz); this.tmp = f32(nx + 8);
    this.drag = z(); this.heat = z(); this.wet = z(); this.gas = z(); this.ua = z(); this.tw = z();
    this.K = z(); this.lw = z(); this.p = z(); this.rhs = z(); this.a = z();
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) this.lw[c] = Math.min((i + 0.5) * this.dx, m.L - (i + 0.5) * this.dx, (j + 0.5) * this.dy, m.H - (j + 0.5) * this.dy, (k + 0.5) * this.dz, m.W - (k + 0.5) * this.dz);
    const dct = (C: Buf, n: number) => { for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) C[a * n + b] = Math.sqrt((a ? 2 : 1) / n) * Math.cos((Math.PI * a * (b + 0.5)) / n); };
    const eig = (e: Float64Array, n: number, d: number) => { for (let a = 0; a < n; a++) e[a] = (2 * Math.cos((Math.PI * a) / n) - 2) / (d * d); };
    dct(this.Cy, ny); dct(this.Cz, nz); eig(this.ey, ny, this.dy); eig(this.ez, nz, this.dz);
  }

  at(i: number, j: number, k: number) { return i + this.m.nx * (j + this.m.ny * k); }

  /** 벽면의 드나듦을 정한다. side: 0 앞(x0) 1 뒤(x1) 2 바닥 3 천장 4 왼벽 5 오른벽, q>0 이면 들어옴 */
  port(side: number, i: number, j: number, k: number, q: number, s?: { t: number; w: number; c: number; u?: [number, number, number] }) {
    const { nx, ny, nz } = this.m, c = this.at(i, j, k);
    if (side < 2) this.U[(side ? nx : 0) + (nx + 1) * (j + ny * k)] += ((side ? -1 : 1) * q) / (this.dy * this.dz);
    else if (side < 4) this.V[i + nx * ((side === 3 ? ny : 0) + (ny + 1) * k)] += ((side === 3 ? -1 : 1) * q) / (this.dx * this.dz);
    else this.Wf[i + nx * (j + ny * (side === 5 ? nz : 0))] += ((side === 5 ? -1 : 1) * q) / (this.dx * this.dy);
    if (q > 0 && s) this.inflows.push({ cell: c, q, t: s.t, w: s.w, c: s.c, u: s.u ?? [0, 0, 0] });
    else if (q < 0) this.outs.push({ cell: c, q: -q });
  }

  clearPorts() { this.U.fill(0); this.V.fill(0); this.Wf.fill(0); this.inflows = []; this.outs = []; }

  /** 한 걸음. 돌려주는 값은 걸음 크기(초) */
  step(cap = 1): number {
    const { nx, ny, nz } = this.m, { n, dx, dy, dz, f, g, K, U, V, Wf } = this;
    const nxy = nx * ny, [u, v, w] = f;
    // 점성과 걸음 크기
    let peak = 0;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz, two = 2 * (ix * ix + iy * iy + (nz > 1 ? iz * iz : 0));
    for (let c = 0; c < n; c++) {
      const s = Math.sqrt(u[c] * u[c] + v[c] * v[c] + w[c] * w[c]);
      const e = this.laminar || this.nu + 0.03874 * s * this.lw[c];
      K[c] = e;
      const r = 1.25 * (Math.abs(u[c]) * ix + Math.abs(v[c]) * iy + Math.abs(w[c]) * iz) + (two * e) / (this.laminar ? Math.min(1, this.prandtl) : PR);
      if (r > peak) peak = r;
    }
    for (const o of this.inflows) peak = Math.max(peak, (2 * o.q) / this.vol);
    const dt = Math.min(cap, 0.8 / Math.max(peak, 1e-6));

    // 수송 (이류 + 확산): 면마다 흐름을 구해 양쪽 칸에 더하고 뺀다
    for (let q = 0; q < 6; q++) {
      const a = f[q], b = g[q], pr = q < 3 ? 1 : this.laminar ? this.prandtl : PR;
      if (this.laminar && q > 3) continue;
      this.wasm.transport(a.byteOffset, b.byteOffset, K.byteOffset, U.byteOffset, V.byteOffset, Wf.byteOffset, this.tmp.byteOffset, nx, ny, nz, dt * ix, dt * iy, dt * iz, (0.5 * dt * ix * ix) / pr, (0.5 * dt * iy * iy) / pr, nz > 1 ? (0.5 * dt * iz * iz) / pr : 0);
    }
    for (const o of this.inflows) { const r = (dt * o.q) / this.vol, c = o.cell; g[0][c] += r * o.u[0]; g[1][c] += r * o.u[1]; g[2][c] += r * o.u[2]; g[3][c] += r * o.t; g[4][c] += r * o.w; g[5][c] += r * o.c; }
    for (const o of this.outs) { const r = (dt * o.q) / this.vol, c = o.cell; for (let q = 0; q < 6; q++) g[q][c] -= r * f[q][c]; }

    // 벽 마찰 (벽에서 속도 0), 열·습기·부력·케이지 저항
    const lam = this.laminar, near = (d: number, c: number) => (lam || this.nu + 0.03874 * Math.sqrt(u[c] * u[c] + v[c] * v[c] + w[c] * w[c]) * d * 0.5) * (2 / (d * d)) * dt;
    const rub = (c: number, d: number, x: number, y: number) => { const r = 1 / (1 + near(d, c)); g[x][c] *= r; g[y][c] *= r; };
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { rub(this.at(0, j, k), dx, 1, 2); rub(this.at(nx - 1, j, k), dx, 1, 2); }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { rub(this.at(i, 0, k), dy, 0, 2); rub(this.at(i, ny - 1, k), dy, 0, 2); }
    if (!this.slipZ) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { rub(this.at(i, j, 0), dz, 0, 1); rub(this.at(i, j, nz - 1), dz, 0, 1); }
    const bg = this.beta || G / (273.15 + this.tref), T = g[3];
    for (let c = 0; c < n; c++) {
      g[1][c] += dt * bg * (f[3][c] - this.tref);
      if (this.drag[c]) { const r = 1 / (1 + 0.5 * dt * this.drag[c] * Math.sqrt(u[c] * u[c] + v[c] * v[c] + w[c] * w[c])); g[0][c] *= r; g[1][c] *= r; g[2][c] *= r; }
      T[c] = (T[c] + dt * (this.heat[c] + this.ua[c] * this.tw[c])) / (1 + dt * this.ua[c]);
      g[4][c] += dt * this.wet[c]; g[5][c] += dt * this.gas[c];
    }

    // 투영: 면 속도의 발산을 없앤다
    const [a0, a1, a2] = g, r = this.rhs;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { const c0 = nx * (j + ny * k), f0 = (nx + 1) * (j + ny * k); for (let i = 1; i < nx; i++) U[f0 + i] = 0.5 * (a0[c0 + i - 1] + a0[c0 + i]); }
    for (let k = 0; k < nz; k++) for (let j = 1; j < ny; j++) { const c0 = nx * (j + ny * k), f0 = nx * (j + (ny + 1) * k); for (let i = 0; i < nx; i++) V[f0 + i] = 0.5 * (a1[c0 + i - nx] + a1[c0 + i]); }
    for (let k = 1; k < nz; k++) for (let i = 0; i < nxy; i++) Wf[nxy * k + i] = 0.5 * (a2[nxy * (k - 1) + i] + a2[nxy * k + i]);
    this.div(r, 1 / dt);
    const p = this.p;
    this.wasm.poisson(r.byteOffset, this.a.byteOffset, p.byteOffset, this.Cy.byteOffset, this.Cz.byteOffset, this.ey.byteOffset, this.ez.byteOffset, this.line.byteOffset, nx, ny, nz, ix * ix); // ∇²p = r, 벽에서 기울기 0
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { const c0 = nx * (j + ny * k), f0 = (nx + 1) * (j + ny * k); for (let i = 1; i < nx; i++) { const d = dt * ix * (p[c0 + i] - p[c0 + i - 1]); U[f0 + i] -= d; a0[c0 + i] -= d / 2; a0[c0 + i - 1] -= d / 2; } }
    for (let k = 0; k < nz; k++) for (let j = 1; j < ny; j++) { const c0 = nx * (j + ny * k), f0 = nx * (j + (ny + 1) * k); for (let i = 0; i < nx; i++) { const d = dt * iy * (p[c0 + i] - p[c0 + i - nx]); V[f0 + i] -= d; a1[c0 + i] -= d / 2; a1[c0 + i - nx] -= d / 2; } }
    for (let k = 1; k < nz; k++) for (let i = 0; i < nxy; i++) { const c = nxy * k + i, d = dt * iz * (p[c] - p[c - nxy]); Wf[c] -= d; a2[c] -= d / 2; a2[c - nxy] -= d / 2; }
    this.g = f; this.f = g;
    this.time += dt;
    return dt;
  }

  div(r: Buf, s = 1) {
    const { nx, ny, nz } = this.m, { U, V, Wf } = this, nxy = nx * ny, ix = s / this.dx, iy = s / this.dy, iz = s / this.dz;
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) { const fu = (nx + 1) * (j + ny * k), fv = nx * (j + (ny + 1) * k); for (let i = 0; i < nx; i++, c++) r[c] = (U[fu + i + 1] - U[fu + i]) * ix + (V[fv + nx + i] - V[fv + i]) * iy + (Wf[c + nxy] - Wf[c]) * iz; }
  }

  /** 흔들리는 흐름의 평균 (최근 span 초쯤) */
  average(dt: number, span = Infinity) { this.averaged += dt; const s = dt / Math.min(this.averaged, span); for (let q = 0; q < 6; q++) { const a = this.f[q], m = this.mean[q]; for (let c = 0; c < this.n; c++) m[c] += s * (a[c] - m[c]); } }
}
