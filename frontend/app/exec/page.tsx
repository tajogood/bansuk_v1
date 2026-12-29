"use client";

/* 경영 대시보드 (농장주 전용): 이번 달 얼마 남나, 어디서 벌고 어디로 나가나. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import { ageShort } from "@/lib/format";
import { EggQualityPanel } from "@/components/dash/EggQuality";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { useEffect, useMemo, useState } from "react";
import Columns from "@/components/viz/Columns";
import { dashApi, loadSession, type ExecDash, type ExecPeriod } from "@/lib/api";
import { pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import NeedLogin from "@/components/NeedLogin";

const GRADE: Record<string, string> = { jumbo: "왕란", xl: "특란", l: "대란", m: "중란", s: "소란", double: "쌍란", mudae: "무대란", muzung: "무정란", crack: "크랙", broken: "파란", pass: "합격란", light: "경란", dirty: "오란", fertile: "유정란", smallmed: "중소란", blood: "혈란·파기" };
const GRADE_C: Record<string, string> = { jumbo: "#0f4d3a", xl: "#17614a", l: "#4f8f72", m: "#93bfa8", s: "#c6dccf", double: "#e3a008", mudae: "#d9b56b", muzung: "#c9c2ad", crack: "#c96a4a", broken: "#9d3b2a", pass: "#17614a", fertile: "#17614a", smallmed: "#93bfa8", light: "#d9b56b", dirty: "#c96a4a", blood: "#9d3b2a" };
const won = (v: number | null | undefined) => {
  if (v == null) return "–";
  const a = Math.abs(v);
  if (a >= 1e8) return `${Number((v / 1e8).toFixed(a >= 1e10 ? 0 : a >= 1e9 ? 1 : 2))}억`;
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString()}만`;
  return Math.round(v).toLocaleString();
};
const pct = (a: number | null | undefined, b: number | null | undefined) => (a != null && b ? ((a - b) / Math.abs(b)) * 100 : null);

export default function ExecPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [farmId, setFarmId] = useState(0);
  const [d, setD] = useState<ExecDash | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
  }, []);
  useEffect(() => {
    if (session && farmId) dashApi.exec(session.token, farmId).then(setD, (e) => setErr((e as Error).message));
  }, [session, farmId]);

  const months = useMemo(() => (d?.months ?? []).filter((m) => m.eggs != null), [d]);
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  const k = d?.kpi;
  const farm = session.farms.find((f) => f.id === farmId);

  const Delta = ({ a, b, good = "up", label }: { a: number | null; b: number | null; good?: "up" | "down"; label: string }) => {
    const p = pct(a, b);
    if (p == null) return <em>{label} –</em>;
    const ok = good === "up" ? p >= 0 : p <= 0;
    return <em className={Math.abs(p) < 0.5 ? "" : ok ? "up" : "down"}>{label} {p >= 0 ? "+" : ""}{p.toFixed(1)}%</em>;
  };
  const card = (label: string, value: string, unit: string, sub: React.ReactNode, cls = "") => (
    <div className={`kpi-cell ${cls}`}>
      <span className="kpi-label">{label}</span>
      <span className="kpi-row"><strong>{value}<small>{unit}</small></strong></span>
      {sub}
    </div>
  );
  const P = (p: ExecPeriod) => p;

  return (
    <div className="bh dx">
      <header className="bh-head">
        <div>
          <h1>{t("경영 대시보드")}</h1>
          <div className="ph-meta">
            <span>{farm?.name}</span>
            {k && <span>{t("이번 달 {a} · 지난달 같은 기간과 비교", { a: k.label_this })}</span>}
            {d?.price_missing?.length
              ? <span className="ref-src is-none">{t("단가 입력 필요: {list}", { list: d.price_missing.map((m) => t(m)).join(", ") })} <a href={`/?farm=${farmId}#money`}>{t("단가 넣기")}</a></span>
              : <span>{t("생산액은 농장이 넣은 단가로 계산")} <a href={`/?farm=${farmId}#money`}>{t("단가 설정")}</a></span>}
          </div>
        </div>
      </header>

      {!d || !k ? (
        d && !k ? <p className="sh-empty">{t("아직 일일 기록이 없습니다.")}</p> : <div className="bh-skeleton" style={{ height: 420 }} />
      ) : (
        <>
          <SimpleBoard board="exec" scope={`farm:${farmId}`} token={session.token} farmId={farmId} kpisAfter="kpi" blocks={[
            { key: "kpi", title: t("이번 달 요약"), w: 12, node: (
          <section className="bh-stats kpi dx-kpi" aria-label={t("이번 달 요약")}>
            {card(t("이번 달 생산"), Math.round(k.this.eggs / 30).toLocaleString(), t("판"), <Delta a={k.this.eggs} b={k.prev.eggs} label={t("전월")} />)}
            {card(t("생산액"), won(k.this.revenue), t("원"), <Delta a={k.this.revenue} b={k.prev.revenue} label={t("전월")} />)}
            {card(t("사료비"), won(k.this.feed_cost), t("원"), <em>{t("계란 1개당 {v}원", { v: k.this.eggs && k.this.feed_cost != null ? (k.this.feed_cost / k.this.eggs).toFixed(1) : "–" })}</em>)}
            {card(t("추정 마진"), won(k.this.margin), t("원"),
              <em className={k.this.margin == null || k.prev.margin == null ? "" : k.this.margin >= k.prev.margin ? "up" : "down"}>{t("전월 {a} · 전년 {b}", { a: won(P(k.prev).margin), b: won(k.last_year.margin) })}</em>,
              k.this.margin != null && k.this.margin < 0 ? "is-neg" : "")}
            {card(t("실제 출고 매출"), k.this.sales ? won(k.this.sales) : "–", k.this.sales ? t("원") : "",
              <em>{k.this.avg_price ? t("평균 {v}원/판", { v: k.this.avg_price.toLocaleString() }) : t("출하 단가를 넣으면 보입니다")}</em>)}
          </section>
            ) },
            { key: "quality", title: t("정란(합격란)·방란 현황"), w: 12, h: 14, ensure: true, node: <EggQualityPanel token={session.token} farmId={farmId} /> },
            { key: "trend", title: t("월별 생산액·비용·마진"), w: 12, node: (
            <section className="panel dx-wide">
              <div className="panel-head">
                <div>
                  <h2>{t("월별 생산액·비용·마진")}</h2>
                  <p className="muted-s">{t("막대는 생산액과 비용(사료비+기타), 선은 마진입니다")}</p>
                </div>
              </div>
              <Columns
                labels={months.map((m) => m.month)}
                fmtLabel={(l) => `${Number(l.slice(5))}${t("월")}`}
                fmt={won}
                bars={[
                  { id: "rev", name: t("생산액"), color: "#8bbfa4", values: months.map((m) => m.revenue ?? null) },
                  { id: "cost", name: t("비용"), color: "#c9cfc8", values: months.map((m) => (m.feed_cost == null && m.other_cost == null ? null : (m.feed_cost ?? 0) + (m.other_cost ?? 0))) },
                ]}
                line={{ id: "margin", name: t("마진"), color: "#17614a", values: months.map((m) => m.margin ?? null) }}
                height={260}
              />
            </section>
            ) },
            { key: "monthly", title: t("월별 생산량과 산란율"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("월별 생산량과 산란율")}</h2></div>
              <Columns
                labels={months.map((m) => m.month)}
                fmtLabel={(l) => `${Number(l.slice(5))}${t("월")}`}
                fmt={(v) => (v >= 1000 ? `${Math.round(v / 1000).toLocaleString()}k` : String(Math.round(v)))}
                bars={[{ id: "trays", name: t("생산(판)"), color: "#17614a", values: months.map((m) => m.trays ?? null) }]}
                height={220}
              />
              <table className="dt dx-mini">
                <thead><tr><th>{t("월")}</th><th>{t("산란율")}</th><th>{t("폐사·도태")}</th><th>{t("사료비/개")}</th></tr></thead>
                <tbody>
                  {months.slice(-4).reverse().map((m) => (
                    <tr key={m.month}><td>{m.month.replace("-", ".")}</td><td>{m.lay ?? "–"}%</td><td>{(m.deaths ?? 0).toLocaleString()}</td><td>{m.feed_cost_per_egg ?? "–"}{t("원")}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
            ) },
            { key: "buyers", title: t("거래처별 매출과 규격 구성"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("거래처별 매출 (최근 90일)")}</h2></div>
              {d.buyers.length === 0 ? (
                <p className="sh-empty">{t("출하를 기록하면 거래처별 매출과 단가가 보입니다.")} <a href={`/shipping/?farm=${farmId}`}>{t("출하 기록")}</a></p>
              ) : (
                <ul className="dx-bars">
                  {d.buyers.map((b) => (
                    <li key={b.buyer}>
                      <span className="dx-bars-name">{b.buyer}</span>
                      <span className="dx-bars-track"><i style={{ width: `${b.share}%` }} /></span>
                      <span className="dx-bars-v"><b>{b.share}%</b> {won(b.revenue)}</span>
                      <small>{b.trays.toLocaleString()}{t("판")}{b.avg_price ? ` · ${b.avg_price.toLocaleString()}${t("원/판")}` : ""}</small>
                    </li>
                  ))}
                </ul>
              )}
              {d.buyers[0] && d.buyers[0].share >= 50 && <p className="dx-warn">{t("한 거래처 비중이 {p}%입니다. 거래처가 끊기면 출고가 막힙니다.", { p: d.buyers[0].share })}</p>}
              <h3 className="dx-sub">{t("규격 구성 (최근 30일)")}</h3>
              <div className="dx-stack" role="img" aria-label={t("규격 구성")}>
                {Object.entries(d.grades).sort((a, b) => b[1] - a[1]).map(([g, v]) => <i key={g} style={{ width: `${v}%`, background: GRADE_C[g] ?? "#bbb" }} title={`${t(GRADE[g] ?? g)} ${v}%`} />)}
              </div>
              <ul className="dx-legend">
                {Object.entries(d.grades).sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 0.5).map(([g, v]) => (
                  <li key={g}><i style={{ background: GRADE_C[g] ?? "#bbb" }} />{t(GRADE[g] ?? g)} <b>{v}%</b></li>
                ))}
              </ul>
            </section>
            ) },
            { key: "capacity", title: t("계사 가동률"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("계사 가동률")}</h2></div>
              {d.capacity && (
                <div className="dx-cap">
                  <strong>{d.capacity.rate != null ? `${d.capacity.rate}%` : "–"}</strong>
                  <span className="dx-bars-track is-big"><i style={{ width: `${Math.min(100, d.capacity.rate ?? 0)}%` }} /></span>
                  <p>
                    {t("지금 {b}수", { b: d.capacity.birds.toLocaleString() })}
                    {d.capacity.capacity ? ` / ${t("수용 {c}수", { c: d.capacity.capacity.toLocaleString() })}` : ` · ${t("계사 수용 두수를 넣으면 가동률이 보입니다")}`}
                  </p>
                  <p>{t("계사 {a}동 중 {b}동 사용 중", { a: d.capacity.houses, b: d.capacity.occupied })}</p>
                  {d.capacity.capacity && d.capacity.rate != null && d.capacity.rate < 90 && (
                    <p className="dx-warn">{t("빈 자리 {n}수. 다음 입추 계획을 확인하세요.", { n: (d.capacity.capacity - d.capacity.birds).toLocaleString() })}</p>
                  )}
                </div>
              )}
            </section>
            ) },
            { key: "flocks", title: t("계군별 수익성"), w: 12, node: (
            <section className="panel dx-wide">
              <div className="panel-head">
                <div>
                  <h2>{t("계군별 수익성 (최근 7일 평균)")}</h2>
                  <p className="muted-s">{t("하루 이익이 낮은 동부터. 손익분기 산란율 아래로 내려가는 날이 출하 검토 시점입니다")}</p>
                  <RefSource refs={d.references ?? []} />
                </div>
              </div>
              <div className="sh-scroll">
                <table className="dt dx-flocks">
                  <thead>
                    <tr><th>{t("동")}</th><th>{t("주령")}</th><th>{t("수수")}</th><th>{t("산란율")}</th><th>{t("기준")}<RefInfo refs={d.references ?? []} label={t("이 기준은?")} /></th><th>{t("하루 이익")}</th><th>{t("사료비/판")}</th><th>{t("손익분기 산란율")}</th><th>{t("출하 검토")}</th></tr>
                  </thead>
                  <tbody>
                    {d.flocks.map((f) => (
                      <tr key={f.house}>
                        <td><strong>{f.house}</strong></td>
                        <td>{ageShort(f.age_weeks, f.age_days)}</td>
                        <td>{f.birds?.toLocaleString() ?? "–"}</td>
                        <td className={f.lay != null && f.std_lay_low != null && f.lay < f.std_lay_low ? "neg" : ""}>{f.lay ?? "–"}%</td>
                        <td className="fc-std">{f.std_lay != null ? `${f.std_lay.toFixed(1)}%` : "–"}</td>
                        <td className={f.money && f.money.profit < 0 ? "neg" : "strong"}>{f.money ? `${won(f.money.profit)}${t("원")}` : "–"}</td>
                        <td>{f.money?.feed_cost_per_tray?.toLocaleString() ?? "–"}{f.money?.feed_cost_per_tray ? t("원") : ""}</td>
                        <td>{f.money?.breakeven_lay != null ? `${f.money.breakeven_lay}%` : "–"}</td>
                        <td>{f.cull ? (f.cull.days === 0 ? <span className="rc-pill is-bad">{t("지금")}</span> : f.cull.days <= 60 ? <span className="rc-pill is-bad">{t("{n}일 뒤", { n: f.cull.days })}</span> : t("{d}쯤", { d: f.cull.date.slice(0, 7).replace("-", ".") })) : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            ) },
          ]} />
        </>
      )}
    </div>
  );
}
