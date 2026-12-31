/** 값 → 색. 온도의 고정 눈금은 쾌적(16~24℃)이 초록, 차가우면 파랑, 더우면 빨강 */
import type { Field } from "./barn.ts";

export type Metric = "temp" | "rh" | "speed" | "co2";
type RGB = [number, number, number];
type Stops = [number, RGB][];
const FIXED: Record<Metric, Stops> = {
  temp: [[-10, [38, 58, 140]], [4, [54, 116, 196]], [13, [96, 178, 214]], [17, [92, 178, 138]], [23, [126, 184, 92]], [27, [232, 184, 60]], [31, [228, 112, 48]], [37, [178, 34, 34]]],
  rh: [[20, [226, 205, 160]], [45, [190, 214, 190]], [65, [104, 178, 196]], [82, [44, 112, 178]], [100, [28, 48, 120]]],
  speed: [[0, [44, 40, 92]], [0.3, [42, 112, 142]], [1, [60, 174, 126]], [2, [186, 216, 72]], [3.5, [250, 232, 110]]],
  co2: [[400, [232, 238, 226]], [1500, [236, 204, 120]], [3000, [218, 120, 62]], [5000, [128, 30, 48]]],
};
/** 차이 강조: 보이는 층 전체에서 낮은 곳 → 높은 곳 */
const HEAT: Stops = [[0, [40, 54, 156]], [0.2, [44, 130, 208]], [0.4, [74, 196, 176]], [0.55, [150, 212, 96]], [0.7, [246, 212, 64]], [0.85, [240, 122, 40]], [1, [176, 24, 36]]];
const mix = (st: Stops, v: number): RGB => {
  if (!(v > st[0][0])) return st[0][1];
  for (let i = 1; i < st.length; i++) if (v <= st[i][0]) { const [a, ca] = st[i - 1], [b, cb] = st[i], f = (v - a) / (b - a); return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f]; }
  return st[st.length - 1][1];
};
export type Range = [number, number] | null;
export const colorOf = (m: Metric, v: number, range?: Range): RGB => (range ? mix(m === "speed" ? FIXED.speed : HEAT, m === "speed" ? ((v - range[0]) / (range[1] - range[0])) * 3.5 : (v - range[0]) / (range[1] - range[0])) : mix(FIXED[m], v));
export const css = (c: RGB) => `rgb(${c.map(Math.round).join(",")})`;
export const FULL: Record<Metric, [number, number]> = { temp: [-10, 37], rh: [20, 100], speed: [0, 3.5], co2: [400, 5000] };
export const UNIT: Record<Metric, string> = { temp: "℃", rh: "%", speed: "m/s", co2: "ppm" };
export const show = (m: Metric, v: number) => (m === "co2" ? Math.round(v / 10) * 10 : v.toFixed(m === "rh" ? 0 : 1)) + UNIT[m];
const LEAST: Record<Metric, number> = { temp: 1.5, rh: 5, speed: 0.4, co2: 150 };
/** 차이 강조의 양 끝: 양쪽 1%를 뺀 폭. 차이가 거의 없을 때 부풀려 보이지 않게 가장 좁은 폭을 둔다 */
export function spanOf(fields: Field[], m: Metric): [number, number] {
  const xs: number[] = [];
  for (const f of fields) { const a = f[m], step = Math.max(1, Math.floor(a.length / 6000)); for (let i = 0; i < a.length; i += step) xs.push(a[i]); }
  xs.sort((a, b) => a - b);
  const lo = m === "speed" ? 0 : xs[Math.floor(xs.length * 0.01)], hi = xs[Math.floor(xs.length * 0.99)], w = Math.max(hi - lo, LEAST[m]), c = (lo + hi) / 2;
  return m === "speed" ? [0, w] : [c - w / 2, c + w / 2];
}
export function legendCss(m: Metric, range?: Range): string {
  const [a, b] = range ?? FULL[m];
  return `linear-gradient(90deg, ${Array.from({ length: 17 }, (_, i) => css(colorOf(m, a + ((b - a) * i) / 16, range))).join(", ")})`;
}
export const tempCss = (t: number) => css(colorOf("temp", t));

/** 구조물의 색 (그림, 단면, 범례가 함께 쓴다) */
export const PART = { cage: "#8fa39a", feed: "#c3ccd1", egg: "#e8c97a", manure: "#4a4036", deck: "#5b7f9c", nest: "#b98652", perch: "#9a7448", pan: "#d2453a", water: "#3f8fd0" };
export type Body = "solid" | "faint" | "off";
