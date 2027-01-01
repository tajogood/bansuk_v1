"use client";

/* 케이지 층(단)별 보기: 어느 층을 볼지 고르는 단추, 층별 표, 통로에서 볼 때 층 이름표 */
import { useMemo } from "react";
import type { VentSpec } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cageRows, laneOf, tierStats, type Barn, type Field } from "./barn.ts";
import { tempCss } from "./color";
import type { Pin } from "./Barn3D";

type T = ReturnType<typeof useT>;
/** null: 계사 전체의 공기, -1: 모든 케이지의 겉, 0부터: 그 층의 케이지 */
export type TierPick = number | null;

export const tierOptions = (t: T, n: number): [string, string][] => [["air", t("계사 전체")], ["-1", t("케이지 전체")], ...Array.from({ length: n }, (_, k): [string, string] => [String(k), t("케이지 {n}층", { n: k + 1 })])];
export const tierKey = (v: TierPick) => (v === null ? "air" : String(v));
export const tierOf = (v: string): TierPick => (v === "air" ? null : Number(v));

/** 사진처럼 통로에 섰을 때 옆 줄의 층마다 붙이는 이름표. storey: 건물의 몇 번째 층 (0부터) */
export function tierPins(t: T, barn: Barn, walk: number, f: number, storey: number, pick: TierPick): Pin[] {
  const g = cageRows(barn), ln = laneOf(barn, g);
  if (barn.housing !== "cage" || !g.at.length) return [];
  const x = Math.min(g.x1 - 0.5, 0.6 + walk * (barn.length - 4) + 3.4), q = Math.min(storey, barn.levels - 1);
  const side = g.at.some((z) => Math.abs(z + g.wide / 2 - ln[0]) < 0.05) ? 1 : -1, edge = side > 0 ? ln[0] : ln[1];
  return Array.from({ length: g.tiers }, (_, k) => ({ id: `tier${k}`, f, x, y: g.bands[q][0] + g.pitch * (k + 0.5) - 0.06, z: edge - side * g.step * k, node: <span className={`b3-pin is-plain is-tier${pick === k ? " is-on" : ""}`}>{t("{n}층", { n: k + 1 })}</span> }));
}

/** 케이지 층수. 사람들이 말하는 '3층 케이지'의 3 */
export function TierSelect({ spec, on }: { spec: VentSpec; on: (n: number) => void }) {
  const t = useT();
  return <label>{t("케이지 층수")}<select value={spec.tiers} onChange={(e) => on(Number(e.target.value))}>{Array.from({ length: 14 }, (_, n) => <option key={n} value={n + 1}>{t("{n}층", { n: n + 1 })}</option>)}</select></label>;
}

/** 건물 층수를 케이지 층수로 잘못 넣은 것을 한 번에 바로잡는다 */
export function FloorHint({ spec, on }: { spec: VentSpec; on: (tiers: number) => void }) {
  const t = useT(), n = spec.floors;
  if (n < 2) return null;
  return <p className="vt-floorhint">{t("지금은 건물 자체가 {n}층입니다. 케이지가 {n}층으로 쌓인 계사라면 바꿔 주세요.", { n })} <button type="button" className="btn-ghost" onClick={() => on(n)}>{t("케이지 {n}층으로 바꾸기", { n })}</button></p>;
}

export function TierTable({ barn, field, storey, pick, onPick }: { barn: Barn; field: Field; storey: number; pick: TierPick; onPick: (v: TierPick) => void }) {
  const t = useT(), rows = useMemo(() => tierStats(field, barn, Math.min(storey, barn.levels - 1)), [field, barn, storey]);
  if (!rows.length) return null;
  const gap = Math.max(...rows.map((r) => r.temp)) - Math.min(...rows.map((r) => r.temp));
  return (
    <div className="vt-tiers">
      <table className="vt-floors"><thead><tr><th>{t("케이지")}</th><th>{t("평균 온도")}</th><th>{t("가장 낮고 높은 곳")}</th><th>{t("습도")}</th><th>{t("풍속")}</th><th>CO₂</th></tr></thead>
        <tbody>{rows.map((r, k) => ({ r, k })).reverse().map(({ r, k }) => <tr key={k} className={pick === k ? "is-now" : undefined}><th scope="row"><button type="button" aria-pressed={pick === k} onClick={() => onPick(pick === k ? null : k)}>{t("{n}층", { n: k + 1 })}</button></th><td><i className="vt-dot" style={{ background: tempCss(r.temp) }} /><b>{r.temp.toFixed(1)}℃</b></td><td>{r.lo.toFixed(1)}~{r.hi.toFixed(1)}℃</td><td>{Math.round(r.rh)}%</td><td>{r.speed.toFixed(2)}m/s</td><td>{(Math.round(r.co2 / 10) * 10).toLocaleString()}ppm</td></tr>)}</tbody></table>
      {rows.length > 1 && <p className="vt-cap">{t("층끼리 평균 온도 차이는 {v}℃입니다.", { v: gap.toFixed(1) })}</p>}
    </div>
  );
}
