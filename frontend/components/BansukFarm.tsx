"use client";

/* 농장 하나의 운영 대시보드 (데스크탑).
   반석 (/?farm=ID) 과 농장주 PC 화면이 같이 쓴다. 농장주에게는 입력·업로드·신고 바로가기가 보인다.
   위: 요약 띠 8개 (생산·사료·계란)
   가운데: 지표 추이 (동별) + 오른쪽 접종·부검
   아래: 동별 현황 표 (모든 지표), 규격 분포, 일별 상세 기록 (CSV 내려받기) */
import dynamic from "next/dynamic";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import { useEffect, useMemo, useRef, useState } from "react";
import Dashboard from "./Dashboard";
import HomeCases from "./HomeCases";
import UpcomingVaccinations from "./UpcomingVaccinations";
import HouseSignalMap from "./HouseSignalMap";
import ConsultationPanel from "./ConsultationPanel";
import LineChart from "./viz/LineChart";
import { rolling7Padded } from "@/lib/rolling";
import SmoothToggle, { useSmooth } from "./viz/SmoothToggle";
import ScopeSwitch from "./ScopeSwitch";
import AdviceBoard from "./AdviceBoard";
import { FeedStockPanel, MoneyPanel, useBriefing } from "./FarmBriefing";
import WeatherPanel from "./WeatherPanel";
import { api, boardApi, loadSession, type MetricCatalog, type RefMeta } from "@/lib/api";
import Board, { coreKpis, type Section } from "./dash/Board";
import { useLang, useT } from "@/lib/i18n";
import { usePref } from "@/lib/usePref";
import { shiftISO, spanLabel, todayISO, ageText } from "@/lib/format";
import { aggregate, between, dayValue, fmt, GRADE_GROUPS, GRADE_LABEL, GRADES, int, lastDate, m, type MetricKey, type Rec } from "@/lib/farmstats";
import type { DayView } from "@/lib/types";

const BarnDash = dynamic(() => import("./barn/BarnDash"), { ssr: false, loading: () => <div className="bh-skeleton" style={{ height: 560 }} /> });

type Who = "bansuk" | "farm";

// 추이 그래프 지표 → 생산일보 항목 (이 농장 일보에 없는 지표는 탭에서 뺀다)
const METRIC_KEY: Record<MetricKey, string> = {
  lay: "lay_rate", mort: "mortality", feed: "feed_per_bird_g", fcr: "fcr", eggw: "egg_weight",
  mass: "egg_mass", wf: "water_feed_ratio", water: "water_per_bird_ml", temp: "temp_max",
};

/** embedded: 휴대폰 화면의 '대시보드' 탭 안에 넣을 때 (머리말·버튼은 휴대폰 화면 것을 쓰고, 카드는 같은 구성을 세로로). */
export default function BansukFarm({ token, farmId, farms, who = "bansuk", embedded = false }: { token: string; farmId: number; farms: { id: number; name: string }[]; who?: Who; embedded?: boolean }) {
  const t = useT();
  const lang = useLang();
  const today = todayISO();
  // 마지막 기록이 한 달보다 오래된 농장(예전 기록만 옮긴 농장)은 추이·표를 마지막 기록일에 맞춘다
  const [asOf, setAsOf] = useState<string | null | undefined>(undefined);
  const stale = !!asOf && (Date.parse(today) - Date.parse(asOf)) / 864e5 > 30;
  const end = asOf === undefined ? null : stale ? asOf! : today;
  const [range, setRange] = usePref("farm_range", 90);
  const [metric, setMetric] = usePref<MetricKey>("farm_metric2", "lay");
  const [day, setDay] = useState<DayView | null>(null);
  const [recs, setRecs] = useState<Rec[] | null>(null);
  const [hi, setHi] = useState<string | number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // 보는 대시보드: 운영 현황 / 3D 계사 (주소에 남겨 새로고침해도 그대로)
  const [barn, setBarn] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "barn");
  const turn = (on: boolean) => { setBarn(on); const u = new URL(window.location.href); u.searchParams.set("farm", String(farmId)); if (on) u.searchParams.set("view", "barn"); else u.searchParams.delete("view"); window.history.replaceState(window.history.state, "", u); };
  const [sel, setSel] = useState<number | "all">("all");
  const detailRef = useRef<HTMLElement>(null);
  const { brief, reload, setRef } = useBriefing(token, farmId);
  const myRole = typeof window !== "undefined" ? loadSession()?.user.role ?? "" : "";
  const std = new Map((brief?.houses ?? []).map((b) => [b.house_id, b]));
  // 동마다 쓴 비교 기준 (누르면 설명)
  const refById = new Map((brief?.references ?? []).map((r) => [r.id, r]));
  const refOf = (houseId: number) => { const id = std.get(houseId)?.reference_id; return id != null ? refById.get(id) : undefined; };
  // 동마다 다른 기준을 쓰면 (동별 기준 사양) 동 이름 아래에 품종을 적는다
  const mixedRefs = new Set((brief?.houses ?? []).map((b) => b.reference_id).filter((x) => x != null)).size > 1;
  // 이 농장 생산일보에 실제로 있는 항목 (없는 항목의 탭·열은 숨긴다)
  const [cat, setCat] = useState<MetricCatalog | null>(null);
  useEffect(() => {
    setCat(null);
    setAsOf(undefined);
    boardApi.catalog(token, farmId).then((c) => { setCat(c); setAsOf(c.as_of); }, () => { setCat({ as_of: null, metrics: [], groups: [] }); setAsOf(null); });
  }, [token, farmId]);
  const has = (k: string) => !cat || !cat.metrics.length || !!cat.metrics.find((x) => x.key === k)?.available;
  const hasGrades = !cat || !cat.metrics.length || cat.metrics.some((x) => x.group === "계란 등급" && x.available);
  useEffect(() => {
    if (cat && cat.metrics.length && !has(METRIC_KEY[metric])) {
      const first = (Object.keys(METRIC_KEY) as MetricKey[]).find((k) => has(METRIC_KEY[k]));
      if (first) setMetric(first);
    }
  }, [cat]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!end) return;
    api.day(token, farmId, end).then(setDay, (e) => setErr((e as Error).message));
  }, [token, farmId, end, lang]);
  useEffect(() => {
    setRecs(null);
    // 표·요약은 최근 기록 기준이라 차트 기간보다 2주 더 받아 둔다
    if (!end) return;
    api.dailyRange(token, farmId, shiftISO(end, -Math.max(range, 30) - 14), end).then((r) => setRecs(r.records as Rec[]), (e) => setErr((e as Error).message));
  }, [token, farmId, end, range]);

  const dates = useMemo(() => (end ? Array.from({ length: range }, (_, i) => shiftISO(end, i - range + 1)) : []), [end, range]);
  const allHouses = day?.houses ?? [];
  const laying = allHouses.filter((h) => h.house.kind === "laying");

  const [smooth, setSmooth] = useSmooth();
  const series = useMemo(() => {
    if (!recs) return [];
    // 7일 평균은 그래프 첫날 앞 6일 기록까지 써서 낸다 (기록은 기간보다 넉넉히 받아 둠)
    const pad = smooth ? 6 : 0;
    const ext = pad && dates.length ? [...Array.from({ length: pad }, (_, i) => shiftISO(dates[0], i - pad)), ...dates] : dates;
    const idx = new Map(ext.map((d, i) => [d, i]));
    const hs = metric === "lay" || metric === "fcr" || metric === "eggw" || metric === "mass" ? laying : allHouses;
    return hs.map((h) => {
      const raw: (number | null)[] = ext.map(() => null);
      for (const r of recs) if (r.house_id === h.house.id && idx.has(r.date)) raw[idx.get(r.date)!] = dayValue(r, metric);
      const vals = smooth ? rolling7Padded(raw, pad) : raw;
      // 동 색은 농장 전체 동 순서로 고정한다 (지표를 바꿔 동 목록이 달라져도 같은 동은 같은 색)
      const ci = Math.max(0, allHouses.findIndex((x) => x.house.id === h.house.id));
      return { id: h.house.id, name: h.house.name, values: vals, color: `var(--bs-c${ci % 8})` };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recs, dates, day, metric, smooth]);

  // 요약 기준일: 기록이 있는 마지막 날
  const last = recs ? lastDate(recs) : null;
  const w0 = last ? shiftISO(last, -6) : null;
  const p0 = last ? shiftISO(last, -13) : null;
  const layIds = new Set(laying.map((h) => h.house.id));
  const wk = useMemo(() => (recs && last ? aggregate(between(recs, w0!, last).filter((r) => layIds.has(r.house_id))) : null), [recs, last, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const allWk = useMemo(() => (recs && last ? aggregate(between(recs, w0!, last)) : null), [recs, last]); // eslint-disable-line react-hooks/exhaustive-deps


  const name = farms.find((f) => f.id === farmId)?.name ?? day?.farm.name ?? "";
  const entered = day?.houses.filter((h) => h.record).length ?? 0;
  const metricLabel: Record<MetricKey, string> = {
    lay: t("산란율"), mort: t("폐사"), feed: t("수당 사료"), fcr: t("사료요구율"), eggw: t("난중"),
    mass: t("산란 중량"), wf: t("수사비"), water: t("수당 급수"), temp: t("계사 최고온도"),
  };
  const unit: Record<MetricKey, string> = { lay: "%", mort: "", feed: "g", fcr: "", eggw: "g", mass: "g", wf: "", water: "ml", temp: "℃" };


  const tabs = (
    <nav className="bf-tabs" aria-label={t("대시보드 종류")}>
      <button type="button" aria-pressed={!barn} onClick={() => turn(false)}>{t("운영 현황")}</button>
      <button type="button" aria-pressed={barn} onClick={() => turn(true)}>{t("3D 계사")}</button>
    </nav>
  );
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;


  // 편집 대시보드의 화면 구성 요소 (기존 덩어리들). 순서·크기·뺄지는 대시보드 편집에서 정한다
  const sections: Record<string, Section> = {
    weather: { title: t("외부 환경"), h: 12, render: () => <WeatherPanel token={token} farmId={farmId} /> },
    signals: { title: t("계사별 상태"), render: () => <HouseSignalMap token={token} farmId={farmId} who={who === "farm" ? "farm" : "bansuk"} canInput={who === "farm" && myRole !== "farm_viewer"} /> },
    chart: { title: t("동별 지표 추이"), w: 8, render: () => (
      <section className="panel bh-chart">
          <div className="panel-head">
            <div>
              <h2>{t("동별 {m} 추이", { m: metricLabel[metric] })}</h2>
              <p className="muted-s">{smooth ? t("7일 평균선 (그날까지 7일). 선이나 이름에 마우스를 올리면 그 동만 강조됩니다") : t("선이나 이름에 마우스를 올리면 그 동만 강조됩니다")}</p>
            </div>
            <SmoothToggle on={smooth} set={setSmooth} />
            <div className="seg" role="group" aria-label={t("기간")}>
              {[30, 90, 180, 365].map((n) => (
                <button key={n} type="button" aria-pressed={range === n} onClick={() => setRange(n)}>
                  {n === 365 ? t("1년") : t("{n}일", { n })}
                </button>
              ))}
            </div>
          </div>
          <div className="tabs-line" role="group" aria-label={t("지표")}>
            {(Object.keys(metricLabel) as MetricKey[]).filter((k) => has(METRIC_KEY[k])).map((k) => (
              <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)}>
                {metricLabel[k]}
              </button>
            ))}
          </div>
          {recs ? (
            <LineChart dates={dates} series={series} highlight={hi} onHighlight={setHi} height={400} unit={unit[metric]}
              tipDate={smooth ? (d) => t("{a} 평균", { a: spanLabel(d) }) : undefined} label={t("동별 {m} 추이", { m: metricLabel[metric] })} />
          ) : (
            <div className="bh-skeleton" style={{ height: 400 }} />
          )}
          <div className="legend">
            {series.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`legend-item${hi === s.id ? " is-on" : ""}${hi !== null && hi !== s.id ? " is-dim" : ""}`}
                onMouseEnter={() => setHi(s.id)}
                onMouseLeave={() => setHi(null)}
              >
                <i style={{ background: s.color }} />
                {s.name}
              </button>
            ))}
          </div>
        </section>
    ) },
    vaccines: { title: t("다가오는 접종"), w: 4, render: () => (
      <section className="panel">
            <UpcomingVaccinations token={token} farmId={farmId} />
          </section>
    ) },
    cases: { title: t("폐사·부검"), w: 4, render: () => (
      <section className="panel">
            <div className="panel-head">
              <h2>{t("폐사·부검")}</h2>
              <a className="link-s" href={`/cases/?farm=${farmId}`}>{t("전체")}</a>
            </div>
            <HomeCases token={token} farmId={farmId} isBansuk={who === "bansuk"} />
          </section>
    ) },
    ...(who === "farm" ? { money: { title: t("돈 계산"), render: () => <MoneyPanel brief={brief} token={token} farmId={farmId} onChanged={reload} /> } } : {}),
    table: { title: t("동별 현황 표 (기준 비교)"), render: () => (
      <section className="panel bf-table-panel">
        <div className="panel-head">
          <h2>{t("동별 현황")} <small className="muted-c">{last ? t("{a} 평균, 폐사는 7일 합계", { a: spanLabel(last) }) : t("최근 7일 평균, 폐사는 7일 합계")}</small></h2>
        </div>
        {brief && <div className="bf-ref">
          <RefSource refs={brief.references} manageLink={who === "bansuk"} />
          {!!brief.ref_options?.length && <label className="bf-refpick">
            <span>{t("기준 바꾸기")}</span>
            <select value={brief.ref_choice ?? ""} onChange={(e) => setRef(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t("동별 설정대로")}</option>
              {(["official", "data", "model"] as const).map((k) => {
                const list = brief.ref_options!.filter((r) => r.kind === k);
                // 닫힌 칸에서도 어느 종류인지 보이게 이름 앞에 종류를 붙인다 (품종사 기준표 / 자체 데이터 / 학습 모델)
                const kl = t(({ official: "품종사 기준표", data: "자체 데이터", model: "학습 모델" } as const)[k]);
                return list.length ? <optgroup key={k} label={kl}>
                  {list.map((r) => <option key={r.id} value={r.id}>{`${kl} · ${r.name.startsWith(`${r.kind_label} · `) ? t(r.name.slice(r.kind_label.length + 3)) : r.name}`}</option>)}
                </optgroup> : null;
              })}
            </select>
          </label>}
          {myRole !== "farm_viewer" && <a className="bf-refset" href={`/settings/?farm=${farmId}&tab=houses`}>{t("동별 기준 설정")}</a>}
        </div>}
        {brief?.ref_choice != null && <p className="bf-refnote">{t("지금은 모든 동을 고른 기준 하나로 비교해 보는 중입니다. 동별 설정은 그대로이고, '동별 설정대로'를 고르면 돌아갑니다.")}</p>}
        <div className="bf-scroll">
          <table className="dt bf-ht">
            <thead>
              <tr>
                <th>{t("동")}</th>
                <th>{t("계군")}</th>
                <th className="num">{t("수수")}</th>
                {has("lay_rate") && <th className="num">{t("산란율")}</th>}
                {has("mortality") && <th className="num">{t("폐사")}</th>}
                {has("feed_per_bird_g") && <th className="num">{t("수당 사료")}</th>}
                {has("fcr") && <th className="num">{t("사료요구율")}</th>}
                {has("egg_weight") && <th className="num">{t("난중")}</th>}
                {has("egg_mass") && <th className="num">{t("산란 중량")}</th>}
                {has("water_feed_ratio") && <th className="num">{t("수사비")}</th>}
                {has("water_per_bird_ml") && <th className="num">{t("수당 급수")}</th>}
                {(has("feed_brand") || has("feed_type")) && <th>{t("사료")}</th>}
                {has("temp_max") && <th className="num">{t("계사온도")}</th>}
                {hasGrades && <th>{t("규격 분포")}</th>}
              </tr>
            </thead>
            <tbody>
              {allHouses.map((h) => {
                const a = recs && last ? aggregate(between(recs, w0!, last, h.house.id)) : null;
                const b = recs && last ? aggregate(between(recs, p0!, shiftISO(w0!, -1), h.house.id)) : null;
                const rearing = h.house.kind === "rearing";
                const dl = a?.lay != null && b?.lay != null ? a.lay - b.lay : null;
                return (
                  <tr
                    key={h.house.id}
                    className={sel === h.house.id ? "is-hi" : ""}
                    onMouseEnter={() => setHi(h.house.id)}
                    onMouseLeave={() => setHi(null)}
                    onClick={() => {
                      setSel(h.house.id);
                      detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    <td className="strong">{h.house.name}{mixedRefs && refOf(h.house.id) && <small className="bf-hbreed">{refOf(h.house.id)!.breed ?? refOf(h.house.id)!.name}</small>}</td>
                    <td>
                      {h.flock ? (
                        <span className="bf-flock">
                          {ageText(h.flock.age_weeks, h.flock.age_days)}
                          {h.flock.code && <small className="fk-no">{h.flock.code}</small>}
                        </span>
                      ) : <span className="muted-c">{t("계군 없음")}</span>}
                    </td>
                    <td className="num">{int(a?.birds)}</td>
                    {has("lay_rate") && <td className="num strong">
                      {rearing ? "–" : fmt(a?.lay)}
                      {!rearing && dl !== null && <span className={`delta ${dl < 0 ? "soft" : "good"}`}> {dl > 0 ? "▲" : dl < 0 ? "▼" : ""}{Math.abs(dl).toFixed(1)}</span>}
                      {!rearing && <StdNote v={a?.lay} s={std.get(h.house.id)?.std_lay} lo={std.get(h.house.id)?.std_lay_low} refMeta={refOf(h.house.id)} label={t("산란율 (최근 7일 평균)")} unit="%" />}
                    </td>}
                    {has("mortality") && <td className="num">{int(a?.deaths)}<small className="muted-c"> {a?.deathPct != null ? `${a.deathPct.toFixed(2)}%` : ""}</small></td>}
                    {has("feed_per_bird_g") && <td className="num">{fmt(a?.feedG)}g{!rearing && <StdNote v={a?.feedG} s={std.get(h.house.id)?.std_feed_g} lo={std.get(h.house.id)?.std_feed_low} hi={std.get(h.house.id)?.std_feed_high} refMeta={refOf(h.house.id)} label={t("수당 사료 (최근 7일 평균)")} unit="g" />}</td>}
                    {has("fcr") && <td className="num">{rearing ? "–" : fmt(a?.fcr, 2)}</td>}
                    {has("egg_weight") && <td className="num">{rearing ? "–" : fmt(a?.eggW)}{!rearing && <StdNote v={a?.eggW} s={std.get(h.house.id)?.std_egg_weight} lo={std.get(h.house.id)?.std_egg_weight_low} hi={std.get(h.house.id)?.std_egg_weight_high} refMeta={refOf(h.house.id)} label={t("난중 (최근 7일 평균)")} unit="g" />}</td>}
                    {has("egg_mass") && <td className="num">{rearing ? "–" : `${fmt(a?.massG)}g`}</td>}
                    {has("water_feed_ratio") && <td className="num">{fmt(a?.wf, 2)}</td>}
                    {has("water_per_bird_ml") && <td className="num">{int(a?.waterMl)}ml</td>}
                    {(has("feed_brand") || has("feed_type")) && <td className="bf-feed">{a?.feedBrand || a?.feedType ? <>{a.feedType}<small>{a.feedBrand}</small></> : "–"}</td>}
                    {has("temp_max") && <td className="num">{a?.tmin != null ? `${a.tmin.toFixed(1)} / ${a.tmax?.toFixed(1)}` : "–"}</td>}
                    {hasGrades && <td>{rearing || !a ? "–" : <GradeBar grades={a.grades} />}</td>}
                  </tr>
                );
              })}
              {allHouses.length > 1 && wk && (
                <tr className="bf-total">
                  <td className="strong">{t("농장 전체")}</td>
                  <td />
                  <td className="num">{int(allWk?.birds)}</td>
                  {has("lay_rate") && <td className="num strong">{fmt(wk.lay)}</td>}
                  {has("mortality") && <td className="num">{int(allWk?.deaths)}</td>}
                  {has("feed_per_bird_g") && <td className="num">{fmt(wk.feedG)}g</td>}
                  {has("fcr") && <td className="num">{fmt(wk.fcr, 2)}</td>}
                  {has("egg_weight") && <td className="num">{fmt(wk.eggW)}</td>}
                  {has("egg_mass") && <td className="num">{fmt(wk.massG)}g</td>}
                  {has("water_feed_ratio") && <td className="num">{fmt(wk.wf, 2)}</td>}
                  {has("water_per_bird_ml") && <td className="num">{int(wk.waterMl)}ml</td>}
                  {(has("feed_brand") || has("feed_type")) && <td />}
                  {has("temp_max") && <td className="num">{wk.tmin != null ? `${wk.tmin.toFixed(1)} / ${wk.tmax?.toFixed(1)}` : "–"}</td>}
                  {hasGrades && <td><GradeBar grades={wk.grades} /></td>}
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="gm-legend">
          {GRADE_GROUPS.filter((g) => g.grades.some((c) => recs?.some((r) => Number((r as Record<string, unknown>)[`egg_${c}`]) > 0))).map((g, i) => (
            <span key={g.key}><i style={{ background: GM[g.key] ?? `var(--gm-${i})` }} />{t(g.label)}</span>
          ))}
        </div>
      </section>
    ) },
    feedstock: { title: t("사료 재고"), w: 6, render: () => <FeedStockPanel brief={brief} token={token} farmId={farmId} onChanged={reload} /> },
    feed: { title: t("사료 입고와 소비"), w: 6, render: () => <FeedPanel recs={recs} houses={allHouses.map((h) => ({ id: h.house.id, name: h.house.name }))} last={last} /> },
    detail: { title: t("일별 상세 기록"), render: () => (
      <section ref={detailRef} className="panel bf-detail">
        <DailyDetail recs={recs} houses={allHouses.map((h) => ({ id: h.house.id, name: h.house.name }))} sel={sel} onSel={setSel} farmName={name} />
      </section>
    ) },
    compare: { title: t("같은 일령 과거 계군과 비교"), render: () => (
      <section className="bf-houses">
        <h2>{t("같은 일령 과거 계군과 비교")}</h2>
        <Dashboard token={token} farmId={farmId} date={end ?? today} />
      </section>
    ) },
  };
  // 처음 구성: 외부 환경 → 이 농장 공통 항목 숫자 카드 → 계사별 상태 → 추이(왼쪽) + 접종·부검(오른쪽) → 나머지
  const builtin = (c: MetricCatalog | null) => {
    const S = (k: string, x: number, y: number, w: number, h: number) => ({ i: `sec-${k}`, type: "section" as const, section: k, x, y, w, h });
    const kpis = coreKpis(c, 12);
    // 공통 항목 숫자 카드 바로 아래에 7일 평균 비교 (현장에서 가장 많이 보는 기준)
    const wy = 12 + Math.ceil(kpis.length / 4) * 4;
    const weekly = kpis.length ? [{ i: "weekly", type: "weekly" as const, x: 0, y: wy, w: 12, h: 12 }] : [];
    const ky = wy + (weekly.length ? 12 : 0);
    return [
      S("weather", 0, 0, 12, 12),
      ...kpis,
      ...weekly,
      S("signals", 0, ky, 12, 10),
      S("chart", 0, ky + 10, 8, 18),
      S("vaccines", 8, ky + 10, 4, 9),
      S("cases", 8, ky + 19, 4, 9),
      // 연결로 보는 흐름(생키)과 계사 한눈에(트리맵)
      { i: "flow", type: "flow" as const, x: 0, y: ky + 28, w: 7, h: 14 },
      { i: "treemap", type: "treemap" as const, x: 7, y: ky + 28, w: 5, h: 14 },
      ...(who === "farm" ? [S("money", 0, ky + 42, 12, 10)] : []),
      S("table", 0, ky + 38, 12, 12),
      S("feedstock", 0, ky + 50, 5, 10),
      S("feed", 5, ky + 50, 7, 10),
      S("detail", 0, ky + 60, 12, 14),
      S("compare", 0, ky + 74, 12, 14),
    ];
  };

  if (embedded)
    return (
      <div className="bh bf is-embedded">
        {stale && <p className="bf-stale">{t("마지막 기록이 {d}이라 그날 기준으로 보여 줍니다", { d: asOf! })}</p>}
        {tabs}
        {barn ? <BarnDash token={token} farmId={farmId} /> : <><AdviceBoard key={`a${farmId}`} token={token} farmId={farmId} />
        <ConsultationPanel key={farmId} farmId={farmId} token={token} name={name} role={myRole} />
        <Board board="farm_ops" scope={`farm:${farmId}`} token={token} farmId={farmId} catalog={cat} sections={sections} builtin={builtin} /></>}
      </div>
    );

  return (
    <div className="bh bf">
      <header className="bh-head">
        <div>
          <div className="bh-title-row">
            <h1>{name}</h1>
            {who === "bansuk" && <ScopeSwitch farms={farms} current={farmId} />}
          </div>
          <div className="ph-meta">
            <span>{t("계사 {n}동", { n: allHouses.length })}</span>
            <span className="ph-progress" title={t("오늘 입력 {a}/{b}", { a: entered, b: allHouses.length })}>
              {t("오늘 입력")} <b>{entered}/{allHouses.length}</b>
              <i><i style={{ width: `${allHouses.length ? (entered / allHouses.length) * 100 : 0}%` }} /></i>
            </span>
            {last && <span>{t("요약 기준 {a} ~ {b}", { a: w0!.slice(5).replace("-", "/"), b: last.slice(5).replace("-", "/") })}</span>}
            {stale && <span className="bf-stale">{t("마지막 기록이 {d}이라 그날 기준으로 보여 줍니다", { d: asOf! })}</span>}
          </div>
        </div>
        <div className="bh-head-actions">
          {who === "farm" ? (
            <>
              {myRole !== "farm_viewer" && <a className="btn-ghost" href={`/cases/?new=1&farm=${farmId}`}>{t("폐사 신고")}</a>}
              <a className="btn-ghost" href={`/clinic/?farm=${farmId}`}>{t("진료 자료")}</a>
              {myRole !== "farm_worker" && <a className="btn-ghost" href={`/shipping/?farm=${farmId}`}>{t("출하")}</a>}
              {(myRole === "farm_owner" || myRole === "farm_manager") && <a className="btn-ghost" href="/upload/">{t("엑셀 올리기")}</a>}
              {myRole !== "farm_viewer" && <a className="btn-primary" href={`/?farm=${farmId}&mode=input`}>{t("오늘 기록 입력")}</a>}
            </>
          ) : (
            <>
              <a className="btn-ghost" href={`/clinic/?farm=${farmId}`}>{t("진료 자료")}</a>
              <a className="btn-ghost" href={`/house-plan/?farm=${farmId}`}>{t("계사 일정표")}</a>
              <a className="btn-ghost" href={`/flocks/?farm=${farmId}`}>{t("계군 관리")}</a>
              <a className="btn-primary" href={`/report/?farm=${farmId}`}>{t("성적 보고서")}</a>
            </>
          )}
        </div>
      </header>

      {tabs}
      {barn ? <BarnDash token={token} farmId={farmId} /> : <>
      <AdviceBoard key={`a${farmId}`} token={token} farmId={farmId} />
      <ConsultationPanel key={farmId} farmId={farmId} token={token} name={name} role={myRole} />
      <Board board="farm_ops" scope={`farm:${farmId}`} token={token} farmId={farmId} catalog={cat} sections={sections} builtin={builtin} />
      </>}
    </div>
  );
}

/* 기준 대비 작은 글씨: 기준 88.3 (+1.2).
   벗어남 표시는 기준의 범위(lo~hi: 자체 데이터는 하위·상위 25%, 품종사 기준표은 기준표 범위)로만 한다. 범위가 없으면 색을 넣지 않는다. */
type N = number | null | undefined;
/* 누르면 '이 기준은?' 설명 (지금 값·기준·범위, 기준의 출처, 이 계군에 쓴 이유) */
function StdNote({ v, s, lo, hi, refMeta, label, unit = "" }: { v: N; s: N; lo?: N; hi?: N; refMeta?: RefMeta; label: string; unit?: string }) {
  const t = useT();
  if (s == null) return null;
  const d = v != null ? v - s : null;
  const off = v != null && ((lo != null && v < lo) || (hi != null && v > hi));
  return (
    <small className={`std-note${off ? " is-off" : ""}`}>
      <RefInfo refs={refMeta ? [refMeta] : []} compare={{ label, value: v, mid: s, lo, hi, unit }}>
        {t("기준 {s}", { s: s.toFixed(1) })}{d != null && ` (${d > 0 ? "+" : ""}${d.toFixed(1)})`}
      </RefInfo>
    </small>
  );
}

// 규격 묶음 색: 크기·합격 순서로 짙은 초록 → 옅은 초록, 그 밖은 회색
const GM: Record<string, string> = { jumbo: "var(--gm-0)", xl: "var(--gm-1)", l: "var(--gm-2)", m: "var(--gm-3)", s: "var(--gm-4)", pass: "var(--gm-0)", fertile: "var(--gm-1)", smallmed: "var(--gm-2)", etc: "var(--gm-5)" };

export function GradeBar({ grades }: { grades: Record<string, number> }) {
  const t = useT();
  const parts = GRADE_GROUPS.map((g, i) => ({ ...g, i, v: grades[g.key] ?? 0 })).filter((p) => p.v > 0.2);
  if (!parts.length) return <span className="muted-c">–</span>;
  return (
    <span className="gm-bar" title={parts.map((p) => `${t(p.label)} ${p.v.toFixed(1)}%`).join(", ")}>
      {parts.map((p) => (
        <i key={p.key} style={{ width: `${p.v}%`, background: GM[p.key] ?? `var(--gm-${p.i})` }}>
          {p.v >= 14 ? <b>{t(p.label).slice(0, 1)} {Math.round(p.v)}</b> : null}
        </i>
      ))}
    </span>
  );
}

/* 사료: 최근 30일 동별 입고·소비, 사료 종류 */
function FeedPanel({ recs, houses, last }: { recs: Rec[] | null; houses: { id: number; name: string }[]; last: string | null }) {
  const t = useT();
  if (!recs || !last) return null;
  const from = shiftISO(last, -29);
  const rows = houses.map((h) => {
    const rs = between(recs, from, last, h.id);
    const a = aggregate(rs);
    const types = [...new Set(rs.map((r) => r.feed_type).filter((x): x is string => typeof x === "string"))];
    return { h, a, types };
  });
  const max = Math.max(1, ...rows.map((r) => Math.max(r.a.feedKg, r.a.feedIn)));
  return (
    <section className="panel bf-feedp">
      <div className="panel-head">
        <h2>{t("사료 입고와 소비")} <small className="muted-c">{t("최근 30일")}</small></h2>
        <div className="gm-legend">
          <span><i className="fd-in" />{t("입고")}</span>
          <span><i className="fd-use" />{t("소비")}</span>
        </div>
      </div>
      <ul className="fd-list">
        {rows.map(({ h, a, types }) => (
          <li key={h.id}>
            <span className="fd-name">{h.name}<small>{a.feedBrand ?? ""}</small></span>
            <span className="fd-bars">
              <i className="fd-in" style={{ width: `${(a.feedIn / max) * 100}%` }} />
              <i className="fd-use" style={{ width: `${(a.feedKg / max) * 100}%` }} />
            </span>
            <span className="fd-num">
              {t("입고 {a}t", { a: (a.feedIn / 1000).toFixed(1) })} · {t("소비 {b}t", { b: (a.feedKg / 1000).toFixed(1) })}
            </span>
            <span className="fd-type">{types.join(" → ") || "–"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* 일별 상세: 동 하나 또는 전체, 기간, 모든 항목. CSV로 내려받기 */
function DailyDetail({ recs, houses, sel, onSel, farmName }: { recs: Rec[] | null; houses: { id: number; name: string }[]; sel: number | "all"; onSel: (v: number | "all") => void; farmName: string }) {
  const t = useT();
  const [days, setDays] = usePref("farm_detail_days", 14);
  const last = recs ? lastDate(recs) : null;
  const hname = new Map(houses.map((h) => [h.id, h.name]));
  const rows = useMemo(() => {
    if (!recs || !last) return [];
    const from = shiftISO(last, -days + 1);
    return recs
      .filter((r) => r.date >= from && (sel === "all" || r.house_id === sel))
      .sort((a, b) => (a.date === b.date ? (hname.get(a.house_id) ?? "").localeCompare(hname.get(b.house_id) ?? "", "ko", { numeric: true }) : a.date < b.date ? 1 : -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recs, last, days, sel, houses]);

  const nv = (v: unknown, d = 0) => (typeof v === "number" ? v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : "");
  const cols: { h: string; v: (r: Rec) => string; num?: boolean }[] = [
    { h: t("날짜"), v: (r) => r.date.slice(5).replace("-", "/") },
    ...(sel === "all" ? [{ h: t("동"), v: (r: Rec) => hname.get(r.house_id) ?? "" }] : []),
    { h: t("수수"), v: (r) => nv(r.bird_count), num: true },
    { h: t("폐사"), v: (r) => nv(r.mortality), num: true },
    { h: t("산란수"), v: (r) => nv(m(r, "total_eggs")), num: true },
    { h: t("산란율"), v: (r) => nv(m(r, "lay_rate"), 1), num: true },
    // 등급 칸: 이 농장 기록에 실제로 있는 등급만 (농장마다 일보 칸이 다름: 왕·특·대… / 합격·경·오… / 유정·중소·혈란…)
    ...[...GRADES, "floor"].filter((g) => rows.some((r) => Number((r as Record<string, unknown>)[`egg_${g}`]) > 0))
      .map((g) => ({ h: t(g === "floor" ? "방란" : GRADE_LABEL[g]), v: (r: Rec) => nv((r as Record<string, unknown>)[`egg_${g}`]), num: true })),
    { h: t("난중"), v: (r) => nv(r.egg_weight, 2), num: true },
    { h: t("사료 kg"), v: (r) => nv(r.feed_kg), num: true },
    { h: t("수당 사료 g"), v: (r) => nv(m(r, "feed_per_bird_g"), 1), num: true },
    { h: t("사료요구율"), v: (r) => nv(m(r, "fcr"), 2), num: true },
    { h: t("사료 입고 kg"), v: (r) => nv(r.feed_in_kg), num: true },
    { h: t("사료 종류"), v: (r) => [r.feed_type, r.feed_brand].filter(Boolean).join(" · ") },
    { h: t("급수 L"), v: (r) => nv(r.water_l), num: true },
    { h: t("수사비"), v: (r) => nv(m(r, "water_feed_ratio"), 2), num: true },
    { h: t("계사온도"), v: (r) => (typeof r.temp_min === "number" ? `${r.temp_min}/${r.temp_max ?? ""}` : "") },
    { h: t("외기온도"), v: (r) => (typeof r.out_temp_min === "number" ? `${r.out_temp_min}/${r.out_temp_max ?? ""}` : "") },
    { h: t("체중 g"), v: (r) => nv(r.body_weight), num: true },
    { h: t("균일도"), v: (r) => (typeof r.uniformity === "number" ? `${r.uniformity}%` : "") },
    { h: t("메모"), v: (r) => (typeof r.memo === "string" ? r.memo : "") },
  ];

  const csv = () => {
    const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const body = [cols.map((c) => c.h), ...rows.map((r) => cols.map((c, i) => (i === 0 ? r.date : c.v(r).replace(/,/g, ""))))]
      .map((l) => l.map(esc).join(","))
      .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + body], { type: "text/csv;charset=utf-8" }));
    a.download = `${farmName}_${sel === "all" ? "전체" : hname.get(sel)}_${last}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <div className="panel-head">
        <h2>{t("일별 상세 기록")}</h2>
        <div className="bf-detail-tools">
          <div className="seg" role="group" aria-label={t("동")}>
            <button type="button" aria-pressed={sel === "all"} onClick={() => onSel("all")}>{t("전체")}</button>
            {houses.map((h) => (
              <button key={h.id} type="button" aria-pressed={sel === h.id} onClick={() => onSel(h.id)}>{h.name}</button>
            ))}
          </div>
          <div className="seg" role="group" aria-label={t("기간")}>
            {[7, 14, 30, 60].map((n) => (
              <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)}>{t("{n}일", { n })}</button>
            ))}
          </div>
          <button type="button" className="btn-ghost btn-s" onClick={csv} disabled={!rows.length}>{t("CSV 내려받기")}</button>
        </div>
      </div>
      {!recs ? (
        <div className="bh-skeleton" style={{ height: 240 }} />
      ) : rows.length === 0 ? (
        <p className="muted-c" style={{ padding: 16 }}>{t("이 기간에 기록이 없습니다")}</p>
      ) : (
        <div className="bf-scroll bf-scroll-y">
          <table className="dt bf-dd">
            <thead>
              <tr>{cols.map((c) => <th key={c.h} className={c.num ? "num" : ""}>{c.h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.house_id}-${r.date}`}>
                  {cols.map((c) => <td key={c.h} className={c.num ? "num" : ""}>{c.v(r)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
