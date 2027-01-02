"use client";

/* 계군 성적표: 입추수 기준 누적 성적을 비교 기준(출처 있는 DB 기준)·이전 계군과 같은 주령에서 비교한다. */
import { useEffect, useMemo, useState } from "react";
import { ageText } from "@/lib/format";
import LineChart, { type Series } from "@/components/viz/LineChart";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { cardApi, loadSession, type FlockCard } from "@/lib/api";
import { pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../flockcard.css";
import NeedLogin from "@/components/NeedLogin";

const f1 = (v: number | null | undefined, d = 1) => (v == null ? "–" : v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const PEER = ["#9aa9a1", "#b7a98c", "#94a8bd", "#b59a9a", "#a69fbf"];

export default function FlockCardPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [flockId, setFlockId] = useState(0);
  const [farmId, setFarmId] = useState(0);
  const [card, setCard] = useState<FlockCard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hi, setHi] = useState<string | number | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const q = new URLSearchParams(window.location.search);
    setFlockId(Number(q.get("flock")) || 0);
    setFarmId(pickFarm(s, Number(q.get("farm"))));
  }, []);
  useEffect(() => {
    if (!session || !flockId) return;
    cardApi.get(session.token, flockId).then(setCard, (e) => setErr((e as Error).message));
  }, [session, flockId]);

  const allWeeks = card?.weeks ?? [];
  // 그래프는 산란 직전(16주령)부터
  const weeks = useMemo(() => allWeeks.filter((w) => w.week >= Math.min(16, card?.summary?.from_week ?? 16)), [allWeeks, card]);
  const labels = useMemo(() => weeks.map((w) => String(w.week)), [weeks]);
  const peerSeries = (key: "lay" | "hh_eggs"): Series[] =>
    (card?.peers ?? []).map((p, i) => ({ id: `p${p.id}`, name: p.name, color: PEER[i % PEER.length], values: weeks.map((w) => p.weeks[String(w.week)]?.[key] ?? null) }));
  const laySeries: Series[] = [
    { id: "me", name: t("이 계군"), color: "#17614a", values: weeks.map((w) => w.lay) },
    { id: "std", name: card?.reference ? t("기준 · {b}", { b: card.reference.name }) : t("기준"), color: "#e3a008", dashed: true, values: weeks.map((w) => w.std_lay) },
    ...peerSeries("lay"),
  ];
  const hhSeries: Series[] = [
    { id: "me", name: t("이 계군"), color: "#17614a", values: weeks.map((w) => w.hh_eggs) },
    { id: "std", name: card?.reference ? t("기준 · {b}", { b: card.reference.name }) : t("기준"), color: "#e3a008", dashed: true, values: weeks.map((w) => w.std_hh_eggs) },
    ...peerSeries("hh_eggs"),
  ];

  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;
  const s = card?.summary;
  const diff = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a - b);
  const refs = card?.reference ? [card.reference] : [];
  const hhGap = diff(s?.hh_eggs, s?.std_hh_eggs);
  const mGap = diff(s?.mort_cum_pct, s?.std_mort_cum);

  return (
    <main className="sh fc">
      <header className="sh-head">
        <a href={`/flocks/?farm=${farmId}`} className="sh-back" aria-label={t("계군 관리로")}>‹</a>
        <div>
          <h1>{t("계군 성적표")}</h1>
          <p>
            {card ? <><b className="fc-no">{card.flock.code ?? card.flock.name ?? t("{d} 입추", { d: card.flock.placed_on })}</b>{s ? ` · ${ageText(s.age_weeks, s.age_days)}` : ""}</> : " "}
          </p>
        </div>
        {flockId > 0 && <a className="btn-ghost fc-print fc-vs" href={`/flock-compare/?farm=${farmId}&keys=f${flockId}`}>{t("다른 계군과 비교")}</a>}
        <button type="button" className="btn-ghost fc-print" onClick={() => window.print()}>{t("인쇄")}</button>
      </header>
      {err && <p className="warn warn-error">{err}</p>}
      {!card ? (
        <div className="bh-skeleton" style={{ height: 320 }} />
      ) : !s ? (
        <p className="sh-empty">{t("이 계군은 아직 기록이 없습니다.")}</p>
      ) : (
        <>
          <p className="fc-note">
            {s.base_birds == null
              ? t("{w}주령부터 기록을 시작해 앞부분이 빠졌습니다. 같은 주령끼리 견줄 수 없어 누적은 내지 않습니다.", { w: s.from_week })
              : t("{w}주령 수수 {n}수를 기준으로 누적합니다 (입추 {p}수).", { n: s.base_birds.toLocaleString(), w: s.from_week, p: s.placed.toLocaleString() })}
          </p>
          <p className="fc-note"><RefSource refs={card.reference ? [card.reference] : []} detail manageLink={!!session && !session.user.role.startsWith("farm_")} /></p>
          <section className="fc-sum">
            <div>
              <span>{t("입추수당 누적 산란")}</span>
              <strong>{f1(s.hh_eggs)}{s.hh_eggs != null && <small>{t("개")}</small>}</strong>
              <em className={hhGap == null ? "" : s.std_hh_eggs_low != null ? (s.hh_eggs != null && s.hh_eggs < s.std_hh_eggs_low ? "down" : "up") : ""}>
                <RefInfo refs={refs} compare={{ label: t("입추수당 누적 산란"), value: s.hh_eggs, mid: s.std_hh_eggs, lo: s.std_hh_eggs_low, unit: t("개") }}>
                  {t("기준 {v}", { v: f1(s.std_hh_eggs) })}{hhGap != null && ` (${hhGap >= 0 ? "+" : ""}${f1(hhGap)})`}
                </RefInfo>
              </em>
            </div>
            <div>
              <span>{t("생존율")}</span>
              <strong>{f1(s.livability, 1)}{s.livability != null && <small>%</small>}</strong>
              <em className={mGap == null || s.std_mort_cum_high == null ? "" : s.mort_cum_pct != null && s.mort_cum_pct > s.std_mort_cum_high ? "down" : "up"}>
                <RefInfo refs={refs} compare={{ label: t("누적 폐사율"), value: s.mort_cum_pct, mid: s.std_mort_cum, hi: s.std_mort_cum_high, unit: "%", digits: 2 }}>
                  {s.mort_cum_pct != null && t("누적 폐사 {v}% · 기준 {s}%", { v: f1(s.mort_cum_pct, 2), s: f1(s.std_mort_cum, 1) })}
                </RefInfo>
              </em>
            </div>
            <div>
              <span>{t("피크 산란율")}</span>
              <strong>{f1(s.peak_lay)}<small>%</small></strong>
              <em>{s.peak_week != null ? t("{n}주령 · 90% 이상 {k}주", { n: s.peak_week, k: s.weeks_over_90 }) : ""}</em>
            </div>
            <div>
              <span>{t("입추수당 누적 난중량")}</span>
              <strong>{f1(s.hh_mass_kg, 2)}{s.hh_mass_kg != null && <small>kg</small>}</strong>
              <em>{t("누적 사료요구율 {v}", { v: f1(s.fcr, 2) })}</em>
            </div>
          </section>

          <div className="fc-charts">
            <section className="sh-card">
              <h2>{t("주령별 산란율")}</h2>
              <LineChart dates={labels} series={laySeries} highlight={hi} onHighlight={setHi} height={260} unit="%" fmtDate={(w) => t("{n}주", { n: w })} />
            </section>
            <section className="sh-card">
              <h2>{t("입추수당 누적 산란수")}</h2>
              <LineChart dates={labels} series={hhSeries} highlight={hi} onHighlight={setHi} height={260} unit={t("개")} fmtDate={(w) => t("{n}주", { n: w })} />
            </section>
          </div>
          <ul className="fc-legend">
            {laySeries.map((x) => (
              <li key={x.id}><i style={{ background: x.color, opacity: x.dashed ? 0.9 : 1 }} className={x.dashed ? "is-dash" : ""} />{x.name}</li>
            ))}
          </ul>

          {card.peers.length > 0 && (
            <section className="sh-card fc-peers">
              <h2>{t("같은 {n}주령에서 이전 계군과 비교", { n: s.age_weeks })}</h2>
              <table className="sh-table">
                <thead><tr><th>{t("계군")}</th><th>{t("입추")}</th><th>{t("산란율")}</th><th>{t("누적 산란 (입추수당)")}</th><th>{t("누적 폐사")}</th></tr></thead>
                <tbody>
                  <tr className="is-me">
                    <td>{t("이 계군")}</td><td>{card.flock.placed_on}</td><td>{f1(weeks.at(-1)?.lay)}%</td><td>{f1(s.hh_eggs)}</td><td>{s.mort_cum_pct == null ? "–" : `${f1(s.mort_cum_pct, 2)}%`}</td>
                  </tr>
                  {card.peers.map((p) => (
                    <tr key={p.id}>
                      <td><a href={`/flock-card/?farm=${farmId}&flock=${p.id}`}>{p.name}</a></td>
                      <td>{p.placed_on}</td>
                      <td>{p.at_same_week ? `${f1(p.at_same_week.lay)}%` : "–"}</td>
                      <td>{p.at_same_week ? f1(p.at_same_week.hh_eggs) : t("이 주령 기록 없음")}</td>
                      <td>{p.at_same_week?.mort_cum_pct != null ? `${f1(p.at_same_week.mort_cum_pct, 2)}%` : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="fc-note">{t("이전 계군도 같은 방식(18주령 수수 기준)으로 누적한 값입니다.")}</p>
            </section>
          )}

          <section className="sh-card">
            <h2>{t("주령별 성적")}</h2>
            <div className="sh-scroll">
              <table className="sh-table fc-weeks">
                <thead>
                  <tr>
                    <th>{t("주령")}</th><th>{t("수수")}</th><th>{t("산란율")}</th><th>{t("기준")}<RefInfo refs={refs} label={t("이 기준은?")} /></th><th>{t("난중")}</th><th>{t("기준")}<RefInfo refs={refs} label={t("이 기준은?")} /></th>
                    <th>{t("수당 사료")}</th><th>{t("주간 폐사")}</th><th>{t("누적 폐사")}</th><th>{t("누적 산란")}</th><th>{t("기준")}<RefInfo refs={refs} label={t("이 기준은?")} /></th>
                  </tr>
                </thead>
                <tbody>
                  {[...allWeeks].reverse().map((w) => (
                    <tr key={w.week}>
                      <td>{t("{n}주", { n: w.week })}{w.days < 7 && <small className="fc-days"> {t("{n}일", { n: w.days })}</small>}</td>
                      <td>{w.birds?.toLocaleString() ?? "–"}</td>
                      <td className={w.lay != null && w.std_lay_low != null && w.lay < w.std_lay_low ? "neg" : "strong"}>{f1(w.lay)}</td>
                      <td className="fc-std">{f1(w.std_lay)}</td>
                      <td>{f1(w.egg_weight)}</td>
                      <td className="fc-std">{f1(w.std_egg_weight)}</td>
                      <td>{f1(w.feed_g, 0)}</td>
                      <td>{w.mort_week.toLocaleString()}</td>
                      <td>{w.mort_cum_pct == null ? "–" : `${f1(w.mort_cum_pct, 2)}%`}</td>
                      <td className="strong">{f1(w.hh_eggs)}</td>
                      <td className="fc-std">{f1(w.std_hh_eggs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
