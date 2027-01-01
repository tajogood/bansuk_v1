/* 잰 값에 맞추기: 맞춘 조건으로 푼 CFD 에서, 센서 자리에 남는 차이를 가까운 곳에 크게 먼 곳에 작게 나눈다 (최적 내삽).
   상수는 backend/app/services/assimilate.py 와 같아야 한다. */
import type { BarnFit } from "@/lib/api";
import { cellAt, cageRows, type Barn, type Field } from "./barn.ts";

const ALL = 1, NEAR = 1, NOISE = 0.3, REACH = [0.2, 1.5, 0.25];
const psat = (t: number) => 610.94 * Math.exp((17.625 * t) / (t + 243.04));

/** 대칭 행렬 연립방정식 (센서 수만큼이라 작다) */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    for (let r = i + 1; r < n; r++) { const f = M[r][i] / M[i][i]; for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c]; }
  }
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let c = i + 1; c < n; c++) s -= M[i][c] * x[c]; x[i] = s / M[i][i]; }
  return x;
}

/** shift: 닭이 있는 높이의 평균 온도가 바뀐 만큼 */
export function nudge(F: Field, s: Barn, fit: BarnFit | null | undefined, step: number): { field: Field; shift: number } {
  const on = (fit?.sensors ?? []).filter((x) => (x.w[step] ?? 0) > 0.05);
  if (!F.real || !on.length) return { field: F, shift: 0 };
  const sc = [REACH[0] * s.length, REACH[1], REACH[2] * s.width], { nx, ny, nz } = F;
  const weigh = (list: typeof on, gap: number[]) => {
    const noise = NOISE / Math.max(1, Math.sqrt(gap.reduce((a, v) => a + v * v, 0) / gap.length)); // 차이가 클수록 센서 오차로 볼 수 없어 잰 값을 더 믿는다
    const K = list.map((a) => list.map((b) => ALL + NEAR * Math.exp(-0.5 * (((a.x - b.x) / sc[0]) ** 2 + ((a.y - b.y) / sc[1]) ** 2 + ((a.z - b.z) / sc[2]) ** 2)) + (a === b ? (noise / a.w[step]) ** 2 : 0)));
    const c = solve(K, gap), line = (n: number, size: number, at: number, l: number) => Float32Array.from({ length: n }, (_, i) => Math.exp(-0.5 * ((((i + 0.5) / n) * size - at) / l) ** 2));
    const ax = list.map((a) => [line(nx, s.length, a.x, sc[0]), line(ny, s.height, a.y, sc[1]), line(nz, s.width, a.z, sc[2])]), flat = c.reduce((a, v) => a + v * ALL, 0);
    const out = new Float32Array(nx * ny * nz).fill(flat);
    ax.forEach(([X, Y, Z], n) => { for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) { const f = c[n] * NEAR * Y[j] * Z[k]; for (let q = 0; q < nx; q++, i++) out[i] += f * X[q]; } });
    return out;
  };
  const cell = (a: (typeof on)[number]) => cellAt(F, s, a.x, a.y, a.z), T = on.filter((a) => a.t[step] !== null), H = on.filter((a) => a.h[step] !== null);
  const temp = F.temp.slice(), rh = F.rh.slice();
  let shift = 0;
  if (T.length) {
    const d = weigh(T, T.map((a) => a.t[step]! - F.temp[cell(a)])), g = cageRows(s), top = Math.min(ny, Math.max(1, Math.ceil((g.bands[0][1] / s.height) * ny)));
    let sum = 0, n = 0;
    for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let q = 0; q < nx; q++, i++) { temp[i] += d[i]; rh[i] = Math.min(100, (rh[i] * psat(F.temp[i])) / psat(temp[i])); if (j < top) { sum += d[i]; n++; } } // 공기 속 물의 양은 그대로
    shift = sum / n;
  }
  if (H.length) { const d = weigh(H, H.map((a) => a.h[step]! - rh[cell(a)])); for (let i = 0; i < rh.length; i++) rh[i] = Math.max(5, Math.min(100, rh[i] + d[i])); }
  return { field: { ...F, temp, rh }, shift };
}
