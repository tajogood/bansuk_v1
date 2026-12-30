"use client";

/* 역가군표 누적: 성적서의 역가군표와 같은 모양(0~18칸, 칸마다 마리 수)을 채혈일 순으로 쌓는다.
   같은 칸이 위아래로 이어지므로 색이 오른쪽으로 옮겨 가면 역가가 오른 것이다. 합계 줄 아래 작은 세모는 그 채혈의 평균. */
import { useMemo, useState } from "react";
import { ageOf } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { MAX_GROUP } from "@/lib/lab";
import type { TiterSeries } from "@/lib/types";
import { levelOf } from "./HouseSection";
import { rowStats } from "./ReportSheet";

type Pt = TiterSeries["points"][number];
type Row = { label: string; position: "front" | "back" | null; level: number; counts: number[] };
type Day = { day: string; age: number | null; id: number | null; rows: Row[]; total: number[] };

const COLS = Array.from({ length: MAX_GROUP + 1 }, (_, i) => i);
const add = (a: number[], b: number[]) => COLS.map((g) => (a[g] || 0) + (b[g] || 0));
const ymd = (d: string) => d.slice(2).replaceAll("-", ".");

function daysOf(points: Pt[]): Day[] {
  const by = new Map<string, Day>();
  points.forEach((p) => {
    if (!p.sampled_on) return;
    const d = by.get(p.sampled_on) ?? { day: p.sampled_on, age: p.age_days, id: p.submission_id ?? null, rows: [], total: COLS.map(() => 0) };
    const counts = p.counts ?? [];
    const position = (p.position ?? null) as Row["position"];
    const label = p.layer ?? (position ? "" : p.group_label ?? "");
    const same = d.rows.find((r) => r.label === label && r.position === position);
    if (same) same.counts = add(same.counts, counts);
    else d.rows.push({ label, position, level: levelOf(p.layer) ?? 99, counts: add([], counts) });
    d.total = add(d.total, counts);
    by.set(p.sampled_on, d);
  });
  const out = [...by.values()].sort((a, b) => a.day.localeCompare(b.day));
  out.forEach((d) => d.rows.sort((a, b) => a.level - b.level || a.label.localeCompare(b.label, "ko", { numeric: true }) || (a.position === "back" ? 1 : 0) - (b.position === "back" ? 1 : 0)));
  return out;
}

function Cells({ counts, mark }: { counts: number[]; mark?: boolean }) {
  const st = rowStats(counts);
  const n = counts.reduce((a, b) => a + b, 0);
  const at = st ? Math.min(MAX_GROUP, Math.floor(st.mean + 0.5)) : -1;
  return (
    <>
      <td className="num tt-n">{n}</td>
      {COLS.map((g) => (
        <td key={g} className={`tt-c${counts[g] ? " is-on" : ""}`} style={counts[g] ? ({ "--h": counts[g] / n } as React.CSSProperties) : undefined}>
          {counts[g] ? <span>{counts[g]}</span> : null}
          {mark && st && g === at && <i style={{ left: `${Math.min(97, Math.max(3, (st.mean - g + 0.5) * 100))}%` }} />}
        </td>
      ))}
      <td className="num tt-m">{st ? (Math.round(st.mean * 10 + 1e-9) / 10).toFixed(1) : "—"}</td>
      <td className="num">{st ? st.sd.toFixed(1) : "—"}</td>
    </>
  );
}

export default function TiterTable({ points, highlight }: { points: Pt[]; highlight?: string | null }) {
  const t = useT();
  const days = useMemo(() => daysOf(points), [points]);
  const split = days.some((d) => d.rows.length > 1 || d.rows.some((r) => r.label || r.position));
  const total = days.reduce((a, d) => a + d.rows.length + 1, 0);
  // 채혈이 많으면 처음에는 합계만 (흐름이 한 화면에 들어오게)
  const [open, setOpen] = useState(total <= 26);
  const detail = split && open;
  return (
    <div className="tt">
      <div className="tt-head">
        <h4>{t("역가군표")}</h4>
        {split && <button type="button" className="link-btn lr-noprint" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("합계만 보기") : t("층·앞뒤별로 보기")}</button>}
      </div>
      <div className="tt-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("채혈")}</th>
              {detail && <th>{t("층·위치")}</th>}
              <th className="num">{t("시료수")}</th>
              {COLS.map((g) => <th key={g} className="tt-g">{g}</th>)}
              <th className="num">{t("평균")}</th>
              <th className="num">{t("흩어짐")}</th>
            </tr>
          </thead>
          {days.map((d) => {
            const one = d.rows.length === 1 && detail;
            const rows = detail ? d.rows : [];
            const head = (
              <th scope="rowgroup" rowSpan={detail ? rows.length + (one ? 0 : 1) : 1} className="tt-day">
                {d.id ? <a href={`/lab/?id=${d.id}`}>{ymd(d.day)}</a> : ymd(d.day)}
                <small>{ageOf(d.age)}</small>
              </th>
            );
            return (
              <tbody key={d.day} className={highlight === d.day ? "is-hl" : ""}>
                {rows.map((r, i) => (
                  <tr key={`${r.label}-${r.position}`} className={r.position === "back" ? "is-back" : ""}>
                    {i === 0 && head}
                    <td className="tt-pos">{r.label}{r.position && <em>{r.position === "back" ? t("뒤") : t("앞")}</em>}</td>
                    <Cells counts={r.counts} mark={one} />
                  </tr>
                ))}
                {!one && (
                  <tr className={detail ? "tt-sum" : "tt-only"}>
                    {!detail && head}
                    {detail && <td className="tt-pos">{t("합계")}</td>}
                    <Cells counts={d.total} mark />
                  </tr>
                )}
              </tbody>
            );
          })}
        </table>
      </div>
      <p className="tt-note">{t("칸의 숫자는 마리 수입니다. 색이 오른쪽으로 옮겨 가면 역가가 오른 것이고, 작은 세모(▲)가 평균입니다.")}</p>
    </div>
  );
}
