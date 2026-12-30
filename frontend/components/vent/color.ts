/** 온도 → 색. 쾌적(16~24℃)은 초록, 차가우면 파랑, 더우면 빨강 */
const STOPS: [number, [number, number, number]][] = [
  [-10, [38, 58, 140]], [4, [54, 116, 196]], [13, [96, 178, 214]], [17, [92, 178, 138]], [23, [126, 184, 92]], [27, [232, 184, 60]], [31, [228, 112, 48]], [37, [178, 34, 34]],
];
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
