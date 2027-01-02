/* 공개 논문 계사와 우리 엔진 비교 (적용 전·후 같은 잣대로 재려고 둔 벤치마크)
   기준: Agriculture 2026, 16(15) 1674 (CC BY) — 중국 밀폐형 5단 케이지 산란계사, ANSYS Fluent 430만 칸, Realizable k-e
     계사 90 x 15 x 7.5 m, 5단 5열, 29주령 하이라인브라운 48,000수 평균 1.992 kg, 산란 58.45 g/일
     쿨링패드 입기 28.24 도 / 3.48 m/s / 87%, 입기창 2x1 m 24개(48 m2) -> 167 m3/s, 팬 쪽 0 Pa
   논문이 낸 값 (기준안): 케이지 구역 가운데~뒤쪽 풍속 약 0.8~1.0 m/s, 입기 쪽 최고 2.42~2.73 m/s,
     모든 단 평균 30 도 넘음, 팬 쪽 국부 최고 약 31 도, 풍속 불균일계수 0.44736
   우리 결과 (4450a0f, rng): 케이지 구역 최고 30.9 도(해상도 상), 불균일계수 0.457. 온도와 고르기는 430만 칸
     상용 해석과 0.5 도 / 3% 안에서 맞는다. 풍속은 논문의 절반인데, 논문은 케이지 덩어리를 다공성 매질 하나로
     뭉뚱그려 '케이지 구역 풍속'이 덩어리 전체를 지나는 겉보기 속도인 반면 우리는 단 사이 틈을 실제로 풀므로
     같은 양이 아니다. 두 논문의 다공성 계수(수평 C2 0.82 / 11.07, 점성 11381 / 4413 m-2)를 넣어 봤으나
     케이지 구역 풍속 0.53 -> 0.34 m/s, 불균일계수 0.46 -> 0.69, 나간열/든열 1.08 -> 1.16 으로 모두 나빠져 쓰지 않았다.
     수평만 넣어도 같았으므로 원인은 수직 이방성이 아니라 수평 저항 자체다.
   실행: node --experimental-strip-types scripts/bench-layer.mjs */
import { house, fieldOf } from "../components/vent/barn.ts";

const psat = (t) => 610.94 * Math.exp((17.625 * t) / (t + 243.04));
const wOf = (t, rh) => (0.622 * (rh / 100) * psat(t)) / (101325 - (rh / 100) * psat(t));
const SUPPLY = 28.24, Q = 48 * 3.48; // m3/s

const SPEC = {
  length: 90, width: 15, height: 7.5, u_wall: 0.5, u_roof: 0.4, tightness: "normal",
  birds: 48000, weight_kg: 1.992, egg_kg: 0.05845, housing: "cage", tiers: 5, cage_form: "h", rows: 5, nests: "none", perch: false,
  heat_adj: 100, fans: 14, fan_condition: 100, shaft_area: 2, floors: 1, side_area: 0, inlet_area: 48, free_area: 100,
  manure: "semiweekly", deck_open: 40, void_width: 3,
};
// 터널 환기 한 시각. 바깥 35 도, 쿨링패드를 지난 입기가 28.24 도 87%
const ST = {
  bc: [35, wOf(35, 55), SUPPLY, wOf(SUPPLY, 87), 42, Q, 0.3, 1.2e5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  cells: Array(72).fill(30.4), cells_rh: Array(72).fill(75), co2: 1200, mean: 30.4, rh: 75, end: true, opening: 100, fans: 14,
};

const run = (level = 1, model = "rng") => {
  const h = house(SPEC, ST, true, 1320, level, model), f = h.flow, stop = h.until * 1.6;
  while (f.time < stop) { h.feed(); const dt = f.step(0.5); if (f.time > stop * 0.6) f.average(dt); }
  const m = f.averaged ? f.mean : f.f, { nx, ny, nz } = f;
  // 닭이 있는 칸(케이지 구역)만 본다
  let n = 0, sv = 0, sv2 = 0, st_ = 0, tmax = -99, vmax = 0;
  const band = [[], [], []]; // 길이를 앞/가운데/뒤 셋으로
  for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
    if (h.place[c] < 0.3) continue;
    const v = Math.hypot(m[0][c], m[1][c], m[2][c]), t = m[3][c];
    n++; sv += v; sv2 += v * v; st_ += t; tmax = Math.max(tmax, t); vmax = Math.max(vmax, v);
    band[Math.min(2, Math.floor((f.cx[i] / f.ex[nx]) * 3))].push([v, t]);
  }
  const mean = sv / n, sd = Math.sqrt(Math.max(0, sv2 / n - mean * mean));
  const avg = (a, q) => a.reduce((s, x) => s + x[q], 0) / a.length;
  return { v: mean, cv: sd / mean, vmax, t: st_ / n, tmax, rise: tmax - SUPPLY,
    vband: band.map((a) => avg(a, 0)), tband: band.map((a) => avg(a, 1)), cells: f.n, mass: f.leakiness(), heat: 1 + h.gap() };
};

const show = (name, r) => {
  const f2 = (x) => x.toFixed(2);
  console.log(`${name}  칸 ${r.cells}`);
  console.log(`  케이지 구역 풍속  평균 ${f2(r.v)} m/s   앞/가운데/뒤 ${r.vband.map(f2).join(" / ")}   최고 ${f2(r.vmax)}`);
  console.log(`  케이지 구역 온도  평균 ${f2(r.t)} 도   앞/가운데/뒤 ${r.tband.map(f2).join(" / ")}   최고 ${f2(r.tmax)}  (입기 대비 +${f2(r.rise)})`);
  console.log(`  풍속 불균일계수   ${r.cv.toFixed(4)}`);
  console.log(`  질량 ${r.mass.toExponential(1)} /s   나간열/든열 ${r.heat.toFixed(3)}`);
};
console.log("[논문]             케이지 구역 풍속 가운데~뒤 0.8~1.0, 입기 쪽 최고 2.42~2.73 / 모든 단 평균 30 도 넘음, 최고 약 31 도 / 불균일계수 0.4474\n");
show("[우리 해상도 중]", run(1, "rng"));
console.log("");
show("[우리 해상도 상]", run(2, "rng"));
