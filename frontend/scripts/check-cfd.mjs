/* CFD 풀이기 검증: node --experimental-strip-types scripts/check-cfd.mjs
   1) 정사각 공동 자연대류 표준해 (de Vahl Davis 1983)   2) 완전발달 채널의 마찰 (Dean 1978: Cf = 0.073 Re^-1/4)
   3) 뒤로 꺾인 계단의 재부착 거리 (Kim, Kline, Johnston 1980: 계단 높이의 7.0±0.5 배)
   4) 환기되는 방 (IEA Annex 20, Nielsen 1990: 바닥 되돌이 바람 약 0.32 u0)   5) 계사: 질량·열 수지, 해상도와 모델을 바꿔도 같은지
   3)과 4)는 모델마다 알려진 치우침이 있어 '모델이 원래 내는 범위'에 드는지 본다. 화면의 CHECKS 표와 맞춘다 */
import { house, fieldOf } from "../components/vent/barn.ts";
import { even, Flow, graded } from "../components/vent/cfd.ts";
let bad = 0;
const say = (good, ...a) => { if (!good) bad++; console.log(good ? "통과" : "실패", ...a); };
const near = (name, v, ref, tol) => { const e = Math.abs(v / ref - 1); say(e < tol, name, v.toFixed(4), "기준", ref.toFixed(4), `${(e * 100).toFixed(1)}%`); };
const RANS = ["ke", "rng", "sst"], still = { slipZ: true, fields: 0xc7, beta: 1e-12 };

for (const [Ra, N, b, nu, tol] of [[1e4, 40, 0, 2.243, 0.015], [1e5, 40, 1.2, 4.519, 0.01], [1e5, 64, 0, 4.519, 0.015]]) {
  const d = b ? graded(N, 1, b) : even(N, 1), f = new Flow(d, d, [1]);
  Object.assign(f, { model: "laminar", slipZ: true, nu: 0.71, prandtl: 0.71, beta: Ra * 0.71, tref: 0, fields: 0xf });
  for (let j = 0; j < N; j++) for (const [i, t] of [[0, 0.5], [N - 1, -0.5]]) { const c = f.at(i, j, 0); f.ua[c] = 2 / d[0] ** 2; f.tw[c] = t; }
  for (let c = 0; c < f.n; c++) f.f[3][c] = 0.5 - f.cx[c % N];
  while (f.time < 0.25) f.step(1);
  let q = 0; for (let j = 0; j < N; j++) q += (2 / d[0]) * (0.5 - f.f[3][f.at(0, j, 0)]) * d[j];
  near(`공동 Ra ${Ra} ${N}칸 열전달`, q, nu, tol);
}
for (const model of RANS) {
  const nu = 1e-5, ny = 20, f = new Flow(even(120, 60), even(ny, 1), [1]);
  Object.assign(f, { model, nu, ...still }); f.f[0].fill(1); f.seed(1, 1);
  for (let j = 0; j < ny; j++) { f.port(0, 0, j, 0, f.dy[j], { t: 20, w: 0, c: 0, u: [1, 0, 0], size: 1, turb: 0.05 }); f.port(1, 119, j, 0, -f.dy[j]); }
  while (f.time < 150) f.step(1);
  const c = f.at(100, 0, 0), us = 0.5477 * Math.sqrt(f.f[6][c]), y = f.dy[0] / 2;
  near(`채널 ${model} 마찰계수`, (2 * us * 0.41 * f.f[0][c]) / Math.log((9 * us * y) / nu), 0.073 * (1 / nu) ** -0.25, 0.08);
}
for (const [model, lo, hi] of [["zero", 4, 5.5], ["ke", 5, 6.8], ["rng", 6.5, 8.8], ["sst", 6.5, 7.6]]) {
  const nx = 100, ny = 36, f = new Flow(even(nx, 30), even(ny, 3), [1]), prof = (y) => (y > 1 ? Math.max(0.02, 1 - Math.abs(y - 2)) ** (1 / 7) : 0);
  Object.assign(f, { model, nu: 1 / 44000, ...still }); f.seed(1, 1);
  const s = f.cy.reduce((a, y, j) => a + prof(y) * f.dy[j], 0);
  for (let j = 0; j < ny; j++) { const u = (prof(f.cy[j]) * 2) / s; if (u) f.port(0, 0, j, 0, u * f.dy[j], { t: 20, w: 0, c: 0, u: [u, 0, 0], size: 2, turb: 0.05 }); f.port(1, nx - 1, j, 0, (-2 / 3) * f.dy[j]); }
  while (f.time < 150) { const d = f.step(1); if (f.time > 110) f.average(d); }
  let x = 0; const u = (i) => f.mean[0][f.at(i, 0, 0)];
  for (let i = 2; i < nx; i++) if (u(i) > 0 && u(i - 1) <= 0) x = f.cx[i - 1] - ((f.cx[i] - f.cx[i - 1]) * u(i - 1)) / (u(i) - u(i - 1));
  say(x > lo && x < hi, `계단 ${model} 재부착`, x.toFixed(2), "실험 7.0±0.5");
}
for (const [model, lo, hi] of [["zero", 0.05, 0.2], ["ke", 0.26, 0.4], ["rng", 0.28, 0.44], ["sst", 0.32, 0.48]]) {
  const H = 3, h = 0.168, t = 0.48, u0 = 0.455, f = new Flow(graded(60, 9, 1), [...even(6, t), ...graded(22, H - h - t, 0.9), ...even(4, h)], [1]), ny = f.ny;
  Object.assign(f, { model, nu: 1.53e-5, ...still }); f.seed(0.2, 1);
  for (let j = ny - 4; j < ny; j++) f.port(0, 0, j, 0, u0 * f.dy[j], { t: 20, w: 0, c: 0, u: [u0, 0, 0], size: h / 0.7, turb: 0.04 });
  for (let j = 0; j < 6; j++) f.port(1, f.nx - 1, j, 0, ((-u0 * h) / t) * f.dy[j]);
  while (f.time < 500) { const d = f.step(1); if (f.time > 350) f.average(d); }
  const i = f.cx.findIndex((x) => x >= 6); let m = 0;
  for (let j = 0; f.cy[j] < 1.5; j++) m = Math.max(m, -f.mean[0][f.at(i, j, 0)] / u0);
  say(m > lo && m < hi, `방 ${model} 바닥 되돌이 바람`, m.toFixed(3), "실험 약 0.32");
}
// 층 바닥: 막힌 판은 공기가 못 지나고, 구멍이 작을수록 위아래 온도 차가 크다 (아래 가열, 위 냉각)
const deck = (open) => {
  const nx = 20, nz = 12, f = new Flow(even(nx, 4), [...even(8, 2), ...even(8, 2)], even(nz, 3));
  Object.assign(f, { model: "rng", beta: 0, tref: 20 }); f.f[3].fill(20); f.seed(0.2, 1); f.deck(8, Array(nz).fill(open));
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const c = f.at(i, 15, k); f.heat[f.at(i, 0, k)] = 0.05; f.ua[c] = 0.05; f.tw[c] = 15; }
  while (f.time < 120) f.step(0.5);
  let gap = 0, v = 0;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { for (let j = 0; j < 16; j++) gap += ((j < 8 ? 1 : -1) * f.f[3][f.at(i, j, k)]) / (nx * nz * 8); v = Math.max(v, Math.abs(f.V[i + nx * (8 + (f.ny + 1) * k)])); }
  return { gap, v, mass: f.leakiness() };
};
const [free, holed, shut] = [1, 0.4, 0].map(deck);
say(shut.v === 0, "막힌 층 바닥을 지나는 바람", shut.v, "m/s");
say(free.gap < holed.gap && holed.gap < shut.gap, "층 바닥 구멍 100·40·0% 의 위아래 온도 차", [free, holed, shut].map((x) => x.gap.toFixed(2)).join(" < "), "℃");
say(shut.mass < 5e-3, "층 바닥이 있을 때 칸마다 남는 질량", shut.mass.toExponential(1), "/s");
const spec = { length: 24, width: 10, height: 3.6, u_wall: 0.35, u_roof: 0.3, housing: "cage", tiers: 5, fans: 6, shaft_area: 2, floors: 1, birds: 20000, cage_form: "h", rows: 0, nests: "one", perch: true, side_area: 20, inlet_area: 30 };
const barn = (level, end, model, kind = {}) => {
  const st = { bc: [end ? 30 : 0, 0.003, end ? 30 : 0, 0.003, end ? 30 : 0, end ? 45 : 5, 0.3, 1.2e5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], cells: Array(72).fill(end ? 31 : 15), cells_rh: Array(72).fill(60), co2: 1500, mean: end ? 31 : 15, rh: 60, end, opening: end ? 100 : 15, fans: end ? 5 : 1 };
  const h = house({ ...spec, ...kind }, st, true, 1380, level, model), f = h.flow, stop = h.until * (end ? 1.5 : 3); // 어림한 온도에서 시작하므로 오래 돌린다
  while (f.time < stop) { h.feed(); const dt = f.step(0.5); if (f.time > stop * 0.6) f.average(dt); }
  return { mass: f.leakiness(), heat: 1 + h.gap(), t: fieldOf(h).avg };
};
for (const end of [false, true]) {
  const n = end ? "터널" : "측벽 입기", a = barn(1, end, "rng"), b = barn(2, end, "rng");
  say(a.mass < 5e-3, n, "칸마다 남는 질량", a.mass.toExponential(1), "/s");
  near(`${n} 나간 열/든 열`, a.heat, 1, 0.03); near(`${n} 닭 자리 평균 (해상도 중, 상)`, a.t, b.t, 0.04);
  for (const m of ["zero", "ke", "sst", "les"]) near(`${n} 닭 자리 평균 (${m}, rng)`, barn(0, end, m).t, barn(0, end, "rng").t, 0.05);
}
// 구조물: 세 구조 모두 터지지 않고 열이 맞아야 한다
for (const [name, kind] of [["계단식 케이지", { cage_form: "a", tiers: 3 }], ["평사", { housing: "floor" }]]) for (const end of [false, true]) { const a = barn(0, end, "rng", kind); say(a.mass < 5e-3, name, end ? "터널" : "측벽", "칸마다 남는 질량", a.mass.toExponential(1), "/s"); near(`${name} ${end ? "터널" : "측벽"} 나간 열/든 열`, a.heat, 1, 0.05); }
process.exit(bad ? 1 : 0);
