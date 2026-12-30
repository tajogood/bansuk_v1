"use client";

/* 생산 전망: 앞으로 8주 동안 규격별로 몇 판이 나올지. 출고 약속을 잡을 때 쓴다.
   노계로 내보낼 동은 '몇 주차부터 뺌'으로 골라 바로 다시 셈한다 (저장하지 않음). */
import { useEffect, useMemo, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import RefSource from "@/components/RefSource";
import Columns from "@/components/viz/Columns";
import { farmReportsApi, loadSession, type Outlook } from "@/lib/api";
import { opsFarms, pickFarm } from "@/lib/currentFarm";
import { ageShort } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import "../shipping.css";
import "../farmreports.css";

const n0 = (v: number) => Math.round(v).toLocaleString();
const md = (d: string) => d.slice(5).replace("-", "/");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const LOOSE = 30; // 이보다 많이 빗나간 규격은 약속에 쓰지 말라고 알린다

export default function OutlookPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [o, setO] = useState<Outlook | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [out, setOut] = useState<Record<number, number>>({}); // 동 → 빼기 시작하는 주 (0부터)
  const [span, setSpan] = useState<4 | 8>(4);
  const [unit, setUnit] = useState<"tray" | "egg">("tray");

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
    setReady(true);
  }, []);
  useEffect(() => {
    if (!session || !farmId) return;
    setO(null);
    setErr(null);
    setOut({});
    farmReportsApi.outlook(session.token, farmId).then(setO, (e) => setErr((e as Error).message));
  }, [session, farmId]);

  const rows = useMemo(() => {
    if (!o?.as_of) return [];
    return o.grades.map((g) => ({ ...g, weeks: o.week_starts.map((_, i) => sum(o.houses.filter((h) => !(h.house_id in out) || i < out[h.house_id]).map((h) => h.grades[g.code]?.[i] ?? 0))) }));
  }, [o, out]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;
  const per = unit === "tray" ? (o?.eggs_per_tray ?? 30) : 1;
  const q = (v: number) => n0(v / per);
  const weeks = o?.as_of ? o.week_starts.slice(0, span) : [];
  const total = (o?.week_starts ?? []).map((_, i) => sum(rows.map((r) => r.weeks[i])));
  const err4 = o?.mape ?? null;

  return (
    <main className="sh">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("생산 전망")}</h1>
          <p>{o?.as_of ? t("{d}까지의 기록으로 계산했습니다", { d: md(o.as_of) }) : t("앞으로 나올 계란을 규격별로 미리 봅니다")}</p>
        </div>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => setFarmId(Number(e.target.value))} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>
      {err && <p className="warn warn-error">{err}</p>}
      {!o ? !err && <div className="bh-skeleton" style={{ height: 320 }} /> : !o.as_of || !o.houses.length ? (
        <section className="sh-card">
          <h2>{t("아직 전망을 낼 수 없습니다")}</h2>
          <p className="sh-empty">{t("산란 기록이 최근 28일 안에 10일 넘게 있고 계군에 맞는 비교 기준이 있어야 합니다.")}</p>
          {o.left_out?.map((x) => <p key={x.house} className="sh-empty">{x.house}: {t(x.why)}</p>)}
        </section>
      ) : (
        <>
          {o.stale_days > 3 && <p className="warn">{t("마지막 기록이 {n}일 전입니다. 최근 기록을 넣으면 전망이 더 맞습니다.", { n: o.stale_days })}</p>}
          <section className="sh-card">
            <div className="fr-tools">
              <h2>{t("규격별로 나올 양")}</h2>
              <div className="fr-chips">
                {([4, 8] as const).map((s) => <button key={s} type="button" aria-pressed={span === s} onClick={() => setSpan(s)}>{t("{n}주", { n: s })}</button>)}
                <button type="button" aria-pressed={unit === "tray"} onClick={() => setUnit("tray")}>{t("판 ({n}개)", { n: o.eggs_per_tray })}</button>
                <button type="button" aria-pressed={unit === "egg"} onClick={() => setUnit("egg")}>{t("개")}</button>
              </div>
            </div>
            <div className="sh-scroll">
              <table className="sh-table ol-table">
                <thead>
                  <tr><th>{t("규격")}</th><th>{t("지난 7일")}</th>{weeks.map((w) => <th key={w}>{md(w)}~</th>)}<th>{t("{n}주 합계", { n: span })}</th><th>{t("적게 잡으면")}</th><th>{t("오차")}</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const s = sum(r.weeks.slice(0, span));
                    const loose = r.error_pct == null || r.error_pct > LOOSE;
                    return (
                      <tr key={r.code}>
                        <th scope="row">{t(r.label)}</th><td>{q(r.last_week)}</td>
                        {r.weeks.slice(0, span).map((v, i) => <td key={i}>{q(v)}</td>)}
                        <td className="strong">{q(s)}</td>
                        <td>{loose ? "–" : q(s * (1 - r.error_pct! / 100))}</td>
                        <td>{r.error_pct == null ? "–" : loose ? <span className="ol-loose">{t("맞히기 어려움")}</span> : `±${r.error_pct}%`}</td>
                      </tr>
                    );
                  })}
                  <tr className="ol-total">
                    <th scope="row">{t("합계")}</th><td>{q(sum(rows.map((r) => r.last_week)))}</td>
                    {total.slice(0, span).map((v, i) => <td key={i}>{q(v)}</td>)}
                    <td className="strong">{q(sum(total.slice(0, span)))}</td>
                    <td>{err4 == null ? "–" : q(sum(total.slice(0, span)) * (1 - err4 / 100))}</td>
                    <td>{err4 == null ? "–" : `±${err4}%`}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="sh-empty">{t("출고를 약속할 때는 '적게 잡으면'을 쓰세요. 지난 시점으로 돌아가 다음 4주를 맞혀 본 평균 오차만큼 뺀 양입니다.")}</p>
          </section>

          <section className="sh-card fr-gap">
            <h2>{t("동별 전망")} <small>{t("노계로 내보낼 동은 언제부터 뺄지 고르면 위 표가 바로 바뀝니다")}</small></h2>
            <div className="sh-scroll">
              <table className="sh-table ol-table">
                <thead><tr><th>{t("동")}</th><th>{t("주령")}</th><th>{t("지난 7일")}</th>{weeks.map((w) => <th key={w}>{md(w)}~</th>)}<th>{t("출하 예정")}</th></tr></thead>
                <tbody>
                  {o.houses.map((h) => (
                    <tr key={h.house_id}>
                      <th scope="row">{h.house}{h.onset && <small>{t("산란 초기")}</small>}{h.beyond != null && <small>{t("기준표가 {n}주까지라 그 뒤는 같은 기울기로 이음", { n: h.beyond })}</small>}{h.closing_in != null && o.closing && <small>{t("이 농장 계군은 보통 {n}주령에 나갔습니다", { n: o.closing.week })}</small>}</th>
                      <td>{ageShort(h.age_weeks, h.age_days)}</td><td>{q(h.last_week)}</td>
                      {h.weeks.slice(0, span).map((v, i) => <td key={i} className={h.house_id in out && i >= out[h.house_id] ? "ol-out" : undefined}>{h.house_id in out && i >= out[h.house_id] ? "0" : q(v)}</td>)}
                      <td>
                        <select value={out[h.house_id] ?? ""} aria-label={t("{h} 출하 예정", { h: h.house })} onChange={(e) => setOut((x) => { const y = { ...x }; if (e.target.value === "") delete y[h.house_id]; else y[h.house_id] = Number(e.target.value); return y; })}>
                          <option value="">{t("계속 사육")}</option>
                          {o.week_starts.map((w, i) => <option key={w} value={i}>{t("{d}부터 뺌", { d: md(w) })}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {o.left_out.length > 0 && <p className="sh-empty">{t("전망에서 빠진 동")}: {o.left_out.map((x) => `${x.house} (${t(x.why)})`).join(", ")}</p>}
          </section>

          <section className="sh-card fr-gap">
            <h2>{t("지난 8주 실제와 앞으로 8주")}</h2>
            <Columns
              labels={[...o.history_starts, ...o.week_starts]}
              bars={[
                { id: "act", name: t("실제"), color: "var(--bs-barn, #1f6b4f)", values: [...o.history.map((v) => v / per), ...o.week_starts.map(() => null)] },
                { id: "fc", name: t("예측"), color: "var(--bs-yolk, #e8a900)", values: [...o.history_starts.map(() => null), ...total.map((v) => v / per)] },
              ]}
              stacked
              height={220}
              fmt={n0}
              fmtLabel={md}
            />
            <ul className="fc-legend"><li><i style={{ background: "var(--bs-barn, #1f6b4f)" }} />{t("실제 (주간 합계)")}</li><li><i style={{ background: "var(--bs-yolk, #e8a900)" }} />{t("예측")}</li></ul>
            <div className="ol-how">
              <p><b>{t("전체 수량")}</b> {t("주령 기준 곡선 × 동별 평소 수준 × 남은 수수(최근 폐사 속도)로 계산합니다. 산란이 막 시작된 동은 기준 곡선을 따라간다고 봅니다. 기준이 없는 동은 예측하지 않습니다.")}</p>
              <p><b>{t("규격 나누기")}</b> {o.grade_mode === "drift" ? t("최근 28일 규격 비율에, 이 농장 지난 계군들이 같은 주령을 지나며 바뀐 만큼을 더했습니다. 지난 기록으로 맞혀 보니 비율을 그대로 두는 것보다 잘 맞았습니다.") : t("최근 28일 규격 비율이 그대로 이어진다고 봤습니다.")}</p>
              {o.checks.length > 0 && <p><b>{t("맞혀 보기")}</b> {o.checks.map((c) => t("{d} 기준 {e}%", { d: md(c.origin), e: `${c.error_pct > 0 ? "+" : ""}${c.error_pct}` })).join(", ")}</p>}
              <RefSource refs={o.references} />
            </div>
          </section>
        </>
      )}
    </main>
  );
}
