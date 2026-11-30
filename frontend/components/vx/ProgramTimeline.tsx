"use client";

/* 백신프로그램 타임라인: 일령 축(육성기 → 산란 개시) 위에 접종 항목을 종류별 줄로 놓는다.
   diff를 주면 새로 생긴 항목·옮긴 항목(이전 자리 흐리게 + 화살표)·뺀 항목을 강조한다. */
import { useEffect, useMemo, useRef, useState } from "react";
import { label } from "@/lib/cases";
import { k, useT } from "@/lib/i18n";
import type { AdviceItem, DiffRow, Validation } from "@/lib/types";
import { ROUTES, ageWeeks } from "@/lib/vaccines";

const LANES: { key: string; label: string; match: (k: string | null) => boolean }[] = [
  { key: "live", label: k("생독·생균"), match: (k) => k === "live" || k === "vector" },
  { key: "inactivated", label: k("사독"), match: (k) => k === "inactivated" },
  { key: "other", label: k("투약·기타"), match: (k) => k !== "live" && k !== "vector" && k !== "inactivated" },
];

const DCOLOR: Record<string, string> = {
  nd: "var(--bs-c2)", ib: "var(--bs-c2)", ibd: "var(--bs-c4)", ilt: "var(--bs-c3)", apv: "var(--bs-c7)", lpai: "var(--bs-c1)",
  fowl_typhoid: "var(--bs-c6)", ciav: "var(--bs-c6)", mg_ms: "var(--bs-c5)", fowl_pox: "var(--bs-c3)", ae: "var(--bs-c3)",
  coccidiosis: "var(--bs-c5)", colibacillosis: "var(--bs-c7)", marek: "var(--bs-c4)", eds: "var(--bs-c1)",
};

export function itemColor(it: { diseases: string[]; kind: string | null }) {
  if (it.kind === "inactivated") return "var(--bs-c1)";
  for (const d of it.diseases) if (DCOLOR[d]) return DCOLOR[d];
  return "var(--bs-c0)";
}

type Mark = "added" | "moved" | "changed" | null;

export default function ProgramTimeline({
  items,
  diff = [],
  currentAge = null,
  validation = [],
  maxAge = 125,
  height,
}: {
  items: AdviceItem[];
  diff?: DiffRow[];
  currentAge?: number | null;
  validation?: Validation[];
  maxAge?: number;
  height?: number;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(900);
  const [tip, setTip] = useState<{ x: number; y: number; it: AdviceItem; mark: Mark; from?: number } | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver((e) => setW(Math.max(420, e[0].contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const shown = items.filter((i) => i.age_days <= maxAge);
  const later = items.filter((i) => i.age_days > maxAge);
  const warnAges = useMemo(() => new Set(validation.filter((v) => v.level !== "info").flatMap((v) => v.ages)), [validation]);

  const markOf = (it: AdviceItem): { mark: Mark; from?: number } => {
    for (const d of diff) {
      if (d.vaccine !== it.vaccine || d.age_days !== it.age_days) continue;
      if (d.type === "added") return { mark: "added" };
      if (d.type === "moved") return { mark: "moved", from: d.from_age };
      if (d.type === "replaced" || d.type === "route") return { mark: "changed" };
    }
    return { mark: null };
  };
  const removed = diff.filter((d) => d.type === "removed" && d.age_days <= maxAge);

  const L = 92;
  const R = 18;
  const top = 30;
  const laneH = height ? (height - top - 26) / 3 : 54;
  const x = (age: number) => L + (Math.min(age, maxAge) / maxAge) * (w - L - R);
  const H = top + laneH * LANES.length + 26;

  // 같은 줄·같은 일령은 위아래로 쌓는다
  const placed = LANES.map((lane) => {
    const rows = shown.filter((i) => lane.match(i.kind));
    const byAge = new Map<number, AdviceItem[]>();
    rows.forEach((r) => byAge.set(r.age_days, [...(byAge.get(r.age_days) ?? []), r]));
    return { lane, groups: [...byAge.entries()] };
  });
  const weeks = Array.from({ length: Math.floor(maxAge / 7) + 1 }, (_, i) => i * 7);
  const LAY = 120;

  return (
    <div className="vt-wrap" ref={box}>
      <svg width={w} height={H} role="img" aria-label={t("백신프로그램 타임라인")}>
        <defs>
          <linearGradient id="vt-rear" x1="0" x2="1">
            <stop offset="0" stopColor="var(--bs-barn)" stopOpacity="0.07" />
            <stop offset="1" stopColor="var(--bs-barn)" stopOpacity="0.02" />
          </linearGradient>
          <marker id="vt-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="var(--bs-ink-2)" />
          </marker>
        </defs>
        <rect x={x(0)} y={top - 6} width={x(Math.min(LAY, maxAge)) - x(0)} height={laneH * 3 + 6} fill="url(#vt-rear)" rx="10" />
        <text x={x(2)} y={top - 12} className="vt-zone">
          {t("육성기")}
        </text>
        {LAY <= maxAge && (
          <g>
            <line x1={x(LAY)} x2={x(LAY)} y1={top - 6} y2={top + laneH * 3} className="vt-lay" />
            <text x={x(LAY) - 4} y={top - 12} textAnchor="end" className="vt-zone">
              {t("산란 개시 전 기준 {d}일령", { d: LAY })}
            </text>
          </g>
        )}
        {weeks.map((d) => (
          <g key={d}>
            <line x1={x(d)} x2={x(d)} y1={top} y2={top + laneH * 3} className={d % 28 === 0 ? "vt-grid vt-grid-strong" : "vt-grid"} />
            {d % 14 === 0 && (
              <text x={x(d)} y={H - 8} textAnchor="middle" className="vt-tick">
                {t("{w}주", { w: d / 7 })}
              </text>
            )}
          </g>
        ))}
        {placed.map(({ lane }, li) => (
          <g key={lane.key}>
            <line x1={L - 6} x2={w - R} y1={top + laneH * (li + 1)} y2={top + laneH * (li + 1)} className="vt-lane" />
            <text x={10} y={top + laneH * li + laneH / 2 + 4} className="vt-lanelabel">
              {t(lane.label)}
            </text>
          </g>
        ))}
        {currentAge != null && currentAge <= maxAge && (
          <g>
            <line x1={x(currentAge)} x2={x(currentAge)} y1={top - 4} y2={top + laneH * 3} className="vt-now" />
            <rect x={x(currentAge) - 30} y={top + laneH * 3 + 2} width="60" height="17" rx="8.5" className="vt-nowtag" />
            <text x={x(currentAge)} y={top + laneH * 3 + 14} textAnchor="middle" className="vt-nowtext">
              {t("{d}일령", { d: currentAge })}
            </text>
          </g>
        )}
        {removed.map((d, i) => {
          const li = 0;
          return (
            <g key={`rm${i}`} className="vt-removed">
              <circle cx={x(d.age_days)} cy={top + laneH * li + laneH / 2} r="7" />
              <title>{t("뺌: {d}일령 {v}", { d: d.age_days, v: d.vaccine })}</title>
            </g>
          );
        })}
        {placed.map(({ lane, groups }, li) =>
          groups.map(([age, its]) =>
            its.map((it, k) => {
              const n = its.length;
              const step = Math.min(15, (laneH - 16) / Math.max(1, n - 1 || 1));
              const cy = top + laneH * li + laneH / 2 + (k - (n - 1) / 2) * (n > 1 ? step : 0);
              const cx = x(age);
              const { mark, from } = markOf(it);
              const warn = warnAges.has(age);
              return (
                <g
                  key={`${lane.key}-${age}-${k}`}
                  className={`vt-dot${mark ? ` is-${mark}` : ""}${warn ? " is-warn" : ""}`}
                  onMouseEnter={() => setTip({ x: cx, y: cy, it, mark, from })}
                  onMouseLeave={() => setTip(null)}
                >
                  {mark === "moved" && from != null && from <= maxAge && (
                    <>
                      <circle cx={x(from)} cy={cy} r="6" className="vt-ghost" />
                      <path d={`M${x(from) + (from < age ? 8 : -8)} ${cy} L${cx + (from < age ? -10 : 10)} ${cy}`} className="vt-move" markerEnd="url(#vt-arrow)" />
                    </>
                  )}
                  {(mark === "added" || mark === "moved" || mark === "changed") && <circle cx={cx} cy={cy} r="11" className="vt-halo" />}
                  <circle cx={cx} cy={cy} r={it.kind === "inactivated" ? 7.5 : 6.5} fill={itemColor(it)} className="vt-core" />
                  {it.kind === "inactivated" && <circle cx={cx} cy={cy} r="2.6" fill="var(--bs-surface-solid, #fff)" />}
                </g>
              );
            }),
          ),
        )}
      </svg>
      {tip && (
        <div className="vt-tip" style={{ left: Math.min(tip.x + 14, w - 250), top: Math.max(4, tip.y - 18) }}>
          <strong>
            {t("{d}일령", { d: tip.it.age_days })} · {ageWeeks(tip.it.age_days)}
          </strong>
          <span className="vt-tip-name">{tip.it.vaccine}</span>
          <span>{label(ROUTES, tip.it.route || tip.it.default_route || "")}</span>
          {tip.it.note && <span className="vt-tip-note">{tip.it.note}</span>}
          {tip.mark === "added" && <em className="vt-tag-add">{t("새로 추가")}</em>}
          {tip.mark === "moved" && <em className="vt-tag-move">{t("{a}일령에서 옮김", { a: tip.from ?? 0 })}</em>}
          {tip.mark === "changed" && <em className="vt-tag-move">{t("바뀜")}</em>}
        </div>
      )}
      {later.length > 0 && (
        <p className="vt-later">
          {t("산란기 정기 접종 {n}회 ({a}일령 이후) 는 표에서 볼 수 있습니다", { n: later.length, a: maxAge })}
        </p>
      )}
    </div>
  );
}
