/* CFD 풀이기 검증: node --experimental-strip-types scripts/check-cfd.mjs
   1) 정사각 공동의 자연대류 표준해 (de Vahl Davis 1983)  2) 계사에서 질량·열 수지  3) 칸을 줄여도 결과가 같은지 */
import { Flow } from "../components/vent/cfd.ts";
import { house } from "../components/vent/barn.ts";
let bad = 0;
const ok = (name, v, ref, tol) => { const e = Math.abs(v / ref - 1); if (!(e < tol)) bad++; console.log(e < tol ? "통과" : "실패", name, v.toFixed(3), "기준", ref, `${(e * 100).toFixed(1)}%`); };
for (const [Ra, N, nu, um, vm, tol] of [[1e4, 40, 2.243, 16.178, 19.617, 0.02], [1e5, 40, 4.519, 34.73, 68.59, 0.045], [1e5, 64, 4.519, 34.73, 68.59, 0.02]]) {
  const f = new Flow({ nx: N, ny: N, nz: 1, L: 1, H: 1, W: 1 });
  Object.assign(f, { slipZ: true, prandtl: 0.71, laminar: 0.71, beta: Ra * 0.71, tref: 0 });
  for (let j = 0; j < N; j++) for (const [i, t] of [[0, 0.5], [N - 1, -0.5]]) { const c = f.at(i, j, 0); f.ua[c] = 2 * N * N; f.tw[c] = t; }
  for (let c = 0; c < f.n; c++) f.f[3][c] = 0.5 - ((c % N) + 0.5) / N;
  while (f.time < 0.25) f.step(1);
  let q = 0, u = 0, v = 0;
  for (let j = 0; j < N; j++) { q += 2 * (0.5 - f.f[3][f.at(0, j, 0)]); u = Math.max(u, f.U[N / 2 + (N + 1) * j]); v = Math.max(v, f.V[j + (N * N) / 2]); }
  ok(`Ra ${Ra} ${N}칸 열전달`, q, nu, tol); ok(`Ra ${Ra} ${N}칸 가로 속도`, u, um, tol); ok(`Ra ${Ra} ${N}칸 세로 속도`, v, vm, tol);
}
const spec = { length: 24, width: 10, height: 3.6, u_wall: 0.35, u_roof: 0.3, housing: "cage", tiers: 5, fans: 6, shaft_area: 2, side_area: 20, inlet_area: 30 };
const run = (fine, end) => {
  const st = { bc: [end ? 30 : 0, 0.003, end ? 30 : 0, 0.003, end ? 30 : 0, end ? 45 : 5, 0.3, 1.2e5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], cells: Array(72).fill(end ? 32 : 18), cells_rh: Array(72).fill(60), co2: 1500, mean: end ? 32 : 18, rh: 60, end, opening: end ? 100 : 15, fans: end ? 5 : 1 };
  const h = house(spec, st, true, 1380, fine), f = h.flow;
  const end_ = h.until * (end ? 1.5 : 3); // 어림한 온도에서 시작하므로 화면보다 오래 돌린다
  while (f.time < end_) { h.feed(); const dt = f.step(0.5); if (f.time > end_ * 0.6) f.average(dt); }
  const r = new Float32Array(f.n); f.div(r);
  let t = 0, m = 0; for (let c = 0; c < f.n; c++) if (f.drag[c] > 0.2) { t += f.mean[3][c]; m++; }
  return { mass: Math.max(...r.map(Math.abs)), heat: h.heatOut() / h.heatIn(), t: t / m };
};
for (const end of [false, true]) {
  const a = run(1, end), b = run(1.35, end), n = end ? "터널" : "측벽 입기";
  if (!(a.mass < 1e-3)) bad++;
  console.log(a.mass < 1e-3 ? "통과" : "실패", n, "칸마다 남는 질량", a.mass.toExponential(1), "/s");
  ok(`${n} 나간 열/든 열`, a.heat, 1, 0.05); ok(`${n} 닭 자리 평균 (보통 칸, 촘촘한 칸)`, a.t, +b.t.toFixed(2), 0.03);
}
process.exit(bad ? 1 : 0);
