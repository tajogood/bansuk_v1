"use client";

/* 3D 계사 대시보드: 실제 계사를 지금 날씨로 계산해 온도·습도·바람을 보여 주고, 센서와 일일기록에 견주고, 앞으로 이틀의 경고를 낸다. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { barnApi, type BarnAlert, type BarnHouse, type BarnLive, type BarnReading, type Barns } from "@/lib/api";
import { useT } from "@/lib/i18n";
import Barn3D, { type Hover, type Look, type Pin, type Sky } from "../vent/Barn3D";
import { barnOf, quickField, spotsOf, type Field } from "../vent/barn.ts";
import { FULL, legendCss, show, spanOf, tempCss, type Metric } from "../vent/color";
import { TierTable, tierKey, tierOf, tierOptions, tierPins, type TierPick } from "../vent/Tiers";
import { nudge } from "../vent/nudge";
import { useCfd } from "../vent/useCfd";
import BarnEditor from "./BarnEditor";
import { KIND } from "./kinds";
import "@/app/ventilation/ventilation.css";
import "./barn.css";

type T = ReturnType<typeof useT>;
const n0 = (v: number) => Math.round(v).toLocaleString();
const md = (at: string) => `${Number(at.slice(5, 7))}/${Number(at.slice(8, 10))}`;
const hm = (at: string) => at.slice(11, 16);
const cellOf = (f: Field, s: { length: number; width: number; height: number }, x: number, y: number, z: number) => { const c = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n))); return c(x / s.length, f.nx) + f.nx * (c(y / s.height, f.ny) + f.ny * c(z / s.width, f.nz)); };
const isFresh = (r: BarnReading | undefined, at: string) => !!r && Math.abs(Date.parse(at) - Date.parse(r.at)) < 24 * 36e5;

export default function BarnDash({ token, farmId }: { token: string; farmId: number }) {
  const t = useT();
  const [data, setData] = useState<Barns | null>(null);
  const [hid, setHid] = useState<number | null>(null);
  const [lives, setLives] = useState<Record<number, { v: BarnLive; got: number }>>({});
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<number | null>(null); // 편집기에서 처음 볼 차례
  const [entry, setEntry] = useState(false);
  const [at, setAt] = useState<number | null>(null); // null 이면 지금을 따라간다
  const [play, setPlay] = useState(false);
  const [view, setView] = useState<Look["view"]>("heat");
  const [metric, setMetric] = useState<Metric>("temp");
  const [inside, setInside] = useState(false);
  const [walk, setWalk] = useState(0.1);
  const [body, setBody] = useState<Look["body"]>("solid");
  const [tier, setTier] = useState<TierPick>(null);
  const [only, setOnly] = useState<number | null>(null);
  const [fine, setFine] = useState(false);
  const [flat, setFlat] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [tick, setTick] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let on = true;
    setData(null); setLives({}); setErr(null); setHid(null);
    barnApi.list(token, farmId).then((d) => { if (!on) return; setData(d); setHid((d.houses.find((h) => h.layout) ?? d.houses.find((h) => h.flock) ?? d.houses[0])?.id ?? null); }, (e) => on && setErr((e as Error).message));
    return () => { on = false; };
  }, [token, farmId]);
  const load = useCallback((id: number) => barnApi.live(token, farmId, id).then((v) => { setLives((m) => ({ ...m, [id]: { v, got: Date.now() } })); setErr(null); }, (e) => setErr((e as Error).message)), [token, farmId]);
  const house = data?.houses.find((h) => h.id === hid) ?? null;
  // 보는 계사부터, 그다음 다른 계사의 상태를 차례로
  useEffect(() => {
    if (!data || !house) return;
    let on = true;
    (async () => { for (const h of [house, ...data.houses.filter((x) => x.id !== house.id)]) if (on && h.layout) await load(h.id); })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, house?.id, load]);
  useEffect(() => { const a = setInterval(() => setTick((x) => x + 1), 60_000), b = setInterval(() => { if (hid && house?.layout && document.visibilityState === "visible") load(hid); }, 600_000); return () => { clearInterval(a); clearInterval(b); }; }, [hid, house?.layout, load]);
  useEffect(() => { setAt(null); setPlay(false); setOnly(null); setTier(null); setHover(null); }, [hid]);

  const got = hid ? lives[hid] : undefined, live = house?.layout && got ? got.v : null;
  const total = live?.floors[0].run.steps.length ?? 0;
  const nowI = live && got ? Math.min(total - 1, live.now + Math.floor((Date.now() - got.got + tick * 0) / 9e5)) : 0;
  const i = Math.min(at ?? nowI, Math.max(0, total - 1));
  useEffect(() => { if (!play || !total) return; const id = setInterval(() => setAt((x) => ((x ?? nowI) + 1) % total), 180); return () => clearInterval(id); }, [play, total, nowI]);

  const items = house?.layout?.items;
  const spec = useMemo(() => (live ? { ...live.spec, items } : house ? { ...(house.layout?.spec ?? house.start), items } : null), [live, house, items]);
  const shared = live?.shared ?? false;
  const steps = useMemo(() => live?.floors.map((f) => f.run.steps[i]) ?? null, [live, i]);
  const cases = useMemo(() => (steps && shared ? steps.slice(0, 1) : steps), [steps, shared]);
  const barn = useMemo(() => (spec ? barnOf(shared ? spec : { ...spec, floors: 1 }) : null), [spec, shared]);
  const fanMm = data?.fans.find((f) => f.id === spec?.fan_id)?.size_mm ?? 1380;
  const setup = useMemo(() => ({ model: "rng" as const, level: fine ? 1 : 0 }), [fine]);
  const cfd = useCfd(spec, play || flat || !live?.has_flock ? null : cases, fanMm, setup);
  const key = cfd.reports.map((r) => (r ? r.progress : -1)).join(), solved = cfd.reports.length > 0 && cfd.reports.every((r) => r?.done);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scene = useMemo(() => cases?.map((s, f) => { const F = (!play && cfd.reports[f]?.field) || null; return { step: s, ...(F && barn ? nudge(F, barn, live?.fit, i) : { field: F ?? quickField(s), shift: 0 }) }; }) ?? [], [cases, key, play, barn, live, i]);
  const fitted = !!live?.fit && (Object.keys(live.fit.params).length > 0 || live.fit.sensors.length > 0);
  const range = useMemo(() => (scene.length ? spanOf(scene.filter((_, f) => only === null || shared || f === only).map((x) => x.field), metric) : null), [scene, metric, only, shared]);
  const look = useMemo<Look>(() => ({ view, metric, plane: "cross", pos: 0.5, solid: "fog", dense: 0.42, wind: true, range, body, inside, walk, tier }), [view, metric, range, body, inside, walk, tier]);
  const step = steps?.[only ?? 0] ?? null, when = step?.at ?? "";
  const wx = useMemo(() => { if (!live || !when) return null; const k = live.weather.findIndex((w) => w.at.slice(0, 13) === when.slice(0, 13)); return live.weather[Math.max(0, k)]; }, [live, when]);
  const sky = useMemo<Sky | undefined>(() => (wx ? { hour: Number(when.slice(11, 13)) + Number(when.slice(14, 16)) / 60, sun: wx.sun, rain: wx.rain ?? 0, snow: wx.snow ?? 0 } : { hour: 12, sun: 300, rain: 0, snow: 0 }), [wx, when]);

  const sensors = useMemo(() => (items ?? []).filter((x) => x.kind === "sensor"), [items]);
  const reads = live?.readings ?? house?.readings ?? {};
  const names = useMemo(() => new Map((items ?? []).map((x) => [x.id, x.name || t(KIND[x.kind].name)])), [items, t]);
  const near = at === null || (!!live && Math.abs(i - nowI) <= 4); // 지금을 볼 때만 잰 값을 앞세운다
  const calcAt = useCallback((x: number, y: number, z: number, q: number) => { const s = scene[shared ? 0 : Math.min(q, scene.length - 1)]; if (!s || !barn) return null; const c = cellOf(s.field, barn, x, y + (shared ? q * barn.height / barn.levels : 0), z); return { t: s.field.temp[c], rh: s.field.rh[c], v: s.field.speed[c], co2: s.field.co2[c], real: s.field.real }; }, [scene, shared, barn]);
  const bad = useMemo(() => new Map([...(live?.alerts ?? [])].reverse().filter((a) => a.sensor).map((a) => [a.sensor!, a.level] as const)), [live]);
  const pins = useMemo<Pin[]>(() => {
    if (!barn) return [];
    const out: Pin[] = sensors.map((x) => {
      const c = calcAt(x.x, x.y, x.z, x.q), r = reads[x.id], on = near && isFresh(r, when) && r.temp !== null, v = on ? r.temp : c?.t;
      return { id: x.id, f: shared ? 0 : x.q, x: x.x, y: x.y + 0.5 + (shared ? (x.q * barn.height) / barn.levels : 0), z: x.z, node: <span className={`b3-pin${on ? " is-read" : ""}${on && bad.has(x.id) ? ` lv-${bad.get(x.id)}` : ""}`}><i style={{ background: v != null ? tempCss(v) : undefined }} /><b>{v != null ? `${v.toFixed(1)}℃` : "–"}</b><small>{names.get(x.id)} · {on ? t("잰 값") : t("계산")}</small></span> };
    });
    // 닭 높이에서 가장 추운 곳과 더운 곳
    const ends: { lo: [number, Pin] | null; hi: [number, Pin] | null } = { lo: null, hi: null };
    scene.forEach((s, f) => {
      if (!s.field.real || play || metric !== "temp" || (only !== null && !shared && f !== only)) return;
      const F = s.field; let lo = Infinity, hi = -Infinity, a = 0, b = 0;
      for (let k = 0, c = 0; k < F.nz; k++) for (let j = 0; j < F.ny; j++) for (let n = 0; n < F.nx; n++, c++) { if (n < F.nx * 0.06 || n > F.nx * 0.94 || j > F.ny * 0.7 || k < F.nz * 0.1 || k > F.nz * 0.9) continue; if (F.temp[c] < lo) { lo = F.temp[c]; a = c; } if (F.temp[c] > hi) { hi = F.temp[c]; b = c; } }
      if (hi - lo < 2) return;
      const pos = (c: number) => ({ x: (((c % F.nx) + 0.5) / F.nx) * barn.length, y: (((Math.floor(c / F.nx) % F.ny) + 0.5) / F.ny) * barn.height, z: ((Math.floor(c / F.nx / F.ny) + 0.5) / F.nz) * barn.width });
      const A: Pin = { id: "lo", f, ...pos(a), node: <span className="b3-pin is-spot is-lo">{t("가장 추운 곳 {v}℃", { v: lo.toFixed(1) })}</span> }, B: Pin = { id: "hi", f, ...pos(b), node: <span className="b3-pin is-spot is-hi">{t("가장 더운 곳 {v}℃", { v: hi.toFixed(1) })}</span> };
      if (!ends.lo || lo < ends.lo[0]) ends.lo = [lo, A];
      if (!ends.hi || hi > ends.hi[0]) ends.hi = [hi, B];
    });
    if (!inside) for (const e of [ends.lo, ends.hi]) if (e) out.push(e[1]);
    if (inside) out.push(...tierPins(t, barn, walk, shared ? 0 : only ?? 0, shared ? only ?? 0 : 0, tier));
    return out;
  }, [barn, sensors, calcAt, reads, near, when, shared, bad, names, scene, play, metric, only, t, inside, walk, tier]);

  if (err && !data) return <p className="warn warn-error">{err}</p>;
  if (!data) return <div className="bh-skeleton" style={{ height: 560, borderRadius: 18 }} />;
  if (!data.houses.length || !house || !spec || !barn) return <section className="panel bd-empty"><p>{t("등록된 계사가 없습니다. 설정에서 계사를 먼저 만들어 주세요.")}</p></section>;

  const saved = async () => { setEdit(null); setEntry(false); const d = await barnApi.list(token, farmId).catch(() => null); if (d) { setLives((m) => { const n = { ...m }; delete n[house.id]; return n; }); setData(d); } };
  const layout = house.layout, alerts = live?.alerts ?? [], hours = live ? Math.round((i - nowI) / 4) : 0, waiting = !!layout && !live;
  const progress = cfd.reports.length ? Math.round((cfd.reports.reduce((a, r) => a + (r?.progress ?? 0), 0) / cfd.reports.length) * 100) : 0;
  const raw = step && solved && !play ? cfd.reports[shared ? 0 : only ?? 0]!.floors[shared ? only ?? 0 : 0]?.[2] : undefined;
  const mean = raw !== undefined ? raw + (scene[shared ? 0 : only ?? 0]?.shift ?? 0) : step?.mean;
  const goto = (iso?: string) => { if (!live || !iso) return; const k = live.floors[0].run.steps.findIndex((s) => s.at >= iso.slice(0, 16)); if (k >= 0) { setPlay(false); setAt(k); } };
  const night = sky ? Math.max(0, Math.min(1, sky.sun / 450)) : 0.5;
  const placeholder = [{ step: { ...EMPTY }, field: quickField(EMPTY) }];

  return (
    <div className="bd" ref={wrap}>
      <div className="bd-houses" role="group" aria-label={t("계사")}>
        {data.houses.map((h) => { const l = lives[h.id]?.v, w = l?.alerts[0]?.level, s = l?.floors[0].run.steps[l.now]; return (
          <button key={h.id} type="button" aria-pressed={h.id === hid} onClick={() => setHid(h.id)}>
            <i className={`bd-dot${!h.layout ? " is-none" : w ? ` lv-${w}` : l ? " is-ok" : ""}`} />
            <span><b>{h.name}</b><small>{!h.layout ? t("아직 안 만듦") : s ? (l!.has_flock ? `${(h.id === hid && near && mean != null ? mean : s.mean).toFixed(1)}℃` : t("빈 계사")) : t("계산 중")}</small></span>
          </button>
        ); })}
        <span className="bd-gap" />
        {layout && house.can_input && sensors.length > 0 && <button type="button" className="btn-ghost" onClick={() => setEntry(true)}>{t("센서 값 넣기")}</button>}
        {layout && data.can_edit && <button type="button" className="btn-ghost" onClick={() => setEdit(0)}>{t("계사 고치기")}</button>}
      </div>
      {err && <p className="warn warn-error">{err}</p>}

      <div className="bd-main">
        <div className="bd-stage" style={{ background: `linear-gradient(180deg, hsl(206 ${30 + night * 20}% ${9 + night * 17}%) 0%, hsl(190 28% ${10 + night * 10}%) 55%, hsl(170 22% 11%) 100%)` }}>
          {flat ? <p className="bd-flat">{t("이 기기에서는 3D 그림을 그리지 못합니다.")}</p> : (
            <Barn3D sky={sky} pins={live ? pins : undefined} onHover={live ? setHover : undefined} playing={live?.has_flock ? play || cfd.failed : false} spec={barn} floors={scene.length && live?.has_flock ? scene : placeholder.concat(Array((shared ? 1 : spec.floors) - 1).fill(placeholder[0]))} only={!shared && only !== null ? only : null} fanMm={fanMm} look={look} onFail={() => setFlat(true)} label={t("{n} 3D 그림", { n: house.name })} />
          )}
          {!layout && (
            <div className="bd-cta">
              <h2>{t("{n}을 3D로 만들어 보세요", { n: house.name })}</h2>
              <p>{t("크기와 케이지, 팬, 센서 자리를 정하면 지금 날씨로 계사 안 온도와 바람을 보여 주고, 위험한 때를 미리 알려 줍니다.")}</p>
              {data.can_edit ? <button type="button" className="btn-primary" onClick={() => setEdit(0)}>{t("계사 만들기")}</button> : <p>{t("농장주나 관리인이 만들 수 있습니다.")}</p>}
            </div>
          )}
          {waiting && !err && <div className="bd-wait" role="status">{t("지금 날씨로 계산하고 있습니다")}</div>}
          {live && step && wx && (
            <>
              <div className="bd-hud bd-out">
                <small>{t("바깥")} · {md(when)} {hm(when)}</small>
                <strong>{step.out.toFixed(1)}<em>℃</em></strong>
                <p>{weatherName(t, wx, sky!.hour)}</p>
                <dl><div><dt>{t("습도")}</dt><dd>{step.out_rh}%</dd></div><div><dt>{t("바람")}</dt><dd>{wx.wind.toFixed(1)}m/s</dd></div>{!!(wx.rain || wx.snow) && <div><dt>{wx.snow ? t("눈") : t("비")}</dt><dd>{wx.snow ? `${wx.snow.toFixed(1)}cm/h` : `${wx.rain!.toFixed(1)}mm/h`}</dd></div>}</dl>
              </div>
              {live.has_flock ? (
                <div className="bd-hud bd-in">
                  <small>{fitted ? t("계사 안 평균 (실측 반영)") : t("계사 안 평균 (계산)")}</small>
                  <strong style={{ color: tempCss(mean!) }}>{mean!.toFixed(1)}<em>℃</em></strong>
                  <dl>
                    <div><dt>{t("습도")}</dt><dd className={step.rh > spec.rh_max ? "is-bad" : undefined}>{step.rh}%</dd></div>
                    <div><dt>CO₂</dt><dd className={step.co2 > spec.co2_max ? "is-bad" : undefined}>{n0(step.co2)}<em>ppm</em></dd></div>
                    <div><dt>{t("암모니아")}</dt><dd>{step.nh3.toFixed(0)}<em>ppm</em></dd></div>
                    <div><dt>{t("풍속")}</dt><dd>{step.v.toFixed(1)}<em>m/s</em></dd></div>
                    <div><dt>{t("도는 팬")}</dt><dd>{fansText(t, step.fans)}</dd></div>
                    <div><dt>{t("정압")}</dt><dd>{step.dp.toFixed(0)}<em>Pa</em></dd></div>
                  </dl>
                </div>
              ) : <div className="bd-hud bd-in"><small>{t("계사 안")}</small><p>{t("지금 닭이 없는 계사라 계산하지 않습니다.")}</p></div>}
              <div className="bd-bottom">
              <div className="bd-tools">
                <Seg label={t("보기 방식")} v={view} on={setView} list={[["heat", t("히트맵")], ["flow", t("공기 흐름")]]} />
                <Seg label={t("색으로 볼 값")} v={metric} on={setMetric} list={[["temp", t("온도")], ["rh", t("습도")], ["speed", t("풍속")], ["co2", "CO₂"]]} />
                <Seg label={t("보는 자리")} v={inside ? "in" : "out"} on={(v) => setInside(v === "in")} list={[["out", t("밖에서")], ["in", t("통로에서")]]} />
                <Seg label={t("구조물")} v={body} on={setBody} list={[["solid", t("구조물")], ["faint", t("흐리게")], ["off", t("끄기")]]} />
                {spec.housing === "cage" && live.has_flock && <Seg label={t("보는 케이지 층")} v={tierKey(tier)} on={(v) => setTier(tierOf(v))} list={tierOptions(t, spec.tiers)} />}
                <button type="button" aria-pressed={fine} onClick={() => setFine(!fine)} title={t("칸을 더 잘게 나눠 풉니다. 몇 분 걸릴 수 있습니다.")}>{t("정밀 계산")}</button>
                <button type="button" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : wrap.current?.requestFullscreen?.())}>{t("전체 화면")}</button>
              </div>
              <div className="bd-aux">
              {inside && <label className="bd-walk"><span>{t("통로에서 선 자리")}</span><input type="range" min={0} max={100} value={Math.round(walk * 100)} onChange={(e) => setWalk(Number(e.target.value) / 100)} /></label>}
              {live.has_flock && <div className="bd-legend"><i style={{ background: legendCss(metric, range) }} /><p>{[0, 0.5, 1].map((p) => { const [a, b] = range ?? FULL[metric]; return <span key={p}>{show(metric, a + (b - a) * p)}</span>; })}</p></div>}
              </div>
              </div>
              {live.has_flock && !solved && !play && !cfd.failed && <div className="bd-load" role="status"><b>{t("공기 흐름 계산 중")} {progress}%</b><progress max={100} value={progress} /></div>}
              {hover && <HoverCard t={t} h={hover} live={live} spec={spec} barn={barn} field={scene[shared ? 0 : hover.f]?.field} step={steps![shared ? 0 : hover.f]} fanMm={fanMm} fanName={data.fans.find((f) => f.id === spec.fan_id)?.name ?? ""} reads={reads} names={names} />}
            </>
          )}
        </div>

        {live && step && (
          <div className="bd-time">
            <button type="button" className="bd-play" disabled={!play && !solved && !cfd.failed && !flat} onClick={() => setPlay(!play)} aria-label={play ? t("멈춤") : t("시간 흘려 보기")} title={!play && !solved ? t("공기 흐름 계산이 끝나면 누를 수 있습니다") : undefined}>{play ? "❚❚" : "▶"}</button>
            <Timeline t={t} live={live} floor={only ?? 0} i={i} now={nowI} comfort={house.kind === "rearing" ? null : data.comfort} onI={(k) => { setPlay(false); setAt(k); }} />
            <div className="bd-when"><b>{md(when)} {hm(when)}</b><small>{hours === 0 ? t("지금") : hours > 0 ? t("{n}시간 뒤", { n: hours }) : t("{n}시간 전", { n: -hours })}</small>{at !== null && <button type="button" onClick={() => { setPlay(false); setAt(null); }}>{t("지금으로")}</button>}</div>
          </div>
        )}
      </div>

      {live && (
        <div className="bd-cards">
          <section className="panel">
            <h2>{t("앞으로 이틀 경고")} {alerts.length > 0 && <small>{t("{n}건", { n: alerts.length })}</small>}</h2>
            {!live.has_flock ? <p className="bd-quiet">{t("닭이 없는 계사는 경고를 내지 않습니다.")}</p> : alerts.length === 0 ? <p className="bd-quiet is-ok">{t("지금 예보로는 걱정할 때가 없습니다.")}</p> : (
              <ul className="bd-alerts">{alerts.map((a, k) => { const [h, d] = say(t, a, names); return <li key={k} className={`lv-${a.level}`}><button type="button" onClick={() => goto(a.peak_at ?? a.at)}><b>{h}</b><span>{d}</span></button></li>; })}</ul>
            )}
            {live.weather_warnings.length > 0 && <><h3>{t("날씨 주의")}</h3><ul className="bd-alerts">{live.weather_warnings.slice(0, 4).map((w, k) => <li key={k} className={`lv-${w.level}`}><div><b>{w.title}</b><span>{w.start === w.end ? md(w.start) : `${md(w.start)}~${md(w.end)}`}{w.guidance[0] ? ` · ${w.guidance[0]}` : ""}</span></div></li>)}</ul></>}
            <p className="bd-foot">{live.weather_source === "hourly" ? t("시간별 예보로 계산했습니다.") : t("하루 최저·최고 기온으로 시간대 흐름을 그려 계산했습니다.")} {t("쾌적 범위 {a}~{b}℃는 농촌진흥청 기준입니다.", { a: data.comfort[0], b: data.comfort[1] })}</p>
          </section>
          {barn.housing === "cage" && live.has_flock && <section className="panel vt-tierpanel"><h2>{t("케이지 층별")}</h2>{scene[shared ? 0 : only ?? 0]?.field.real ? <TierTable barn={barn} field={scene[shared ? 0 : only ?? 0].field} storey={shared ? only ?? 0 : 0} pick={tier} onPick={setTier} /> : <p className="bd-quiet">{t("공기 흐름 계산이 끝나면 층마다 온도와 바람이 나옵니다.")}</p>}</section>}
          <section className="panel">
            <h2>{t("센서")}</h2>
            {sensors.length === 0 ? <p className="bd-quiet">{t("계사 고치기에서 센서 자리를 정하고 잰 값을 넣으면 그 값에 맞춰 계산합니다.")}</p> : (
              <table className="bd-sensors"><thead><tr><th>{t("센서")}</th><th>{t("잰 값")}</th><th>{t("반영 전 계산")}</th><th>{t("반영한 계산")}</th></tr></thead><tbody>
                {sensors.map((x) => { const r = reads[x.id], f = live.fit?.sensors.find((q) => q.id === x.id && q.at !== null); return <tr key={x.id} className={bad.has(x.id) ? `lv-${bad.get(x.id)}` : undefined}><th scope="row">{names.get(x.id)}</th><td>{r ? <><b>{r.temp != null ? `${r.temp.toFixed(1)}℃` : "–"}</b>{r.rh != null ? ` ${Math.round(r.rh)}%` : ""}<small>{md(r.at)} {hm(r.at)}</small></> : <span className="bd-none">{t("없음")}</span>}</td><td>{f?.before != null ? `${f.before.toFixed(1)}℃` : "–"}</td><td>{live.fit?.excluded.includes(x.id) ? t("뺌") : f?.after != null ? `${f.after.toFixed(1)}℃` : "–"}</td></tr>; })}
              </tbody></table>
            )}
            {live.has_flock && sensors.length > 0 && <FitNote t={t} live={live} names={names} />}
            {house.can_input && sensors.length > 0 && <button type="button" className="btn-ghost" onClick={() => setEntry(true)}>{t("센서 값 넣기")}</button>}
          </section>
          <section className="panel">
            <h2>{t("일일기록과 비교")}</h2>
            <Record t={t} live={live} house={house} names={names} onSet={data.can_edit ? () => setEdit(3) : undefined} />
            <dl className="bd-flock">{house.flock && <div><dt>{t("일령")}</dt><dd>{t("{n}일", { n: house.flock.age_days })}</dd></div>}{live.has_flock && <div><dt>{t("수수")}</dt><dd>{n0(live.spec.floor_birds ? live.spec.floor_birds.reduce((a, b) => a + b, 0) : live.spec.birds * live.spec.floors)}</dd></div>}{live.has_flock && <div><dt>{t("체중")}</dt><dd>{live.spec.weight_kg}kg</dd></div>}</dl>
          </section>
        </div>
      )}
      {edit !== null && <BarnEditor key={house.id} first={edit} token={token} farmId={farmId} house={house} data={data} onClose={() => setEdit(null)} onSaved={saved} />}
      {entry && <Entry t={t} token={token} farmId={farmId} house={house} names={names} onClose={() => setEntry(false)} onSaved={saved} />}
    </div>
  );
}

const EMPTY = { at: "", out: 0, out_rh: 0, zones: [], cells: Array<number>(72).fill(20), cells_rh: Array<number>(72).fill(60), layers: [], mean: 20, lo: 20, hi: 20, tmin: 20, tmax: 20, et: 20, rh: 60, rh_max: 60, co2: 1000, nh3: 0, arc: 0, fans: 0, opening: 0, dp: 0, q: 0, v: 0, kw: 0, pad: false, end: false, bc: [] };
const fansText = (t: T, n: number) => (n > 0 && n < 1 ? t("1대 타이머 {p}%", { p: Math.round(n * 100) }) : n % 1 ? t("{n}대 + 1대 타이머 {p}%", { n: Math.floor(n), p: Math.round((n % 1) * 100) }) : t("{n}대", { n }));

function weatherName(t: T, w: { rain?: number; snow?: number; cloud?: number | null; sun: number }, hour: number) {
  if (w.snow && w.snow > 0.02) return t("눈");
  if (w.rain && w.rain > 0.05) return t("비");
  if (w.cloud == null) return hour < 6 || hour > 19 ? t("밤") : t("낮");
  return w.cloud > 80 ? t("흐림") : w.cloud > 40 ? t("구름 조금") : t("맑음");
}

/** 잰 값을 어떻게 반영했는지 */
function FitNote({ t, live, names }: { t: T; live: BarnLive; names: Map<string, string> }) {
  const f = live.fit;
  if (!f) return <p className="bd-quiet">{t("어제부터 잰 값이 있으면 계사 전체를 그 값에 맞춰 다시 계산합니다.")}</p>;
  const p = f.params, seen = [
    p.target && t("실제 설정 온도 {v}℃", { v: p.target.to.toFixed(1) }), p.fan_condition && t("팬 성능 {v}%", { v: Math.round(p.fan_condition.to) }),
    p.co2_max && t("최소 환기 {v}%", { v: Math.round(((p.co2_max.from - 420) / (p.co2_max.to - 420)) * 100) }), p.heat_adj && t("닭이 내는 열 {v}%", { v: Math.round(p.heat_adj.to) }), p.leak_k && t("틈새 바람 {v}배", { v: p.leak_k.to.toFixed(1) }),
  ].filter(Boolean);
  return (
    <>
      <p className="bd-quiet">{f.daily ? t("{d} 일일기록의 온도에 맞춰 계사 전체를 계산했습니다.", { d: md(f.daily.date) }) : t("잰 값에 맞춰 계사 전체를 계산했습니다. 잰 때에서 멀어질수록 예보 계산에 가까워집니다.")}{f.blind !== null && ` ${t("센서를 하나씩 빼고 그 자리를 맞혀 보면 평균 {v}℃ 차이가 납니다.", { v: f.blind.toFixed(1) })}`}</p>
      {seen.length > 0 && <p className="bd-quiet">{t("잰 값으로 짐작한 계사 상태: {x}.", { x: seen.join(", ") })} {t("센서가 적으면 실제 원인은 다를 수 있습니다.")}</p>}
      {f.excluded.length > 0 && <p className="bd-hint">{t("{s} 값은 다른 센서와 너무 달라 계산에서 뺐습니다. 센서나 자리를 확인해 주세요.", { s: f.excluded.map((x) => names.get(x) ?? t("센서")).join(", ") })}</p>}
    </>
  );
}

/** 경고 한 건의 제목과 설명 */
function say(t: T, a: BarnAlert, names: Map<string, string>): [string, string] {
  const w = a.at ? `${md(a.at)} ${hm(a.at)}` : "", p = a.peak_at ? `${md(a.peak_at)} ${hm(a.peak_at)}` : w, v = a.value ?? 0, s = a.sensor ? names.get(a.sensor) ?? t("센서") : "", from = a.now ? t("지금부터") : t("{w}부터", { w }), h = a.hours ?? 0;
  switch (a.code) {
    case "cold": return [t("계사가 {v}℃까지 식습니다", { v: v.toFixed(1) }), t("{from} {h}시간쯤 {l}℃ 아래입니다. 가장 추운 때는 {p}입니다. 밤 환기량을 줄이거나 난방을 준비하세요.", { from, h, l: a.limit!, p })];
    case "hot": return [t("계사가 {v}℃까지 오릅니다", { v: v.toFixed(1) }), t("{from} {h}시간쯤 {l}℃를 넘습니다. 가장 더운 때는 {p}입니다. 팬과 쿨링패드를 점검하세요.", { from, h, l: a.limit!, p })];
    case "co2": return [t("CO₂가 {v}ppm까지 오릅니다", { v: n0(v) }), t("{from} {h}시간쯤 상한 {l}ppm을 넘습니다. 최소 환기량을 늘리세요.", { from, h, l: n0(a.limit!) })];
    case "rh": return [t("습도가 {v}%까지 오릅니다", { v: Math.round(v) }), t("{from} {h}시간쯤 상한 {l}%를 넘습니다. 깔짚과 분뇨가 젖지 않는지 보세요.", { from, h, l: a.limit! })];
    case "drop": return [t("찬 공기가 닭 위로 떨어질 수 있습니다"), t("{from} {h}시간쯤 입기창 바람이 약해 천장을 타지 못합니다. 입기창을 좁혀 정압을 올리세요.", { from, h })];
    case "sensor_cold": return [t("{s} 센서가 {v}℃입니다", { s, v: v.toFixed(1) }), t("{w}에 잰 값이 {l}℃보다 낮습니다.", { w, l: a.limit! })];
    case "sensor_hot": return [t("{s} 센서가 {v}℃입니다", { s, v: v.toFixed(1) }), t("{w}에 잰 값이 {l}℃ 이상입니다.", { w, l: a.limit! })];
    case "sensor_co2": return [t("{s} 센서의 CO₂가 {v}ppm입니다", { s, v: n0(v) }), t("{w}에 잰 값이 상한 {l}ppm을 넘습니다.", { w, l: n0(a.limit!) })];
    default: return [t("{s} 센서 값을 계산에서 뺐습니다", { s }), t("{w}에 잰 {v}℃가 다른 센서와 너무 다릅니다. 센서가 고장 났거나 열풍기, 햇볕 가까이에 있지 않은지 확인하세요.", { w, v: v.toFixed(1) })];
  }
}

function Seg<V extends string>({ label, v, on, list }: { label: string; v: V; on: (v: V) => void; list: [V, string][] }) {
  return <div role="group" aria-label={label}>{list.map(([k, l]) => <button key={k} type="button" aria-pressed={v === k} onClick={() => on(k)}>{l}</button>)}</div>;
}

function Record({ t, live, house, names, onSet }: { onSet?: () => void; t: T; live: BarnLive; house: BarnHouse; names: Map<string, string> }) {
  const r = live.record, o = house.layout!.options;
  if (!r || (r.temp_min === null && r.temp_max === null)) return <p className="bd-quiet">{t("일일기록에 계사 온도가 없습니다.")}{r?.humidity != null ? ` ${t("습도는 {v}% ({d})입니다.", { v: r.humidity, d: md(r.date) })}` : ""}</p>;
  const span = r.temp_min !== null && r.temp_max !== null && r.temp_min !== r.temp_max ? `${r.temp_min}~${r.temp_max}℃` : `${r.temp_max ?? r.temp_min}℃`;
  const mean = { mean: t("센서 여러 개의 평균"), set: t("조절기 설정값"), sensor: t("{s} 센서의 값", { s: o.sensor ? names.get(o.sensor) ?? "" : "" }), unknown: t("뜻을 정하지 않음") }[o.means];
  return (
    <>
      <dl className="bd-rec"><div><dt>{t("기록")} <small>{md(r.date)}</small></dt><dd>{span}</dd></div>{live.compare && <div><dt>{t("계산")}</dt><dd>{live.compare.min}~{live.compare.max}℃</dd></div>}{r.humidity != null && <div><dt>{t("습도")}</dt><dd>{r.humidity}%</dd></div>}</dl>
      <p className="bd-quiet">{t("기록 온도의 뜻: {m}", { m: mean })}. {live.aim !== null ? t("계산의 목표 온도를 {v}℃로 맞췄습니다.", { v: live.aim.toFixed(1) }) : live.compare ? (live.compare.hours < 20 ? t("그날 지금까지 {h}시간의 계산과 견줬습니다.", { h: live.compare.hours }) : "") : t("오래된 기록이라 계산과 견주지 않습니다.")}</p>
      {house.looks_set && o.means !== "set" && <p className="bd-hint">{t("최근 기록의 온도가 날마다 똑같습니다. 잰 값이 아니라 설정값일 수 있습니다.")}</p>}
      {onSet && (o.means === "unknown" || (house.looks_set && o.means !== "set")) && <button type="button" className="btn-ghost bd-set" onClick={onSet}>{t("기록 온도의 뜻 정하기")}</button>}
    </>
  );
}

function HoverCard({ t, h, live, spec, barn, field, step, fanMm, fanName, reads, names }: { t: T; h: Hover; live: BarnLive; spec: BarnLive["spec"]; barn: ReturnType<typeof barnOf>; field?: Field; step: BarnLive["floors"][number]["run"]["steps"][number]; fanMm: number; fanName: string; reads: Record<string, BarnReading>; names: Map<string, string> }) {
  if (!field || !step) return null;
  const c = cellOf(field, barn, h.x, h.y, h.z), here = live.has_flock ? `${field.temp[c].toFixed(1)}℃ · ${Math.round(field.rh[c])}%` : null, rows: [string, string][] = [];
  let title = h.kind === "air" ? t("이 자리 공기") : h.kind === "inlet" ? (h.i ? t("앞쪽 입기구") : t("측벽 입기창")) : (h.id && names.get(h.id)) || t(KIND[h.kind].name);
  if (h.kind === "fan") {
    const on = Math.ceil(step.fans), part = step.fans % 1, all = spotsOf(barn, fanMm).length;
    title = t("환기팬 {n}번", { n: (h.i ?? 0) + 1 });
    rows.push([t("상태"), h.i! < on ? (h.i === on - 1 && part > 0 ? t("타이머 {p}%", { p: Math.round(part * 100) }) : t("도는 중")) : t("멈춤, 셔터 닫힘")], [t("모델"), fanName]);
    if (h.i! < on && step.fans > 0) rows.push([t("풍량"), `${n0(step.q / step.fans)}㎥/h`]);
    rows.push([t("전체"), t("{a}/{b}대", { a: on, b: all })]);
  } else if (h.kind === "inlet") {
    const uses = h.i ? step.end : !step.end;
    rows.push([t("상태"), uses && step.fans > 0 ? t("열림 {p}%", { p: Math.round(step.opening) }) : t("닫힘")], [t("들어오는 공기"), `${step.out.toFixed(1)}℃ · ${step.out_rh}%`]);
    if (h.i && spec.pad_area > 0) rows.push([t("쿨링패드"), step.pad ? t("켜짐") : t("꺼짐")]);
  } else if (h.kind === "cage") {
    title = `${(h.id && names.get(h.id) !== t(KIND.cage.name) && names.get(h.id)) || t("{n}번째 줄", { n: h.r! + 1 })} · ${t("케이지 {n}층", { n: h.t! + 1 })}`;
    // 그 줄 그 단을 앞에서 뒤까지
    const v: number[] = []; for (let k = 0; k < 24; k++) v.push(field.temp[cellOf(field, barn, ((k + 0.5) / 24) * barn.length * 0.9 + barn.length * 0.05, h.y, h.z)]);
    if (live.has_flock) rows.push([t("이 층 온도"), `${Math.min(...v).toFixed(1)}~${Math.max(...v).toFixed(1)}℃`]);
  } else if (h.kind === "sensor" && h.id) {
    const r = reads[h.id];
    rows.push([t("잰 값"), r ? `${r.temp ?? "–"}℃${r.rh != null ? ` · ${r.rh}%` : ""}${r.co2 != null ? ` · ${n0(r.co2)}ppm` : ""}` : t("없음")]);
    if (r) rows.push([t("잰 때"), `${md(r.at)} ${hm(r.at)}`]);
  }
  if (here) rows.push([t("이 자리"), here], [t("풍속"), `${field.speed[c].toFixed(2)}m/s`]);
  if (h.kind === "air" && live.has_flock) rows.push(["CO₂", `${n0(field.co2[c])}ppm`]);
  return <div className="bd-tip" style={{ left: h.sx, top: h.sy, transform: `translate(${h.sx > h.w - 280 ? "calc(-100% - 14px)" : "16px"}, ${h.sy > h.h - 230 ? "calc(-100% - 10px)" : "16px"})` }}><b>{title}</b><dl>{rows.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>{!field.real && live.has_flock && <small>{t("계산이 끝나기 전의 어림값입니다")}</small>}</div>;
}

/** 어제부터 앞 3일: 바깥과 계사 안 온도, 경고가 있는 때 */
function Timeline({ t, live, floor, i, now, comfort, onI }: { t: T; live: BarnLive; floor: number; i: number; now: number; comfort: [number, number] | null; onI: (i: number) => void }) {
  const box = useRef<SVGSVGElement>(null), st = live.floors[Math.min(floor, live.floors.length - 1)].run.steps, N = st.length, W = 1000, H = 92;
  const inn = st.map((s) => s.mean), out = st.map((s) => s.out), all = live.has_flock ? [...inn, ...out] : out, lo = Math.min(...all) - 2, hi = Math.max(...all) + 2, X = (k: number) => (k / (N - 1)) * W, Y = (v: number) => 18 + (1 - (v - lo) / (hi - lo)) * (H - 38);
  const path = (v: number[]) => v.map((y, k) => `${k ? "L" : "M"}${X(k).toFixed(1)} ${Y(y).toFixed(1)}`).join("");
  const pick = (e: React.PointerEvent) => { if (e.type === "pointermove" && !(e.buttons & 1)) return; const r = box.current!.getBoundingClientRect(); onI(Math.max(0, Math.min(N - 1, Math.round(((e.clientX - r.left) / r.width) * (N - 1))))); };
  const ix = (iso: string) => Math.max(0, Math.min(N - 1, Math.round((Date.parse(iso) - Date.parse(st[0].at)) / 9e5)));
  return (
    <div className="bd-line">
      <svg ref={box} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e); }} onPointerMove={pick} aria-hidden="true">
        {comfort && live.has_flock && <rect x={0} width={W} y={Y(Math.min(hi, comfort[1]))} height={Math.max(0, Y(Math.max(lo, comfort[0])) - Y(Math.min(hi, comfort[1])))} className="bd-ok" />}
        {live.alerts.filter((a) => a.at && a.hours && (a.floor === undefined || a.floor === floor)).map((a, k) => <rect key={k} x={X(ix(a.at!))} width={Math.max(4, X(a.hours! * 4))} y={H - 16 + (k % 3) * 5} height={4} rx={2} className={`lv-${a.level}`} />)}
        {st.map((s, k) => (hm(s.at) === "00:00" ? <line key={k} x1={X(k)} x2={X(k)} y1={0} y2={H - 18} className="bd-day" /> : null))}
        <path d={path(out)} className="bd-outl" />{live.has_flock && <path d={path(inn)} className="bd-inl" />}
        <line x1={X(now)} x2={X(now)} y1={0} y2={H - 14} className="bd-now" /><line x1={X(i)} x2={X(i)} y1={0} y2={H} className="bd-cur" />
      </svg>
      {st.map((s, k) => (hm(s.at) === "12:00" ? <span key={k} className="bd-date" style={{ left: `${(k / (N - 1)) * 100}%` }}>{md(s.at)}</span> : null))}
      <span className="bd-now-l" style={{ left: `${(now / (N - 1)) * 100}%` }}>{t("지금")}</span>
      <input type="range" min={0} max={N - 1} value={i} onChange={(e) => onI(Number(e.target.value))} aria-label={t("시각")} aria-valuetext={`${md(st[i].at)} ${hm(st[i].at)}`} />
      <p><span className="is-in">{t("계사 안")}</span><span className="is-out">{t("바깥")}</span>{comfort && <span className="is-ok">{t("쾌적 범위")}</span>}<span className="is-al">{t("경고가 있는 때")}</span></p>
    </div>
  );
}

function Entry({ t, token, farmId, house, names, onClose, onSaved }: { t: T; token: string; farmId: number; house: BarnHouse; names: Map<string, string>; onClose: () => void; onSaved: () => void }) {
  const list = house.layout!.items.filter((x) => x.kind === "sensor");
  const [v, setV] = useState<Record<string, Record<"temp" | "rh" | "co2" | "nh3", string>>>({});
  const [when, setWhen] = useState("");
  const [fill, setFill] = useState(house.layout!.options.means !== "set");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cols = [["temp", t("온도"), "℃"], ["rh", t("습도"), "%"], ["co2", "CO₂", "ppm"], ["nh3", t("암모니아"), "ppm"]] as const;
  const save = async () => {
    const rows = list.map((x) => { const r = v[x.id] ?? {}, num = (k: "temp" | "rh" | "co2" | "nh3") => (r[k]?.trim() ? Number(r[k]) : null); return { sensor: x.id, temp: num("temp"), rh: num("rh"), co2: num("co2"), nh3: num("nh3") }; }).filter((r) => [r.temp, r.rh, r.co2, r.nh3].some((x) => x !== null));
    if (!rows.length) { setErr(t("값을 하나 이상 넣어 주세요")); return; }
    if (rows.some((r) => [r.temp, r.rh, r.co2, r.nh3].some((x) => x !== null && !Number.isFinite(x)))) { setErr(t("숫자만 넣어 주세요")); return; }
    setBusy(true);
    try { await barnApi.addReadings(token, farmId, house.id, { at: when || undefined, rows, fill_daily: fill }); onSaved(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="bd-modal" role="dialog" aria-modal="true" aria-label={t("센서 값 넣기")} onClick={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="panel">
        <h2>{house.name} {t("센서 값 넣기")}</h2>
        {err && <p className="warn warn-error">{err}</p>}
        <table><thead><tr><th>{t("센서")}</th>{cols.map(([k, l, u]) => <th key={k}>{l} <small>{u}</small></th>)}</tr></thead><tbody>
          {list.map((x, r) => <tr key={x.id}><th scope="row">{names.get(x.id)}</th>{cols.map(([k, l], c) => <td key={k}><input type="number" inputMode="decimal" step="any" autoFocus={!r && !c} aria-label={`${names.get(x.id)} ${l}`} value={v[x.id]?.[k] ?? ""} onChange={(e) => setV({ ...v, [x.id]: { ...(v[x.id] ?? { temp: "", rh: "", co2: "", nh3: "" }), [k]: e.target.value } })} /></td>)}</tr>)}
        </tbody></table>
        <label className="bd-at">{t("잰 때")}<input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /><small>{t("비워 두면 지금입니다")}</small></label>
        <label className="bd-fill"><input type="checkbox" checked={fill} onChange={(e) => setFill(e.target.checked)} /><span>{t("그날 일일기록의 온도·습도 칸이 비어 있으면 센서 평균으로 채우기")}<small>{t("이미 적은 값은 바꾸지 않습니다")}</small></span></label>
        <div className="be-tools"><button type="button" className="btn-ghost" onClick={onClose}>{t("닫기")}</button><button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy ? t("저장 중") : t("저장")}</button></div>
      </div>
    </div>
  );
}
