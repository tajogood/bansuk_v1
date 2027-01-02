"use client";

/* 프로그램 적용 기록: 계군마다 적용 중인지 아닌지를 적고(위), 지금까지의 적용 내용을 따로 보관한 것을 본다(아래).
   보관 기록은 농장이 컨설팅 대상에서 빠져도 그때 내용으로 남는다 (서버 services/program_use.py). */
import { useCallback, useEffect, useMemo, useState } from "react";
import LineChart from "@/components/viz/LineChart";
import { programUseApi, vaccinesApi, type OriginOption, type ProgramUseDay, type ProgramUseFlock, type ProgramUseLine, type ProgramUseList, type ProgramUseRecord } from "@/lib/api";
import { label } from "@/lib/cases";
import { GRADE_LABEL } from "@/lib/farmstats";
import { ageOf } from "@/lib/format";
import { k, useLang, useT } from "@/lib/i18n";
import type { ProgramSummary } from "@/lib/types";
import { KINDS, ROUTES, diseasesText } from "@/lib/vaccines";

type State = ProgramUseFlock["state"];
const STATES: State[] = ["on", "from", "off", "unset"];
/** 계군 하나가 어디서 나왔는지 한 줄로 */
function useOriginText() {
  const t = useT();
  return (o: NonNullable<ProgramUseFlock["origin"]>) => (o.flock_id ? `${t("{c}에서 나온 계군", { c: o.code ?? `${o.farm} ${o.house}` })}${o.how === "auto" ? t(" (부화일이 같아 저절로 이음)") : ""}` : t("육성 계군 기록 없음"));
}

function useStateLabel() {
  const t = useT();
  return (s: State) => (s === "on" ? t("적용 중") : s === "from" ? t("육성 때 적용") : s === "off" ? t("적용 안 함") : t("기록 없음"));
}

function saveCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    const safe = /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s; // 엑셀이 수식으로 읽지 않게
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Mark({ token, flocks, programs, today, onClose, onSaved }: { token: string; flocks: ProgramUseFlock[]; programs: ProgramSummary[]; today: string; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const one = flocks.length === 1 ? flocks[0] : null;
  const layers = flocks.every((f) => f.house_kind !== "rearing");
  const [how, setHow] = useState<"on" | "from" | "off">(one ? (one.state === "unset" ? (layers ? "from" : "on") : one.state) : layers ? "from" : "on");
  const on = how === "on";
  const [pid, setPid] = useState<number | "">(one?.program_id ?? one?.origin?.program_id ?? "");
  const [opts, setOpts] = useState<OriginOption[] | null>(null);
  const [src, setSrc] = useState<number | "program" | "none" | "">(one?.origin ? (one.origin.flock_id ?? "program") : "");
  const lead = flocks[0].flock_id;
  useEffect(() => {
    if (layers) programUseApi.originOptions(token, lead).then((r) => setOpts(r.flocks), () => setOpts([]));
  }, [token, lead, layers]);
  const first = flocks.map((f) => f.placed_on).sort().at(-1)!;
  const [from, setFrom] = useState(one && !one.since ? (one.origin ? one.began : one.placed_on) : today);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const usable = programs.filter((p) => p.status === "published" && (p.active || p.id === one?.program_id));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    let now = "";
    try {
      if (how === "from") await programUseApi.setOrigin(token, { flock_ids: flocks.map((f) => f.flock_id), source_flock_id: typeof src === "number" ? src : null, program_id: src === "program" ? Number(pid) : null });
      else for (const f of flocks) {
        now = `${f.farm} ${f.house ?? ""}`;
        await vaccinesApi.assign(token, f.flock_id, { program_id: on ? Number(pid) : null, from_date: from, reason: reason.trim() || null });
      }
      onSaved();
    } catch (x) {
      setErr(flocks.length > 1 ? `${now}: ${(x as Error).message}` : (x as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="pd-backdrop" onMouseDown={onClose}>
      <form className="pd" role="dialog" aria-modal="true" aria-label={t("프로그램 적용 기록")} onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <header className="pd-head">
          <h2>{t("프로그램 적용 기록")}</h2>
          <button type="button" className="pd-x" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <p className="pd-help">{flocks.map((f) => `${f.farm} ${f.house ?? ""}`).join(", ")}</p>
        <div className="pu-pick" role="radiogroup" aria-label={t("적용 여부")}>
          <button type="button" role="radio" aria-checked={on} onClick={() => setHow("on")}><b>{t("적용 중")}</b><span>{t("프로그램대로 접종하고 있습니다")}</span></button>
          {layers && <button type="button" role="radio" aria-checked={how === "from"} onClick={() => setHow("from")}><b>{t("육성 때 적용")}</b><span>{t("프로그램을 적용한 육성 계군에서 나왔습니다")}</span></button>}
          <button type="button" role="radio" aria-checked={how === "off"} onClick={() => setHow("off")}><b>{t("적용 안 함")}</b><span>{t("프로그램을 쓰지 않거나 그만두었습니다")}</span></button>
        </div>
        {how === "from" && (!opts ? <div className="sk" style={{ height: 120 }} /> : (
          <div className="pd-field">
            <span>{t("어느 육성 계군에서 나왔나요")}</span>
            <div className="pu-src" role="radiogroup" aria-label={t("어느 육성 계군에서 나왔나요")}>
              {opts.map((o) => (
                <label key={o.flock_id} className={`${src === o.flock_id ? "is-on" : ""}${o.programs.length ? "" : " is-none"}`}>
                  <input type="radio" name="src" checked={src === o.flock_id} disabled={!o.programs.length} onChange={() => setSrc(o.flock_id)} />
                  <b>{o.code ?? `${o.farm} ${o.house}`}</b>
                  <span>{o.same_farm ? o.house : `${o.farm} ${o.house}`}, {o.gap_days === 0 ? t("부화일 같음") : t("부화일 {n}일 차이", { n: Math.abs(o.gap_days) })}</span>
                  <em>{o.programs.length ? o.programs.join(" → ") : t("적용한 프로그램 없음")}</em>
                </label>
              ))}
              <label className={src === "program" ? "is-on" : ""}><input type="radio" name="src" checked={src === "program"} onChange={() => setSrc("program")} /><b>{t("목록에 없음")}</b><span>{t("적용했던 프로그램만 고릅니다")}</span></label>
              {flocks.some((f) => f.origin) && <label className={src === "none" ? "is-on" : ""}><input type="radio" name="src" checked={src === "none"} onChange={() => setSrc("none")} /><b>{t("이어진 육성 계군 없음")}</b><span>{t("지금 이어 둔 것을 끊습니다")}</span></label>}
            </div>
          </div>
        ))}
        {how === "from" && src === "program" && (
          <label className="pd-field">
            <span>{t("프로그램")}</span>
            <select value={pid} onChange={(e) => setPid(e.target.value ? Number(e.target.value) : "")} required>
              <option value="">{t("프로그램 선택")}</option>
              {usable.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
        )}
        {how !== "from" && <div className="pd-row">
          <label className="pd-field"><span>{on ? t("적용 시작일") : t("이 날부터")}</span><input type="date" value={from} min={first} onChange={(e) => setFrom(e.target.value)} required /></label>
          {on && (
            <label className="pd-field">
              <span>{t("프로그램")}</span>
              <select value={pid} onChange={(e) => setPid(e.target.value ? Number(e.target.value) : "")} required>
                <option value="">{t("프로그램 선택")}</option>
                {usable.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
          )}
        </div>}
        {how !== "from" && <label className="pd-field"><span>{t("이유 (선택)")}</span><input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder={on ? "" : t("예: 농장이 직접 접종")} /></label>}
        {err && <p className="pd-err">{err}</p>}
        <footer className="pd-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>{t("취소")}</button>
          <button type="submit" className="btn-primary" disabled={busy || (on && !pid) || (how === "from" && (!src || (src === "program" && !pid)))}>{busy ? t("저장 중") : t("저장")}</button>
        </footer>
      </form>
    </div>
  );
}

function useLineState() {
  const t = useT();
  return (s: ProgramUseLine["status"]) => ({ done: t("접종함"), missed: t("기록 없음"), upcoming: t("예정"), optional: t("조건부"), extra: t("일정 밖 접종") })[s];
}

function Detail({ token, id, onClose }: { token: string; id: number; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const st = useLineState();
  const ot = useOriginText();
  const [tab, setTab] = useState<"shots" | "days">("shots");
  const [d, setD] = useState<(ProgramUseRecord & { periods: { label: string | null; from: string; to: string | null; reason: string | null; set_by: string | null }[]; lines: ProgramUseLine[] }) | null>(null);
  useEffect(() => { programUseApi.one(token, id).then(setD).catch(onClose); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token, id, lang]);
  return (
    <div className="pd-backdrop" onMouseDown={onClose}>
      <div className="pd pu-detail" role="dialog" aria-modal="true" aria-label={t("보관 기록")} onMouseDown={(e) => e.stopPropagation()}>
        <header className="pd-head">
          <h2>{d ? `${d.farm} ${d.code ?? ""}` : t("보관 기록")}</h2>
          <button type="button" className="pd-x" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        {!d ? <div className="sk" style={{ height: 200 }} /> : (
          <>
            <p className="pd-help">
              {t("입추 {d}", { d: d.placed_on })}, {t("{n}수", { n: d.placed_count.toLocaleString() })}{d.breed ? `, ${d.breed}` : ""}{d.houses.length ? `, ${d.houses.join(" → ")}` : ""}
              {d.left_on && <><br />{t("{d}에 컨설팅 대상에서 빠졌습니다. 그날까지의 내용이며 더 바뀌지 않습니다.", { d: d.left_on })}</>}
            </p>
            <ul className="pu-periods">
              {d.origin && <li><b>{d.origin.label}</b> {t("육성 때 적용")}<span>{ot(d.origin)}</span></li>}
              {d.periods.map((p, i) => (
                <li key={i}><b>{p.label ?? t("적용 안 함")}</b> {p.from} ~ {p.to ?? d.closed_on ?? d.left_on ?? t("지금")}{p.reason && <span>{p.reason}</span>}</li>
              ))}
            </ul>
            <div className="seg pu-tabs" role="group" aria-label={t("보기")}>
              <button type="button" aria-pressed={tab === "shots"} onClick={() => setTab("shots")}>{t("접종")}</button>
              <button type="button" aria-pressed={tab === "days"} onClick={() => setTab("days")}>{t("생산일보 {n}일", { n: d.days })}</button>
            </div>
            {tab === "days" ? <Days token={token} rec={d} /> : <div className="pu-scroll">
              <table className="ad-table">
                <thead><tr><th>{t("예정")}</th><th>{t("백신")}</th><th>{t("경로")}</th><th>{t("접종일")}</th><th>{t("상태")}</th></tr></thead>
                <tbody>
                  {d.lines.map((x, i) => (
                    <tr key={i}>
                      <td>{x.planned_age == null ? "–" : <>{t("{d}일령", { d: x.planned_age })}<small>{x.planned_on}</small></>}</td>
                      <td className="strong">{x.vaccine ?? "–"}<small>{diseasesText(x.components)}</small></td>
                      <td>{x.route ? label(ROUTES, x.route) : "–"}</td>
                      <td>{x.date ? <>{x.date}<small>{t("{d}일령", { d: x.age ?? 0 })}{x.lot ? `, ${t("로트")} ${x.lot}` : ""}</small></> : "–"}</td>
                      <td><span className={`pu-tag is-${x.status}`}>{st(x.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!d.lines.length && <p className="cs-empty">{t("접종 기록이 없습니다")}</p>}
            </div>}
          </>
        )}
      </div>
    </div>
  );
}

/** 보관한 일보 칸 이름 */
const FIELD: Record<string, string> = {
  bird_count: k("수수"), mortality: k("폐사"), cull: k("도태"), shipped: k("일부 출하"), male_count: k("수탉 수"), male_mortality: k("수탉 폐사"), egg_floor: k("방란"),
  egg_weight: k("난중 (g)"), body_weight: k("체중 (g)"), feed_kg: k("사료 (kg)"), water_l: k("물 (L)"), temp_min: k("최저 온도"), temp_max: k("최고 온도"), humidity: k("습도 (%)"),
  light_hours: k("점등 시간"), out_temp_min: k("바깥 최저"), out_temp_max: k("바깥 최고"), uniformity: k("균일도 (%)"), feed_in_kg: k("사료 입고 (kg)"), feed_brand: k("사료 회사"), feed_type: k("사료 종류"),
};
const dayTable = (rows: ProgramUseDay[], fields: string[], t: ReturnType<typeof useT>) => ({
  head: [t("날짜"), t("일령"), t("동"), t("구분"), ...fields.map((f) => t(FIELD[f] ?? GRADE_LABEL[f.replace("egg_", "")] ?? f)), t("총산란"), t("산란율 (%)"), t("수당 사료 (g)"), t("수당 음수 (mL)")],
  body: rows.map((r) => [r.date, r.age_days, r.house, r.stage === "rearing" ? t("육성") : t("산란"), ...fields.map((f) => r[f]), r.total_eggs, r.lay_rate, r.feed_per_bird_g, r.water_per_bird_ml]),
});

type Week = { week: number; stage: string; birds: number | null; lay: number | null; mort: number | null; feed: number | null; water: number | null; egg: number | null };
function weekly(rows: ProgramUseDay[]): Week[] {
  const by = new Map<number, ProgramUseDay[]>();
  for (const r of rows) by.set(Math.floor(r.age_days / 7), [...(by.get(Math.floor(r.age_days / 7)) ?? []), r]);
  const ratio = (xs: ProgramUseDay[], f: (r: ProgramUseDay) => number | null, m: number) => {
    const ok = xs.filter((r) => f(r) != null && r.bird_count);
    return ok.length ? (ok.reduce((a, r) => a + f(r)!, 0) / ok.reduce((a, r) => a + r.bird_count!, 0)) * m : null;
  };
  return [...by].sort((a, b) => a[0] - b[0]).map(([week, xs]) => {
    const dead = xs.filter((r) => r.mortality != null), first = xs.find((r) => r.bird_count), eggs = xs.filter((r) => r.egg_weight);
    return { week, stage: xs[xs.length - 1].stage, birds: [...xs].reverse().find((r) => r.bird_count)?.bird_count ?? null, lay: ratio(xs, (r) => r.total_eggs, 100),
      mort: dead.length && first ? (dead.reduce((a, r) => a + r.mortality!, 0) / first.bird_count!) * 100 : null,
      feed: ratio(xs, (r) => r.feed_kg as number | null, 1000), water: ratio(xs, (r) => r.water_l as number | null, 1000), egg: eggs.length ? eggs.reduce((a, r) => a + r.egg_weight!, 0) / eggs.length : null };
  });
}

function Days({ token, rec }: { token: string; rec: ProgramUseRecord }) {
  const t = useT();
  const [d, setD] = useState<{ rows: ProgramUseDay[]; fields: string[] } | null>(null);
  const [m, setM] = useState<"lay" | "mort" | "feed" | "water" | "egg">("lay");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { programUseApi.days(token, rec.id).then(setD, (e) => setErr((e as Error).message)); }, [token, rec.id]);
  const ws = useMemo(() => weekly(d?.rows ?? []), [d]);
  if (err) return <p className="pd-err">{err}</p>;
  if (!d) return <div className="sk" style={{ height: 240 }} />;
  if (!d.rows.length) return <p className="cs-empty">{t("보관한 생산일보가 없습니다. 농장이 일일 기록을 넣으면 저절로 쌓입니다.")}</p>;
  const METRIC = { lay: [t("산란율"), "%"], mort: [t("주간 폐사율"), "%"], feed: [t("수당 사료"), "g"], water: [t("수당 음수"), "mL"], egg: [t("난중"), "g"] } as const;
  const shown = (Object.keys(METRIC) as (typeof m)[]).filter((x) => ws.some((w) => w[x] != null));
  const cur = shown.includes(m) ? m : shown[0];
  const f = (v: number | null, g = 1) => (v == null ? "–" : v.toFixed(g));
  return (
    <>
      <div className="pu-daytools">
        {shown.length > 0 && <div className="seg" role="group" aria-label={t("지표")}>{shown.map((x) => <button key={x} type="button" aria-pressed={cur === x} onClick={() => setM(x)}>{METRIC[x][0]}</button>)}</div>}
        <button type="button" className="ln-ghost" onClick={() => { const c = dayTable(d.rows, d.fields, t); saveCsv(`${t("생산일보")}_${rec.code ?? rec.farm}.csv`, [c.head, ...c.body]); }}>{t("생산일보 내려받기")}</button>
      </div>
      {cur && ws.length > 1 && <LineChart dates={ws.map((w) => String(w.week))} series={[{ id: cur, name: METRIC[cur][0], values: ws.map((w) => w[cur]) }]} height={220} unit={METRIC[cur][1]} fmtDate={(w) => t("{n}주", { n: w })} label={METRIC[cur][0]} />}
      <div className="pu-scroll">
        <table className="ad-table">
          <thead><tr><th>{t("주령")}</th><th>{t("구분")}</th><th className="num">{t("수수")}</th><th className="num">{t("산란율")}</th><th className="num">{t("주간 폐사율")}</th><th className="num">{t("수당 사료")}</th><th className="num">{t("수당 음수")}</th><th className="num">{t("난중")}</th></tr></thead>
          <tbody>{ws.map((w) => <tr key={w.week}><td>{t("{n}주", { n: w.week })}</td><td>{w.stage === "rearing" ? t("육성") : t("산란")}</td><td className="num">{w.birds?.toLocaleString() ?? "–"}</td><td className="num">{f(w.lay)}</td><td className="num">{f(w.mort, 2)}</td><td className="num">{f(w.feed, 0)}</td><td className="num">{f(w.water, 0)}</td><td className="num">{f(w.egg)}</td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

export default function ProgramUse({ token, programs, flash }: { token: string; programs: ProgramSummary[]; flash: (m: string) => void }) {
  const t = useT();
  const lang = useLang();
  const sl = useStateLabel();
  const ot = useOriginText();
  const [getting, setGetting] = useState(0);
  const ll = useLineState();
  const [d, setD] = useState<ProgramUseList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [only, setOnly] = useState<State | null>(null);
  const [sel, setSel] = useState<number[]>([]);
  const [edit, setEdit] = useState<ProgramUseFlock[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [who, setWho] = useState<"all" | "now" | "left">("all");
  const [prog, setProg] = useState("");
  const load = useCallback(() => { programUseApi.list(token).then(setD, (e) => setErr((e as Error).message)); }, [token]);
  useEffect(load, [load, lang]);
  const names = useMemo(() => [...new Set((d?.records ?? []).flatMap((r) => r.programs))].sort(), [d]);
  if (err) return <p className="warn warn-error">{err}</p>;
  if (!d) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const n = (s: State) => d.flocks.filter((f) => f.state === s).length;
  const shown = d.flocks.filter((f) => !only || f.state === only);
  const recs = d.records.filter((r) => (who === "all" || (who === "left") === !!r.left_on) && (!prog || r.programs.includes(prog)));
  const flockCsv = () => saveCsv(`${t("프로그램 적용 기록")}_${d.today}.csv`, [
    [t("농장"), t("지역"), t("계군번호"), t("계사"), t("품종"), t("입추일"), t("입추 수수"), t("종료일"), t("적용 여부"), t("프로그램"), t("날짜가 된 접종"), t("접종함"), t("평균 산란율"), t("최고 산란율 (7일)"), t("컨설팅 종료일")],
    ...recs.map((r) => [r.farm, r.region, r.code, r.houses.join(" > "), r.breed, r.placed_on, r.placed_count, r.closed_on, sl(r.state), r.programs.join(" > "), r.due, r.done, r.lay?.avg_lay, r.lay?.peak7_lay, r.left_on]),
  ]);
  const lineCsv = async () => {
    try {
      const { rows } = await programUseApi.lines(token);
      saveCsv(`${t("접종 내역")}_${d.today}.csv`, [
        [t("농장"), t("계군번호"), t("품종"), t("입추일"), t("프로그램"), t("예정 일령"), t("예정일"), t("백신"), t("종류"), t("질병"), t("경로"), t("용량"), t("접종일"), t("접종 일령"), t("수수"), t("로트"), t("상태")],
        ...rows.map((x) => [x.farm, x.code, x.breed, x.placed_on, x.program, x.planned_age, x.planned_on, x.vaccine, x.kind ? label(KINDS, x.kind) : "", diseasesText(x.components), x.route ? label(ROUTES, x.route) : "", x.dose, x.date, x.age, x.birds, x.lot, ll(x.status)]),
      ]);
    } catch (e) {
      flash((e as Error).message);
    }
  };
  const dayCsv = async () => {
    const list = recs.filter((r) => r.days);
    try {
      const all: { r: ProgramUseRecord; d: { rows: ProgramUseDay[]; fields: string[] } }[] = [];
      for (const [i, r] of list.entries()) {
        setGetting(i + 1);
        all.push({ r, d: await programUseApi.days(token, r.id) });
      }
      const fields = Object.keys({ ...FIELD, ...Object.fromEntries(Object.keys(GRADE_LABEL).map((g) => [`egg_${g}`, 1])) }).filter((x) => all.some((a) => a.d.fields.includes(x)));
      saveCsv(`${t("생산일보")}_${d.today}.csv`, [[t("농장"), t("계군번호"), t("프로그램"), ...dayTable([], fields, t).head], ...all.flatMap(({ r, d: x }) => dayTable(x.rows, fields, t).body.map((row) => [r.farm, r.code, r.programs.join(" > "), ...row]))]);
    } catch (e) {
      flash((e as Error).message);
    }
    setGetting(0);
  };
  return (
    <div className="pu">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{t("지금 계군")}</h2>
            <span className="cs-muted">{t("계군마다 프로그램을 적용하고 있는지 적어 둡니다. 여러 계군을 골라 한 번에 적을 수 있습니다.")}</span>
          </div>
          {sel.length > 0 && <button type="button" className="btn-primary" onClick={() => setEdit(d.flocks.filter((f) => sel.includes(f.flock_id)))}>{t("고른 계군 {n}개 기록", { n: sel.length })}</button>}
        </div>
        <div className="pu-chips" role="group" aria-label={t("적용 여부로 거르기")}>
          <button type="button" aria-pressed={!only} onClick={() => setOnly(null)}>{t("전체")} <b>{d.flocks.length}</b></button>
          {STATES.map((s) => <button key={s} type="button" className={`is-${s}`} aria-pressed={only === s} onClick={() => setOnly(only === s ? null : s)}>{sl(s)} <b>{n(s)}</b></button>)}
        </div>
        {!shown.length ? <p className="cs-empty">{t("해당하는 계군이 없습니다")}</p> : (
          <div className="pu-scroll">
            <table className="ad-table pu-now">
              <thead><tr><th aria-label={t("고르기")} /><th>{t("농장")}</th><th>{t("동")}</th><th>{t("계군")}</th><th>{t("적용 여부")}</th><th>{t("프로그램")}</th><th /></tr></thead>
              <tbody>
                {shown.map((f, i) => (
                  <tr key={f.flock_id}>
                    <td><input type="checkbox" checked={sel.includes(f.flock_id)} aria-label={t("{f} {h} 고르기", { f: f.farm, h: f.house ?? "" })} onChange={(e) => setSel((x) => (e.target.checked ? [...x, f.flock_id] : x.filter((y) => y !== f.flock_id)))} /></td>
                    <td className="strong">{shown[i - 1]?.farm === f.farm ? "" : f.farm}</td>
                    <td>{f.house ?? "–"}</td>
                    <td>{f.code ?? "–"}<small>{ageOf(f.age_days)}</small></td>
                    <td><span className={`pu-tag is-${f.state}`}>{sl(f.state)}</span></td>
                    <td>{f.label ?? f.origin?.label ? <a href={`/vaccination/?flock=${f.flock_id}`}>{f.label ?? f.origin?.label}</a> : "–"}{f.origin && <small>{ot(f.origin)}</small>}{f.since && <small>{t("{d}부터", { d: f.since })}{f.reason ? `, ${f.reason}` : ""}</small>}</td>
                    <td><button type="button" className="ln-ghost" onClick={() => setEdit([f])}>{f.state === "unset" ? t("기록하기") : t("바꾸기")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{t("보관 기록")}</h2>
            <span className="cs-muted">{t("프로그램을 적용한 계군의 일정, 실제 접종, 육성부터의 생산일보를 따로 보관합니다. 농장이 컨설팅 대상에서 빠져도 그날까지의 내용이 남습니다.")}</span>
          </div>
          <div className="pu-tools">
            <button type="button" className="ln-ghost" disabled={!recs.length} onClick={flockCsv}>{t("계군별 내려받기")}</button>
            <button type="button" className="ln-ghost" disabled={!d.records.length} onClick={lineCsv}>{t("접종 내역 내려받기")}</button>
            <button type="button" className="ln-ghost" disabled={!!getting || !recs.some((r) => r.days)} onClick={dayCsv}>{getting ? t("모으는 중 {n}", { n: getting }) : t("생산일보 내려받기")}</button>
          </div>
        </div>
        <div className="pu-filter">
          <div className="seg" role="group" aria-label={t("농장")}>
            {([["all", t("전체")], ["now", t("컨설팅 중")], ["left", t("빠진 농장")]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)}>{l}</button>)}
          </div>
          {names.length > 1 && (
            <select value={prog} onChange={(e) => setProg(e.target.value)} aria-label={t("프로그램")}>
              <option value="">{t("모든 프로그램")}</option>
              {names.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          )}
        </div>
        {!recs.length ? <p className="cs-empty">{d.records.length ? t("해당하는 기록이 없습니다") : t("아직 보관한 기록이 없습니다. 계군에 프로그램을 적용하거나 접종을 기록하면 저절로 쌓입니다.")}</p> : (
          <div className="pu-scroll">
            <table className="ad-table">
              <thead><tr><th>{t("농장")}</th><th>{t("계군")}</th><th>{t("프로그램")}</th><th className="num">{t("접종")}</th><th className="num">{t("생산일보")}</th><th className="num">{t("평균 산란율")}</th><th className="num">{t("최고 (7일)")}</th><th /></tr></thead>
              <tbody>
                {recs.map((r) => (
                  <tr key={r.id}>
                    <td className="strong">{r.farm}{r.left_on && <small className="pu-left">{t("{d} 컨설팅 끝", { d: r.left_on })}</small>}</td>
                    <td>{r.code ?? "–"}<small>{t("입추 {d}", { d: r.placed_on })}{r.closed_on ? `, ${t("{d} 종료", { d: r.closed_on })}` : ""}</small></td>
                    <td>{r.programs.join(" → ") || "–"}{r.origin && <small>{ot(r.origin)}</small>}{r.state === "off" && <small>{t("그 뒤 적용 안 함")}</small>}</td>
                    <td className="num">{r.due ? t("{a}/{b}회", { a: r.done, b: r.due }) : t("{n}회", { n: r.shots })}</td>
                    <td className="num">{r.days ? t("{n}일", { n: r.days.toLocaleString() }) : "–"}</td>
                    <td className="num">{r.lay ? `${r.lay.avg_lay}%` : "–"}</td>
                    <td className="num">{r.lay?.peak7_lay != null ? `${r.lay.peak7_lay}%` : "–"}</td>
                    <td><button type="button" className="ln-ghost" onClick={() => setOpen(r.id)}>{t("내역 보기")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="cs-muted pu-note">{t("접종 칸은 날짜가 된 일정 가운데 접종 기록이 있는 수입니다. 산란율은 계군의 산란 기록 평균입니다. 일보의 메모, 단가와 금액은 보관하지 않습니다.")}</p>
      </section>
      {edit && <Mark token={token} flocks={edit} programs={programs} today={d.today} onClose={() => { setEdit(null); load(); }} onSaved={() => { setEdit(null); setSel([]); load(); flash(t("적용 여부를 기록했습니다")); }} />}
      {open != null && <Detail token={token} id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
