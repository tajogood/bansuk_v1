"use client";

/* 방역 현황 (반석 수의 책임자): 무엇이 돌고 있나, 우리가 제때 대응하나, 어느 농장이 위험한가. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import { useEffect, useState } from "react";
import Columns from "@/components/viz/Columns";
import OutbreaksAround from "@/components/OutbreaksAround";
import { dashApi, loadSession, type BiosecDash } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import NeedLogin from "@/components/NeedLogin";

const DIS_C = ["#17614a", "#e3a008", "#2e6a8e", "#b0502f", "#6a5aa6"];
const md = (d: string) => d.slice(5).replace("-", "/");

export default function BiosecPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [d, setD] = useState<BiosecDash | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setSession(loadSession()), []);
  useEffect(() => {
    if (session) dashApi.biosec(session.token).then(setD, (e) => setErr((e as Error).message));
  }, [session]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  const k = d?.kpi;
  const ml = (l: string) => `${Number(l.slice(5))}${t("월")}`;

  return (
    <div className="bh dx">
      <header className="bh-head">
        <div>
          <h1>{t("방역 현황")}</h1>
          <div className="ph-meta">
            <span>{t("관리 농장 {n}곳", { n: k?.farms ?? "–" })}</span>
            <span>{t("발생은 우리 부검 진단과 검사 양성을 합친 수 (같은 농장·질병 7일 안은 한 번)")}</span>
          </div>
        </div>
        <a className="btn-ghost" href="/epidemic/">{t("지역별 유행 지도")}</a>
      </header>
      {!d || !k ? (
        <div className="bh-skeleton" style={{ height: 420 }} />
      ) : (
        <>
          {d.notifiable.length > 0 && (
            <section className="sh-wd bs-notify" role="alert">
              <h2>{t("신고 대상 질병 의심·확인 (최근 90일)")}</h2>
              <ul>{d.notifiable.map((n, i) => <li key={i}><strong>{n.farm}</strong><span>{n.disease}</span><span>{md(n.date)}</span><span className={`rc-pill ${n.confirmed ? "is-bad" : "is-warn"}`}>{n.confirmed ? t("확인") : t("의심")}</span></li>)}</ul>
            </section>
          )}
          <SimpleBoard board="biosecurity" scope={"all"} token={session.token} blocks={[
            { key: "summary", title: t("방역 요약"), w: 12, node: (
          <section className="bh-stats kpi dx-kpi">
            <div className="kpi-cell"><span className="kpi-label">{t("질병 발생 (90일)")}</span><span className="kpi-row"><strong>{k.events_90}<small>{t("건")}</small></strong></span>
              <em className={k.events_90 > k.events_prev ? "down" : "up"}>{t("이전 90일 {n}건 · {f}개 농장", { n: k.events_prev, f: k.farms_affected })}</em></div>
            <div className={`kpi-cell${k.waiting ? " is-neg" : ""}`}><span className="kpi-label">{t("반석 답변 대기")}</span><span className="kpi-row"><strong>{k.waiting}<small>{t("건")}</small></strong></span>
              <em>{t("진행 중 부검 {n}건", { n: k.open_cases })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("신고→부검 시간")}</span><span className="kpi-row"><strong>{k.resp_hours ?? "–"}<small>{t("시간")}</small></strong></span><em>{t("최근 90일 중간값")}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("검사 양성률 (90일)")}</span><span className="kpi-row"><strong>{k.tests_90 ? Math.round((k.positive_90 / k.tests_90) * 100) : "–"}<small>%</small></strong></span>
              <em>{t("{a}건 중 {b}건 양성", { a: k.tests_90, b: k.positive_90 })}</em></div>
            <div className={`kpi-cell${k.overdue ? " is-neg" : ""}`}><span className="kpi-label">{t("접종 지연")}</span><span className="kpi-row"><strong>{k.overdue}<small>{t("건")}</small></strong></span>
              <em>{t("{n}개 농장 · 폐사 급증 {s}곳", { n: k.overdue_farms, s: k.spikes })}</em></div>
          </section>
            ) },
            { key: "around", title: t("주변 발생"), w: 12, node: (
            <section className="panel dx-wide">
              <div className="panel-head"><div><h2>{t("주변 발생")}</h2><p className="muted-s">{t("나라 공식 발생과 다른 컨설팅사 발생 중 관리 농장과 같은 시·군·도에서 난 것을 먼저 보여 줍니다")}</p></div>
                <a className="btn-ghost" href="/epidemic/">{t("전체 보기")}</a></div>
              <OutbreaksAround token={session.token} compact />
            </section>
            ) },
            { key: "monthly", title: t("월별 질병 발생"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><div><h2>{t("월별 질병 발생")}</h2><p className="muted-s">{t("많이 나온 질병 5개와 그 밖")}</p></div></div>
              <Columns stacked labels={d.months} fmtLabel={ml} height={240} fmt={(v) => String(Math.round(v))}
                bars={[...d.trend_keys.map((x, i) => ({ id: x.code, name: x.label, color: DIS_C[i % DIS_C.length], values: d.trend.map((m) => Number(m[x.code] ?? 0)) })),
                  { id: "other", name: t("그 밖"), color: "#c9cfc8", values: d.trend.map((m) => Number(m.other ?? 0)) }]} />
            </section>
            ) },
            { key: "diseases", title: t("질병별"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("질병별 (최근 90일)")}</h2></div>
              {d.diseases.length === 0 ? <p className="sh-empty">{t("최근 90일 동안 진단·양성 기록이 없습니다.")}</p> : (
                <table className="dt bs-dis">
                  <thead><tr><th>{t("질병")}</th><th>{t("발생")}</th><th>{t("이전 90일")}</th><th>{t("농장")}</th><th>{t("확인")}</th></tr></thead>
                  <tbody>
                    {d.diseases.map((x) => (
                      <tr key={x.code}>
                        <td><strong>{x.label}</strong></td>
                        <td className="strong">{x.count}{x.count > x.prev && <small className="neg-t bs-up"> ▲{x.count - x.prev}</small>}</td>
                        <td className="fc-std">{x.prev}</td>
                        <td>{x.farms}</td>
                        <td>{x.confirmed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
            ) },
            { key: "lab", title: t("부검·검사 처리량"), w: 12, node: (
            <section className="panel dx-wide">
              <div className="panel-head"><div><h2>{t("부검·검사 처리량")}</h2><p className="muted-s">{t("신고 들어온 건, 부검한 건, 검사 건과 그중 양성")}</p></div></div>
              <Columns labels={d.work.map((w) => w.month)} fmtLabel={ml} height={220} fmt={(v) => String(Math.round(v))}
                bars={[
                  { id: "rep", name: t("신고"), color: "#c9cfc8", values: d.work.map((w) => w.reported) },
                  { id: "nec", name: t("부검"), color: "#17614a", values: d.work.map((w) => w.necropsies) },
                  { id: "test", name: t("검사"), color: "#8bbfa4", values: d.work.map((w) => w.tests) },
                  { id: "pos", name: t("양성"), color: "#b0502f", values: d.work.map((w) => w.positive) },
                ]} />
            </section>
            ) },
            { key: "vaccines", title: t("접종이 밀린 농장"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("접종이 밀린 농장")}</h2></div>
              {d.overdue.length === 0 ? <p className="sh-empty">{t("밀린 접종이 없습니다.")}</p> : (
                <ul className="bm-list">
                  {d.overdue.map((o) => (
                    <li key={o.farm_id}><a href={`/?farm=${o.farm_id}`}>{o.farm}</a>
                      <span>{t("{n}건 · 가장 오래된 예정일 {d}", { n: o.count, d: md(o.oldest) })}<small className="rc-sub">{o.items.join(", ")}</small></span></li>
                  ))}
                </ul>
              )}
              <a className="bs-more" href="/vaccines/">{t("백신 프로그램·접종으로")}</a>
            </section>
            ) },
            { key: "spikes", title: t("폐사가 늘어난 농장"), w: 6, node: (
            <section className="panel">
              <div className="panel-head"><h2>{t("폐사가 늘어난 농장")}</h2></div>
              {d.spikes.length === 0 ? <p className="sh-empty">{t("최근 7일 폐사가 평소보다 크게 늘어난 농장이 없습니다.")}</p> : (
                <ul className="bm-list">
                  {d.spikes.map((s) => (
                    <li key={s.farm_id}><a href={`/?farm=${s.farm_id}`}>{s.farm}</a>
                      <span><b className="neg-t">{t("평소의 {r}배", { r: s.ratio })}</b> · {t("주간 폐사율 {a}% (평소 {b}%)", { a: s.now.toFixed(2), b: s.base.toFixed(2) })}</span></li>
                  ))}
                </ul>
              )}
              <h3 className="dx-sub">{t("휴약 중인 농장")}</h3>
              {d.withdrawals.length === 0 ? <p className="sh-empty">{t("휴약 중인 농장이 없습니다.")}</p> : (
                <ul className="bm-list">
                  {d.withdrawals.map((w, i) => (
                    <li key={i}><a href={`/records/?farm=${w.farm_id}`}>{w.farm}</a><span>{w.houses.join(", ")} · {w.medicine} · {t("{d}까지 출고 금지", { d: md(w.until) })}</span></li>
                  ))}
                </ul>
              )}
              <h3 className="dx-sub">{t("소독 기록이 3일 넘게 없는 농장")} <small>{d.no_disinfect.length}/{k.farms}</small></h3>
              <p className="bs-chips">{d.no_disinfect.map((x) => <a key={x.farm_id} href={`/records/?farm=${x.farm_id}&tab=disinfect`}>{x.farm}{x.last ? ` (${md(x.last)})` : ""}</a>)}</p>
            </section>
            ) },
          ]} />
        </>
      )}
    </div>
  );
}
