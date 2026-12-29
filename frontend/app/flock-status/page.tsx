"use client";

/* 계군 현황: 지금 돌고 있는 계군을 한 장씩. 기준 범위에서 많이 벗어난 계군이 맨 앞. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import { ageText } from "@/lib/format";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { useEffect, useState } from "react";
import { dashApi, loadSession, type FlockStatus, type FlockStatusDash } from "@/lib/api";
import { pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import NeedLogin from "@/components/NeedLogin";

const f1 = (v: number | null | undefined, d = 1) => (v == null ? "–" : v.toFixed(d));

function MiniCurve({ weeks }: { weeks: FlockStatus["weeks"] }) {
  const W = 300, H = 72, p = 4;
  const pts = weeks.filter((w) => w.lay != null || w.std != null);
  if (pts.length < 2) return <div className="fs-curve is-empty" />;
  const vals = pts.flatMap((w) => [w.lay, w.std]).filter((v): v is number => v != null);
  const lo = Math.max(0, Math.min(...vals) - 3), hi = Math.min(100, Math.max(...vals) + 2);
  const x = (i: number) => p + (i / (pts.length - 1)) * (W - 2 * p);
  const y = (v: number) => p + ((hi - v) / (hi - lo || 1)) * (H - 2 * p);
  const path = (k: "lay" | "std") => pts.map((w, i) => (w[k] == null ? null : `${x(i)},${y(w[k]!)}`)).filter(Boolean).join(" ");
  const gap = pts.map((w, i) => (w.lay != null && w.std != null ? [x(i), y(w.lay), y(w.std)] : null)).filter(Boolean) as number[][];
  return (
    <svg className="fs-curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-hidden>
      {gap.length > 1 && <polygon points={[...gap.map((g) => `${g[0]},${g[2]}`), ...[...gap].reverse().map((g) => `${g[0]},${g[1]}`)].join(" ")} fill="var(--bs-bad, #b42318)" opacity={0.08} />}
      <polyline points={path("std")} fill="none" stroke="#e3a008" strokeWidth={1.6} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      <polyline points={path("lay")} fill="none" stroke="var(--bs-barn, #17614a)" strokeWidth={2.2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function FlockStatusPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [farmId, setFarmId] = useState(0);
  const [d, setD] = useState<FlockStatusDash | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
  }, []);
  useEffect(() => {
    if (session && farmId) dashApi.flockStatus(session.token, farmId).then(setD, (e) => setErr((e as Error).message));
  }, [session, farmId]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  const s = d?.summary;
  const farmName = session.farms.find((f) => f.id === farmId)?.name;
  const LEVEL: Record<string, string> = { bad: t("위험"), watch: t("관찰"), ok: t("정상") };
  // 빨강은 기준의 범위(lo: 이보다 낮으면, hi: 이보다 높으면)를 벗어날 때만. 범위가 없으면 색을 넣지 않는다 (고정 폭 없음)
  type N = number | null | undefined;
  const refById = new Map((d?.references ?? []).map((r) => [r.id, r]));
  // 기준값을 누르면 '이 기준은?' 설명 (지금 값·기준·범위, 출처, 이 계군에 쓴 이유)
  const vs = (c: FlockStatus, label: string, v: N, std: N, unit: string, dg = 1, lo?: N, hi?: N) => {
    if (v == null) return <b>–</b>;
    const out = (lo != null && v < lo) || (hi != null && v > hi);
    const r = c.reference_id != null ? refById.get(c.reference_id) : undefined;
    return (
      <>
        <b className={out ? "neg" : ""}>{f1(v, dg)}<i>{unit}</i></b>
        {std != null && <small><RefInfo refs={r ? [r] : []} compare={{ label, value: v, mid: std, lo, hi, unit, digits: dg }}>{t("기준 {v}", { v: f1(std, dg) })}</RefInfo></small>}
      </>
    );
  };

  return (
    <div className="bh dx">
      <header className="bh-head">
        <div>
          <h1>{t("계군 현황")}</h1>
          <div className="ph-meta">
            <span>{farmName}</span>
            {d?.as_of && <span>{t("{d} 기록 기준", { d: d.as_of.slice(5).replace("-", "/") })}</span>}
            <span>{t("기준 범위에서 많이 벗어난 계군부터 보여 줍니다")}</span>
            {d && <RefSource refs={d.references ?? []} manageLink={!!session && !session.user.role.startsWith("farm_")} />}
          </div>
        </div>
      </header>
      {!d ? (
        <div className="bh-skeleton" style={{ height: 420 }} />
      ) : !s ? (
        <p className="sh-empty">{t("아직 일일 기록이 없습니다.")}</p>
      ) : (
        <>
          <SimpleBoard board="flock_status" scope={`farm:${farmId}`} token={session.token} farmId={farmId} blocks={[
            { key: "summary", title: t("계군 요약"), w: 12, node: (
          <section className="bh-stats kpi dx-kpi" aria-label={t("계군 요약")}>
            <div className="kpi-cell"><span className="kpi-label">{t("돌고 있는 계군")}</span><span className="kpi-row"><strong>{s.flocks}<small>{t("개")}</small></strong></span><em>{t("산란 {a} · 육성 {b}", { a: s.laying, b: s.rearing })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("사육 수수")}</span><span className="kpi-row"><strong>{s.birds.toLocaleString()}<small>{t("수")}</small></strong></span><em>{t("산란계 평균 {a}", { a: ageText(s.avg_age, s.avg_age_days) })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("평균 산란율 (수수 가중)")}</span><span className="kpi-row"><strong>{f1(s.lay)}<small>%</small></strong></span>
              <em><RefInfo refs={d.references ?? []} compare={{ label: t("평균 산란율 (수수 가중, 기준이 있는 계군)"), value: s.lay, mid: s.std_lay, unit: "%" }}>{t("기준 {v}%", { v: f1(s.std_lay) })}</RefInfo></em></div>
            <div className={`kpi-cell${s.bad ? " is-neg" : ""}`}><span className="kpi-label">{t("위험 계군")}</span><span className="kpi-row"><strong>{s.bad}<small>{t("개")}</small></strong></span><em>{t("관찰 {n}개", { n: s.watch })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("정상 계군")}</span><span className="kpi-row"><strong>{s.flocks - s.bad - s.watch}<small>{t("개")}</small></strong></span><em>{t("기준 범위 안")}</em></div>
          </section>
            ) },
            { key: "cards", title: t("계군별 카드"), w: 12, node: (
          <div className="fs-grid">
            {d.flocks.map((c) => (
              <article key={c.flock_id} className={`fs-card is-${c.level}`}>
                <header>
                  <div>
                    <h2>{c.house}</h2>
                    <p className="fk-no">{c.flock_code}</p>
                    <p>{c.rearing ? t("육성") : t("산란")} · {ageText(c.age_weeks, c.age_days)} · {t("{d} 입추", { d: c.placed_on.slice(2).replaceAll("-", ".") })}</p>
                  </div>
                  <span className={`rc-pill ${c.level === "bad" ? "is-bad" : c.level === "watch" ? "is-warn" : "is-ok"}`}>{LEVEL[c.level]}</span>
                </header>
                {c.rearing ? (
                  <div className="fs-rear">
                    <div><span>{t("수수")}</span><b>{c.birds?.toLocaleString() ?? "–"}</b></div>
                    <div><span>{t("산란사 이동까지")}</span><b title={t("이 농장 계군이 실제로 산란사로 옮긴 주령(중앙값)으로 계산합니다")}>{c.to_transfer != null ? t("약 {n}주", { n: c.to_transfer }) : t("이동 기록 없음")}</b></div>
                    <div><span>{t("수당 사료")}</span><b>{f1(c.feed_g, 0)}g</b></div>
                  </div>
                ) : (
                  <>
                    <MiniCurve weeks={c.weeks} />
                    <p className="fs-curve-legend"><i className="me" />{t("산란율")} <i className="std" />{t("기준")} <span>{t("최근 {n}주", { n: c.weeks.length })}</span></p>
                    <dl className="fs-metrics">
                      <div><dt>{t("산란율")}</dt><dd>{vs(c, t("산란율 (최근 7일)"), c.lay, c.std_lay, "%", 1, c.std_lay_low)}</dd></div>
                      <div><dt>{t("누적 산란")}</dt><dd>{vs(c, t("입추수당 누적 산란"), c.hh_eggs, c.std_hh_eggs, t("개"), 1, c.std_hh_eggs_low)}</dd></div>
                      <div><dt>{t("누적 폐사")}</dt><dd>{vs(c, t("누적 폐사율"), c.mort_cum_pct, c.std_mort_cum, "%", 2, null, c.std_mort_cum_high)}</dd></div>
                      <div><dt>{t("난중")}</dt><dd>{vs(c, t("난중 (최근 7일)"), c.egg_weight, c.std_egg_weight, "g", 1, c.std_egg_weight_low)}</dd></div>
                      <div><dt>{t("수당 사료")}</dt><dd>{vs(c, t("수당 사료 (최근 7일)"), c.feed_g, c.std_feed_g, "g", 0, null, c.std_feed_high)}</dd></div>
                      <div><dt>{t("수수")}</dt><dd><b>{c.birds?.toLocaleString() ?? "–"}<i>{t("수")}</i></b><small>{t("생존 {v}%", { v: f1(c.livability) })}</small></dd></div>
                    </dl>
                  </>
                )}
                {c.reasons.length > 0 && <ul className="fs-reasons">{c.reasons.map((r) => <li key={r}>{t(r)}</li>)}</ul>}
                <footer><a href={`/flock-card/?farm=${farmId}&flock=${c.flock_id}`}>{t("성적표 보기")}</a></footer>
              </article>
            ))}
          </div>
            ) },
          ]} />
        </>
      )}
    </div>
  );
}
