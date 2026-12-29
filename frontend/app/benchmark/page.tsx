"use client";

/* 농장 성적 비교 (컨설팅사 경영진): 주령이 달라도 공정하게 '기준 대비'로 줄 세운다. 기준은 출처 있는 DB 기준만. 돈 정보는 없다. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import { ageShort } from "@/lib/format";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { useEffect, useState } from "react";
import { dashApi, loadSession, type Benchmark } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import NeedLogin from "@/components/NeedLogin";

const f = (v: number | null | undefined, d = 1) => (v == null ? "–" : v.toFixed(d));
const sign = (v: number | null | undefined, d = 1) => (v == null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(d)}`);

export default function BenchmarkPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [win, setWin] = useState(28);
  const [d, setD] = useState<Benchmark | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => setSession(loadSession()), []);
  useEffect(() => {
    if (session) dashApi.benchmark(session.token, win).then(setD, (e) => setErr((e as Error).message));
  }, [session, win]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  const ranked = d?.farms.filter((x) => x.lay_dev != null) ?? [];
  // 한 농장이 너무 벗어나도 나머지 막대가 보이게 ±8%p에서 자른다
  const span = Math.min(8, Math.max(4, ...ranked.map((x) => Math.abs(x.lay_dev!))));
  const w = (v: number) => `${Math.min(50, (Math.abs(v) / span) * 50)}%`;
  const med = d?.dist.lay_dev?.median;
  // 다른 농장들과 비교한 색: 하위 25% 바깥이면 빨강, 상위 25% 바깥이면 초록 (농장이 4곳 미만이면 색 없음)
  const tone = (key: string, v: number | null | undefined, higherIsBetter: boolean) => {
    const q = d?.dist[key];
    if (v == null || !q || ranked.length < 4) return "";
    const bad = higherIsBetter ? v < q.q1 : v > q.q3;
    const good = higherIsBetter ? v > q.q3 : v < q.q1;
    return bad ? "neg" : good ? "pos" : "";
  };

  return (
    <div className="bh dx">
      <header className="bh-head">
        <div>
          <h1>{t("농장 성적 비교")}</h1>
          <div className="ph-meta">
            <span>{t("주령이 달라도 공정하게 같은 주령의 기준 대비로 비교합니다")}</span>
            {d && <RefSource refs={d.references} manageLink />}
            <span>{t("단가·수익은 포함하지 않습니다")}</span>
          </div>
        </div>
        <div className="seg" role="group" aria-label={t("기간")}>
          {[7, 28, 56].map((w) => (
            <button key={w} type="button" aria-pressed={win === w} onClick={() => setWin(w)}>{t("최근 {n}일", { n: w })}</button>
          ))}
        </div>
      </header>
      {!d ? (
        <div className="bh-skeleton" style={{ height: 420 }} />
      ) : (
        <>
          <SimpleBoard board="benchmark" scope={"all"} token={session.token} blocks={[
            { key: "summary", title: t("전체 요약"), w: 12, node: (
          <section className="bh-stats kpi dx-kpi">
            <div className="kpi-cell"><span className="kpi-label">{t("관리 농장")}</span><span className="kpi-row"><strong>{d.total.farms}<small>{t("곳")}</small></strong></span><em>{t("{n}수", { n: d.total.birds.toLocaleString() })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("전체 기준 대비 산란율")}<RefInfo refs={d.references ?? []} label={t("이 기준은?")} manageLink /></span><span className="kpi-row"><strong>{sign(d.total.lay_dev)}<small>%p</small></strong></span><em>{t("수수 가중 평균")}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("중간 농장")}</span><span className="kpi-row"><strong>{sign(med)}<small>%p</small></strong></span><em>{t("상위 25% {a} · 하위 25% {b}", { a: sign(d.dist.lay_dev?.q3), b: sign(d.dist.lay_dev?.q1) })}</em></div>
            <div className={`kpi-cell${d.attention.length ? " is-neg" : ""}`}><span className="kpi-label">{t("방문이 필요한 농장")}</span><span className="kpi-row"><strong>{d.attention.length}<small>{t("곳")}</small></strong></span><em>{t("성적 기준")}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("입력이 밀린 농장")}</span><span className="kpi-row"><strong>{d.data_issues.length}<small>{t("곳")}</small></strong></span><em>{t("3일 이상 또는 입력률 70% 미만")}</em></div>
          </section>
            ) },
            { key: "attention", title: t("방문이 필요한 농장"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("방문이 필요한 농장")}</h2></div>
              {d.attention.length === 0 ? <p className="sh-empty">{t("성적이 크게 떨어진 농장이 없습니다.")}</p> : (
                <ul className="bm-list">
                  {d.attention.map((a) => (
                    <li key={a.farm_id}><a href={`/?farm=${a.farm_id}`}>{a.farm}</a><span>{a.reasons.map((r) => t(r)).join(" · ")}</span></li>
                  ))}
                </ul>
              )}
            </section>
            ) },
            { key: "issues", title: t("입력이 밀린 농장"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("입력이 밀린 농장")}</h2></div>
              {d.data_issues.length === 0 ? <p className="sh-empty">{t("모든 농장이 제때 입력하고 있습니다.")}</p> : (
                <ul className="bm-list">
                  {d.data_issues.map((x) => (
                    <li key={x.farm_id}>
                      <a href={`/?farm=${x.farm_id}`}>{x.farm}</a>
                      <span>{x.last_date ? t("마지막 입력 {d} ({n}일 전)", { d: x.last_date.slice(5).replace("-", "/"), n: x.lag_days ?? 0 }) : t("기록 없음")}{x.completeness != null ? ` · ${t("입력률 {p}%", { p: x.completeness })}` : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            ) },
            { key: "ranking", title: t("농장 순위"), w: 12, node: (
            <section className="panel dx-wide">
              <div className="panel-head">
                <div>
                  <h2>{t("농장 순위 (최근 {n}일)", { n: d.window })}</h2>
                  <p className="muted-s">{t("기준 대비 산란율 순. 막대 가운데 선이 기준, 점선이 중간 농장입니다")}</p>
                </div>
              </div>
              <div className="sh-scroll">
                <table className="dt bm-table">
                  <thead>
                    <tr>
                      <th>{t("순위")}</th><th>{t("농장")}</th><th>{t("수수")}</th><th>{t("주령")}</th><th>{t("산란율")}</th>
                      <th className="bm-bar-h">{t("기준 대비")}<RefInfo refs={d.references ?? []} label={t("이 기준은?")} manageLink /></th><th>{t("직전 기간 대비")}</th><th>{t("주간 폐사율")}</th><th>{t("수당 사료")}</th>
                      <th>{t("사료요구율")}</th><th>{t("난중 차이")}</th><th>{t("파란율")}</th><th>{t("입력률")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.farms.map((x) => (
                      <tr key={x.farm_id} className={x.quartile === 4 ? "is-q4" : x.quartile === 1 ? "is-q1" : ""}>
                        <td className="bm-rank">{x.rank ?? "–"}</td>
                        <td className="bm-farm"><a href={`/?farm=${x.farm_id}`}>{x.farm}</a>{x.region && <small>{x.region}</small>}</td>
                        <td>{x.birds?.toLocaleString() ?? "–"}</td>
                        <td>{ageShort(x.age_weeks, x.age_days)}</td>
                        <td>{f(x.lay)}%</td>
                        <td className="bm-bar">
                          {x.lay_dev != null ? (
                            <span className="bm-track">
                              {med != null && <i className="bm-med" style={{ left: `${50 + (Math.max(-span, Math.min(span, med)) / span) * 50}%` }} />}
                              <i className={`bm-fill${x.lay_dev < 0 ? " is-neg" : ""}${Math.abs(x.lay_dev) > span ? " is-cut" : ""}`} style={x.lay_dev < 0 ? { right: "50%", width: w(x.lay_dev) } : { left: "50%", width: w(x.lay_dev) }} />
                              <b className={x.lay_dev < 0 ? "is-neg" : ""}>{sign(x.lay_dev)}</b>
                            </span>
                          ) : "–"}
                        </td>
                        {/* 색은 고정 폭이 아니라 이번에 비교하는 농장들 분포로: 하위 25%보다 나쁘면 빨강, 상위 25%보다 좋으면 초록 */}
                        <td className={tone("lay_dev_trend", x.lay_dev_trend, true)}>{x.lay_dev_trend != null ? `${x.lay_dev_trend > 0 ? "▲" : x.lay_dev_trend < 0 ? "▼" : ""} ${Math.abs(x.lay_dev_trend).toFixed(1)}` : "–"}</td>
                        <td className={tone("mort_week", x.mort_week, false)}>{f(x.mort_week, 2)}%</td>
                        <td>{f(x.feed_g, 0)}g</td>
                        <td className={tone("fcr", x.fcr, false)}>{f(x.fcr, 2)}</td>
                        <td className={tone("eggw_dev", x.eggw_dev, true)}>{sign(x.eggw_dev)}g</td>
                        <td className={tone("crack", x.crack, false)}>{f(x.crack, 2)}%</td>
                        <td className={x.completeness != null && x.completeness < 70 ? "neg" : ""}>{x.completeness ?? "–"}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="fc-note">{t("주간 폐사율은 폐사+도태를 평균 수수로 나눈 값, 사료요구율은 사료 kg ÷ 계란 kg입니다. 기준이 없는 계군은 기준 대비에서 빠집니다.")}</p>
            </section>
            ) },
          ]} />
        </>
      )}
    </div>
  );
}
