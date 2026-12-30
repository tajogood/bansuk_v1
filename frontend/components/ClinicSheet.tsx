"use client";

/* 진료 자료 종이. 장(data-sheet) 하나가 A4 새 쪽에서 시작한다: 표지 요약 + 동별 한 장 이상.
   판단은 적지 않고 기록만 보인다. 비어 있는 것은 '기록 없음'으로 알린다. */
import type { Clinic, ClinicHouse, ClinicRow } from "@/lib/api";
import { DISEASES, STATUS_LABEL, SYMPTOMS, label } from "@/lib/cases";
import { ageOf } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { ROUTES } from "@/lib/vaccines";

const MED_ROUTE: Record<string, string> = { water: "음수", feed: "사료 혼합", injection: "주사", spray: "분무", other: "기타" };
const HOUSING: Record<string, string> = { cage: "케이지", aviary: "개선 케이지·다단", floor: "평사", free: "방사" };
const f = (v: number | null | undefined, d = 0) => (v == null ? "–" : v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const md = (d: string | null) => (d ? d.slice(5).replace("-", "/") : "–");
const ymd = (d: string | null) => (d ? d.slice(2).replaceAll("-", ".") : "–");
const pick = (h: ClinicHouse, code: string) => h.rows.find((r) => r.code === code);

export default function ClinicSheet({ data, farmName, symptoms, worry }: { data: Clinic; farmName: string; symptoms: string[]; worry: string }) {
  const t = useT();
  const one = data.houses.length === 1;
  const head = (
    <>
      <header className="cl-head">
        <div>
          <h2>{t("진료 자료")}</h2>
          <p>{[farmName, data.farm.region].filter(Boolean).join(", ")}</p>
        </div>
        <dl>
          <div><dt>{t("만든 시각")}</dt><dd>{data.made_at.replace("T", " ")}</dd></div>
          <div><dt>{t("만든 사람")}</dt><dd>{data.made_by}</dd></div>
        </dl>
      </header>
      {(symptoms.length > 0 || worry) && (
        <section className="cl-sec cl-worry">
          <h3>{t("농장이 걱정하는 점")}</h3>
          {symptoms.length > 0 && <p><b>{symptoms.map((s) => label(SYMPTOMS, s)).join(", ")}</b></p>}
          {worry && <p>{worry}</p>}
        </section>
      )}
    </>
  );
  return (
    <>
      {!one && (
        <article className="cl-sheet" data-sheet>
          {head}
          <section className="cl-sec">
            <h3>{t("동별 요약")} <small>{t("최근 7일 평균, 괄호는 그 전 7일과의 차이")}</small></h3>
            <table className="cl-table">
              <thead><tr><th>{t("동")}</th><th>{t("계군")}</th><th>{t("주령")}</th><th>{t("사육 수수")}</th><th>{t("산란율")}</th><th>{t("하루 폐사")}</th><th>{t("수당 사료")}</th><th>{t("수당 급수")}</th><th>{t("이상 신호")}</th></tr></thead>
              <tbody>
                {data.houses.map((h) => (
                  <tr key={h.house_id}>
                    <th>{h.house}</th>
                    <td className="l">{h.flock.code}<small>{h.flock.breed}</small></td>
                    <td>{ageOf(h.flock.age_days)}</td>
                    <td>{f(h.flock.birds)}</td>
                    {["lay", "mort", "feed", "water"].map((c) => <td key={c}><Now r={pick(h, c)} /></td>)}
                    <td className="l">{h.alerts.length ? h.alerts.map((a, i) => <span key={i} className={`cl-flag is-${a.level}`}>{a.title}</span>) : t("없음")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <Memo title={t("진료 메모")} />
          <Foot refs={data.references.map((r) => r.name)} />
        </article>
      )}
      {data.houses.map((h) => (
        <article className="cl-sheet" data-sheet key={h.house_id}>
          {one && head}
          <House h={h} days={data.days} />
          {one && <Memo title={t("진료 메모")} />}
          {one && <Foot refs={data.references.map((r) => r.name)} />}
        </article>
      ))}
    </>
  );
}

function Now({ r }: { r?: ClinicRow }) {
  if (!r || r.now == null) return <>–</>;
  return <>{f(r.now, r.digits)}{r.diff != null && <small>({r.diff > 0 ? "+" : ""}{f(r.diff, r.digits)})</small>}</>;
}

function Memo({ title }: { title: string }) {
  return <section className="cl-sec cl-memo"><h3>{title}</h3><div /></section>;
}

function Foot({ refs }: { refs: string[] }) {
  const t = useT();
  return <p className="cl-foot">{t("농장이 앱에 적은 기록을 그대로 모은 것이며 진단이 아닙니다.")}{refs.length > 0 && ` ${t("비교 기준")}: ${refs.join(", ")}`}</p>;
}

function House({ h, days }: { h: ClinicHouse; days: number }) {
  const t = useT();
  const fl = h.flock;
  const facts: [string, string | null][] = [
    [t("계군번호"), fl.code], [t("품종"), fl.breed], [t("입추일"), ymd(fl.placed_on)], [t("일령"), ageOf(fl.age_days)],
    [t("입추 수수"), fl.placed ? f(fl.placed) : null], [t("사육 수수"), fl.birds ? f(fl.birds) : null],
    [t("부화장"), fl.hatchery], [t("사육 방식"), h.housing ? t(HOUSING[h.housing] ?? h.housing) : null],
    ...(h.body ? [[t("체중 ({d})", { d: md(h.body.date) }), `${f(h.body.weight)}g${h.body.uniformity ? `, ${t("균일도")} ${f(h.body.uniformity)}%` : ""}`] as [string, string]] : []),
  ];
  const lay = h.kind === "laying";
  return (
    <>
      <section className="cl-sec cl-house">
        <h2>{h.house}</h2>
        <dl>{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || t("기록 없음")}</dd></div>)}</dl>
      </section>

      <section className="cl-sec">
        <h3>{t("지금 떠 있는 이상 신호")} {h.last_record && <small>{t("마지막 기록 {d}", { d: md(h.last_record) })}{(h.stale_days ?? 0) > 2 && ` (${t("{n}일 전", { n: h.stale_days! })})`}</small>}</h3>
        {h.alerts.length ? <ul className="cl-alerts">{h.alerts.map((a, i) => <li key={i} className={`is-${a.level}`}><b>{a.title}</b> <span>{a.detail}</span></li>)}</ul> : <p className="cl-none">{h.last_record ? t("이 동의 평소 범위를 벗어난 값이 없습니다.") : t("일일 기록이 없습니다.")}</p>}
      </section>

      {h.rows.length > 0 && (
        <section className="cl-sec">
          <h3>{t("최근 7일과 그 전 7일")}</h3>
          <table className="cl-table">
            <thead><tr><th>{t("항목")}</th><th>{t("최근 7일 평균")}</th><th>{t("그 전 7일")}</th><th>{t("차이")}</th><th>{t("같은 주령 기준")}</th></tr></thead>
            <tbody>
              {h.rows.map((r) => (
                <tr key={r.code}>
                  <th>{t(r.label)}</th>
                  <td><b>{f(r.now, r.digits)}</b> {r.now != null && r.unit}</td>
                  <td>{f(r.before, r.digits)}</td>
                  <td>{r.diff == null ? "–" : `${r.diff > 0 ? "+" : ""}${f(r.diff, r.digits)}`}</td>
                  <td>{r.ref == null ? "–" : `${f(r.ref, r.digits)}${r.ref_low != null && r.ref_high != null ? ` (${f(r.ref_low, r.digits)}~${f(r.ref_high, r.digits)})` : ""}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {h.missing.length > 0 && <p className="cl-none">{t("최근 7일 기록 없음")}: {h.missing.map((m) => t(m)).join(", ")}</p>}
        </section>
      )}

      {h.chart.length > 1 && (
        <section className="cl-sec">
          <h3>{t("최근 {n}일 추이", { n: days })} <small>{t("옅은 띠는 최근 7일")}</small></h3>
          <div className="cl-minis">
            {lay && <Mini title={t("산란율")} unit="%" d={1} xs={h.chart.map((p) => p.lay)} dates={h.chart.map((p) => p.date)} />}
            <Mini title={t("하루 폐사")} unit={t("수")} zero xs={h.chart.map((p) => p.mortality)} dates={h.chart.map((p) => p.date)} />
            <Mini title={t("수당 급수")} unit="mL" xs={h.chart.map((p) => p.water)} dates={h.chart.map((p) => p.date)} />
            <Mini title={t("수당 사료")} unit="g" xs={h.chart.map((p) => p.feed)} dates={h.chart.map((p) => p.date)} />
          </div>
        </section>
      )}

      <section className="cl-sec">
        <h3>{t("백신 접종")} {h.vaccines.done_total > h.vaccines.done.length && <small>{t("최근 {a}건 (전체 {b}건)", { a: h.vaccines.done.length, b: h.vaccines.done_total })}</small>}</h3>
        {h.vaccines.done.length ? (
          <table className="cl-table">
            <thead><tr><th>{t("접종일")}</th><th>{t("일령")}</th><th>{t("백신")}</th><th>{t("접종 방법")}</th><th>{t("제조번호")}</th></tr></thead>
            <tbody>{h.vaccines.done.map((v, i) => <tr key={i}><td>{ymd(v.date)}</td><td>{ageOf(v.age_days)}</td><td className="l">{v.vaccine}</td><td>{v.route ? label(ROUTES, v.route) : "–"}</td><td>{v.lot || "–"}</td></tr>)}</tbody>
          </table>
        ) : <p className="cl-none">{t("접종 기록 없음")}</p>}
        {h.vaccines.plan.length > 0 && <p className="cl-line"><b>{t("밀렸거나 30일 안에 할 접종")}</b> {h.vaccines.plan.map((v) => `${md(v.date)} ${v.vaccine}${v.status === "overdue" ? ` (${t("밀림")})` : ""}`).join(", ")}</p>}
      </section>

      <section className="cl-sec">
        <h3>{t("검사 결과")} <small>{t("발행된 성적서만")}</small></h3>
        {h.lab.sero.length > 0 && (
          <table className="cl-table">
            <thead><tr><th>{t("항체검사")}</th><th colSpan={4}>{t("채취일별 평균 역가 (오른쪽이 최근)")}</th></tr></thead>
            <tbody>
              {h.lab.sero.map((s) => (
                <tr key={s.antigen}>
                  <th>{s.antigen}</th>
                  {Array.from({ length: 4 }, (_, i) => s.points[i - (4 - s.points.length)]).map((p, i) => <td key={i}>{p && <><b>{f(p.mean, 1)}</b><small>{ymd(p.date)}{p.age_days != null && `, ${ageOf(p.age_days)}`}</small></>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {h.lab.tests.length > 0 && (
          <table className="cl-table">
            <thead><tr><th>{t("채취일")}</th><th>{t("일령")}</th><th>{t("검사")}</th><th>{t("결과")}</th><th>{t("접수번호")}</th></tr></thead>
            <tbody>{h.lab.tests.map((x, i) => <tr key={i}><td>{ymd(x.date)}</td><td>{ageOf(x.age_days)}</td><td className="l">{x.target || "–"}</td><td className={x.positive ? "is-pos" : undefined}>{x.n ? t("양성 {a} / {b}", { a: x.positive, b: x.n }) : "–"}{x.suspect > 0 && ` (${t("의양성")} ${x.suspect})`}</td><td>{x.report_no || "–"}</td></tr>)}</tbody>
          </table>
        )}
        {h.lab.opinions.map((o, i) => <div key={i} className="cl-quote"><b>{t("검사 소견")} {ymd(o.date)}</b><p>{o.text}</p></div>)}
        {!h.lab.sero.length && !h.lab.tests.length && <p className="cl-none">{t("검사 기록 없음")}</p>}
      </section>

      <section className="cl-sec">
        <h3>{t("폐사 신고·부검")}</h3>
        {h.cases.length ? h.cases.map((c, i) => (
          <div key={i} className="cl-quote">
            <b>{ymd(c.date)} {c.dead_count != null && t("폐사 {n}수", { n: f(c.dead_count) })} <em>{t(STATUS_LABEL[c.status] ?? c.status)}</em></b>
            {(c.symptoms.length > 0 || c.note) && <p>{[c.symptoms.map((s) => label(SYMPTOMS, s)).join(", "), c.note].filter(Boolean).join(". ")}</p>}
            {(c.final.length > 0 || c.suspected.length > 0) && <p><b>{c.final.length ? t("확정") : t("의심")}</b> {(c.final.length ? c.final : c.suspected).map((d) => label(DISEASES, d)).join(", ")}</p>}
            {[c.diagnosis, c.summary, c.advice].filter(Boolean).map((x, j) => <p key={j}>{x}</p>)}
          </div>
        )) : <p className="cl-none">{t("최근 1년 신고 없음")}</p>}
      </section>

      <section className="cl-sec">
        <h3>{t("투약")} <small>{t("최근 90일")}</small></h3>
        {h.meds.length ? (
          <table className="cl-table">
            <thead><tr><th>{t("기간")}</th><th>{t("약품")}</th><th>{t("방법")}</th><th>{t("용량")}</th><th>{t("사유")}</th><th>{t("휴약 종료")}</th></tr></thead>
            <tbody>{h.meds.map((m, i) => <tr key={i}><td>{md(m.from)}{m.to !== m.from && `~${md(m.to)}`}</td><td className="l">{m.medicine}</td><td>{t(MED_ROUTE[m.route] ?? m.route)}</td><td className="l">{m.dose || "–"}</td><td className="l">{m.reason || "–"}</td><td>{md(m.until)}{m.active && <small>{t("진행 중")}</small>}</td></tr>)}</tbody>
          </table>
        ) : <p className="cl-none">{t("투약 기록 없음")}</p>}
      </section>

      {(h.feed_changes.length > 0 || h.memos.length > 0) && (
        <section className="cl-sec">
          <h3>{t("사료 변경·메모")}</h3>
          {h.feed_changes.map((c, i) => <p key={i} className="cl-line"><b>{md(c.date)}</b> {t("사료 바꿈")}: {c.from || "–"} → {c.to}</p>)}
          {h.memos.map((m, i) => <p key={i} className="cl-line"><b>{md(m.date)}</b> {m.text}</p>)}
        </section>
      )}

      {h.daily.length > 0 && (
        <section className="cl-sec">
          <h3>{t("최근 14일 일일 기록")}</h3>
          <table className="cl-table is-tight">
            <thead><tr><th>{t("날짜")}</th><th>{t("일령")}</th><th>{t("수수")}</th><th>{t("폐사")}</th><th>{t("도태")}</th>{lay && <th>{t("산란율")} %</th>}<th>{t("사료")} g</th><th>{t("급수")} mL</th><th>{t("온도 ℃")}</th><th>{t("습도")} %</th></tr></thead>
            <tbody>
              {h.daily.map((d) => (
                <tr key={d.date}>
                  <td>{md(d.date)}</td><td>{d.age_days}</td><td>{f(d.birds)}</td><td>{f(d.mortality)}</td><td>{f(d.cull)}</td>{lay && <td>{f(d.lay, 1)}</td>}
                  <td>{f(d.feed)}</td><td>{f(d.water)}</td><td>{d.temp_min == null && d.temp_max == null ? "–" : `${f(d.temp_min, 1)}~${f(d.temp_max, 1)}`}</td><td>{f(d.humidity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

function Mini({ title, unit, d = 0, zero = false, xs, dates }: { title: string; unit: string; d?: number; zero?: boolean; xs: (number | null)[]; dates: string[] }) {
  const t = useT();
  const ok = xs.filter((v): v is number => v != null);
  const W = 390, H = 104, L = 40, R = 8, T = 8, B = 18;
  const lo0 = zero ? 0 : Math.min(...ok), hi0 = Math.max(...ok);
  const padY = (hi0 - lo0 || Math.abs(hi0) * 0.02 || 1) * 0.12;
  const lo = zero ? 0 : lo0 - padY, hi = hi0 + padY;
  const x = (i: number) => L + (i / Math.max(1, xs.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  let path = "";
  xs.forEach((v, i) => { if (v != null) path += `${path && xs[i - 1] != null ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; });
  const last = xs.length - 1 - [...xs].reverse().findIndex((v) => v != null);
  return (
    <figure className="cl-mini">
      <figcaption>{title} {ok.length > 0 && <b>{f(xs[last], d)}{unit}</b>}</figcaption>
      {ok.length < 2 ? <p className="cl-none">{t("기록 없음")}</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
          <rect className="cl-week" x={x(Math.max(0, xs.length - 7))} y={T} width={W - R - x(Math.max(0, xs.length - 7))} height={H - T - B} />
          {[lo0, hi0].map((v, i) => <g key={i}><line className="cl-grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text x={L - 5} y={y(v) + 4} textAnchor="end">{f(v, d)}</text></g>)}
          <path className="cl-path" d={path} />
          <circle className="cl-dot" cx={x(last)} cy={y(xs[last]!)} r={3.5} />
          <text x={L} y={H - 4}>{md(dates[0])}</text>
          <text x={W - R} y={H - 4} textAnchor="end">{md(dates[dates.length - 1])}</text>
        </svg>
      )}
    </figure>
  );
}
