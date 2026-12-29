"use client";

/* 생산 통계: 계사별 평소 범위(관리도), 앞으로 8주 생산 예측, 같은 날 들어온 계사끼리 비교.
   사장·관리자·반석이 주 1회 "어느 동이 평소와 다르게 가는가, 앞으로 얼마나 나오나"를 보는 화면. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import { ageShort, ageText } from "@/lib/format";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { useEffect, useMemo, useState } from "react";
import BandChart from "@/components/viz/BandChart";
import Columns from "@/components/viz/Columns";
import { loadSession, statsApi, type StatHouse, type StatMetric, type StatSeries, type StatsDash } from "@/lib/api";
import { pickFarm, rememberFarm, opsFarms } from "@/lib/currentFarm";
import { useLang, useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "../stats.css";
import NeedLogin from "@/components/NeedLogin";

const METRICS: StatMetric[] = ["lay", "mort", "water", "feed"];
const DIGITS: Record<StatMetric, number> = { lay: 1, mort: 0, water: 0, feed: 0 };
const md = (d: string) => d.slice(5).replace("-", "/");
const n0 = (v: number | null | undefined) => (v == null ? "–" : Math.round(v).toLocaleString());

export default function StatsPage() {
  const t = useT();
  const lang = useLang();
  // 큰 수: 한국어는 만 단위, 영어는 천(k)·백만(M) 단위
  const big = (v: number) => lang === "ko" ? `${+(v / 10000).toFixed(1)}만` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1000)}k`;
  const [session, setSession] = useState<Session | null>(null);
  const [farmId, setFarmId] = useState(0);
  const [d, setD] = useState<StatsDash | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<{ house: number; metric: StatMetric } | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
  }, []);
  useEffect(() => {
    if (!session || !farmId) return;
    setD(null);
    statsApi.dash(session.token, farmId).then((r) => {
      setD(r);
      // 처음에는 가장 주의가 필요한 동·지표를 연다
      const rank = { danger: 0, warn: 1, drift: 2 } as Record<string, number>;
      let best: { house: number; metric: StatMetric; r: number } | null = null;
      for (const h of r.houses) for (const m of METRICS) {
        const st = h.metrics[m]?.status;
        if (st && st in rank && (!best || rank[st] < best.r)) best = { house: h.house_id, metric: m, r: rank[st] };
      }
      const first = r.houses.find((h) => h.metrics.lay) ?? r.houses[0];
      setSel(best ? { house: best.house, metric: best.metric } : first ? { house: first.house_id, metric: first.metrics.lay ? "lay" : "mort" } : null);
    }, (e) => setErr((e as Error).message));
  }, [session, farmId]);

  const STATUS: Record<StatSeries["status"], string> = {
    ok: t("정상"), warn: t("주의"), danger: t("위험"), drift: t("서서히 하락"), fixed: t("고정값"), learning: t("기록 쌓는 중"), none: "–", off: t("끔"),
  };
  const fc = d?.forecast;
  const kpi = useMemo(() => {
    if (!d || !fc) return null;
    const next4 = fc.total.slice(0, 4).reduce((a, b) => a + b, 0);
    const last4 = fc.history.slice(-4).reduce((a, b) => a + b, 0);
    const out = d.houses.filter((h) => METRICS.some((m) => ["warn", "danger", "drift"].includes(h.metrics[m]?.status ?? ""))).length;
    const sib = d.siblings.reduce((a, g) => a + g.flags.length, 0);
    return { next4, last4, out, sib };
  }, [d, fc]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  const house = d?.houses.find((h) => h.house_id === sel?.house);
  const series = house && sel ? house.metrics[sel.metric] : undefined;
  const sens = d ? { low: t("둔감"), normal: t("보통"), high: t("민감") }[d.settings.sensitivity] : "";

  return (
    <div className="bh dx stx">
      <header className="bh-head">
        <div>
          <h1>{t("생산 통계")}</h1>
          <div className="ph-meta">
            {d && <span>{d.farm.name}</span>}
            {d?.as_of && <span>{t("마지막 기록 {d}", { d: md(d.as_of) })}</span>}
            {d && <span>{t("경보 민감도 {s}", { s: sens })} · <a href={`/settings/?farm=${farmId}&tab=alerts`}>{t("경보 기준 바꾸기")}</a></span>}
            {d && <RefSource refs={d.references ?? []} manageLink={!session.user.role.startsWith("farm_")} />}
          </div>
        </div>
        {!session.user.role.startsWith("farm_") && opsFarms(session.farms).length > 1 && (
          <select className="gp-pick" value={farmId} aria-label={t("농장")}
            onChange={(e) => { const id = Number(e.target.value); rememberFarm(id); setFarmId(id); window.history.replaceState(null, "", `/stats/?farm=${id}`); }}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>
      {!d ? <div className="bh-skeleton" style={{ height: 480 }} /> : !d.as_of ? <p className="sh-empty">{t("아직 일일 기록이 없습니다.")}</p> : (
        <>
          <SimpleBoard board="stats" scope={`farm:${farmId}`} token={session.token} farmId={farmId} blocks={[
            { key: "summary", title: t("예측 요약"), w: 12, node: (<>
          {kpi && fc && (
            <section className="bh-stats kpi dx-kpi stx-kpi">
              <div className="kpi-cell"><span className="kpi-label">{t("다음 4주 예상 산란")}</span><span className="kpi-row"><strong>{big(kpi.next4)}<small>{t("개")}</small></strong></span>
                <em className={kpi.next4 >= kpi.last4 ? "up" : "down"}>{t("지난 4주 {v}개", { v: big(kpi.last4) })}</em></div>
              <div className="kpi-cell"><span className="kpi-label">{t("예측 정확도")}</span><span className="kpi-row"><strong>{fc.mape == null ? "–" : `±${fc.mape}`}<small>%</small></strong></span>
                <em>{t("지난 기록으로 맞혀 본 4주 합계 오차 ({n}번)", { n: fc.checks.length })}</em></div>
              <div className={`kpi-cell${kpi.out ? " is-neg" : ""}`}><span className="kpi-label">{t("평소 범위를 벗어난 동")}</span><span className="kpi-row"><strong>{kpi.out}<small>/ {d.houses.length}{t("동")}</small></strong></span>
                <em>{t("마지막 기록일 기준")}</em></div>
              <div className={`kpi-cell${kpi.sib ? " is-neg" : ""}`}><span className="kpi-label">{t("같은 계군끼리 차이")}</span><span className="kpi-row"><strong>{kpi.sib}<small>{t("건")}</small></strong></span>
                <em>{t("최근 28일, 같은 날 들어온 동끼리")}</em></div>
            </section>
          )}
            </>) },
            { key: "ranges", title: t("동별 평소 범위"), w: 12, node: (<>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>{t("동별 평소 범위")}</h2>
                <p className="muted-s">{t("칸을 누르면 아래에 그 동·지표의 90일 흐름이 나옵니다. 범위는 동마다 평소 흔들림 폭으로 잡습니다.")}</p>
              </div>
            </div>
            <div className="stx-matrix-wrap">
              <table className="stx-matrix">
                <thead>
                  <tr><th>{t("계사")}</th><th className="num">{t("주령")}</th>{METRICS.map((m) => <th key={m}>{t(d.houses.find((h) => h.metrics[m])?.metrics[m]?.label ?? m)}</th>)}</tr>
                </thead>
                <tbody>
                  {d.houses.map((h) => (
                    <tr key={h.house_id}>
                      <th scope="row">{h.house}{h.kind === "rearing" && <small> {t("육성")}</small>}</th>
                      <td className="num">{ageShort(h.age_weeks, h.age_days)}</td>
                      {METRICS.map((m) => {
                        const s = h.metrics[m];
                        if (!s) return <td key={m} className="stx-na">–</td>;
                        const on = sel?.house === h.house_id && sel.metric === m;
                        return (
                          <td key={m}>
                            <button type="button" className={`stx-cell is-${s.status}${on ? " is-on" : ""}`} aria-pressed={on}
                              onClick={() => setSel({ house: h.house_id, metric: m })}>
                              <span>{STATUS[s.status]}</span>
                              {s.flags > 0 && <small>{t("90일 중 {n}일", { n: s.flags })}</small>}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
            </>) },
            { key: "house", title: t("선택한 동 그래프"), w: 12, node: (<>
          {house && series && sel && <HouseChart house={house} metric={sel.metric} s={series} onMetric={(m) => setSel({ house: house.house_id, metric: m })} status={STATUS} />}
            </>) },
            { key: "forecast", title: t("앞으로 8주 생산 예측"), w: 12, node: (<>
          {fc && (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2>{t("앞으로 8주 생산 예측")}</h2>
                  <p className="muted-s">{t("주령 기준 곡선 × 동별 평소 수준 × 남은 수수(최근 폐사 속도)로 계산합니다. 산란이 막 시작된 동은 기준 곡선을 따라간다고 봅니다. 기준이 없는 동은 예측하지 않습니다.")}</p>
                </div>
              </div>
              <Columns
                labels={[...fc.history_starts, ...fc.week_starts]}
                bars={[
                  { id: "act", name: t("실제"), color: "var(--bs-barn, #1f6b4f)", values: [...fc.history, ...fc.week_starts.map(() => null)] },
                  { id: "fc", name: t("예측"), color: "var(--bs-yolk, #e8a900)", values: [...fc.history_starts.map(() => null), ...fc.total] },
                ]}
                stacked
                height={240}
                fmt={big}
                fmtLabel={md}
              />
              <ul className="fc-legend"><li><i style={{ background: "var(--bs-barn, #1f6b4f)" }} />{t("실제 (주간 합계)")}</li><li><i style={{ background: "var(--bs-yolk, #e8a900)" }} />{t("예측")}</li></ul>
              <div className="stx-table-wrap">
                <table className="stx-table">
                  <thead>
                    <tr><th>{t("계사")}</th><th className="num">{t("주령")}</th><th className="num">{t("지난 7일")}</th>
                      {fc.week_starts.slice(0, 4).map((w) => <th key={w} className="num">{md(w)}~</th>)}<th className="num">{t("8주 합계")}</th></tr>
                  </thead>
                  <tbody>
                    {fc.houses.map((r) => (
                      <tr key={r.house_id}>
                        <th scope="row">{r.house}{r.onset && <small> {t("산란 초기")}</small>}</th>
                        <td className="num">{ageShort(r.age_weeks, r.age_days)}</td>
                        <td className="num">{n0(r.last_week)}</td>
                        {r.weeks.slice(0, 4).map((v, i) => <td key={i} className="num">{n0(v)}</td>)}
                        <td className="num"><b>{n0(r.weeks.reduce((a, b) => a + b, 0))}</b></td>
                      </tr>
                    ))}
                    <tr className="stx-total">
                      <th scope="row">{t("합계")}</th><td /><td className="num">{n0(fc.last_week_total)}</td>
                      {fc.total.slice(0, 4).map((v, i) => <td key={i} className="num">{n0(v)}</td>)}
                      <td className="num"><b>{n0(fc.total.reduce((a, b) => a + b, 0))}</b></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {fc.checks.length > 0 && (
                <p className="muted-s stx-check">
                  {t("맞혀 보기")}: {fc.checks.map((c) => t("{d} 기준 {e}%", { d: md(c.origin), e: `${c.error_pct > 0 ? "+" : ""}${c.error_pct}` })).join(" · ")}
                </p>
              )}
            </section>
          )}
            </>) },
            { key: "siblings", title: t("같은 날 들어온 동끼리 비교"), w: 12, node: (<>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>{t("같은 날 들어온 동끼리 비교")}</h2>
                <p className="muted-s">{t("나이·사료·관리가 같은 동끼리는 비슷하게 가야 합니다. 한 동만 다르면 그 동의 급이기·급수기·환기·수수 기록을 먼저 보세요. 최근 28일 평균.")}</p>
              </div>
            </div>
            {d.siblings.length === 0 ? <p className="sh-empty">{t("같은 날 들어온 계군이 2동 이상인 경우가 없습니다.")}</p> : (
              <div className="stx-sibs">
                {d.siblings.map((g) => {
                  const bad = new Set(g.flags.map((f) => `${f.house}|${f.key}`));
                  const cell = (h: string, k: string, v: string) => <td className={`num${bad.has(`${h}|${k}`) ? " stx-bad" : ""}`}>{v}</td>;
                  return (
                    <article key={g.placed_on} className="stx-sib">
                      <h3>{t("{d} 입추 계군", { d: g.placed_on.replaceAll("-", ".") })} <small>{`${ageText(g.age_weeks, g.age_days)} · ${t("{n}동", { n: g.houses.length })}`}</small></h3>
                      <div className="stx-table-wrap">
                        <table className="stx-table">
                          <thead><tr><th>{t("계사")}</th><th className="num">{t("산란율")}</th><th className="num">{t("기준 대비")}<RefInfo refs={d.references ?? []} label={t("이 기준은?")} /></th><th className="num">{t("수당 사료")}</th><th className="num">{t("수당 음수")}</th><th className="num">{t("28일 폐사")}</th><th className="num">{t("전입 후 손실")}</th></tr></thead>
                          <tbody>
                            {g.houses.map((r) => (
                              <tr key={r.house_id}>
                                <th scope="row">{r.house}</th>
                                {cell(r.house, "lay", r.lay == null ? "–" : `${r.lay}%`)}
                                <td className="num">{r.lay_vs_std == null ? "–" : `${r.lay_vs_std > 0 ? "+" : ""}${r.lay_vs_std}%p`}</td>
                                {cell(r.house, "feed_g", r.feed_g == null ? "–" : `${Math.round(r.feed_g)}g`)}
                                {cell(r.house, "water_ml", r.water_ml == null ? "–" : `${Math.round(r.water_ml)}mL`)}
                                {cell(r.house, "mort28_pct", r.mort28_pct == null ? "–" : `${r.mort28_pct}%`)}
                                <td className="num">{r.loss_pct == null ? "–" : `${r.loss_pct}%`}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {g.flags.length > 0 ? (
                        <ul className="stx-flags">{g.flags.map((f, i) => <li key={i}><b>{f.house}</b> {t(f.text)}</li>)}</ul>
                      ) : <p className="muted-s">{t("큰 차이 없음")}</p>}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
            </>) },
          ]} />
        </>
      )}
    </div>
  );
}

function HouseChart({ house, metric, s, onMetric, status }: { house: StatHouse; metric: StatMetric; s: StatSeries; onMetric: (m: StatMetric) => void; status: Record<StatSeries["status"], string> }) {
  const t = useT();
  const [linked, setLinked] = useState(false);
  const [hd, setHd] = useState<string | null>(null);
  const evLabel = { vacc: t("접종"), med: t("투약"), move: t("전입") };
  const chartLabels = { actual: t("실제"), expected: t("예상"), range: t("평소 범위"), event: evLabel,
    flag: { warn: t("주의: 평소 범위 밖"), danger: t("위험: 평소 범위에서 크게 벗어남"), drift: t("서서히 하락 중") } };
  const present = METRICS.filter((m) => (house.metrics[m]?.points.length ?? 0) > 1);
  const allDates = present.flatMap((m) => house.metrics[m]!.points.map((p) => p.date)).sort();
  const span: [string, string] | undefined = allDates.length ? [allDates[0], allDates[allDates.length - 1]] : undefined;
  const pts = s.points;
  const flagged = pts.filter((p) => p.flag).length;
  const note = (() => {
    if (s.status === "fixed") return t("이 동의 {m} 기록은 매일 거의 같은 값이라(정량 급여 기록으로 보임) 이상을 판단할 수 없습니다. 실제 사용량을 적으면 범위가 생깁니다.", { m: t(s.label) });
    if (s.status === "learning") return t("기록이 아직 짧아 평소 범위를 배우는 중입니다. 14일 이상 쌓이면 판정합니다.");
    if (s.mode === "fixed") return t("이 지표는 고정 기준으로 판정합니다 (농장 설정 › 경보 기준).");
    if (s.mode === "off") return t("이 지표는 경보를 끈 상태입니다. 범위는 참고로만 보여 줍니다.");
    if (metric === "mort") return t("폐사는 수가 작아 확률로 봅니다. 띠 위쪽은 평소라면 하루에 나올 수 있는 최대치입니다.");
    if (s.sigma != null) return metric === "lay"
      ? t("평소 흔들림 ±{v}%p. 기대값은 주령 기준 곡선에 이 동의 평소 수준을 곱한 값입니다 (기준이 없으면 최근 실제 값).", { v: s.sigma })
      : t("평소 흔들림 ±{v}%. 기대값은 최근 7일 중앙값입니다.", { v: s.sigma });
    return "";
  })();
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{house.house} · {t(s.label)} <span className={`stx-pill is-${s.status}`}>{status[s.status]}</span></h2>
          <p className="muted-s">{house.flock_code ?? house.flock} · {ageText(house.age_weeks, house.age_days)}{house.birds ? ` · ${house.birds.toLocaleString()}${t("수")}` : ""} · {t("최근 {n}일 중 범위 밖 {k}일", { n: pts.length, k: flagged })}</p>
        </div>
        <div className="stx-view">
          {!linked && (
            <div className="sh-seg stx-tabs" role="tablist">
              {METRICS.filter((m) => house.metrics[m]).map((m) => (
                <button key={m} type="button" role="tab" aria-checked={m === metric} aria-selected={m === metric} onClick={() => onMetric(m)}>{t(house.metrics[m]!.label)}</button>
              ))}
            </div>
          )}
          <div className="sh-seg stx-tabs" role="group" aria-label={t("보기")}>
            <button type="button" aria-checked={!linked} onClick={() => setLinked(false)}>{t("한 지표")}</button>
            <button type="button" aria-checked={linked} onClick={() => setLinked(true)}>{t("함께 보기")}</button>
          </div>
        </div>
      </div>
      {house.alerts.length > 0 && (
        <ul className="stx-alerts">{house.alerts.map((a, i) => <li key={i} className={`is-${a.level}`}><b>{t(a.title)}</b> <span>{t(a.detail)}</span></li>)}</ul>
      )}
      {linked ? (
        <>
          <p className="muted-s">{t("같은 날짜 축으로 위아래에 놓았습니다. 한 그래프에 마우스를 올리면 네 그래프가 같은 날을 가리킵니다. 함께 움직인다고 원인이 확정되는 것은 아닙니다.")}</p>
          <div className="stx-linked">
            {present.map((m) => {
              const ms = house.metrics[m]!;
              const at = (hd ? ms.points.find((p) => p.date === hd) : null) ?? ms.points[ms.points.length - 1];
              return (
                <div key={m} className="stx-linked-row">
                  <div>
                    <b>{t(ms.label)}</b>
                    <span style={{ color: at?.flag ? (at.flag === "danger" ? "var(--st-danger)" : "var(--st-warn)") : undefined }}>
                      {at ? `${at.value.toFixed(DIGITS[m])}${ms.unit}` : "–"}
                    </span>
                    <small>{at ? at.date.slice(5).replace("-", "/") : ""}{at?.expected != null ? ` · ${t("예상")} ${at.expected.toFixed(DIGITS[m])}${ms.unit}` : ""}</small>
                  </div>
                  <BandChart points={ms.points} unit={ms.unit} digits={DIGITS[m]} height={140} compact span={span} events={house.events}
                    hoverDate={hd} onHoverDate={setHd} label={`${house.house} ${ms.label}`} labels={chartLabels} />
                </div>
              );
            })}
          </div>
        </>
      ) : pts.length > 1 ? (
        <BandChart points={pts} unit={s.unit} digits={DIGITS[metric]} height={300} label={`${house.house} ${s.label}`} events={house.events} labels={chartLabels} />
      ) : <p className="sh-empty">{t("기록이 없습니다.")}</p>}
      <ul className="fc-legend stx-legend">
        <li><i className="stx-k-act" />{t("실제")}</li>
        <li><i className="stx-k-exp" />{t("예상")}</li>
        <li><i className="stx-k-band" />{t("평소 범위")}</li>
        <li><i className="stx-k-warn" />{t("주의")}</li>
        <li><i className="stx-k-danger" />{t("위험")}</li>
        {metric === "lay" && <li><i className="stx-k-drift" />{t("서서히 하락")}</li>}
        {house.events.length > 0 && <li><i className="stx-k-ev" />{t("접종·투약·전입")}</li>}
      </ul>
      {note && <p className="muted-s stx-note">{note}</p>}
    </section>
  );
}
