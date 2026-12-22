"use client";

/* 정란(합격란)·방란 현황.
   농장마다 일보 칸이 달라 합격란을 세는 방법이 다르다 → 숫자 옆에 '어떻게 셌나'를 늘 보이고, ⓘ에 계산식을 둔다.
   - 농장 화면(EggQualityPanel): 최근 7일 요약·주별 추이·동별·월별·불합격 구성
   - 그룹 화면(GroupEggQuality): 농장별 비교 (세는 방법이 달라 그룹 합계는 내지 않음)
   기준값(목표치)은 등록된 기준이 없어 색으로 판정하지 않고, 지난주와의 차이만 보인다. */
import { useEffect, useState } from "react";
import { Tip } from "@/components/help/Help";
import LineChart from "@/components/viz/LineChart";
import { dashApi, groupApi, type EggQuality, type EggQualityBasis, type EggQualitySum } from "@/lib/api";
import { GRADE_LABEL } from "@/lib/farmstats";
import { useT } from "@/lib/i18n";

type T = ReturnType<typeof useT>;
const COLORS = ["#17614a", "#c96a4a", "#3b6fb6", "#b8860b", "#7a4fa3", "#2f8f8f"];
const f1 = (v: number | null | undefined) => (v == null ? "–" : v.toFixed(1));
const label = (t: T, g: string) => t(g === "floor" ? "방란" : GRADE_LABEL[g] ?? g);

/** 어떻게 셌는지 (한 줄 설명)와 계산식 (툴팁) — 화면 언어로 */
export function howText(b: EggQualityBasis, t: T): { how: string; formula: string } {
  const L = (gs: string[]) => gs.map((g) => label(t, g)).join("·");
  if (b.method === "none") return { how: t("등급 기록이 없어 합격란을 셀 수 없습니다."), formula: "" };
  let how: string;
  if (b.method === "recorded") {
    how = t("농장 일보의 '합격란' 칸을 그대로 셉니다.");
    if (b.other_grades.length) how += " " + t("{list} 칸은 농장 엑셀 계산식처럼 합격란에 넣지 않습니다 (불합격으로 셈).", { list: L(b.other_grades) });
  } else {
    how = t("이 농장 일보에는 '합격란' 칸이 없어, 불량으로 따로 적은 칸({d})을 뺀 나머지({p})를 합격란으로 봅니다.",
      { d: L(b.defect_grades) || t("없음"), p: L(b.pass_grades) });
  }
  const used = [...b.pass_grades, ...b.other_grades, ...b.defect_grades];
  const lines = [
    t("합격란율 = ({p}) ÷ 총산란 × 100", { p: b.pass_grades.map((g) => label(t, g)).join(" + ") }),
    t("총산란 = {list}", { list: used.map((g) => label(t, g)).join(" + ") }),
    ...(b.has_floor ? [t("방란율 = 방란 ÷ 총산란 × 100 (방란은 낳은 곳 표시라 총산란에 더하지 않음)")] : []),
    t("기간·여러 동은 합계끼리 나눕니다 (날마다 비율의 평균이 아님). 산란 계사만 셉니다."),
  ];
  return { how, formula: lines.join("\n") };
}

function Delta({ a, b, good, t }: { a: number | null; b: number | null | undefined; good: "up" | "down"; t: T }) {
  if (a == null || b == null) return <em>{t("전주")} –</em>;
  const d = a - b;
  const ok = good === "up" ? d >= 0 : d <= 0;
  return <em className={Math.abs(d) < 0.05 ? "" : ok ? "up" : "down"}>{t("전주")} {d >= 0 ? "+" : ""}{d.toFixed(1)}%p</em>;
}

/** 불합격 구성: 큰 것부터 */
function Parts({ s, t, max = 3, list }: { s: EggQualitySum; t: T; max?: number; list?: boolean }) {
  const ps = s.parts.filter((p) => p.count > 0).sort((x, y) => y.count - x.count).slice(0, max);
  if (!ps.length) return <span className="muted-c">–</span>;
  if (list) return <>{ps.map((p) => <span key={p.grade} className="eq-part"><b>{label(t, p.grade)}</b> {f1(p.rate)}%</span>)}</>;
  return <>{ps.map((p, i) => <span key={p.grade}>{i ? " · " : ""}{label(t, p.grade)} {f1(p.rate)}%</span>)}</>;
}

export function EggQualityPanel({ token, farmId }: { token: string; farmId: number }) {
  const t = useT();
  const [q, setQ] = useState<EggQuality | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setQ(null);
    dashApi.eggQuality(token, farmId).then(setQ, (e) => setErr((e as Error).message));
  }, [token, farmId]);
  if (err) return <section className="panel"><p className="bh-err">{err}</p></section>;
  if (!q) return <section className="panel"><div className="bh-skeleton" style={{ height: 260 }} /></section>;
  const { how, formula } = howText(q.basis, t);
  const w = q.week;
  const head = (
    <div className="panel-head">
      <div>
        <h2>{t("정란(합격란)·방란 현황")} {formula && <Tip text={formula} label={t("계산 방법")} />}</h2>
        <p className="muted-s">{how}{w ? ` · ${t("최근 7일 {a}~{b}", { a: w.start.slice(5).replace("-", "/"), b: w.end.slice(5).replace("-", "/") })}` : ""}</p>
      </div>
    </div>
  );
  if (q.basis.method === "none" || !w || !w.days) return <section className="panel">{head}<p className="sh-empty">{t("최근 산란 등급 기록이 없습니다.")}</p></section>;
  const trend = q.trend ?? [];
  const series = [
    { id: "pass", name: t("합격란율"), color: "#17614a", values: trend.map((x) => x.pass_rate) },
    ...(q.basis.has_floor ? [{ id: "floor", name: t("방란율"), color: "#c96a4a", values: trend.map((x) => x.floor_rate) }] : []),
  ];
  return (
    <section className="panel">
      {head}
      <div className="bh-stats kpi dx-kpi">
        <div className="kpi-cell">
          <span className="kpi-label">{t("합격란율 (7일)")} <Tip text={formula} label={t("계산 방법")} /></span>
          <span className="kpi-row"><strong>{f1(w.pass_rate)}<small>%</small></strong></span>
          <Delta a={w.pass_rate} b={q.prev?.pass_rate} good="up" t={t} />
        </div>
        {q.basis.has_floor && (
          <div className="kpi-cell">
            <span className="kpi-label">{t("방란율 (7일)")} <Tip text={t("방란 ÷ 총산란 × 100. 방란은 바닥 등 산란상 밖에서 주운 알로, 낳은 곳 표시라 다른 칸과 겹칩니다 (총산란에 더하지 않음).")} label={t("계산 방법")} /></span>
            <span className="kpi-row"><strong>{f1(w.floor_rate)}<small>%</small></strong></span>
            <Delta a={w.floor_rate} b={q.prev?.floor_rate} good="down" t={t} />
          </div>
        )}
        <div className="kpi-cell">
          <span className="kpi-label">{t("하루 평균 합격란")}</span>
          <span className="kpi-row"><strong>{w.pass != null ? Math.round(w.pass / w.days).toLocaleString() : "–"}<small>{t("개")}</small></strong></span>
          <em>{t("총산란 {n}개/일", { n: Math.round(w.total / w.days).toLocaleString() })}</em>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">{t("불합격 주요 원인 (7일)")} <Tip text={t("총산란 중 각 칸의 비율. 큰 것부터 세 가지.")} label={t("설명")} /></span>
          <div className="eq-parts"><Parts s={w} t={t} list /></div>
        </div>
      </div>
      <div className="eq-grid">
        <div>
          <h3 className="eq-h">{t("주별 추이 (7일씩)")}</h3>
          <LineChart dates={trend.map((x) => x.end)} series={series} height={220} unit="%"
            tipDate={(d) => { const x = trend.find((y) => y.end === d); return x ? `${x.start.slice(5).replace("-", "/")}~${x.end.slice(5).replace("-", "/")}` : d; }} />
          <ul className="fc-legend">{series.map((x) => <li key={x.id}><i style={{ background: x.color }} />{x.name}</li>)}</ul>
        </div>
        <div>
          <h3 className="eq-h">{t("동별 (최근 7일)")}</h3>
          <table className="dt">
            <thead><tr><th>{t("동")}</th><th className="num">{t("합격란율")}</th>{q.basis.has_floor && <th className="num">{t("방란율")}</th>}<th>{t("불합격 주요 원인")}</th></tr></thead>
            <tbody>
              {(q.houses ?? []).map((h) => (
                <tr key={h.house_id}><td>{h.house}</td><td className="num">{f1(h.pass_rate)}%</td>{q.basis.has_floor && <td className="num">{f1(h.floor_rate)}%</td>}<td className="muted-c"><Parts s={h} t={t} max={2} /></td></tr>
              ))}
            </tbody>
          </table>
          {!!q.months?.length && (
            <>
              <h3 className="eq-h">{t("월별")}</h3>
              <table className="dt">
                <thead><tr><th>{t("월")}</th><th className="num">{t("합격란율")}</th>{q.basis.has_floor && <th className="num">{t("방란율")}</th>}<th className="num">{t("합격란 (판)")}</th></tr></thead>
                <tbody>
                  {[...q.months].reverse().map((m) => (
                    <tr key={m.month}><td>{m.month.replace("-", ".")}</td><td className="num">{f1(m.pass_rate)}%</td>{q.basis.has_floor && <td className="num">{f1(m.floor_rate)}%</td>}<td className="num">{m.pass != null ? Math.round(m.pass / 30).toLocaleString() : "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function GroupEggQuality({ token, gid }: { token: string; gid: number }) {
  const t = useT();
  const [d, setD] = useState<EggQuality[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hi, setHi] = useState<string | number | null>(null);
  useEffect(() => {
    setD(null);
    groupApi.eggQuality(token, gid).then((r) => setD(r.farms), (e) => setErr((e as Error).message));
  }, [token, gid]);
  if (err) return <section className="panel"><p className="bh-err">{err}</p></section>;
  if (!d) return <section className="panel"><div className="bh-skeleton" style={{ height: 260 }} /></section>;
  const rows = d.filter((q) => q.week && q.week.days);
  // 주별 추이: 농장마다 마지막 기록일이 하루이틀 달라 주 끝 날짜가 어긋난다 → 가장 늦은 기록일에서 7일씩 거꾸로 센 칸에 맞춘다
  const day = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5;
  const latest = rows.flatMap((q) => (q.trend ?? []).map((x) => x.end)).sort().pop();
  const slot = (end: string) => (latest ? Math.round((day(latest) - day(end)) / 7) : 0);
  const nSlots = Math.max(0, ...rows.flatMap((q) => (q.trend ?? []).map((x) => slot(x.end)))) + 1;
  const ends = latest ? Array.from({ length: nSlots }, (_, i) => new Date((day(latest) - 7 * (nSlots - 1 - i)) * 864e5).toISOString().slice(0, 10)) : [];
  const line = (k: "pass_rate" | "floor_rate") => rows.filter((q) => k === "pass_rate" || q.basis.has_floor).map((q) => {
    const v: (number | null)[] = ends.map(() => null);
    for (const x of q.trend ?? []) v[nSlots - 1 - slot(x.end)] = x[k];
    return { id: q.farm_id, name: q.farm, color: COLORS[rows.indexOf(q) % COLORS.length], values: v };
  });
  const anyFloor = rows.some((q) => q.basis.has_floor);
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{t("농장별 정란(합격란)·방란 현황")}</h2>
          <p className="muted-s">{t("농장마다 일보 칸이 달라 합격란을 세는 방법이 다릅니다. 방법 칸의 ⓘ에 농장별 계산식이 있습니다. 그래서 그룹 합계는 내지 않습니다.")}</p>
        </div>
      </div>
      {!rows.length ? <p className="sh-empty">{t("최근 산란 등급 기록이 없습니다.")}</p> : (
        <>
          <table className="dt">
            <thead><tr>
              <th>{t("농장")}</th><th>{t("세는 방법")}</th><th className="num">{t("합격란율 (7일)")}</th><th className="num">{t("전주 대비")}</th>
              {anyFloor && <><th className="num">{t("방란율 (7일)")}</th><th className="num">{t("전주 대비")}</th></>}
              <th>{t("불합격 주요 원인")}</th><th className="num">{t("하루 합격란")}</th><th>{t("기간")}</th>
            </tr></thead>
            <tbody>
              {rows.map((q) => {
                const w = q.week!;
                const { how, formula } = howText(q.basis, t);
                const dp = w.pass_rate != null && q.prev?.pass_rate != null ? w.pass_rate - q.prev.pass_rate : null;
                const df = w.floor_rate != null && q.prev?.floor_rate != null ? w.floor_rate - q.prev.floor_rate : null;
                return (
                  <tr key={q.farm_id}>
                    <td><b>{q.farm}</b></td>
                    <td>{t(q.basis.method === "recorded" ? "농장 합격란 칸" : "불량 칸 제외")} <Tip text={`${how}\n\n${formula}`} label={t("계산 방법")} /></td>
                    <td className="num"><b>{f1(w.pass_rate)}%</b></td>
                    <td className={`num dw-delta ${dp == null ? "" : dp < 0 ? "bad" : "good"}`}>{dp == null ? "–" : `${dp >= 0 ? "▲" : "▼"} ${Math.abs(dp).toFixed(1)}%p`}</td>
                    {anyFloor && <>
                      <td className="num">{q.basis.has_floor ? <b>{f1(w.floor_rate)}%</b> : <span className="muted-c" title={t("이 농장 일보에는 방란 칸이 없습니다")}>{t("기록 없음")}</span>}</td>
                      <td className={`num dw-delta ${df == null ? "" : df > 0 ? "bad" : "good"}`}>{df == null ? "–" : `${df >= 0 ? "▲" : "▼"} ${Math.abs(df).toFixed(1)}%p`}</td>
                    </>}
                    <td className="muted-c"><Parts s={w} t={t} /></td>
                    <td className="num">{w.pass != null ? Math.round(w.pass / w.days).toLocaleString() : "–"}</td>
                    <td className="muted-c">{w.start.slice(5).replace("-", "/")}~{w.end.slice(5).replace("-", "/")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="eq-grid">
            <div>
              <h3 className="eq-h">{t("합격란율 주별 추이")} <Tip text={t("7일씩 묶어 합계끼리 나눈 값. 농장마다 세는 방법이 달라 수준보다 흐름을 비교하세요.")} label={t("설명")} /></h3>
              <LineChart dates={ends} series={line("pass_rate")} highlight={hi} onHighlight={setHi} height={220} unit="%" tipDate={(d) => t("{a}까지 7일", { a: d.slice(5).replace("-", "/") })} />
              <ul className="fc-legend">{line("pass_rate").map((x) => <li key={x.id}><i style={{ background: x.color }} />{x.name}</li>)}</ul>
            </div>
            {anyFloor && (
              <div>
                <h3 className="eq-h">{t("방란율 주별 추이")} <Tip text={t("방란 ÷ 총산란 × 100, 7일씩. 방란 칸이 있는 농장만.")} label={t("설명")} /></h3>
                <LineChart dates={ends} series={line("floor_rate")} highlight={hi} onHighlight={setHi} height={220} unit="%" tipDate={(d) => t("{a}까지 7일", { a: d.slice(5).replace("-", "/") })} />
                <ul className="fc-legend">{line("floor_rate").map((x) => <li key={x.id}><i style={{ background: x.color }} />{x.name}</li>)}</ul>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
