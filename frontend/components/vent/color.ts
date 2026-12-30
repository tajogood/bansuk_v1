/** 온도 → 색. 쾌적(16~24℃)은 초록, 차가우면 파랑, 더우면 빨강 */
const STOPS: [number, [number, number, number]][] = [
  [-10, [38, 58, 140]], [4, [54, 116, 196]], [13, [96, 178, 214]], [17, [92, 178, 138]], [23, [126, 184, 92]], [27, [232, 184, 60]], [31, [228, 112, 48]], [37, [178, 34, 34]],
];
export type Metric = "temp" | "rh";
type RGB = [number, number, number];
/** 습도: 마르면 옅은 모래색, 습하면 짙은 파랑 */
const WET: [number, RGB][] = [[20, [226, 205, 160]], [45, [190, 214, 190]], [65, [104, 178, 196]], [82, [44, 112, 178]], [100, [28, 48, 120]]];
/** 차이 강조: 지금 계사 안에서 낮은 곳 → 높은 곳. 덥다·춥다는 뜻이 아니어서 위 색과 다르게 쓴다 */
const REL: Record<Metric, [number, RGB][]> = {
  temp: [[0, [52, 88, 168]], [0.5, [238, 232, 214]], [1, [206, 92, 44]]],
  rh: [[0, [240, 226, 190]], [1, [24, 72, 142]]],
};
const mix = (st: [number, RGB][], v: number): RGB => {
  if (v <= st[0][0]) return st[0][1];
  for (let i = 1; i < st.length; i++) if (v <= st[i][0]) { const [a, ca] = st[i - 1], [b, cb] = st[i]; return ca.map((c, k) => Math.round(c + ((cb[k] - c) * (v - a)) / (b - a))) as RGB; }
  return st[st.length - 1][1];
};
/** range 가 있으면 그 사이를 넓혀 칠한다 */
export const colorOf = (m: Metric, v: number, range?: [number, number] | null): RGB => (range ? mix(REL[m], (v - range[0]) / (range[1] - range[0])) : m === "temp" ? tempRGB(v) : mix(WET, v));
export const css = (c: RGB) => `rgb(${c.join(",")})`;
export const cellsOf = (s: { cells: number[]; cells_rh: number[] }, m: Metric) => (m === "temp" ? s.cells : s.cells_rh);
/** 차이 강조의 양 끝. 차이가 아주 작을 때 부풀려 보이지 않게 적어도 온도 3℃·습도 8% 폭으로 */
export function spanOf(xs: number[], m: Metric): [number, number] {
  const lo = Math.min(...xs), hi = Math.max(...xs), w = Math.max(hi - lo, m === "temp" ? 3 : 8), c = (lo + hi) / 2;
  return [c - w / 2, c + w / 2];
}
export const FULL: Record<Metric, [number, number]> = { temp: [-10, 37], rh: [20, 100] };
export function legendCss(m: Metric, range?: [number, number] | null): string {
  const [a, b] = range ?? FULL[m];
  return `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => css(colorOf(m, a + ((b - a) * i) / 12, range))).join(", ")})`;
}

export function tempRGB(t: number): [number, number, number] {
  if (t <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [b, cb] = STOPS[i], [a, ca] = STOPS[i - 1];
    if (t <= b) return ca.map((v, k) => Math.round(v + ((cb[k] - v) * (t - a)) / (b - a))) as [number, number, number];
  }
  return STOPS[STOPS.length - 1][1];
}
export const tempCss = (t: number) => `rgb(${tempRGB(t).join(",")})`;
export const TEMP_GRADIENT = `linear-gradient(90deg, ${STOPS.map(([t, c]) => `rgb(${c.join(",")}) ${((t + 10) / 47) * 100}%`).join(", ")})`;
