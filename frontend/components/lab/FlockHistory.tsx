"use client";

/* 한 계군의 누적 검사: 같은 검사를 채혈일 순으로 이어 본다.
   항원마다 세 줄이 같은 날짜 칸에 맞춰 선다.
   1) 역가군 분포(0~18, 진할수록 많음)와 평균 흐름, 앞·뒤 선
   2) 계사 단면: 앞·뒤 × 층, 1층 앞 → 맨 위층 뒤 대각선
   3) 날짜와 일령
   맨 위 한 줄은 지금 어디까지 퍼졌는지 말로. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Tip } from "@/components/help/Help";
import { labApi } from "@/lib/api";
import { ageOf } from "@/lib/format";
import { useLang, useT } from "@/lib/i18n";
import { MAX_GROUP, antigenName, kindName } from "@/lib/lab";
import type { FlockHistoryData, LabTestLine, SpreadAntigen, TiterSeries } from "@/lib/types";
import { HouseGlyph, SECTION_W, diagTone, sectionH } from "./HouseSection";
import TiterTable from "./TiterTable";
import "./history.css";

type T = ReturnType<typeof useT>;
const f1 = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(1));
const ymd = (d: string) => d.slice(2).replaceAll("-", ".");
const DAY = 86400000;
const gapDays = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** 지금 상태 한 줄 + 퍼진 속도 한 줄 */
function verdict(a: SpreadAntigen, t: T): { tone: string; text: string }[] {
  const out: { tone: string; text: string }[] = [];
  const last = [...a.dates].reverse().find((d) => d.diag || d.gap != null);
  const x = last?.diag;
  if (last && x) {
    const at = t("{d} 채혈", { d: ymd(last.sampled_on) });
    out.push(x.gap <= -1
      ? { tone: "low", text: t("{at}: {a}층 앞 {n}군, {b}층 뒤 {f}군. 대각선 끝은 아직 {g}군 낮습니다.", { at, a: x.from_level, b: x.to_level, n: f1(x.near), f: f1(x.far), g: Math.abs(x.gap).toFixed(1) }) }
      : x.gap >= 1
        ? { tone: "high", text: t("{at}: {b}층 뒤 {f}군이 {a}층 앞 {n}군보다 {g}군 높습니다. 뒤에서 시작했거나 접종이 고르지 않았을 수 있습니다.", { at, a: x.from_level, b: x.to_level, n: f1(x.near), f: f1(x.far), g: x.gap.toFixed(1) }) }
        : { tone: "even", text: t("{at}: {a}층 앞 {n}군, {b}층 뒤 {f}군. 대각선 끝까지 고릅니다.", { at, a: x.from_level, b: x.to_level, n: f1(x.near), f: f1(x.far) }) });
  } else if (last?.gap != null) {
    const at = t("{d} 채혈", { d: ymd(last.sampled_on) });
    out.push({ tone: diagTone(last.gap), text: Math.abs(last.gap) < 1
      ? t("{at}: 앞 {n}군, 뒤 {f}군으로 고릅니다.", { at, n: f1(last.front), f: f1(last.back) })
      : last.gap < 0
        ? t("{at}: 앞 {n}군, 뒤 {f}군. 뒤쪽이 {g}군 낮습니다.", { at, n: f1(last.front), f: f1(last.back), g: Math.abs(last.gap).toFixed(1) })
        : t("{at}: 앞 {n}군, 뒤 {f}군. 뒤쪽이 {g}군 높습니다.", { at, n: f1(last.front), f: f1(last.back), g: last.gap.toFixed(1) }) });
  }
  const r = a.reach;
  if (r) {
    const far = r.diag ? t("대각선 끝") : t("뒤쪽");
    out.push(r.days === null
      ? { tone: "low", text: t("앞쪽은 {d} 채혈({a})에서 올랐고 {far}은 아직 오르지 않았습니다.", { d: ymd(r.near_on), a: r.near_age == null ? "–" : t("{d}일령", { d: r.near_age }), far }) }
      : r.days === 0
        ? { tone: "even", text: t("앞쪽과 {far}이 같은 채혈({d})에서 함께 올랐습니다. 백신 접종이면 보통 이렇게 오릅니다.", { far, d: ymd(r.near_on) }) }
        : r.days > 0
          ? { tone: "low", text: t("앞쪽이 {d}에 먼저 오르고 {far}은 {n}일 뒤 채혈에서 올랐습니다. 앞에서 뒤로 번진 흐름입니다.", { d: ymd(r.near_on), far, n: r.days }) }
          : { tone: "high", text: t("{far}이 앞쪽보다 {n}일 먼저 올랐습니다.", { far, n: -r.days }) });
  }
  return out;
}

function AntigenTrack({ a, points, highlight }: { a: SpreadAntigen; points: TiterSeries["points"]; highlight?: string | null }) {
  const t = useT();
  const D = a.dates;
  const levels = Math.max(0, ...D.flatMap((d) => d.cells.map((c) => c.level ?? 0)));
  const hasFB = D.some((d) => d.front != null || d.back != null);
  const hasHouse = D.some((d) => d.cells.length > 0);
  const CWD = 119, LEFT = 30;
  const W = LEFT + D.length * CWD;
  const PT = 20, PH = 190; // 분포 그림
  const top = PT + PH;
  const HH = hasHouse ? sectionH(levels) + 26 : 0;
  const H = top + 44 + HH;
  const X = (i: number) => LEFT + CWD * (i + 0.5);
  const Y = (g: number) => PT + PH - ((g + 0.5) / (MAX_GROUP + 1)) * PH;
  const bh = PH / (MAX_GROUP + 1);
  const path = (get: (d: SpreadAntigen["dates"][number]) => number | null) => {
    const p = D.map((d, i) => { const v = get(d); return v == null ? null : `${X(i)},${Y(v)}`; }).filter(Boolean);
    return p.length > 1 ? `M${p.join(" L")}` : undefined;
  };
  const says = verdict(a, t);
  // 좁은 화면에서는 가장 최근 채혈이 보이게
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, [a]);
  return (
    <section className="fh-card">
      <header>
        <h3>{antigenName(a.antigen)}</h3>
        <span className="fh-n">{t("{n}번 채혈", { n: D.length })}</span>
      </header>
      {says.length > 0 && <ul className="fh-says lr-noprint">{says.map((s, i) => <li key={i} className={`is-${s.tone}`}>{s.text}</li>)}</ul>}
      <div className={`fh-two${D.length > 7 ? " is-many" : ""}`}>
        <TiterTable points={points} highlight={highlight} />
        <div className="fh-scroll" ref={box}>
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={t("{a} 역가군 누적 추이", { a: antigenName(a.antigen) })}>
            {D.map((d, i) => highlight === d.sampled_on && <rect key={d.sampled_on} x={X(i) - CWD / 2 + 3} y={2} width={CWD - 6} height={H - 4} rx={10} className="fh-hl" />)}
            {[0, 3, 6, 9, 12, 15, 18].map((g) => (
              <g key={g}>
                <line x1={LEFT} x2={W} y1={Y(g)} y2={Y(g)} className="fh-grid" />
                <text x={LEFT - 8} y={Y(g) + 4} textAnchor="end" className="fh-ax">{g}</text>
              </g>
            ))}
            {D.map((d, i) => {
              const peak = Math.max(1, ...d.counts);
              return (
                <g key={d.sampled_on}>
                  {d.counts.map((c, g) => c > 0 && (
                    <rect key={g} x={X(i) - 17} y={Y(g) - bh / 2 + 0.75} width={34} height={bh - 1.5} rx={2} className="fh-heat" style={{ "--v": `${Math.round((c / peak) * 60) + 12}%` } as React.CSSProperties}>
                      <title>{t("{d} · {g}군 {c}수 / {n}수", { d: ymd(d.sampled_on), g, c, n: d.n })}</title>
                    </rect>
                  ))}
                </g>
              );
            })}
            {hasFB && <path d={path((d) => d.front)} className="fh-front" />}
            {hasFB && <path d={path((d) => d.back)} className="fh-back" />}
            <path d={path((d) => d.all)} className="fh-mean" />
            {D.map((d, i) => (
              <g key={d.sampled_on}>
                {d.front != null && <circle cx={X(i)} cy={Y(d.front)} r={4} className="fh-dot-f"><title>{t("앞 {v}", { v: f1(d.front) })}</title></circle>}
                {d.back != null && <circle cx={X(i)} cy={Y(d.back)} r={4} className="fh-dot-b"><title>{t("뒤 {v}", { v: f1(d.back) })}</title></circle>}
                {d.all != null && <><circle cx={X(i)} cy={Y(d.all)} r={hasFB ? 3 : 4.5} className="fh-dot-m" /><text x={X(i)} y={Y(Math.max(d.all, d.counts.reduce((m, c, g) => (c > 0 ? g : m), 0))) - bh} textAnchor="middle" className="fh-val">{f1(d.all)}</text></>}
                {i > 0 && <text x={(X(i - 1) + X(i)) / 2} y={13} textAnchor="middle" className="fh-gap">{t("{n}일 뒤", { n: gapDays(D[i - 1].sampled_on, d.sampled_on) })}</text>}
                <a href={d.submission_id ? `/lab/?id=${d.submission_id}` : undefined}>
                  <text x={X(i)} y={top + 18} textAnchor="middle" className="fh-date">{ymd(d.sampled_on)}</text>
                </a>
                <text x={X(i)} y={top + 34} textAnchor="middle" className="fh-ax">{ageOf(d.age_days)}</text>
                {d.cells.length > 0 && (
                  <>
                    <HouseGlyph cells={d.cells} levels={levels} x={X(i)} y={top + 46} />
                    <text x={X(i) - SECTION_W / 4 - 1} y={H - 4} textAnchor="middle" className="fh-ax">{t("앞")}</text>
                    <text x={X(i) + SECTION_W / 4 + 1} y={H - 4} textAnchor="middle" className="fh-ax">{t("뒤")}</text>
                    {d.diag && <text x={X(i)} y={H - 4} textAnchor="middle" className={`fh-diag is-${diagTone(d.diag.gap)}`}>{d.diag.gap > 0 ? "+" : ""}{d.diag.gap.toFixed(1)}</text>}
                  </>
                )}
              </g>
            ))}
            {hasHouse && levels > 0 && Array.from({ length: levels }, (_, k) => k + 1).map((lv) => (
              <text key={lv} x={LEFT - 6} y={top + 46 + 16 + (levels - lv) * 26 + 15} textAnchor="end" className="fh-ax">{t("{n}층", { n: lv })}</text>
            ))}
          </svg>
        </div>
      </div>
    </section>
  );
}

function TestTrack({ x, highlight }: { x: LabTestLine; highlight?: string | null }) {
  const t = useT();
  return (
    <section className="fh-card fh-test">
      <header><h3>{x.target || kindName(x.kind)}</h3><span className="fh-n">{kindName(x.kind)} · {t("{n}번 검사", { n: x.points.length })}</span></header>
      <ol>
        {x.points.map((p, i) => {
          const tone = p.positive ? "pos" : p.suspect ? "sus" : "neg";
          return (
            <li key={p.submission_id} className={highlight === p.sampled_on ? "is-hl" : ""}>
              {i > 0 && p.sampled_on && x.points[i - 1].sampled_on && <small className="fh-step">{t("{n}일 뒤", { n: gapDays(x.points[i - 1].sampled_on!, p.sampled_on) })}</small>}
              <a href={`/lab/?id=${p.submission_id}`} className={`fh-res is-${tone}`}>
                <b>{tone === "pos" ? t("양성") : tone === "sus" ? t("의심") : t("음성")}</b>
                <span>{p.positive}/{p.n}{p.ct != null ? ` · Ct ${p.ct}` : ""}</span>
              </a>
              <span className="fh-date2">{p.sampled_on ? ymd(p.sampled_on) : "—"}</span>
              <small>{ageOf(p.age_days)}</small>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Key({ fb }: { fb: boolean }) {
  const t = useT();
  return (
            <div className="fh-key">
              <span><i className="k-heat" />{t("역가군 분포 (진할수록 시료가 많음)")}</span>
              <span><i className="k-mean" />{t("전체 평균")}</span>
              {fb && <><span><i className="k-front" />{t("앞쪽")}</span><span><i className="k-back" />{t("뒤쪽")}</span></>}
              {fb && <span>{t("집 그림: 계사 옆모습. 왼쪽이 앞(입구), 아래가 1층")}<Tip text={t("입구에서 가장 가까운 1층 앞과 대각선으로 가장 먼 위층 뒤를 함께 채혈하면, 질병이 앞에서 뒤로 또 대각선 끝까지 얼마나 퍼졌는지 볼 수 있습니다. 화살표 아래 숫자는 (위층 뒤 − 1층 앞) 역가군 차이입니다. 1군 넘게 차이 나면 색이 바뀝니다.")} /></span>}
            </div>
  );
}

export default function FlockHistory({ token, farmId, code, kind, target, highlight, antigens, reportId }: {
  token: string; farmId: number; code: string; kind?: string; target?: string | null; highlight?: string | null; antigens?: string[];
  /** 성적서 안에 싣는 누적: 그 채취일까지 발행했거나 입력을 마친 검사만, 두 번 이상 채혈한 항원만. 없으면 아무것도 그리지 않는다 */
  reportId?: number;
}) {
  const t = useT();
  const lang = useLang();
  const all = useMemo(() => code.split(", ").filter(Boolean), [code]);
  const [pick, setPick] = useState(all[0]);
  const [d, setD] = useState<FlockHistoryData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => setPick(all[0]), [all]);
  useEffect(() => {
    setD(null); setErr(null);
    labApi.history(token, { farm_id: farmId, code: pick, kind, target, report_id: reportId }).then(setD).catch((e) => setErr(e.message));
  }, [token, farmId, pick, kind, target, reportId, lang]);
  const spread = useMemo(() => {
    const s = d?.spread ?? [];
    if (kind && kind !== "serology") return [];
    if (reportId) return s.filter((x) => x.dates.length > 1 && (!antigens?.length || antigens.includes(x.antigen)))
      .sort((x, y) => (antigens?.indexOf(x.antigen) ?? 0) - (antigens?.indexOf(y.antigen) ?? 0)); // 결과표와 같은 순서
    return !antigens?.length || more ? s : s.filter((x) => antigens.includes(x.antigen));
  }, [d, kind, antigens, more, reportId]);
  const tests = (kind === "serology" ? [] : d?.tests ?? []).filter((x) => !reportId || x.points.length > 1);
  const hidden = (d?.spread.length ?? 0) - spread.length;
  const fb = spread.some((a) => a.dates.some((x) => x.cells.length > 0));
  if (reportId) {
    // 받는 사람도 그대로 보는 자리: 자동 문구·버튼·안내는 화면에만 두고 파일에는 넣지 않는다
    if (!d) return <p className="cs-muted lr-noprint" data-loading={err ? undefined : ""}>{err ?? t("누적 검사를 불러오는 중")}</p>;
    if (!spread.length && !tests.length) return d.held ? <p className="cs-muted lb-note lr-noprint">{t("이전 검사 {n}건은 입력 중이거나 발행 전이라 누적에 넣지 않았습니다.", { n: d.held })}</p> : null;
    return (
      <div className="fh is-report">
        <div className="fh-rhead">
          <h4>{t("누적 검사")}</h4><b className="fk-no">{d.codes.join(" → ")}</b>
          <a className="lr-noprint link-btn" href={`/lab/?farm=${farmId}&flock=${encodeURIComponent(d.codes[d.codes.length - 1])}`}>{t("이 계군 전체 추이 보기")}</a>
        </div>
        {spread.length > 0 && <Key fb={fb} />}
        {spread.map((a) => <AntigenTrack key={a.antigen} a={a} points={d.series.find((x) => x.antigen === a.antigen)?.points ?? []} highlight={highlight} />)}
        {tests.map((x) => <TestTrack key={x.key} x={x} highlight={highlight} />)}
        {d.waiting > 0 && <p className="cs-muted lb-note lr-noprint">{t("이전 검사 중 {n}건은 아직 발행 전입니다. 이 성적서를 발행하면 누적으로 함께 전달됩니다.", { n: d.waiting })}</p>}
        {d.held > 0 && <p className="cs-muted lb-note lr-noprint">{t("이전 검사 {n}건은 입력 중이거나 발행 전이라 누적에 넣지 않았습니다.", { n: d.held })}</p>}
      </div>
    );
  }
  return (
    <div className="fh">
      {all.length > 1 && (
        <div className="lb-chips" role="radiogroup" aria-label={t("계군번호")}>
          {all.map((c) => <button key={c} type="button" aria-pressed={pick === c} onClick={() => setPick(c)}>{c}</button>)}
        </div>
      )}
      {err && <p className="warn warn-error">{err}</p>}
      {!d ? !err && <p className="cs-muted">{t("불러오는 중")}</p> : (
        <>
          <p className="fh-id">
            {d.codes.map((c, i) => <span key={c}>{i > 0 && <em>{t("산란동으로 옮긴 뒤")}</em>}<b>{c}</b></span>)}
          </p>
          {spread.length === 0 && tests.length === 0 && <p className="cs-muted">{t("이 계군의 같은 검사가 아직 없습니다.")}</p>}
          {spread.length > 0 && <Key fb={fb} />}
          {spread.map((a) => <AntigenTrack key={a.antigen} a={a} points={d.series.find((x) => x.antigen === a.antigen)?.points ?? []} highlight={highlight} />)}
          {(hidden > 0 || more) && !!antigens?.length && (
            <button type="button" className="lb-btn" onClick={() => setMore(!more)}>{more ? t("이 성적서의 항원만 보기") : t("이 계군의 다른 항원 {n}개도 보기", { n: hidden })}</button>
          )}
          {tests.map((x) => <TestTrack key={x.key} x={x} highlight={highlight} />)}
          {d.wrong_date > 0 && <p className="cs-muted lb-note">{t("채취일이 입추일보다 빠른 성적서 {n}장은 뺐습니다. 채취일을 확인해 주세요.", { n: d.wrong_date })}</p>}
          {spread.length > 0 && <p className="cs-muted lb-note">{t("흐름 문구는 참고용입니다. 접종 시기와 시료 수를 함께 보고 판단하세요.")}</p>}
        </>
      )}
    </div>
  );
}
