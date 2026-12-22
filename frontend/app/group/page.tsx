"use client";
import { go } from "@/lib/base";

/* 그룹(회사) 현황: 한 회사의 농장들을 한 화면에서 나란히. 사장·본사가 보는 첫 화면. */
import SimpleBoard from "@/components/dash/SimpleBoard";
import RefInfo from "@/components/RefInfo";
import RefSource from "@/components/RefSource";
import HouseTreemap from "@/components/dash/HouseTreemap";
import { GroupEggQuality } from "@/components/dash/EggQuality";
import { useEffect, useMemo, useState } from "react";
import LineChart, { type Series } from "@/components/viz/LineChart";
import SmoothToggle, { useSmooth } from "@/components/viz/SmoothToggle";
import { rolling7 } from "@/lib/rolling";
import { spanLabel } from "@/lib/format";
import { groupApi, loadSession, type GroupDash, type GroupWeek } from "@/lib/api";
import { rememberFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../dash.css";
import NeedLogin from "@/components/NeedLogin";

const C = ["#17614a", "#c98a06", "#2e6a8e", "#b0502f", "#6a5aa6", "#5a8a2e"];
const f1 = (v: number | null | undefined, d = 1) => (v == null ? "–" : v.toFixed(d));
const pct = (a: number, b: number) => (b ? ((a - b) / b) * 100 : null);

export default function GroupPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [smooth, setSmooth] = useSmooth();
  const [groups, setGroups] = useState<{ id: number; name: string; single?: boolean; farms: { id: number; name: string }[] }[] | null>(null);
  const [gid, setGid] = useState(0);
  const [d, setD] = useState<GroupDash | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hi, setHi] = useState<string | number | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    if (!s) return;
    const q = Number(new URLSearchParams(window.location.search).get("id"));
    groupApi.list(s.token).then((r) => {
      setGroups(r.groups);
      setGid(q && r.groups.some((g) => g.id === q) ? q : r.groups[0]?.id ?? 0);
    }, (e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    if (!session || !gid) return;
    setD(null);
    groupApi.dash(session.token, gid).then(setD, (e) => setErr((e as Error).message));
  }, [session, gid]);

  const series: Series[] = useMemo(() => {
    if (!d) return [];
    return d.farms.map((f, i) => ({ id: f.farm_id, name: f.farm, color: C[i % C.length], values: d.trend.map((r) => (r[`lay_${f.farm_id}`] as number | null) ?? null) }));
  }, [d]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  if (err) return <div className="bh"><p className="bh-err">{err}</p></div>;
  if (groups && groups.length === 0) return <div className="bh dx"><h1>{t("그룹 현황")}</h1><p className="sh-empty">{t("볼 수 있는 농장이 없습니다.")}</p></div>;
  const k = d?.kpi;
  const Delta = ({ a, b, label, good = "up" }: { a: number; b: number; label: string; good?: "up" | "down" }) => {
    const p = pct(a, b);
    if (p == null) return <em>{label} –</em>;
    const ok = good === "up" ? p >= 0 : p <= 0;
    return <em className={Math.abs(p) < 0.5 ? "" : ok ? "up" : "down"}>{label} {p >= 0 ? "+" : ""}{p.toFixed(1)}%</em>;
  };
  const vsStd = (w: GroupWeek) => w.std_gap ?? null; // 기준이 있는 계군끼리 비교한 차이
  const open = (fid: number, path = "/") => {
    rememberFarm(fid);
    go(`${path}?farm=${fid}`);
  };

  return (
    <div className="bh dx">
      <header className="bh-head">
        <div>
          <h1>{d?.group.name ?? t("그룹 현황")}</h1>
          <div className="ph-meta">
            {k && <span>{t("농장 {a}곳 · 계사 {b}동 · {c}수", { a: k.farms, b: k.houses, c: k.birds.toLocaleString() })}</span>}
            {k && <span>{t("최근 7일 {p} · 그 전 7일과 비교", { p: k.label })}</span>}
            {d && <RefSource refs={d.references ?? []} manageLink />}
          </div>
        </div>
        {groups && groups.length > 1 && (
          <select className="gp-pick" value={gid} onChange={(e) => setGid(Number(e.target.value))} aria-label={t("그룹")}>
            {groups.some((g) => !g.single) && (
              <optgroup label={t("그룹")}>
                {groups.filter((g) => !g.single).map((g) => <option key={g.id} value={g.id}>{g.name} ({t("농장 {n}곳", { n: g.farms.length })})</option>)}
              </optgroup>
            )}
            {groups.some((g) => g.single) && (
              <optgroup label={t("단일 농장")}>
                {groups.filter((g) => g.single).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </optgroup>
            )}
          </select>
        )}
      </header>
      {!d ? (
        <div className="bh-skeleton" style={{ height: 420 }} />
      ) : !k ? (
        <p className="sh-empty">{t("아직 일일 기록이 없습니다.")}</p>
      ) : (
        <>
          <SimpleBoard board="group" scope={`group:${gid}`} token={session!.token} blocks={[
            { key: "summary", title: t("그룹 요약"), w: 12, node: (
          <section className="bh-stats kpi dx-kpi">
            <div className="kpi-cell"><span className="kpi-label">{t("하루 평균 산란")}</span><span className="kpi-row"><strong>{k.week.eggs_day.toLocaleString()}<small>{t("개")}</small></strong></span><Delta a={k.week.eggs_day} b={k.prev.eggs_day} label={t("전주")} /></div>
            <div className="kpi-cell"><span className="kpi-label">{t("그룹 산란율")}</span><span className="kpi-row"><strong>{f1(k.week.lay)}<small>%</small></strong></span>
              <em className={(vsStd(k.week) ?? 0) >= 0 ? "up" : "down"}>
                <RefInfo refs={d.references ?? []} compare={{ label: t("그룹 산란율 (기준이 있는 계군끼리, 최근 7일)"), value: k.week.std_lay != null && k.week.std_gap != null ? k.week.std_lay + k.week.std_gap : null, mid: k.week.std_lay, unit: "%" }}>
                  {t("주령 기준 {v}%", { v: f1(k.week.std_lay) })}
                </RefInfo>
              </em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("주간 폐사율")}</span><span className="kpi-row"><strong>{f1(k.week.mort_week, 2)}<small>%</small></strong></span><em>{t("폐사·도태 {n}수", { n: k.week.deaths.toLocaleString() })}</em></div>
            <div className="kpi-cell"><span className="kpi-label">{t("사료 사용 (7일)")}</span><span className="kpi-row"><strong>{(k.week.feed / 1000).toFixed(1)}<small>t</small></strong></span><Delta a={k.week.feed} b={k.prev.feed} label={t("전주")} good="down" /></div>
            <div className="kpi-cell"><span className="kpi-label">{t("사육 수수")}</span><span className="kpi-row"><strong>{k.birds.toLocaleString()}<small>{t("수")}</small></strong></span><em>{t("마지막 기록 {d}", { d: (d.as_of ?? "").slice(5).replace("-", "/") })}</em></div>
          </section>
            ) },
            { key: "quality", title: t("농장별 정란(합격란)·방란 현황"), w: 12, h: 14, ensure: true, node: <GroupEggQuality token={session!.token} gid={gid} /> },
            { key: "treemap", title: t("그룹 한눈에"), w: 12, node: (
              <HouseTreemap token={session!.token} scope={`group:${gid}`} height={480} title={t("그룹 한눈에")} />
            ) },
            { key: "farms", title: t("농장별 카드"), w: 12, node: (
          <div className="gp-farms">
            {d.farms.map((f, i) => {
              const dev = vsStd(f.week);
              return (
                <article key={f.farm_id} className="gp-farm" style={{ boxShadow: `inset 0 3px 0 ${C[i % C.length]}` }}>
                  <header>
                    <div>
                      <h2>{f.farm}</h2>
                      <p>{[f.region, t("계사 {a}동 (산란 {b})", { a: f.houses, b: f.laying_houses }), t("계군 {n}개", { n: f.flocks })].filter(Boolean).join(" · ")}</p>
                    </div>
                    <button type="button" className="btn-ghost" onClick={() => open(f.farm_id)}>{t("농장 대시보드")}</button>
                  </header>
                  <dl>
                    <div><dt>{t("사육 수수")}</dt><dd>{f.birds.toLocaleString()}</dd></div>
                    <div><dt>{t("하루 평균 산란")}</dt><dd>{f.week.eggs_day.toLocaleString()}<small> {sign(pct(f.week.eggs_day, f.prev.eggs_day))}</small></dd></div>
                    {/* 빨강은 고정 폭이 아니라 다른 농장들과 비교해서: 기준 대비가 하위 25%, 폐사율이 상위 25%보다 높을 때 */}
                    <div><dt>{t("산란율")}</dt><dd>{f1(f.week.lay)}%<small className={dev != null && f.bench?.quartile === 4 ? "neg-t" : ""}> <RefInfo refs={d.references ?? []} compare={{ label: t("{f} 산란율 (기준이 있는 계군끼리, 최근 7일)", { f: f.farm }), value: f.week.std_lay != null && f.week.std_gap != null ? f.week.std_lay + f.week.std_gap : null, mid: f.week.std_lay, unit: "%" }}>{t("기준 {v}", { v: f1(f.week.std_lay) })}</RefInfo></small></dd></div>
                    <div><dt>{t("주간 폐사율")}</dt><dd className={f.week.mort_week != null && d.bench.dist.mort_week && f.week.mort_week > d.bench.dist.mort_week.q3 ? "neg-t" : ""}>{f1(f.week.mort_week, 2)}%</dd></div>
                    <div><dt>{t("수당 사료")}</dt><dd>{f.bench?.feed_g != null ? `${f1(f.bench.feed_g, 0)}g` : "–"}</dd></div>
                    <div><dt>{t("마지막 기록")}</dt><dd className={f.bench?.lag_days != null && f.bench.lag_days >= 3 ? "neg-t" : ""}>{f.last_date ? f.last_date.slice(5).replace("-", "/") : "–"}</dd></div>
                  </dl>
                  <footer>
                    <button type="button" className="link" onClick={() => open(f.farm_id, "/flock-status/")}>{t("계군 현황")}</button>
                    <button type="button" className="link" onClick={() => open(f.farm_id, "/upload/")}>{t("엑셀 올리기")}</button>
                  </footer>
                </article>
              );
            })}
          </div>
            ) },
            { key: "trend", title: t("농장별 산란율"), w: 12, node: (
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>{t("농장별 산란율 (최근 90일)")}</h2>
                <p className="muted-s">{t("주령이 달라 수준 차이는 기준과 함께 봐야 합니다. 같은 농장 안의 흐름 변화를 먼저 보세요")}</p>
              </div>
              <SmoothToggle on={smooth} set={setSmooth} />
            </div>
            <LineChart dates={d.trend.map((r) => String(r.date))} series={smooth ? series.map((x) => ({ ...x, values: rolling7(x.values) })) : series} highlight={hi} onHighlight={setHi} height={280} unit="%"
              tipDate={smooth ? (d) => t("{a} 평균", { a: spanLabel(d) }) : undefined} />
            <ul className="fc-legend">{series.map((x) => <li key={x.id}><i style={{ background: x.color }} />{x.name}</li>)}</ul>
          </section>
            ) },
          ]} />
        </>
      )}
    </div>
  );
}

function sign(v: number | null) {
  return v == null ? "" : `${v >= 0 ? "▲" : "▼"}${Math.abs(v).toFixed(1)}%`;
}
