"use client";
/* 외부 환경 (기상 위험 엔진): 농장 지역의 지난 1주·앞 7일 날씨와, 쌓인 경험 규칙으로 본 주의사항.
   농장주·컨설팅사 모두 본다. 날씨 숫자는 지역(약 10km 격자) 기준이라 계사 안과 다를 수 있다. */
import { useEffect, useState, type CSSProperties } from "react";
import { weatherApi, type WxDay, type WxOutlook, type WxWarning } from "@/lib/api";
import { locale, useT } from "@/lib/i18n";
import "./weather.css";

const md = (iso: string) => iso.slice(5).replace("-", "/");
const one = (v: number | null | undefined, d = 0) => (v == null ? "–" : v.toFixed(d));

export function useOutlook(token: string, farmId: number) {
  const [o, setO] = useState<WxOutlook | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    setO(null);
    weatherApi.farm(token, farmId).then((x) => live && setO(x), (e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [token, farmId]);
  return { o, err };
}

function Strip({ days, today, flagged }: { days: WxDay[]; today: string; flagged: Map<string, string> }) {
  const t = useT();
  const wd = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString(locale(), { weekday: "short" });
  return (
    <div className="wx-strip" role="table" aria-label={t("날씨 지난 1주와 앞 7일")} style={{ "--wx-n": days.length } as CSSProperties}>
      <div className="wx-row wx-head" role="row">
        <span role="rowheader" />
        {days.map((d) => (
          <span key={d.date} role="columnheader" className={d.date === today ? "is-today" : d.forecast ? "is-fc" : ""}>
            <b>{d.date === today ? t("오늘") : md(d.date)}</b><small>{d.forecast ? t("예보") : wd(d.date)}</small>
          </span>
        ))}
      </div>
      {([
        ["기온", (d: WxDay) => <>{one(d.t_min)}<i>/</i>{one(d.t_max)}</>, "℃ 최저/최고"],
        ["습도", (d: WxDay) => one(d.rh_mean), "% 하루 평균"],
        ["이슬점 차", (d: WxDay) => one(d.spread, 1), "℃ 기온−이슬점, 작을수록 결로"],
        ["비", (d: WxDay) => (d.precip_mm ? one(d.precip_mm, d.precip_mm < 10 ? 1 : 0) : "·"), "mm"],
      ] as const).map(([label, cell, unit]) => (
        <div className="wx-row" role="row" key={label}>
          <span role="rowheader" title={t(unit)}>{t(label)}</span>
          {days.map((d) => (
            <span key={d.date} role="cell" className={`${d.forecast ? "is-fc" : ""} ${d.date === today ? "is-today" : ""} ${flagged.has(d.date) ? "is-risk" : ""}`}
              title={flagged.get(d.date)}>{cell(d)}</span>
          ))}
        </div>
      ))}
    </div>
  );
}

export function WarningCard({ w, today, compact }: { w: WxWarning; today: string; compact?: boolean }) {
  const t = useT();
  const s = w.summary;
  const when = w.phase === "now"
    ? t("{a}부터 {n}일째 이어지는 중", { a: md(w.start), n: Math.round((Date.parse(today) - Date.parse(w.start)) / 864e5) + 1 })
      + (w.end > today ? t(", {b}까지 이어질 예보", { b: md(w.end) }) : "")
    : w.phase === "soon" ? t("{a}~{b} 예보", { a: md(w.start), b: md(w.end) }) : t("{a}~{b}, 끝난 뒤 1주 관찰", { a: md(w.start), b: md(w.end) });
  // 이 규칙이 보는 값만 (한파면 기온, 고습이면 습도·이슬점 차…) + 기온 범위
  const used = new Set(w.rule.conditions.map((c) => c.m));
  const nums = [
    (used.has("rh_mean") || used.has("rh_max")) && s.rh_mean != null && t("평균 습도 {v}%", { v: s.rh_mean.toFixed(0) }),
    (used.has("spread") || used.has("dew_mean")) && s.spread != null && t("기온−이슬점 {v}℃", { v: s.spread.toFixed(1) }),
    used.has("diurnal") && s.diurnal != null && t("일교차 {v}℃", { v: s.diurnal.toFixed(0) }),
    s.t_min != null && s.t_max != null && t("기온 {a}~{b}℃", { a: s.t_min.toFixed(0), b: s.t_max.toFixed(0) }),
    (used.has("precip_mm") || used.has("precip_hours") || used.has("rh_mean")) && s.precip_mm ? t("비 {v}mm", { v: s.precip_mm.toFixed(0) }) : null,
  ].filter(Boolean).join(" · ");
  const phaseLabel = { now: t("지금"), soon: t("예보"), after: t("끝난 뒤") }[w.phase];
  return (
    <article className={`wx-warn lv-${w.level}`}>
      <header>
        <span className="wx-phase">{phaseLabel}</span>
        <h3>{w.rule.title}</h3>
        {w.rule.source === "experience" && <span className="wx-src" title={t("현장 경험에서 만든 규칙")}>{t("경험 규칙")}</span>}
      </header>
      <p className="wx-when">{when}{nums && <> · <span>{nums}</span></>}</p>
      {!compact && w.rule.guidance.length > 0 && <ul className="wx-guide">{w.rule.guidance.map((g) => <li key={g}>{g}</li>)}</ul>}
      {!compact && (w.rule.reason || w.evidence.confirmed > 0 || w.farm_cases.length > 0) && (
        <details className="wx-why">
          <summary>{t("왜 위험한가")}{w.evidence.confirmed > 0 && <> · {t("확인된 사례 {n}건", { n: w.evidence.confirmed })}</>}</summary>
          {w.rule.reason && <p>{w.rule.reason}</p>}
          {w.farm_cases.map((c) => (
            <p key={c.start} className="wx-case">
              {t("이 농장 {a}~{b}", { a: c.start.slice(2).replaceAll("-", "."), b: md(c.end) })}
              {c.summary.farm && <> · {t("폐사 평소 하루 만 수당 {a} → 최고 {b}", { a: c.summary.farm.baseline_per10k.toFixed(1), b: c.summary.farm.peak_per10k.toFixed(1) })}</>}
              {c.note && <> · {c.note}</>}
            </p>
          ))}
        </details>
      )}
    </article>
  );
}

export default function WeatherPanel({ token, farmId }: { token: string; farmId: number }) {
  const t = useT();
  const { o, err } = useOutlook(token, farmId);
  if (err) return <section className="panel wx"><p className="muted-s">{t("날씨를 불러오지 못했습니다")}: {err}</p></section>;
  if (!o) return <section className="panel wx" aria-busy="true"><p className="muted-s">{t("날씨를 불러오는 중")}</p></section>;
  const today = o.today ?? "";
  const days = o.days.filter((d) => d.date >= addDays(today, -7));
  const flagged = new Map<string, string>();
  for (const w of o.warnings) for (const d of o.days) if (d.date >= w.start && d.date <= w.end) flagged.set(d.date, [flagged.get(d.date), w.rule.title].filter(Boolean).join(", "));
  return (
    <section className="panel wx">
      <div className="panel-head">
        <div>
          <h2>{t("외부 환경")} <small className="wx-engine">{o.engine}</small></h2>
          <p className="muted-s">
            {o.point ? (o.rough ? t("농장 위치가 없어 도 중심 날씨로 봅니다 (계정·농장 관리에서 위치를 정하면 더 정확)") : t("농장 주변(약 10km) 날씨"))
              : o.reason}
          </p>
        </div>
      </div>
      {o.warnings.length > 0 && <div className="wx-warns">{o.warnings.map((w) => <WarningCard key={w.rule.id + w.start} w={w} today={today} compact={w.phase === "after"} />)}</div>}
      {o.point && !days.length && <p className="muted-s">{t("아직 날씨를 받지 않았습니다. 몇 시간 안에 자동으로 받습니다")}</p>}
      {days.length > 0 && <Strip days={days} today={today} flagged={flagged} />}
      {days.length > 0 && o.warnings.length === 0 && <p className="wx-ok">{t("지금과 앞 7일 동안 주의할 날씨 구간이 없습니다")}</p>}
    </section>
  );
}

function addDays(iso: string, n: number) {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
