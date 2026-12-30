"use client";

/* 검사 성적서 화면: 엑셀 성적서와 같은 내용을 웹에서 깔끔하게.
   머리 정보 → 검사 이미지(겔·증폭 곡선) → 결과(ELISA 분포·시료표 / PCR 판정 / Ct) → 소견. 인쇄하면 성적서 한 장. */
import { useEffect, useState } from "react";
import { Tip } from "@/components/help/Help";
import { DISEASES, label } from "@/lib/cases";
import { ageOf } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { IMAGE_KINDS, MAX_GROUP, antigenName, countsOf, elisaStats, formName, isGenericTitle, resultName } from "@/lib/lab";
import { GelFigure } from "./GelMarks";
import HouseSection from "./HouseSection";
import "./history.css";
import SeroDist, { GradePill, bandName } from "./SeroDist";
import type { LabDetail, LabHouseRow, LabImageItem, LabLetterhead, LabSampleRow, SeroEval, SeroRow } from "@/lib/types";

const fmtD = (d: string | null | undefined) => (d ? d.replaceAll("-", ".") + "." : "—");

function Lightbox({ img, onClose }: { img: LabImageItem; onClose: () => void }) {
  const t = useT();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="lr-lightbox" role="dialog" aria-modal="true" aria-label={t("이미지 크게 보기")} onClick={onClose}>
      {img.marks ? (
        <span className="lr-lightbox-fig" onClick={(e) => e.stopPropagation()}>
          <GelFigure src={img.url} marks={img.marks} alt={img.caption ?? ""} />
        </span>
      ) : (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={img.url} alt={img.caption ?? ""} onClick={(e) => e.stopPropagation()} />
      )}
      {img.caption && <p>{img.caption}</p>}
      <button type="button" onClick={onClose} aria-label={t("닫기")}>×</button>
    </div>
  );
}

/** 성적서 아래쪽: 로고 · 발행 기관(상호·주소·연락처) · 직인, 안내 문구.
    직인은 발행한 성적서에만 찍는다 (발행 전 PDF가 공식 성적서처럼 돌지 않게). */
export function ReportFooter({ lh, issued, preview }: { lh: LabLetterhead; issued: boolean; preview?: boolean }) {
  const t = useT();
  return (
    <footer className="lr-foot">
      <div className="lr-foot-row">
        <span className="lr-foot-logo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {lh.logo && <img src={lh.logo} alt={t("로고")} />}
        </span>
        <div className="lr-foot-txt">
          {lh.name && <b>{lh.name}</b>}
          {lh.name_en && <span className="lr-foot-en">{lh.name_en}</span>}
          {lh.address && <span>{lh.address}</span>}
          {lh.contact && <span>{lh.contact}</span>}
        </div>
        <span className="lr-foot-stamp">
          {lh.stamp && (issued || preview
            /* eslint-disable-next-line @next/next/no-img-element */
            ? <img src={lh.stamp} alt={t("직인")} />
            : <span className="lr-foot-ghost">{t("발행하면 직인이 찍힙니다")}</span>)}
        </span>
      </div>
      {lh.note && <p className="lr-foot-note">{lh.note}</p>}
    </footer>
  );
}

export function ReportImages({ images }: { images: LabImageItem[] }) {
  const t = useT();
  const [big, setBig] = useState<LabImageItem | null>(null);
  if (!images.length) return null;
  return (
    <div className={`lr-images n-${Math.min(images.length, 3)}`}>
      {images.map((im) => (
        <figure key={im.id}>
          <button type="button" onClick={() => setBig(im)} aria-label={t("이미지 크게 보기")}>
            {im.marks ? (
              <GelFigure src={im.url} marks={im.marks} alt={im.caption ?? ""} />
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={im.url} alt={im.caption ?? t(IMAGE_KINDS.find((k) => k.code === im.kind)?.label ?? "")} loading="lazy" />
            )}
          </button>
          <figcaption>
            <span className="lr-imgkind">{t(IMAGE_KINDS.find((k) => k.code === im.kind)?.label ?? "기타")}</span>
            {im.caption}
          </figcaption>
        </figure>
      ))}
      {big && <Lightbox img={big} onClose={() => setBig(null)} />}
    </div>
  );
}

/** ELISA 역가군 분포 막대 (0~18) */
export function GroupBars({ counts, label: name }: { counts: number[]; label?: string }) {
  const t = useT();
  const c = Array.from({ length: MAX_GROUP + 1 }, (_, i) => counts[i] || 0);
  const top = Math.max(4, ...c);
  const W = 560, H = 180, L = 26, B = 22, T = 18;
  const bw = (W - L) / c.length;
  return (
    <figure className="lr-bars">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("역가군 분포 {a}", { a: name ?? "" })}>
        {Array.from({ length: top + 1 }, (_, i) => i)
          .filter((v) => v % (top > 8 ? 2 : 1) === 0)
          .map((v) => {
            const y = T + (1 - v / top) * (H - T - B);
            return (
              <g key={v}>
                <line x1={L} x2={W} y1={y} y2={y} className="lr-grid" />
                <text x={L - 6} y={y + 4} textAnchor="end" className="lr-axis">{v}</text>
              </g>
            );
          })}
        {c.map((n, g) => {
          const h = (n / top) * (H - T - B);
          return (
            <g key={g}>
              {n > 0 && <rect x={L + g * bw + bw * 0.18} y={H - B - h} width={bw * 0.64} height={h} rx={2} className="lr-bar" />}
              {n > 0 && <text x={L + g * bw + bw / 2} y={H - B - h - 4} textAnchor="middle" className="lr-val">{n}</text>}
              <text x={L + g * bw + bw / 2} y={H - 6} textAnchor="middle" className="lr-axis">{g}</text>
            </g>
          );
        })}
      </svg>
      <figcaption>{t("가로: 역가군(G), 세로: 마리 수")}</figcaption>
    </figure>
  );
}

function ElisaResult({ d }: { d: LabDetail }) {
  const t = useT();
  const rows = d.samples;
  const st = elisaStats(rows);
  const sero: SeroRow | undefined = d.sero[0];
  const counts = sero?.counts?.length ? sero.counts : countsOf(rows);
  const e = d.elisa;
  return (
    <>
      <div className="lr-stats">
        <div><span>{t("항원")}</span><b>{sero ? antigenName(sero.antigen) : d.target || "—"}</b></div>
        <div><span>{t("시료")}</span><b>{t("{n}수", { n: st.n || sero?.n || 0 })}</b></div>
        <div><span>{t("평균 역가군")}<Tip term="titre_group" /></span><b className="lr-hl">{sero?.mean ?? st.meanG ?? "—"}</b></div>
        <div><span>{t("평균 Titer")}</span><b>{st.meanTiter != null ? Math.round(st.meanTiter).toLocaleString() : "—"}</b></div>
        <div><span>CV<Tip text={t("변이계수: Titer가 계군 안에서 얼마나 고른지. 낮을수록 고르게 접종·감염된 것 (보통 35% 이하면 고름).")} /></span><b>{st.cv != null ? `${st.cv.toFixed(0)}%` : "—"}</b></div>
        <div><span>{t("양성")}</span><b>{rows.length ? `${st.positive}/${rows.length}` : "—"}</b></div>
      </div>
      <GroupBars counts={counts} label={sero ? antigenName(sero.antigen) : undefined} />
      {rows.length > 0 && (
        <div className="lb-scroll">
          <table className="lr-table">
            <thead>
              <tr><th>Sample</th><th className="num">O.D.</th><th className="num">S/P ratio</th><th className="num">Titer</th><th className="num">G</th><th>Result</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id ?? i}>
                  <td>{r.sample}</td>
                  <td className="num">{r.od?.toFixed(3) ?? ""}</td>
                  <td className="num">{r.sp?.toFixed(3) ?? ""}</td>
                  <td className="num">{r.titer?.toLocaleString() ?? ""}</td>
                  <td className="num">{r.titer_group ?? ""}</td>
                  <td><span className={`lb-res is-${r.result}`}>{resultName(r.result)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {e && (e.cutoff_sp != null || e.ranges?.length > 0) && (
        <details className="lr-elisa-spec">
          <summary>
            {t("판정 기준")}: {e.cutoff_sp != null ? `S/P ${e.op === ">=" ? "≥" : ">"} ${e.cutoff_sp}` : ""}
            {e.cutoff_titer != null ? ` (Titer ${e.cutoff_titer.toLocaleString()})` : ""} → {t("양성")} · {t("역가 범위표 보기")}
          </summary>
          <div className="lr-ranges">
            {e.ranges.map(([g, lo, hi]) => (
              <div key={String(g)}><b>G{g}</b> {lo?.toLocaleString()} ~ {hi?.toLocaleString() ?? ""}</div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function SampleResult({ rows, ct }: { rows: LabSampleRow[]; ct: boolean }) {
  const t = useT();
  const real = rows.filter((s) => !s.control);
  const ctrl = rows.filter((s) => s.control);
  return (
    <table className="lr-table lr-pcr">
      <thead>
        <tr>
          <th>{t("시료")}</th>
          {ct && <th className="num">Ct</th>}
          <th>{t("결과")}</th>
        </tr>
      </thead>
      <tbody>
        {[...real, ...ctrl].map((s, i) => (
          <tr key={s.id ?? i} className={s.control ? "is-control" : ""}>
            <td>
              {s.sample}
              {s.control && <small className="lr-ctrl">{t("대조")}</small>}
              {s.house && !s.sample.replace(/\s/g, "").startsWith(s.house.replace(/\s/g, "")) && <small className="lr-ctrl">{s.house}</small>}
            </td>
            {ct && <td className="num">{s.value ?? "—"}</td>}
            <td>
              <span className={`lb-res is-${s.result}`}>{resultName(s.result)}</span>
              {!ct && s.value && <small> {s.value}</small>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function posName(p: string | null | undefined, t: (s: string) => string) {
  return p === "front" ? t("앞") : p === "back" ? t("뒤") : "";
}

/** 역가군 분포 한 줄의 요약: 평균·흩어짐(표준편차)·최저~최고·가운데 50% */
export function rowStats(counts: number[]) {
  const vals: number[] = [];
  counts.forEach((c, g) => { for (let k = 0; k < (c || 0); k++) vals.push(g); });
  const n = vals.length;
  if (!n) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
  const q = (p: number) => { const i = (n - 1) * p, lo = Math.floor(i); return vals[lo] + (vals[Math.min(lo + 1, n - 1)] - vals[lo]) * (i - lo); };
  return { n, mean, sd, min: vals[0], max: vals[n - 1], q1: q(0.25), q3: q(0.75) };
}

/** 표 오른쪽 '분포 그림' 칸: 모든 줄을 같은 0~max 축에 — 가는 선 최저~최고, 굵은 막대 가운데 50%, 점 평균 */
function RangeCell({ counts, pos, maxG }: { counts: number[]; pos: "front" | "back" | null | undefined; maxG: number }) {
  const st = rowStats(counts);
  const x = (g: number) => `${((g + 0.5) / (maxG + 1)) * 100}%`;
  const w = (a: number, b: number) => `${((b - a) / (maxG + 1)) * 100}%`;
  return (
    <div className={`lr-rng p-${pos ?? "none"}`}>
      {Array.from({ length: Math.floor(maxG / 2) + 1 }, (_, k) => <b key={k} className="lr-rng-grid" style={{ left: x(k * 2) }} />)}
      {st && (
        <>
          <span className="lr-rng-line" style={{ left: x(st.min), width: w(st.min, st.max) }} />
          <span className="lr-rng-box" style={{ left: x(st.q1), width: `max(6px, ${w(st.q1, st.q3)})` }} />
          <span className="lr-rng-dot" style={{ left: x(st.mean) }} />
        </>
      )}
    </div>
  );
}

function SeroTableView({ rows, ev, history }: { rows: SeroRow[]; ev?: SeroEval | null; history?: React.ReactNode }) {
  const grades = ev?.grades ?? [];
  const cuts = ev?.cuts ?? {};
  const t = useT();
  // 역가군은 데이터와 상관없이 항상 0~18로 같은 칸 (성적서끼리 한눈에 비교)
  const max = Math.max(MAX_GROUP, ...rows.map((r) => r.counts.length - 1));
  const cols = Array.from({ length: max + 1 }, (_, i) => i);
  const hasGroup = rows.some((r) => r.layer || r.position || r.group_label);
  const antigens = Array.from(new Set(rows.map((r) => r.antigen)));
  const pool = (rs: SeroRow[]) => {
    const c: number[] = [];
    rs.forEach((r) => r.counts.forEach((v, i) => (c[i] = (c[i] || 0) + (v || 0))));
    const n = c.reduce((a, b) => a + (b || 0), 0);
    return n ? Math.round((c.reduce((a, v, i) => a + i * (v || 0), 0) / n) * 10 + 1e-9) / 10 : null;
  };
  return (
    <>
      <div className="lb-scroll">
        <table className="lb-sero lr-sero">
          <thead>
            <tr className="lr-thead-top">
              <th rowSpan={2}>{t("항원")}<Tip term="sero_antigen" /></th>
              {hasGroup && <th rowSpan={2}>{t("층·위치")}<Tip term="front_back" /></th>}
              <th rowSpan={2} className="num">{t("시료수")}<Tip term="sample_n" /></th>
              <th colSpan={cols.length} className="lr-grp-h">{t("역가군별 마리 수")}<Tip term="titre_group" /></th>
              <th rowSpan={2} className="num">{t("평균")}<Tip term="mean_titre" /></th>
              <th rowSpan={2} className="num lr-sd-h">{t("흩어짐")}<Tip term="spread" /></th>
              <th className="lr-rng-h lr-rng-title">{t("분포 그림")}<Tip term="range_plot" /></th>
            </tr>
            <tr>
              {cols.map((g) => <th key={g} className="num">{g}</th>)}
              <th className="lr-rng-h">
                <span className="lr-rng-axis">
                  {cols.filter((g) => g % 2 === 0).map((g) => <i key={g} style={{ left: `${((g + 0.5) / (max + 1)) * 100}%` }}>{g}</i>)}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const first = i === 0 || rows[i - 1].antigen !== r.antigen;
              return (
                <tr key={r.id ?? i} className={`${first ? "is-first" : ""} ${r.position === "back" ? "is-back" : ""}`}>
                  <th scope="row">{first && (<>{antigenName(r.antigen)}<span className="lr-noprint"><GradePill g={grades.find((g) => g.antigen === r.antigen)} small /></span></>)}</th>
                  {hasGroup && (
                    <td className="lr-grp">
                      {r.layer ?? (r.position ? "" : r.group_label ?? "")}
                      {r.position && <span className={`lr-pos p-${r.position}`}>{posName(r.position, t)}</span>}
                    </td>
                  )}
                  <td className="num">{r.n}</td>
                  {cols.map((g) => {
                    const c = r.counts[g] || 0;
                    // 칸 색: 그 줄 시료 중 이 역가군의 비율 (진할수록 많다)
                    return <td key={g} className={`num${c ? " lr-heat" : ""}`} style={c && r.n ? ({ "--h": Math.min(1, c / r.n) } as React.CSSProperties) : undefined}>{c || ""}</td>;
                  })}
                  <td className="num lb-mean">{r.mean != null ? r.mean.toFixed(1) : "—"}</td>
                  {(() => {
                    const st = rowStats(r.counts);
                    const cu = cuts[r.antigen];
                    if (!st) return <td className="num lr-sd">—</td>;
                    const lvl = !cu || st.n < 4 ? "" : st.sd <= cu.lo ? " is-lo" : st.sd > cu.hi ? " is-hi" : "";
                    const tip = cu ? t("{band} {a} 줄 {n}개 기준: {lo} 이하면 고른 편, {hi} 넘으면 넓게 퍼진 편", { band: bandName(cu.basis?.band, t), a: antigenName(r.antigen), n: cu.rows, lo: cu.lo.toFixed(1), hi: cu.hi.toFixed(1) }) : undefined;
                    return <td className={`num lr-sd${lvl}`} title={tip}><span>{st.sd.toFixed(1)}</span></td>;
                  })()}
                  <td className="lr-rng-td"><RangeCell counts={r.counts} pos={r.position} maxG={max} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="lr-rng-key" aria-label={t("분포 그림 읽는 법")}>
        <li><i className="k-line" />{t("가는 선: 최저~최고 역가군")}</li>
        <li><i className="k-box" />{t("굵은 막대: 가운데 50% 시료")}</li>
        <li><i className="k-dot" />{t("점: 평균")}</li>
        <li>{t("막대가 짧고 줄들이 한 자리에 모일수록 고릅니다")}</li>
        {Object.keys(cuts).length > 0 && (
          <li className="lr-sd-key lr-noprint"><span className="is-lo">{t("초록")}</span>/<span className="is-hi">{t("빨강")}</span> {t("흩어짐: 우리 데이터의 같은 항원 줄 중 고른 쪽 40% / 넓게 퍼진 쪽 20%")}</li>
        )}
      </ul>
      {/* 같은 계군의 지난 채혈부터 이번까지: 결과표 바로 다음. 발행본·PDF·JPG에도 들어간다 */}
      {history}
      {/* 지난 데이터와 견준 분포·등급은 화면에서만 본다 (PDF·JPG·인쇄에는 넣지 않음) */}
      <div className="lr-noprint"><SeroDist rows={rows} ev={ev} maxG={max} /></div>
      {rows.some((r) => r.position) && (
        <div className="lr-fb">
          <p className="lr-fb-head">{t("앞·뒤 비교")}</p>
          <p className="lr-fb-sub">{t("숫자는 계사 앞쪽(흰 줄)과 뒤쪽(분홍 줄) 시료를 각각 모아 낸 평균 역가군입니다. 1군 이상 차이 나면 한쪽만 접종이 덜 됐거나 감염이 한쪽에서 시작됐을 수 있습니다.")}</p>
          <div className="lr-fb-grid">
            {antigens.map((a) => {
              const rs = rows.filter((r) => r.antigen === a);
              const fr = pool(rs.filter((r) => r.position === "front"));
              const bk = pool(rs.filter((r) => r.position === "back"));
              if (fr == null && bk == null) return null;
              const gap = fr != null && bk != null ? Math.round((bk - fr) * 10) / 10 : null;
              const big = gap != null && Math.abs(gap) >= 1;
              const pct = (v: number | null) => `${((v ?? 0) / max) * 100}%`;
              return (
                <div key={a} className={`lr-fb-item${big ? " is-big" : ""}`}>
                  <b>{antigenName(a)}</b>
                  <div className="lr-fb-bar"><span>{t("앞")}</span><i style={{ width: pct(fr) }} /><em>{fr != null ? t("{v}군", { v: fr.toFixed(1) }) : "—"}</em></div>
                  <div className="lr-fb-bar is-back"><span>{t("뒤")}</span><i style={{ width: pct(bk) }} /><em>{bk != null ? t("{v}군", { v: bk.toFixed(1) }) : "—"}</em></div>
                  {gap != null && (
                    <small className={big ? (gap < 0 ? "sp-neg" : "sp-pos") : ""}>
                      {gap === 0 ? t("앞뒤 같음") : gap > 0
                        ? t("뒤쪽이 {g}군 높음", { g: gap.toFixed(1) })
                        : t("뒤쪽이 {g}군 낮음", { g: Math.abs(gap).toFixed(1) })}
                      {" · "}{big ? t("차이 큼") : t("차이 작음")}
                    </small>
                  )}
                  <HouseSection rows={rs} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

/** 계사가 여럿인 성적서: 같은 값의 계사를 묶어 '4,6동 : 2024.09.09' 줄로 */
function byHouse(rows: LabHouseRow[], field: "placed_on" | "age_days", fmt: (v: string | number) => string): string | null {
  const groups: { labels: string[]; v: string | number }[] = [];
  for (const r of rows) {
    const v = r[field];
    if (v === null || v === undefined) continue;
    const g = groups.find((x) => x.v === v);
    if (g) g.labels.push(r.label);
    else groups.push({ labels: [r.label], v });
  }
  if (!groups.length) return null;
  if (groups.length === 1 && rows.length > 1) return `${groups[0].labels.join(", ")} : ${fmt(groups[0].v)}`;
  return groups.map((g) => (g.labels.filter(Boolean).length ? `${g.labels.join(", ")} : ${fmt(g.v)}` : fmt(g.v))).join("\n");
}

export default function ReportSheet({ d, opinionEditor, history }: { d: LabDetail; opinionEditor?: React.ReactNode; history?: React.ReactNode }) {
  const t = useT();
  const rows = d.house_rows ?? [];
  const multi = rows.length > 1;
  // 계사별 값이 있으면 그것, 짝을 못 맞춘 성적서는 원문 그대로
  const placedShown = multi ? byHouse(rows, "placed_on", (v) => fmtD(String(v)) ?? String(v)) ?? d.placed_text ?? null
    : d.placed_on ? fmtD(d.placed_on) : d.placed_text ?? null;
  const ageShown = multi ? byHouse(rows, "age_days", (v) => ageOf(Number(v))) ?? d.age_text ?? null
    : d.age_days != null ? ageOf(d.age_days) : d.age_text ?? null;
  const inTable = d.sero.length > 0; // 혈청 분포표는 표와 분포 사이에 누적을 넣는다
  const form = d.form ?? (d.kind === "serology" ? "sero_table" : d.samples.some((s) => s.value && /^\d/.test(s.value)) ? "qpcr" : "gel");
  const farm = d.farm_label || d.farm || d.client || "";
  const house = d.house_label || d.house;
  const isClient = !d.farm_id && !!d.client;
  const cells: [string, string | number | null | undefined, string?][] = [
    [t("접수번호"), d.report_no], [t("발행일자"), d.issued_on ? fmtD(d.issued_on) : t("발행 전")],
    [t("의뢰자"), d.requester], [t("입추일"), placedShown],
    [isClient ? t("의뢰처") : t("농장명"), farm, d.farm_label && d.farm && d.farm_label !== d.farm ? t("등록 농장: {f}", { f: d.farm }) : undefined],
    [t("일령"), ageShown],
    [isClient ? t("시료 출처") : t("계사명"), house, d.house_label && d.house && d.house_label !== d.house ? t("등록 계사: {h}", { h: d.house }) : undefined],
    [t("사육두수"), d.head_count != null ? d.head_count.toLocaleString() : null],
    [t("의뢰일"), fmtD(d.requested_on)], [t("시료채취일"), fmtD(d.sampled_on)],
    [t("검사방법"), d.method], [t("검사질병"), d.target],
  ];
  return (
    <article className="lr-sheet">
      <header className="lr-head">
        <p className="lr-form">{formName(form)}</p>
        <h2>{!isGenericTitle(d.title) ? d.title : d.kind === "serology" ? t("혈청검사") : d.target || formName(form)}</h2>
        {d.disease && <p className="lr-dis">{t("집계 질병")}: {label(DISEASES, d.disease)}</p>}
      </header>
      <dl className="lr-grid">
        {d.farm_id && (
          <div className="lr-wide lr-flock">
            <dt>{t("계군번호")}</dt>
            <dd>{d.flock_code ?? <span className="lr-noprint cs-muted">{t("입추일이나 일령을 넣으면 자동으로 붙습니다")}</span>}</dd>
          </div>
        )}
        {cells.map(([k, v, sub]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={typeof v === "string" && v.includes("\n") ? "lr-lines" : undefined}>
              {v === null || v === undefined || v === "" ? "—" : v}
              {sub && <small>{sub}</small>}
            </dd>
          </div>
        ))}
        {d.status_note && (
          <div className="lr-wide"><dt>{t("현황")}</dt><dd>{d.status_note}</dd></div>
        )}
      </dl>
      <section className="lr-result">
        <h3>{t("검사결과")}</h3>
        <ReportImages images={d.images} />
        {form === "elisa" ? (
          <ElisaResult d={d} />
        ) : form === "sero_table" ? (
          d.sero.length ? <SeroTableView rows={d.sero} ev={d.sero_eval} history={history} /> : <p className="cs-muted">{t("입력한 결과가 없습니다.")}</p>
        ) : d.samples.length ? (
          <SampleResult rows={d.samples} ct={form === "qpcr"} />
        ) : (
          <p className="cs-muted">{t("입력한 결과가 없습니다.")}</p>
        )}
        {!(form === "sero_table" && inTable) && history}
      </section>
      {opinionEditor && <div className="lr-noprint">{opinionEditor}</div>}
      {/* 소견 쓰는 화면에서도 인쇄·PDF에는 성적서 모양 그대로 */}
      <section className={`lr-opinion${opinionEditor ? " lr-print-only" : ""}`}>
        <h3>{t("검사소견")}</h3>
        <p>{d.opinion || "—"}</p>
      </section>
      {d.letterhead && <ReportFooter lh={d.letterhead} issued={d.status === "issued"} />}
    </article>
  );
}
