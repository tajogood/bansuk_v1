"use client";

/* 혈청 성적서의 '분포' 부분: 항원마다 역가군 분포 그래프와 분포 등급(좋음·보통·나쁨).
   평균보다 '얼마나 모여 있나'가 중요하다: 한 덩어리로 모이면 고르게 접종·방어된 것이고,
   낮은 쪽과 높은 쪽으로 갈라지거나 넓게 퍼지면 접종이 고르지 않았거나 일부만 감염된 신호다.
   등급 계산은 backend/app/sero_grade.py (같은 항원 검사들과 견준 순위). */
import { Tip } from "@/components/help/Help";
import { useT } from "@/lib/i18n";
import { antigenName } from "@/lib/lab";
import type { SeroBasis, SeroEval, SeroGrade, SeroRow } from "@/lib/types";
import "./serodist.css";

type T = ReturnType<typeof useT>;

export function bandName(b: string | null | undefined, t: T): string {
  return b === "w0_4" ? t("0~4주령") : b === "w5_16" ? t("5~16주령") : b === "w17" ? t("17주령 이상") : t("전체 일령");
}

const yymmdd = (d: string | null | undefined) => (d ? d.slice(2, 10).replaceAll("-", ".") : "");

/** "17주령 이상 IB 검사 76건 · 24.12.15~26.11.30" */
export function basisText(b: SeroBasis | null | undefined, what: string, unit: "test" | "row", t: T): string | null {
  if (!b) return null;
  const n = unit === "test" ? t("검사 {n}건", { n: b.n }) : t("줄 {n}개", { n: b.n });
  return t("비교: {band} {a} {n} · {f}~{to}", { band: bandName(b.band, t), a: what, n, f: yymmdd(b.from), to: yymmdd(b.to) });
}

export function gradeName(g: SeroGrade["grade"], t: T): string {
  return g === "good" ? t("좋음") : g === "normal" ? t("보통") : g === "bad" ? t("나쁨") : t("등급 없음");
}

export function GradePill({ g, small }: { g: SeroGrade | undefined; small?: boolean }) {
  const t = useT();
  if (!g) return null;
  return <span className={`sd-pill g-${g.grade ?? "none"}${small ? " is-small" : ""}`}>{gradeName(g.grade, t)}</span>;
}

/** 등급 근거 한 줄 */
export function gradeWhy(g: SeroGrade, t: T): string {
  if (g.expect_neg) {
    return g.positive
      ? t("음성이어야 정상인 검사인데 {p}수에서 항체가 나왔습니다", { p: g.positive })
      : t("음성이어야 정상인 검사입니다. 모두 음성");
  }
  if (g.why === "few_samples") return t("시료가 {n}수뿐이라 등급을 매기지 않았습니다", { n: g.n });
  if (g.split) return t("두 무리로 갈렸습니다: {a}~{b}군 / {c}~{d}군", { a: g.split.lo[0], b: g.split.lo[1], c: g.split.hi[0], d: g.split.hi[1] });
  if (g.why === "few_ref") return t("비교할 같은 항원 검사가 아직 {r}건이라 등급을 매기지 않았습니다", { r: g.ref_n });
  const p = g.pct ?? 0;
  return p <= 50
    ? t("같은 항원 검사 {r}건 중 잘 모인 쪽 상위 {p}%", { r: g.ref_n, p: Math.max(1, p) })
    : t("같은 항원 검사 {r}건 중 많이 퍼진 쪽 상위 {p}%", { r: g.ref_n, p: Math.max(1, 100 - p) });
}

function coreText(g: SeroGrade, t: T): string | null {
  const c = g.core;
  if (!c) return null;
  return c.lo === c.hi
    ? t("{n}수 중 {k}수가 {lo}군에 모여 있습니다", { n: c.n, k: c.k, lo: c.lo })
    : t("{n}수 중 {k}수가 {lo}~{hi}군에 모여 있습니다", { n: c.n, k: c.k, lo: c.lo, hi: c.hi });
}

/** 역가군 분포 막대 (앞=초록, 뒤=분홍, 구분 없음=초록) + 모인 구간 / 갈린 무리 표시 */
function Hist({ rows, maxG, g }: { rows: SeroRow[]; maxG: number; g: SeroGrade }) {
  const t = useT();
  const W = 320, H = 118, L = 4, R = 4, TOP = 14, B = 20;
  const n = maxG + 1;
  const bw = (W - L - R) / n;
  const part = (pos: "front" | "back" | null) => {
    const c: number[] = Array(n).fill(0);
    rows.filter((r) => (r.position ?? null) === pos).forEach((r) => r.counts.forEach((v, i) => { if (i < n) c[i] += v || 0; }));
    return c;
  };
  const fr = part("front"), bk = part("back"), no = part(null);
  const tot = fr.map((v, i) => v + bk[i] + no[i]);
  const top = Math.max(1, ...tot);
  const y = (v: number) => TOP + (H - TOP - B) * (1 - v / top);
  const x = (i: number) => L + i * bw;
  const band = (a: number, b: number, cls: string, key: string) => (
    <rect key={key} className={cls} x={x(a) + 1} y={TOP - 10} width={(b - a + 1) * bw - 2} height={H - B - TOP + 10} rx={6} />
  );
  const step = n > 14 ? 2 : 1;
  return (
    <svg className="sd-hist" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={t("{a} 역가군 분포", { a: antigenName(g.antigen) })}>
      {g.split
        ? [band(g.split.lo[0], g.split.lo[1], "sd-band is-split", "a"), band(g.split.hi[0], g.split.hi[1], "sd-band is-split", "b")]
        : g.core && band(g.core.lo, g.core.hi, `sd-band g-${g.grade ?? "none"}`, "c")}
      <line className="sd-base" x1={L} x2={W - R} y1={H - B} y2={H - B} />
      {tot.map((v, i) => {
        if (!v) return null;
        const segs: [number, string][] = [[no[i], "is-none"], [fr[i], "is-front"], [bk[i], "is-back"]];
        let acc = 0;
        return (
          <g key={i}>
            <title>{t("{g}군 {n}수", { g: i, n: v })}</title>
            {segs.map(([c, cls]) => {
              if (!c) return null;
              const y0 = y(acc + c), h = y(acc) - y(acc + c);
              acc += c;
              return <rect key={cls} className={`sd-bar ${cls}`} x={x(i) + 2} y={y0} width={Math.max(2, bw - 4)} height={Math.max(1, h - 1)} rx={2.5} />;
            })}
            <text className="sd-v" x={x(i) + bw / 2} y={y(v) - 3}>{v}</text>
          </g>
        );
      })}
      {tot.map((_, i) => (i % step === 0 ? <text key={i} className="sd-x" x={x(i) + bw / 2} y={H - 6}>{i}</text> : null))}
    </svg>
  );
}

/** 같은 항원 검사들 속에서 이 검사의 흩어짐이 어디쯤인지 */
function Rank({ g, rules }: { g: SeroGrade; rules: { good: number; bad: number } }) {
  const t = useT();
  if (g.pct == null) return null;
  return (
    <div className="sd-rank" aria-hidden="true">
      <div className="sd-rank-track">
        <span className="z-good" style={{ width: `${rules.good}%` }} />
        <span className="z-normal" style={{ width: `${rules.bad - rules.good}%` }} />
        <span className="z-bad" style={{ width: `${100 - rules.bad}%` }} />
        <i style={{ left: `${Math.min(100, Math.max(0, g.pct))}%` }} />
      </div>
      <div className="sd-rank-lab">
        <span style={{ width: `${rules.good}%` }}>{t("좋음")}</span>
        <span style={{ width: `${rules.bad - rules.good}%` }}>{t("보통")}</span>
        <span style={{ width: `${100 - rules.bad}%` }}>{t("나쁨")}</span>
      </div>
    </div>
  );
}

export default function SeroDist({ rows, ev, maxG }: { rows: SeroRow[]; ev: SeroEval | null | undefined; maxG: number }) {
  const t = useT();
  const grades = ev?.grades ?? [];
  if (!grades.length) return null;
  const stamp = grades.map((g) => g.basis?.computed_at).filter(Boolean).sort().pop();
  const hasPos = rows.some((r) => r.position);
  return (
    <div className="sd">
      <p className="sd-head">
        {t("분포")}
        <Tip term="sero_grade" />
        <span className="sd-when">
          {ev?.frozen
            ? t("발행일({d}) 기준으로 고정", { d: yymmdd(ev.frozen_on) || "—" })
            : stamp ? t("비교 기준 {d} 갱신 · 최근 2년 자료", { d: stamp.slice(2, 16).replace("T", " ").replaceAll("-", ".") }) : null}
        </span>
        {hasPos && (
          <span className="sd-key">
            <span><i className="is-front" />{t("앞")}</span>
            <span><i className="is-back" />{t("뒤")}</span>
          </span>
        )}
      </p>
      <div className="sd-grid">
        {grades.map((g) => {
          const rs = rows.filter((r) => r.antigen === g.antigen);
          const neg = g.expect_neg;
          return (
            <section key={g.antigen} className={`sd-card g-${g.grade ?? "none"}`}>
              <header>
                <b>{antigenName(g.antigen)}</b>
                <GradePill g={g} />
              </header>
              {neg ? (
                <div className="sd-neg">
                  <span className="is-neg" style={{ flex: Math.max(0, g.n - (g.positive ?? 0)) || 0.001 }}>{t("음성 {n}", { n: g.n - (g.positive ?? 0) })}</span>
                  {!!g.positive && <span className="is-pos" style={{ flex: g.positive }}>{t("양성 {n}", { n: g.positive })}</span>}
                </div>
              ) : (
                <Hist rows={rs} maxG={maxG} g={g} />
              )}
              {!neg && coreText(g, t) && (
                <p className="sd-core">
                  {coreText(g, t)}
                  {g.sd != null && <span>{t("흩어짐 {s}군", { s: g.sd.toFixed(1) })}</span>}
                </p>
              )}
              <p className={`sd-why${g.grade === "bad" ? " is-bad" : ""}`}>{gradeWhy(g, t)}</p>
              {!neg && <Rank g={g} rules={{ good: g.cut[0], bad: g.cut[1] }} />}
              {!neg && g.basis && <p className="sd-basis">{basisText(g.basis, antigenName(g.antigen), "test", t)}</p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
