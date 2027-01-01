"use client";

/* 계사 안 구조 고르기: 단면 그림 셋 */
import type { VentSpec } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { PART } from "./color";

export type Kind = "floor" | "a" | "h";
export const kindOf = (s: VentSpec): Kind => (s.housing === "floor" ? "floor" : s.cage_form);
/** 구조를 바꿀 때 함께 바뀌는 값 */
export const switchTo = (s: VentSpec, k: Kind): VentSpec => {
  if (k === kindOf(s)) return s;
  if (k === "floor") return { ...s, housing: "floor", floor_kind: s.floor_kind === "walk" ? "sealed" : s.floor_kind };
  return { ...s, housing: "cage", cage_form: k, rows: 0, tiers: s.housing === "cage" ? s.tiers : 3, floor_kind: s.housing === "floor" && s.floor_kind === "sealed" ? "walk" : s.floor_kind };
};

function Sketch({ kind }: { kind: Kind }) {
  const box = (x: number, y: number, w: number, k: string) => <g key={k}><rect x={x} y={y} width={w} height={9} fill="none" stroke={PART.cage} strokeWidth={1.4} /><circle cx={x + w / 2} cy={y + 5.6} r={2.4} fill="#a5602f" /></g>;
  return (
    <svg viewBox="0 0 120 64" aria-hidden="true">
      <path d="M4 60V24L60 5l56 19v36z" fill="none" stroke="currentColor" strokeWidth={1.8} opacity={0.55} />
      {kind === "h" && [22, 60, 98].map((c) => [0, 1, 2, 3].map((t) => { const y = 47 - t * 9.6; return y > 15 && <g key={`${c}${t}`}>{box(c - 9, y, 9, "l")}{box(c, y, 9, "r")}<path d={`M${c - 9} ${y + 9.6}h18`} stroke={PART.manure} strokeWidth={2} /></g>; }))}
      {kind === "a" && [32, 88].map((c) => [0, 1, 2].map((t) => { const o = 20 - t * 5.4, y = 44 - t * 10; return <g key={`${c}${t}`}>{box(c - o, y, 9, "l")}{box(c + o - 9, y, 9, "r")}</g>; }))}
      {kind === "floor" && <><rect x={5} y={40} width={14} height={12} fill={PART.nest} /><path d="M99 48h16M101 48v11M113 48v11" stroke={PART.perch} strokeWidth={2.4} />{[38, 74].map((x) => <g key={x}><path d={`M${x} 24v26`} stroke="currentColor" opacity={0.4} /><path d={`M${x - 5} 53h10l-2 4h-6z`} fill={PART.pan} /></g>)}{[26, 48, 58, 64, 86, 106].map((x, i) => <circle key={x} cx={x} cy={i === 5 ? 44 : 56.5} r={2.8} fill="#a5602f" />)}</>}
    </svg>
  );
}

export default function Kinds({ spec, on }: { spec: VentSpec; on: (s: VentSpec) => void }) {
  const t = useT(), now = kindOf(spec);
  const list: [Kind, string, string][] = [["floor", t("평사"), t("바닥에서 기르고 산란상, 횃대, 급이라인이 있음")], ["a", t("계단식 케이지 (A형)"), t("위층이 뒤로 물러나고 가운데가 통로")], ["h", t("직립식 케이지 (H형)"), t("수직으로 쌓고 층마다 분뇨벨트")]];
  return <div className="vt-kinds" role="group" aria-label={t("계사 안 구조")}>{list.map(([k, name, note]) => <button key={k} type="button" aria-pressed={now === k} onClick={() => on(switchTo(spec, k))}><Sketch kind={k} /><span><b>{name}</b><small>{note}</small></span></button>)}</div>;
}
