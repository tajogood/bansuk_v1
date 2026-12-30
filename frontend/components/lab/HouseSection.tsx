"use client";

/* 계사 옆모습(단면): 왼쪽이 앞(입구), 오른쪽이 뒤. 아래가 1층.
   채혈한 자리마다 평균 역가군을 적고 진하기로 칠한다. 1층 앞 → 맨 위층 뒤 화살표가 입구에서 가장 먼 대각선이다.
   svg 안에 <g>로 그려서 추이 그림(날짜 줄)과 성적서 양쪽에서 같이 쓴다. */
import { useT } from "@/lib/i18n";
import type { SeroRow, SpreadCell } from "@/lib/types";

export const levelOf = (layer: string | null | undefined): number | null => {
  const m = /^\s*(\d{1,2})\s*(층|단|F)?\s*$/.exec(layer ?? "");
  return m ? Number(m[1]) : null;
};

/** 성적서 줄 → 단면 칸 (백엔드 sero_spread._cells 와 같은 계산) */
export function cellsOf(rows: SeroRow[]): SpreadCell[] {
  const by = new Map<string, { level: number | null; position: "front" | "back" | null; sum: number; n: number }>();
  rows.forEach((r) => {
    const level = levelOf(r.layer), position = r.position ?? null;
    if (!level && !position) return;
    const key = `${level}|${position}`;
    const c = by.get(key) ?? { level, position, sum: 0, n: 0 };
    r.counts.forEach((v, g) => { c.sum += g * (v || 0); c.n += v || 0; });
    by.set(key, c);
  });
  return [...by.values()].filter((c) => c.n).map((c) => ({ level: c.level, position: c.position, mean: Math.round((c.sum / c.n) * 10 + 1e-9) / 10, n: c.n }));
}

export function diagOf(cells: SpreadCell[]) {
  const fr = cells.filter((c) => c.level && c.position === "front").sort((a, b) => a.level! - b.level!)[0];
  const bk = cells.filter((c) => c.level && c.position === "back").sort((a, b) => b.level! - a.level!)[0];
  if (!fr || !bk || bk.level! <= fr.level!) return null;
  return { from_level: fr.level!, to_level: bk.level!, near: fr.mean, far: bk.mean, gap: Math.round((bk.mean - fr.mean) * 10) / 10 };
}

/** 대각선 화살표 색: 1군 넘게 낮으면 '덜 퍼짐', 높으면 '뒤가 높음', 그 안이면 고름 */
export const diagTone = (gap: number) => (gap <= -1 ? "low" : gap >= 1 ? "high" : "even");

type Slot = { level: number | null; position: "front" | "back" | null };
export const SECTION_W = 116;
const CW = 40, CH = 21, GAP = 16;
export const sectionH = (levels: number) => 16 + Math.max(1, levels) * (CH + 5) + 4;

export function HouseGlyph({ cells, levels, x, y }: { cells: SpreadCell[]; levels: number; x: number; y: number }) {
  const t = useT();
  const L = Math.max(1, levels);
  const H = sectionH(L);
  const left = x - SECTION_W / 2;
  const cx = (p: "front" | "back" | null) => (p === "back" ? x + GAP / 2 : p === "front" ? x - GAP / 2 - CW : x - CW / 2);
  const cy = (lv: number) => y + 16 + (L - lv) * (CH + 5);
  const d = diagOf(cells);
  const byLevel = levels > 0;
  const slots: Slot[] = byLevel
    ? Array.from({ length: L }, (_, i) => i + 1).flatMap((lv): Slot[] => {
        const here = cells.filter((c) => c.level === lv);
        return here.length && here.every((c) => !c.position) ? [{ level: lv, position: null }] : [{ level: lv, position: "front" }, { level: lv, position: "back" }];
      })
    : cells.some((c) => c.position) ? [{ level: null, position: "front" }, { level: null, position: "back" }] : [];
  return (
    <g className="hs">
      {/* 지붕과 벽 */}
      <path d={`M${left} ${y + 12} L${x} ${y} L${left + SECTION_W} ${y + 12} V${y + H} H${left} Z`} className="hs-wall" />
      {/* 층을 나누지 않은 채혈: 앞·뒤 칸을 전 층 높이로 */}
      {byLevel && cells.filter((c) => !c.level).map((c) => (
        <g key={`all-${c.position}`} className="hs-on">
          <title>{t("{w}: 평균 {m}군 ({n}수)", { w: c.position === "front" ? t("앞") : t("뒤"), m: c.mean.toFixed(1), n: c.n })}</title>
          <rect x={cx(c.position)} y={cy(L)} width={CW} height={L * (CH + 5) - 5} rx={4} style={{ "--v": `${Math.round(Math.min(1, c.mean / 14) * 88) + 6}%` } as React.CSSProperties} />
          <text x={cx(c.position) + CW / 2} y={cy(L) + (L * (CH + 5) - 5) / 2 + 4} textAnchor="middle" className={c.mean > 13 ? "is-inv" : c.mean > 8.6 ? "is-inv-d" : ""}>{c.mean.toFixed(1)}</text>
        </g>
      ))}
      {slots.filter((s) => !(byLevel && cells.some((c) => !c.level && c.position === s.position))).map((s) => {
        const c = cells.find((v) => v.level === s.level && v.position === s.position);
        const yy = cy(s.level ?? 1);
        const where = [s.level ? t("{n}층", { n: s.level }) : "", s.position === "front" ? t("앞") : s.position === "back" ? t("뒤") : ""].filter(Boolean).join(" ");
        return (
          <g key={`${s.level}-${s.position}`} className={c ? "hs-on" : "hs-off"}>
            <title>{c ? t("{w}: 평균 {m}군 ({n}수)", { w: where, m: c.mean.toFixed(1), n: c.n }) : t("{w}: 채혈하지 않음", { w: where })}</title>
            <rect x={cx(s.position)} y={yy} width={CW} height={CH} rx={4} style={c ? ({ "--v": `${Math.round(Math.min(1, c.mean / 14) * 88) + 6}%` } as React.CSSProperties) : undefined} />
            {c && <text x={cx(s.position) + CW / 2} y={yy + CH / 2 + 4} textAnchor="middle" className={c.mean > 13 ? "is-inv" : c.mean > 8.6 ? "is-inv-d" : ""}>{c.mean.toFixed(1)}</text>}
          </g>
        );
      })}
      {d && (() => {
        const x1 = x - GAP / 2 - 1, y1 = cy(d.from_level) + 3, x2 = x + GAP / 2 + 1, y2 = cy(d.to_level) + CH - 3;
        const a = Math.atan2(y2 - y1, x2 - x1), h = 6;
        const p = (k: number) => `${x2 - h * Math.cos(a + k)},${y2 - h * Math.sin(a + k)}`;
        return (
          <g className={`hs-diag is-${diagTone(d.gap)}`}>
            <line x1={x1} y1={y1} x2={x2 - 4 * Math.cos(a)} y2={y2 - 4 * Math.sin(a)} />
            <polygon points={`${x2},${y2} ${p(0.5)} ${p(-0.5)}`} />
          </g>
        );
      })()}
    </g>
  );
}

/** 성적서 한 장의 단면 (이번 채혈만) */
export default function HouseSection({ rows }: { rows: SeroRow[] }) {
  const t = useT();
  const cells = cellsOf(rows);
  const levels = Math.max(0, ...cells.map((c) => c.level ?? 0));
  if (!levels || cells.length < 2) return null;
  const d = diagOf(cells);
  const h = sectionH(levels) + 18;
  return (
    <figure className="hs-fig">
      <svg viewBox={`0 0 ${SECTION_W + 4} ${h}`} width={SECTION_W + 34} role="img" aria-label={t("계사 단면: 앞·뒤와 층별 평균 역가군")}>
        <HouseGlyph cells={cells} levels={levels} x={(SECTION_W + 4) / 2} y={1} />
        <text x={24} y={h - 5} textAnchor="middle" className="hs-ax">{t("앞")}</text>
        <text x={SECTION_W - 20} y={h - 5} textAnchor="middle" className="hs-ax">{t("뒤")}</text>
      </svg>
      {d && (
        <figcaption className={`hs-cap is-${diagTone(d.gap)}`}>
          {t("{a}층 앞 → {b}층 뒤", { a: d.from_level, b: d.to_level })}
          <b>{d.gap > 0 ? "+" : ""}{d.gap.toFixed(1)}</b>
        </figcaption>
      )}
    </figure>
  );
}
