"use client";

/* 계사 환기 시뮬레이션: 팬 대수·입기창을 바꾸면 바깥 날씨에 따라 계사 안이 어떻게 되는지 3D와 그래프로 본다.
   '내 설정'(정해 둔 값으로 계속)과 '자동 조절'(바깥에 맞춰 대수를 바꿈)을 늘 나란히 계산한다. 팬을 직접 움직이지는 않는다. */
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import FanChoice from "@/components/vent/FanChoice";
import Tip from "@/components/vent/Tip";
import TimeChart from "@/components/vent/TimeChart";
import type { Look } from "@/components/vent/Barn3D";
import { cellsOf, colorOf, css, FULL, legendCss, spanOf, tempCss, type Metric } from "@/components/vent/color";
import { loadSession, ventApi, type VentCheck, type VentCheckRow, type VentCal, type VentControl, type VentDesign, type VentObs, type VentOptions, type VentQuote, type VentRun, type VentSpec, type VentSummary, type VentWx } from "@/lib/api";
import { isBansukRole, opsFarms, pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../farmreports.css";
import "./ventilation.css";

const Barn3D = dynamic(() => import("@/components/vent/Barn3D"), { ssr: false, loading: () => <div className="vt-3d bh-skeleton" /> });
const n0 = (v: number | null | undefined) => (v == null ? "–" : Math.round(v).toLocaleString());
const md = (d: string) => d.slice(5, 10).replace("-", "/");
const when = (at: string) => `${md(at)} ${at.slice(11, 16)}`;
type Res = { mine: VentRun; auto: VentRun; other: { mine: VentSummary; auto: VentSummary } | null; weather_source: "hourly" | "daily" | "manual" };
type Num = { [K in keyof VentSpec]: VentSpec[K] extends number ? K : never }[keyof VentSpec];

export default function VentilationPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [o, setO] = useState<VentOptions | null>(null);
  const [spec, setSpec] = useState<VentSpec | null>(null);
  const [ctl, setCtl] = useState<VentControl | null>(null);
  const [quote, setQuote] = useState<VentQuote | null>(null);
  const [floor, setFloor] = useState<"top" | "low">("top"); // 여러 층일 때 보는 층
  const [pick, setPick] = useState("new"); // new | h{계사} | d{설계}
  const [name, setName] = useState("");
  const [wx, setWx] = useState<VentWx>({ kind: "live" });
  const [res, setRes] = useState<Res | null>(null);
  const [who, setWho] = useState<"mine" | "auto">("mine");
  const [i, setI] = useState(0);
  const [play, setPlay] = useState(false);
  const [view, setView] = useState<Look["view"]>("flow");
  const [metric, setMetric] = useState<Metric>("temp");
  const [layer, setLayer] = useState<Look["layer"]>(1);
  const [boost, setBoost] = useState(true); // 히트맵에서 작은 차이도 보이게
  const [flat, setFlat] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [chk, setChk] = useState<VentCheck | null>(null);
  const [obs, setObs] = useState<VentObs[]>([{ hour: 5, t_out: 0, rh_out: 70, fans: 3, t_in: 18 }]);
  const [cal, setCal] = useState<VentCal | null>(null);
  const [cmp, setCmp] = useState<Record<string, VentCheckRow> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
    setReady(true);
  }, []);

  const start = useCallback((opt: VentOptions, key: string) => {
    setPick(key);
    setChk(null);
    setCal(null);
    setMsg(null);
    setFloor("top");
    const d = opt.designs.find((x) => `d${x.id}` === key);
    setQuote(d?.quote ?? { ...opt.quote, prices: Object.fromEntries(Object.entries(opt.ref_price).map(([id, p]) => [id, p.won])) });
    if (d) {
      setSpec(d.spec);
      setCtl(d.control);
      setName(d.name);
      return;
    }
    const h = opt.houses.find((x) => `h${x.id}` === key);
    const sp = { ...opt.example, ...(h?.known ?? {}) } as VentSpec;
    if (h?.area_m2) sp.length = Math.round(h.area_m2 / sp.width);
    if (h?.known.birds) sp.fans = Math.max(1, Math.min(80, Math.round((opt.example.fans * h.known.birds) / opt.example.birds)));
    setSpec(sp);
    setCtl({ fans: Math.max(1, Math.round(sp.fans / 2)), speed: 100, opening: 50, night_fans: null, night_from: 20, night_to: 7 });
    setName(h ? h.name : "");
  }, []);

  useEffect(() => {
    if (!session || !farmId) return;
    setO(null);
    setRes(null);
    setErr(null);
    setCmp(null);
    ventApi.options(session.token, farmId).then((d) => {
      setO(d);
      setWx(d.weather.swing ? { kind: "swing" } : d.has_live ? { kind: "live" } : { kind: "manual", t_min: 3, t_max: 18, rh: 85 });
      start(d, d.designs[0] ? `d${d.designs[0].id}` : d.houses[0] ? `h${d.houses[0].id}` : "new");
    }, (e) => setErr((e as Error).message));
  }, [session, farmId, start]);

  // 값을 바꾸면 잠깐 뒤 다시 계산 (끄는 동안 보내는 요청은 마지막 것만 쓴다)
  useEffect(() => {
    if (!session || !spec || !ctl || !o) return;
    const me = ++seq.current;
    const id = setTimeout(() => {
      ventApi.simulate(session.token, farmId, { spec, control: { ...ctl, fans: Math.min(ctl.fans, spec.fans) }, weather: wx, floor }).then((r) => {
        if (me !== seq.current) return;
        setRes((old) => {
          if (!old || old.mine.steps[0].at !== r.mine.steps[0].at || old.mine.steps.length !== r.mine.steps.length) setI(Math.max(0, r.mine.steps.findIndex((s) => s.at === r.mine.summary.min_at)));
          return r;
        });
        setErr(null);
      }, (e) => { if (me === seq.current) setErr((e as Error).message); });
    }, 220);
    return () => clearTimeout(id);
  }, [session, farmId, spec, ctl, wx, o, floor]);

  const run = res?.[who];
  const total = run?.steps.length ?? 0;
  useEffect(() => {
    if (!play || !total) return;
    const id = setInterval(() => setI((x) => (x + 1) % total), 160);
    return () => clearInterval(id);
  }, [play, total]);

  const step = run?.steps[Math.min(i, total - 1)];
  const look = useMemo<Look>(() => ({ view, metric, layer, range: view === "heat" && boost && step ? spanOf(cellsOf(step, metric), metric) : null }), [view, metric, layer, boost, step]);
  const plan = useMemo(() => {
    if (!res) return [];
    const out: { from: string; fans: number; t: number; out: number }[] = [];
    for (let k = 0; k + 12 <= res.auto.steps.length; k += 12) {
      const b = res.auto.steps.slice(k, k + 12);
      out.push({ from: b[0].at, fans: b.reduce((a, s) => a + s.fans, 0) / 12, t: b.reduce((a, s) => a + s.mean, 0) / 12, out: b.reduce((a, s) => a + s.out, 0) / 12 });
    }
    return out.slice(0, 16);
  }, [res]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;
  const role = session.user.role;
  if (!isBansukRole(role) && role !== "farm_owner" && role !== "farm_manager") return <main className="sh"><p>{t("농장주나 관리인만 할 수 있습니다")}</p></main>;

  const set = <K extends keyof VentSpec>(k: K, v: VentSpec[K]) => { setSpec((s) => (s ? { ...s, [k]: v } : s)); setChk(null); };
  const setC = (p: Partial<VentControl>) => { setCtl((c) => (c ? { ...c, ...p } : c)); setWho("mine"); };
  const fan = o?.fans.find((f) => f.id === spec?.fan_id);
  const fansText = (n: number) => (n > 0 && n < 1 ? t("1대 타이머 {p}%", { p: Math.round(n * 100) }) : n % 1 ? t("{n}대 + 1대 타이머 {p}%", { n: Math.floor(n), p: Math.round((n % 1) * 100) }) : t("{n}대", { n }));
  const topName = spec ? t("{n}층", { n: spec.floors }) : "", lowName = spec && spec.floors > 2 ? t("1~{n}층", { n: spec.floors - 1 }) : t("{n}층", { n: 1 });
  // 동 기록에서 가져온 수수는 동 전체이므로 층수를 바꾸면 층마다 나눠 담는다
  const setFloors = (n: number) => { setSpec((s) => (s ? { ...s, floors: n, birds: pick === "new" ? s.birds : Math.max(100, Math.round((s.birds * s.floors) / n)) } : s)); setChk(null); setFloor("top"); };
  const current = o?.designs.find((d) => `d${d.id}` === pick);

  const save = async (asNew: boolean) => {
    if (!spec || !ctl || !quote || !name.trim()) { setErr(t("설계 이름을 적어 주세요")); return; }
    setBusy("save");
    try {
      const house = pick.startsWith("h") ? Number(pick.slice(1)) : current?.house_id ?? null;
      const r = await ventApi.save(session.token, farmId, { name: name.trim(), house_id: house, spec, control: ctl, quote }, asNew ? undefined : current?.id);
      setO((x) => (x ? { ...x, designs: r.designs } : x));
      setPick(`d${r.id}`);
      setCmp(null);
      setErr(null);
      setMsg(t("저장했습니다"));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const drop = async () => {
    if (!current || !o || !window.confirm(t("'{n}' 설계를 지울까요?", { n: current.name }))) return;
    try {
      const r = await ventApi.remove(session.token, farmId, current.id);
      const next = { ...o, designs: r.designs };
      setO(next);
      setCmp(null);
      start(next, "new");
    } catch (e) { setErr((e as Error).message); }
  };
  const check = async () => {
    if (!spec) return;
    setBusy("check");
    try { setChk(await ventApi.check(session.token, farmId, spec, true)); setErr(null); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const fit = async () => {
    if (!spec) return;
    setBusy("cal");
    try { setCal(await ventApi.calibrate(session.token, farmId, spec, obs)); setErr(null); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const compare = async () => {
    if (!o) return;
    setBusy("cmp");
    try {
      const rows: Record<string, VentCheckRow> = {};
      for (const d of o.designs.slice(0, 8)) rows[d.id] = (await ventApi.check(session.token, farmId, d.spec, false)).now;
      setCmp(rows);
      setErr(null);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <main className="sh vt">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("계사 환기 시뮬레이션")}</h1>
          <p>{t("팬과 입기창을 바꾸면 계사 안이 어떻게 되는지 계산해 봅니다. 실제 팬은 움직이지 않습니다.")}</p>
        </div>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => setFarmId(Number(e.target.value))} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>
      {err && <p className="warn warn-error">{err}</p>}
      {msg && <p className="sh-msg" role="status">{msg}</p>}
      {!o || !spec || !ctl ? !err && <div className="bh-skeleton" style={{ height: 420 }} /> : (
        <>
          <section className="vt-bar">
            <label>{t("계사")}
              <select value={pick} onChange={(e) => start(o, e.target.value)}>
                {o.designs.length > 0 && <optgroup label={t("저장한 설계")}>{o.designs.map((d) => <option key={d.id} value={`d${d.id}`}>{d.name}</option>)}</optgroup>}
                {o.houses.length > 0 && <optgroup label={t("지금 계사")}>{o.houses.map((h) => <option key={h.id} value={`h${h.id}`}>{h.name}</option>)}</optgroup>}
                <option value="new">{t("새로 지을 계사")}</option>
              </select>
            </label>
            <div className="vt-wx">
              <span>{t("바깥 날씨")}</span>
              <div className="fr-chips">
                {o.has_live && <button type="button" aria-pressed={wx.kind === "live"} onClick={() => setWx({ kind: "live" })}>{t("오늘부터 3일 예보")}</button>}
                {(["swing", "hot", "cold"] as const).map((k) => { const w = o.weather[k]; return w && (
                  <button key={k} type="button" aria-pressed={wx.kind === k} onClick={() => setWx({ kind: k })}>
                    {k === "swing" ? t("가장 크게 떨어진 날") : k === "hot" ? t("가장 덥던 날") : t("가장 춥던 날")}
                    <small>{k === "swing" ? `${md(w.date)} ${w.t_max}→${w.t_min}℃` : `${md(w.date)} ${w.t_min}~${w.t_max}℃`}</small>
                  </button>
                ); })}
                <button type="button" aria-pressed={wx.kind === "manual"} onClick={() => setWx({ kind: "manual", t_min: 3, t_max: 18, rh: 85 })}>{t("직접 입력")}</button>
              </div>
            </div>
            {wx.kind === "manual" && (
              <div className="vt-manual">
                <Range label={t("밤 최저")} unit="℃" min={-25} max={32} v={wx.t_min!} on={(v) => setWx({ ...wx, t_min: v, t_max: Math.max(v, wx.t_max!) })} />
                <Range label={t("낮 최고")} unit="℃" min={-15} max={42} v={wx.t_max!} on={(v) => setWx({ ...wx, t_max: v, t_min: Math.min(v, wx.t_min!) })} />
                <Range label={t("새벽 습도")} unit="%" min={20} max={100} v={wx.rh!} on={(v) => setWx({ ...wx, rh: v })} />
              </div>
            )}
          </section>

          {pick !== "new" && !current && <p className="vt-note">{t("수수와 체중은 이 동의 기록에서 가져왔습니다. 계사 치수와 팬은 예시값이니 아래 '계사와 설비'에서 실제 값으로 바꿔 주세요.")}</p>}
          {pick === "new" && <p className="vt-note">{t("10만 수 계사를 가정한 예시값에서 시작합니다. 아래에서 바꿔 가며 설계해 보세요.")}</p>}

          <div className="vt-main">
            <section className="vt-stage">
              <div className="vt-tools">
              <div className="vt-toggle" role="group" aria-label={t("보는 운전")}>
                <button type="button" aria-pressed={who === "mine"} onClick={() => setWho("mine")}>{t("내 설정")}</button>
                <button type="button" aria-pressed={who === "auto"} onClick={() => setWho("auto")}>{t("자동 조절")}</button>
              </div>
              {spec.floors > 1 && (
                <div className="vt-toggle" role="group" aria-label={t("보는 층")}>
                  <button type="button" aria-pressed={floor === "top"} onClick={() => setFloor("top")}>{topName}</button>
                  <button type="button" aria-pressed={floor === "low"} onClick={() => setFloor("low")}>{lowName}</button>
                </div>
              )}
              {!flat && (
                <div className="vt-toggle" role="group" aria-label={t("보기 방식")}>
                  <button type="button" aria-pressed={view === "flow"} onClick={() => setView("flow")}>{t("공기 흐름")}</button>
                  <button type="button" aria-pressed={view === "heat"} onClick={() => setView("heat")}>{t("히트맵")}</button>
                </div>
              )}
              <div className="vt-toggle" role="group" aria-label={t("색으로 볼 값")}>
                <button type="button" aria-pressed={metric === "temp"} onClick={() => setMetric("temp")}>{t("온도")}</button>
                <button type="button" aria-pressed={metric === "rh"} onClick={() => setMetric("rh")}>{t("습도")}</button>
              </div>
              <Tip k={view === "heat" && !flat ? "heatmap" : "scene"} />
              {!flat && view === "heat" && (
                <>
                  <div className="vt-toggle" role="group" aria-label={t("자르는 높이")}>
                    {([0, 1, 2] as const).map((l) => <button key={l} type="button" aria-pressed={layer === l} onClick={() => setLayer(l)}>{[t("아래층"), t("가운데층"), t("위층")][l]}</button>)}
                  </div>
                  <label className="vt-boost"><input type="checkbox" checked={boost} onChange={(e) => setBoost(e.target.checked)} />{t("차이 강조")}<Tip k="boost" /></label>
                </>
              )}
              </div>
              {step ? (
                <>
                  {!flat && <Barn3D floor={floor} spec={spec} step={step} fanMm={fan?.size_mm ?? 1380} look={look} onFail={() => setFlat(true)} label={view === "heat" ? t("계사 안 히트맵") : t("계사 안 온도와 공기 흐름")} />}
                  <div className="vt-strip" aria-label={t("앞쪽 끝에서 팬 쪽까지 평균")}>
                    <span>{step.end ? t("입기") : t("앞쪽")}</span>
                    {(metric === "temp" ? step.zones : step.zones.map((_, n) => step.cells_rh.slice(n * 6, n * 6 + 6).reduce((a, b) => a + b, 0) / 6)).map((z, k) => <i key={k} className={colorOf(metric, z, look.range).reduce((a, b) => a + b, 0) > 520 ? "is-pale" : undefined} style={{ background: css(colorOf(metric, z, look.range)) }} title={metric === "temp" ? `${z}℃` : `${z.toFixed(0)}%`}>{(k === 0 || k === step.zones.length - 1 || k === Math.floor(step.zones.length / 2)) && z.toFixed(0)}</i>)}
                    <span>{t("팬")}</span>
                  </div>
                  <div className="vt-time">
                    <button type="button" className="btn-ghost" onClick={() => setPlay(!play)} aria-label={play ? t("멈춤") : t("재생")}>{play ? "❚❚" : "▶"}</button>
                    <input type="range" min={0} max={total - 1} value={Math.min(i, total - 1)} onChange={(e) => { setPlay(false); setI(Number(e.target.value)); }} aria-label={t("시각")} />
                    <b>{when(step.at)}</b>
                  </div>
                  <dl className="vt-now">
                    <div><dt>{t("바깥")}</dt><dd>{step.out.toFixed(1)}℃<small>{step.out_rh}%</small></dd></div>
                    <div className="is-main"><dt>{t("계사 안 평균")}<Tip k="mean" /></dt><dd style={{ color: "var(--bs-ink)" }}><i style={{ background: tempCss(step.mean) }} />{step.mean.toFixed(1)}℃<small>({step.lo.toFixed(0)}~{step.hi.toFixed(0)})</small></dd></div>
                    <div><dt>{t("자리별 온도")}<Tip k="spot" /></dt><dd>{step.tmin.toFixed(0)}~{step.tmax.toFixed(0)}<small>℃</small></dd></div>
                    {step.out >= 20 && <div><dt>{t("체감온도")}<Tip k="et" /></dt><dd>{step.et.toFixed(1)}℃</dd></div>}
                    <div><dt>{t("습도")}</dt><dd>{step.rh}%</dd></div>
                    <div><dt>{t("도는 팬")}</dt><dd>{fansText(step.fans)}</dd></div>
                    <div><dt>{t("통로 풍속")}<Tip k="v" /></dt><dd>{step.v.toFixed(1)}<small>m/s</small></dd></div>
                    <div><dt>{t("정압")}<Tip k="dp" /></dt><dd>{step.dp.toFixed(0)}<small>Pa</small></dd></div>
                    <div><dt>CO₂<Tip k="co2" /></dt><dd className={step.co2 > spec.co2_max ? "is-bad" : undefined}>{n0(step.co2)}<small>ppm</small></dd></div>
                    <div><dt>{t("암모니아")}<Tip k="nh3" /></dt><dd>{step.nh3.toFixed(0)}<small>ppm</small></dd></div>
                    {!step.end && step.fans > 0 && <div><dt>{t("찬 공기 흐름")}<Tip k="jet" /></dt><dd className={step.arc > 75 ? "is-bad" : undefined}>{step.arc > 75 ? t("닭 위로 떨어짐") : step.arc > 30 ? t("흔들림") : t("천장을 따라감")}</dd></div>}
                    {spec.pad_area > 0 && <div><dt>{t("쿨링패드")}</dt><dd>{step.pad ? t("켜짐") : t("꺼짐")}</dd></div>}
                  </dl>
                  <div className="vt-legend"><span>{(look.range ?? FULL[metric])[0].toFixed(look.range && metric === "temp" ? 1 : 0)}{metric === "temp" ? "℃" : "%"}</span><i style={{ background: legendCss(metric, look.range) }} /><span>{(look.range ?? FULL[metric])[1].toFixed(look.range && metric === "temp" ? 1 : 0)}{metric === "temp" ? "℃" : "%"}</span>{look.range && <span className="is-note">{t("지금 계사 안의 차이를 넓혀 칠한 색입니다")}</span>}</div>
                </>
              ) : <div className="vt-3d bh-skeleton" />}
            </section>

            <section className="sh-card vt-ctl">
              <h2>{t("내 설정")} <small>{t("이 값으로 계속 돌립니다")}</small></h2>
              <Range label={t("도는 팬")} unit={t("대")} min={0} max={spec.fans} v={Math.min(ctl.fans, spec.fans)} on={(v) => setC({ fans: v })} />
              <Range tip="speed" label={t("팬 회전수")} unit="%" min={20} max={100} step={5} v={ctl.speed} on={(v) => setC({ speed: v })} />
              {ctl.speed < 100 && !fan?.vfd && <p className="sh-empty">{t("이 팬은 켜고 끄기만 됩니다. 회전수를 줄이려면 인버터가 있어야 합니다.")}</p>}
              <Range tip="opening" label={t("입기창 열림")} unit="%" min={1} max={100} v={ctl.opening} on={(v) => setC({ opening: v })} />
              <label className="vt-check"><input type="checkbox" checked={ctl.night_fans !== null} onChange={(e) => setC({ night_fans: e.target.checked ? Math.max(1, Math.round(ctl.fans / 2)) : null })} />{t("밤에는 다르게")}</label>
              {ctl.night_fans !== null && (
                <>
                  <Range label={t("밤에 도는 팬")} unit={t("대")} min={0} max={spec.fans} v={Math.min(ctl.night_fans, spec.fans)} on={(v) => setC({ night_fans: v })} />
                  <p className="vt-hours">
                    <select value={ctl.night_from} onChange={(e) => setC({ night_from: Number(e.target.value) })} aria-label={t("밤 시작")}>{HOURS.map((h) => <option key={h} value={h}>{t("{h}시", { h })}</option>)}</select>~
                    <select value={ctl.night_to} onChange={(e) => setC({ night_to: Number(e.target.value) })} aria-label={t("밤 끝")}>{HOURS.map((h) => <option key={h} value={h}>{t("{h}시", { h })}</option>)}</select>
                  </p>
                </>
              )}
              {res?.other && <p className="vt-other">{t("{a}은 {b}~{c}℃, {d}은 {e}~{f}℃입니다. 지붕이 있는 맨 위층이 바깥 기온과 햇볕을 더 탑니다.", { a: floor === "top" ? topName : lowName, b: res.mine.summary.min, c: res.mine.summary.max, d: floor === "top" ? lowName : topName, e: res.other.mine.min, f: res.other.mine.max })}</p>}
              {res && <Verdict t={t} a={res.mine.summary} b={res.auto.summary} spec={spec} fansText={fansText} go={(at) => { setWho("mine"); setPlay(false); setI(Math.max(0, res.mine.steps.findIndex((s) => s.at === at))); }} />}
            </section>
          </div>

          {res && (
            <section className="sh-card fr-gap">
              <h2>{t("시간에 따라")} <small>{t("그래프를 누르면 그 시각의 계사를 보여 줍니다")}</small></h2>
              <TimeChart label={t("계사 안 온도")} times={res.mine.steps.map((s) => s.at)} cursor={i} onCursor={(x) => { setPlay(false); setI(x); }} band={o.comfort} unit="℃" digits={1} height={240} lines={[
                { name: t("바깥"), color: "#8a9a92", values: res.mine.steps.map((s) => s.out), dash: true },
                { name: t("내 설정"), color: "#d9730d", values: res.mine.steps.map((s) => s.mean), lo: res.mine.steps.map((s) => s.lo), hi: res.mine.steps.map((s) => s.hi) },
                { name: t("자동 조절"), color: "#2a9d6f", values: res.auto.steps.map((s) => s.mean), lo: res.auto.steps.map((s) => s.lo), hi: res.auto.steps.map((s) => s.hi) },
              ]} />
              <p className="vt-cap">{t("선 둘레의 옅은 폭은 계산이 틀릴 수 있는 범위입니다.")} {t("초록 띠는 닭에게 알맞은 {a}~{b}℃ (농촌진흥청)", { a: o.comfort[0], b: o.comfort[1] })}. {res.weather_source === "hourly" ? t("시간별 예보로 계산했습니다.") : t("하루 최저·최고 기온으로 시간대 흐름을 그려 계산했습니다.")}</p>
              <TimeChart label={t("도는 팬 대수")} times={res.mine.steps.map((s) => s.at)} cursor={i} onCursor={(x) => { setPlay(false); setI(x); }} unit={t("대")} height={150} digits={1} zero lines={[
                { name: t("내 설정 팬"), color: "#d9730d", values: res.mine.steps.map((s) => s.fans), step: true },
                { name: t("자동 조절 팬"), color: "#2a9d6f", values: res.auto.steps.map((s) => s.fans), step: true },
              ]} />
              <h3>{t("시간대별 권장 팬 대수")}<Tip k="auto" /> <small>{t("목표 {a}℃, CO₂ {b}ppm 이하를 지키는 가장 적은 대수", { a: spec.target, b: n0(spec.co2_max) })}</small></h3>
              <div className="vt-plan">
                {plan.map((p, k) => (
                  <div key={p.from} className={k && p.from.slice(0, 10) !== plan[k - 1].from.slice(0, 10) ? "is-day" : undefined}>
                    <span>{p.from.slice(11, 13) === "00" || !k ? md(p.from) : ""}</span>
                    <b>{p.fans < 1 ? t("타이머") : t("{n}대", { n: Math.round(p.fans) })}</b>
                    <small>{t("{a}~{b}시", { a: Number(p.from.slice(11, 13)), b: Number(p.from.slice(11, 13)) + 3 })}</small>
                    <small>{t("바깥 {t}℃", { t: p.out.toFixed(0) })}</small>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="sh-card fr-gap">
            <div className="fr-tools">
              <h2>{t("계사와 설비")}</h2>
              <div className="vt-save">
                <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t("설계 이름")} aria-label={t("설계 이름")} />
                {current && <button type="button" className="btn-ghost" onClick={drop}>{t("지우기")}</button>}
                {current && <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => save(true)}>{t("다른 설계로 저장")}</button>}
                <button type="button" className="btn-primary" disabled={!!busy} onClick={() => save(false)}>{t("저장")}</button>
              </div>
            </div>
            {spec.floors > 1 && <p className="vt-note">{t("아래 값은 모두 한 층 기준입니다. 건물 전체로는 {a}수, 팬 {b}대입니다.", { a: n0(spec.birds * spec.floors), b: spec.fans * spec.floors })}</p>}
            <div className="vt-form">
              <fieldset><legend>{t("계사")}</legend>
                <label><i>{t("층수")}<Tip k="floors" /></i><select value={spec.floors} onChange={(e) => setFloors(Number(e.target.value))}>{[1, 2, 3].map((n) => <option key={n} value={n}>{t("{n}층", { n })}</option>)}</select></label>
                <F s={spec} k="length" l={t("길이")} u="m" on={set} /><F s={spec} k="width" l={t("폭")} u="m" on={set} /><F tip="height" s={spec} k="height" l={t("처마 높이")} u="m" step={0.1} on={set} />
                <label>{t("사육 방식")}<select value={spec.housing} onChange={(e) => set("housing", e.target.value as VentSpec["housing"])}><option value="cage">{t("케이지·다단")}</option><option value="floor">{t("평사")}</option></select></label>
                {spec.housing === "cage" && <F s={spec} k="tiers" l={t("단수")} u={t("단")} on={set} />}
                <label><i>{t("단열·틈새")}<Tip k="tight" /></i><select value={spec.tightness} onChange={(e) => set("tightness", e.target.value as VentSpec["tightness"])}><option value="tight">{t("새 건물, 틈새 적음")}</option><option value="normal">{t("보통")}</option><option value="loose">{t("오래됨, 틈새 많음")}</option></select></label>
                <F tip="u" s={spec} k="u_wall" l={t("벽 열관류율")} u="W/㎡K" step={0.05} on={set} /><F tip="u" s={spec} k="u_roof" l={t("지붕 열관류율")} u="W/㎡K" step={0.05} on={set} />
                <F tip="free" s={spec} k="free_area" l={t("공기 지나는 단면")} u="%" on={set} />
              </fieldset>
              <fieldset><legend>{t("닭")}</legend>
                <F s={spec} k="birds" l={t("수수")} u={t("수")} step={1000} on={set} /><F s={spec} k="weight_kg" l={t("체중")} u="kg" step={0.05} on={set} /><F tip="egg" s={spec} k="egg_kg" l={t("수당 산란량")} u={t("kg/일")} step={0.005} on={set} />
                {spec.housing === "cage" && <label><i>{t("계분 치우기")}<Tip k="manure" /></i><select value={spec.manure} onChange={(e) => set("manure", e.target.value as VentSpec["manure"])}><option value="daily">{t("날마다")}</option><option value="semiweekly">{t("3~4일마다")}</option></select></label>}
                <F tip="heat" s={spec} k="heat_adj" l={t("닭 발열 보정")} u="%" on={set} />
              </fieldset>
              <fieldset><legend>{t("환기팬")}</legend>
                <label className="is-wide"><i>{t("팬 모델")}<Tip k="curve" /></i><select value={spec.fan_id} onChange={(e) => set("fan_id", e.target.value)}>{o.fans.map((f) => <option key={f.id} value={f.id}>{f.maker} {f.name}</option>)}<option value="custom">{t("풍량표 직접 입력")}</option></select></label>
                <F s={spec} k="fans" l={t("설치 대수")} u={t("대")} on={set} /><F tip="cond" s={spec} k="fan_condition" l={t("팬 상태 (새것 100)")} u="%" on={set} />
                {spec.fan_id === "custom" ? (
                  <>
                    <F s={spec} k="fan_watts" l={t("소비 전력")} u="W" on={set} />
                    <div className="is-wide vt-curve">{spec.fan_curve.map(([p, q], k) => <label key={k}>{p}Pa<input type="number" value={q} onChange={(e) => set("fan_curve", spec.fan_curve.map((c, j) => (j === k ? [c[0], Number(e.target.value)] : c)) as [number, number][])} /><em>㎥/h</em></label>)}</div>
                  </>
                ) : fan && <p className="is-wide sh-empty">{fan.curve.map(([p, q]) => `${p}Pa ${n0(q)}`).join(", ")}㎥/h. {fan.source}</p>}
              </fieldset>
              <fieldset><legend>{t("입기와 쿨링패드")}</legend>
                <label className="is-wide"><i>{t("입기 방식")}<Tip k="inlet" /></i><select value={spec.inlet} onChange={(e) => set("inlet", e.target.value as VentSpec["inlet"])}><option value="combi">{t("추울 땐 측벽, 더울 땐 터널")}</option><option value="end">{t("언제나 앞쪽 끝에서 (터널)")}</option><option value="side">{t("언제나 측벽에서")}</option></select></label>
                {spec.inlet === "combi" && <F s={spec} k="tunnel_on" l={t("터널로 바꾸는 바깥 기온")} u="℃" on={set} />}
                {spec.inlet !== "end" && <F tip="area" s={spec} k="side_area" l={t("측벽 입기창 전체 넓이")} u="㎡" on={set} />}
                {spec.inlet !== "side" && <F tip="area" s={spec} k="inlet_area" l={t("앞쪽 입기구 전체 넓이")} u="㎡" on={set} />}
                {spec.inlet !== "side" && <F tip="pad" s={spec} k="pad_area" l={t("쿨링패드 넓이 (없으면 0)")} u="㎡" on={set} />}
                {spec.inlet !== "side" && spec.pad_area > 0 && <><F s={spec} k="pad_on" l={t("패드 켜는 기온")} u="℃" on={set} /><F tip="padeff" s={spec} k="pad_eff" l={t("패드 효율")} u="%" on={set} /></>}
              </fieldset>
              <fieldset><legend>{t("자동 조절 목표")}</legend>
                <F tip="target" s={spec} k="target" l={t("목표 온도")} u="℃" step={0.5} on={set} /><F tip="co2max" s={spec} k="co2_max" l={t("CO₂ 상한")} u="ppm" step={100} on={set} /><F s={spec} k="rh_max" l={t("습도 상한")} u="%" on={set} /><F tip="dpt" s={spec} k="dp_target" l={t("목표 정압")} u="Pa" on={set} />
              </fieldset>
            </div>
          </section>

          {quote && <FanChoice token={session.token} farmId={farmId} o={o} spec={spec} quote={quote} onQuote={setQuote} onPick={(p, n) => { setSpec({ ...spec, ...p }); setChk(null); setMsg(t("{n} {c}대를 설계에 넣었습니다. 저장을 눌러야 남습니다.", { n, c: p.fans! })); }} />}

          {pick !== "new" && (
            <section className="sh-card fr-gap">
              <div className="fr-tools">
                <h2>{t("실제 온도에 맞추기")} <small>{t("팬 대수가 한 시간 넘게 그대로였을 때 잰 값을 넣으세요. 추운 때와 더운 때를 섞어 세 번 이상이면 좋습니다")}</small></h2>
                <button type="button" className="btn-primary" disabled={!!busy} onClick={fit}>{busy === "cal" ? t("계산 중") : t("맞춰 보기")}</button>
              </div>
              <div className="sh-scroll">
                <table className="vt-obs">
                  <thead><tr><th>{t("시각")}</th><th>{t("바깥 온도")}</th><th>{t("바깥 습도")}</th><th>{t("도는 팬")}</th><th>{t("계사 안 온도")}</th><th>{t("지금 계산")}</th><th>{t("맞춘 뒤")}</th><th /></tr></thead>
                  <tbody>
                    {obs.map((x, k) => {
                      const ed = (f: keyof VentObs, u: string, step = 1) => <td><input type="number" step={step} value={x[f]} aria-label={f} onChange={(e) => { setCal(null); setObs(obs.map((y, j) => (j === k ? { ...y, [f]: Number(e.target.value) } : y))); }} /> {u}</td>;
                      return <tr key={k}>{ed("hour", t("시"))}{ed("t_out", "℃", 0.5)}{ed("rh_out", "%")}{ed("fans", t("대"), 0.5)}{ed("t_in", "℃", 0.5)}<td>{cal?.rows[k] ? `${cal.rows[k].before}℃` : "–"}</td><td><b>{cal?.rows[k] ? `${cal.rows[k].after}℃` : "–"}</b></td><td>{obs.length > 1 && <button type="button" className="sh-del" aria-label={t("줄 지우기")} onClick={() => { setCal(null); setObs(obs.filter((_, j) => j !== k)); }}>×</button>}</td></tr>;
                    })}
                  </tbody>
                </table>
              </div>
              <button type="button" className="btn-ghost" disabled={obs.length >= 40} onClick={() => { setCal(null); setObs([...obs, { ...obs[obs.length - 1] }]); }}>{t("잰 값 더하기")}</button>
              {cal && (
                <div className="vt-cal">
                  <p>{t("닭 발열 보정을 {a}%로 두면 평균 오차가 {b}℃에서 {c}℃로 바뀝니다.", { a: cal.heat_adj, b: cal.before, c: cal.after })} {obs.length < 3 && t("잰 값이 적어 우연히 맞았을 수 있습니다.")}</p>
                  {(cal.edge || cal.after > 2) && <p className="warn">{t("보정만으로는 맞지 않습니다. 계사 치수, 팬 대수와 상태, 입기창 넓이를 먼저 확인하세요.")}</p>}
                  {!cal.edge && cal.heat_adj !== spec.heat_adj && <button type="button" className="btn-primary" onClick={() => { set("heat_adj", cal.heat_adj); setMsg(t("보정값을 넣었습니다. 저장을 눌러야 남습니다.")); }}>{t("이 보정값 쓰기")}</button>}
                </div>
              )}
            </section>
          )}

          <section className="sh-card fr-gap">
            <div className="fr-tools">
              <h2>{t("이 설계로 버티나요?")} <small>{t("이 지역 지난 2년에서 가장 덥던 날과 춥던 날에 자동 조절로 돌려 봅니다")}</small></h2>
              <button type="button" className="btn-primary" disabled={!!busy} onClick={check}>{busy === "check" ? t("계산 중") : t("설계 점검")}</button>
            </div>
            {chk && <Check t={t} c={chk} spec={spec} pick={(n) => set("fans", n)} />}
          </section>

          {o.designs.length > 1 && (
            <section className="sh-card fr-gap">
              <div className="fr-tools">
                <h2>{t("저장한 설계 견주기")}</h2>
                <button type="button" className="btn-ghost" disabled={!!busy} onClick={compare}>{busy === "cmp" ? t("계산 중") : t("나란히 보기")}</button>
              </div>
              {cmp && <Compare t={t} rows={o.designs.filter((d) => cmp[d.id]).map((d) => ({ d, r: cmp[d.id] }))} fans={o.fans} />}
            </section>
          )}

          <details className="sh-card fr-gap vt-how">
            <summary>{t("어떻게 계산하나요?")}</summary>
            <p>{t("계사를 {n}칸(길이 12 × 높이 3 × 벽 쪽과 가운데)으로 나눠, 칸마다 열·습기·CO₂·암모니아가 들고 나는 양을 15분마다 맞춥니다. 바닥 콘크리트와 케이지가 품는 열, 바람과 온도 차로 새는 공기, 지붕에 드는 햇볕도 넣습니다.", { n: o.zones })}</p>
            <p><b>{t("현장 자료와 견준 결과")}</b> {t("미국의 20만 수 케이지 계사를 27개월 잰 연구(Zhao 외 2015)와 견줬습니다. 바깥 기온 여섯 구간에서 평균 CO₂가 모두 10% 안으로 맞았습니다. 체중과 계사 크기는 논문에 없어 어림했고, 온도 자체와 우리나라 계사는 아직 견주지 못했습니다.")}</p>
            <p><b>{t("쓴 자료")}</b> {t("닭의 열·습기·CO₂: 국제농업공학회(CIGR) 2002년 산란계 식. 암모니아: Liang 외 2005, Koerkamp 외 1995. 체감온도: Bjerg 외 2018 산란계 계수. 쿨링패드: Franco 외 2010. 찬 공기 낙하: Randall과 Battams 1979. 팬: 제조사 풍량표.")}</p>
            <p><b>{t("범위는 어떻게 내나요?")}</b> {t("발열, 팬 풍량, 틈새, 공기 섞임 등 11가지 값을 있을 법한 폭 안에서 바꿔 가며 13번 계산하고, 양 끝 10%씩을 뺀 폭입니다. 날씨 예보가 틀리는 것과 치수를 잘못 넣은 것은 들어 있지 않습니다.")}</p>
            <p><b>{t("보여 주지 못하는 것")}</b> {t("케이지 한 단 한 단의 온도, 구석의 소용돌이, 바람이 부는 방향, 긴 통로에서 생기는 압력 손실은 계산하지 않습니다.")}</p>
            <p><b>{t("여러 층은 어떻게 보나요?")}</b> {t("층마다 공기가 따로 도는 계사로 봅니다. 맨 위층만 지붕으로 열이 드나들고, 층 사이로 열이 오가거나 아래층에서 빠진 공기가 위층으로 다시 들어가는 것은 넣지 않습니다.")}</p>
            <p><b>{t("근거 자료 없이 가정한 값")}</b> {o.assume.map((a) => `${t(a.label)} ${a.value}${t(a.unit)}`).join(", ")}</p>
          </details>
        </>
      )}
    </main>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
type T = ReturnType<typeof useT>;

function Range({ tip, label, unit, min, max, step = 1, v, on }: { tip?: string; label: string; unit: string; min: number; max: number; step?: number; v: number; on: (v: number) => void }) {
  return <label className="vt-range"><span><span>{label}{tip && <Tip k={tip} />}</span><b>{v}{unit}</b></span><input type="range" min={min} max={max} step={step} value={v} onChange={(e) => on(Number(e.target.value))} /></label>;
}

/** 숫자 칸: 적는 동안은 그대로 두고, 숫자로 읽히면 바로 계산에 쓴다 */
function F({ tip, s, k, l, u, step = 1, on }: { tip?: string; s: VentSpec; k: Num; l: string; u: string; step?: number; on: (k: Num, v: number) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  return <label><i>{l}{tip && <Tip k={tip} />}</i><span><input type="number" inputMode="decimal" step={step} value={txt ?? s[k]} onChange={(e) => { setTxt(e.target.value); const v = Number(e.target.value); if (e.target.value && Number.isFinite(v)) on(k, v); }} onBlur={() => setTxt(null)} /><em>{u}</em></span></label>;
}

function Verdict({ t, a, b, spec, fansText, go }: { t: T; a: VentSummary; b: VentSummary; spec: VentSpec; fansText: (n: number) => string; go: (at: string) => void }) {
  const lines: { bad: boolean; text: string; at?: string }[] = [];
  if (a.cold_h >= 1) lines.push({ bad: a.min < 10, text: t("{w}에 {v}℃까지 식습니다. 팬 {n}가 계속 돌기 때문입니다.", { w: when(a.min_at), v: a.min, n: fansText(a.min_fans) }), at: a.min_at });
  if (a.hot_h >= 1) lines.push({ bad: true, text: t("30℃ 넘는 시간이 {h}시간입니다. 가장 더운 곳은 {v}℃입니다.", { h: a.hot_h, v: a.spot_max }), at: a.max_at });
  if (a.co2_max > spec.co2_max) lines.push({ bad: true, text: t("환기가 모자라 CO₂가 {v}ppm까지 오릅니다.", { v: n0(a.co2_max) }) });
  if (a.drop_h >= 1) lines.push({ bad: true, text: t("찬 공기가 벽 쪽 닭 위로 떨어지는 시간이 {h}시간입니다. 도는 팬에 견줘 입기창이 너무 열려 있습니다.", { h: a.drop_h }) });
  if (a.dp_max > 50) lines.push({ bad: false, text: t("정압이 {v}Pa까지 올라 팬이 제 풍량을 못 냅니다. 입기창을 더 여세요.", { v: a.dp_max.toFixed(0) }) });
  if (b.hot_h >= 1 && b.max >= 30) lines.push({ bad: false, text: spec.pad_area > 0 ? t("팬을 모두 돌리고 패드를 켜도 {v}℃까지 오릅니다.", { v: b.max }) : t("팬을 모두 돌려도 {v}℃까지 오릅니다. 팬은 바깥보다 시원하게 만들지 못합니다.", { v: b.max }) });
  const band = (x: [number, number]) => `${x[0].toFixed(0)}~${x[1].toFixed(0)}℃`;
  const rows: [string, string, string, string?][] = [
    [t("가장 낮은 온도"), `${a.min}℃`, `${b.min}℃`], [t("틀릴 수 있는 범위"), band(a.min_band), band(b.min_band), "mean"], [t("가장 높은 온도"), `${a.max}℃`, `${b.max}℃`], [t("온도 출렁임"), `${a.swing}℃`, `${b.swing}℃`], [t("자리별 차이"), `${a.spread}℃`, `${b.spread}℃`, "spot"],
    [t("알맞은 시간"), `${Math.round((a.ok_h / a.hours) * 100)}%`, `${Math.round((b.ok_h / b.hours) * 100)}%`, "ok"], [t("최고 CO₂"), `${n0(a.co2_max)}`, `${n0(b.co2_max)}`, "co2"], [t("최고 암모니아"), `${a.nh3_max.toFixed(0)}ppm`, `${b.nh3_max.toFixed(0)}ppm`, "nh3"], [t("하루 전력"), `${n0(a.kwh_day)}kWh`, `${n0(b.kwh_day)}kWh`],
  ];
  return (
    <div className="vt-verdict">
      {lines.length ? <ul>{lines.map((l, k) => <li key={k} className={l.bad ? "is-bad" : undefined}>{l.text}{l.at && <button type="button" onClick={() => go(l.at!)}>{t("그때 보기")}</button>}</li>)}</ul> : <p className="is-ok">{t("이 날씨에서는 내 설정으로도 알맞은 온도를 지킵니다.")}</p>}
      <table><thead><tr><th /><th>{t("내 설정")}</th><th>{t("자동 조절")}</th></tr></thead><tbody>{rows.map((r) => <tr key={r[0]}><th scope="row">{r[0]}{r[3] && <Tip k={r[3]} />}</th><td>{r[1]}</td><td>{r[2]}</td></tr>)}</tbody></table>
    </div>
  );
}

function Check({ t, c, spec, pick }: { t: T; c: VentCheck; spec: VentSpec; pick: (n: number) => void }) {
  const best = Math.min(...c.sweep.map((r) => r.hot_max));
  const enough = c.sweep.find((r) => r.hot_max <= best + 0.3);
  return (
    <>
      <p className="vt-line">{t("가장 덥던 {a} ({x}~{y}℃), 가장 춥던 {b} ({p}~{q}℃) 기준입니다.", { a: c.hot_day.date.replaceAll("-", "."), x: c.hot_day.t_min, y: c.hot_day.t_max, b: c.cold_day.date.replaceAll("-", "."), p: c.cold_day.t_min, q: c.cold_day.t_max })}</p>
      <div className="sh-scroll">
        <table className="sh-table ol-table vt-sweep">
          <thead><tr><th>{t("팬 대수")}</th><th>{t("더운 날 최고")}</th><th>{t("체감 최고")}<Tip k="et" /></th><th>{t("30℃ 넘는 시간")}</th><th>{t("최고 풍속")}</th><th>{t("수당 풍량")}<Tip k="qbird" /></th><th>{t("정압")}</th><th>{t("추운 날 최저")}</th><th /></tr></thead>
          <tbody>
            {c.sweep.map((r) => (
              <tr key={r.fans} className={r.fans === c.now.fans ? "is-now" : undefined}>
                <th scope="row">{t("{n}대", { n: r.fans })}{r.fans === c.now.fans && <small>{t("지금 설계")}</small>}</th>
                <td>{r.hot_max}℃</td><td>{r.hot_et}℃</td><td>{t("{h}시간", { h: r.hot_h })}</td><td>{r.v_max.toFixed(1)}m/s</td><td>{r.q_bird}㎥/h</td><td>{r.dp_max.toFixed(0)}Pa</td><td>{r.cold_min}℃</td>
                <td>{r.fans !== c.now.fans && <button type="button" className="btn-ghost" onClick={() => pick(r.fans)}>{t("이걸로")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="vt-find">
        {enough && <li>{enough.fans < c.sweep[c.sweep.length - 1].fans ? t("기온만 보면 {n}대에서 거의 다 내려갑니다. 그보다 늘리면 바람이 빨라져 체감온도가 {a}℃에서 {b}℃로 내려갑니다.", { n: enough.fans, a: enough.hot_et, b: c.sweep[c.sweep.length - 1].hot_et }) : t("팬을 늘릴수록 온도가 계속 내려갑니다. 더 많은 대수도 넣어 보세요.")}</li>}
        {spec.pad_area <= 0 && c.now.hot_max > c.hot_day.t_max - 1 && <li>{t("가장 더운 날은 바깥이 {t}℃라 팬만으로는 그 아래로 못 내립니다. 쿨링패드 넓이를 넣고 다시 점검해 보세요.", { t: c.hot_day.t_max })}</li>}
        {c.now.cold_min < 16 && <li>{t("가장 추운 날은 최소 환기만 해도 {v}℃까지 내려갑니다. 단열을 높이거나 난방이 필요합니다.", { v: c.now.cold_min })}</li>}
        {c.now.kwh_year != null && <li>{t("지난 1년 날씨로 자동 조절하면 팬 전력은 1년에 약 {v}kWh입니다.", { v: n0(c.now.kwh_year) })}</li>}
      </ul>
    </>
  );
}

function Compare({ t, rows, fans }: { t: T; rows: { d: VentDesign; r: VentCheckRow }[]; fans: VentOptions["fans"] }) {
  const line: [string, (x: { d: VentDesign; r: VentCheckRow }) => string][] = [
    [t("크기"), ({ d }) => `${d.spec.length}×${d.spec.width}×${d.spec.height}m`], [t("층수"), ({ d }) => t("{n}층", { n: d.spec.floors })], [t("전체 수수"), ({ d }) => n0(d.spec.birds * d.spec.floors)],
    [t("팬"), ({ d }) => `${fans.find((f) => f.id === d.spec.fan_id)?.name ?? t("직접 입력")} ${d.spec.fans * d.spec.floors}`], [t("쿨링패드"), ({ d }) => (d.spec.pad_area ? `${d.spec.pad_area}㎡` : t("없음"))],
    [t("더운 날 최고"), ({ r }) => `${r.hot_max}℃`], [t("30℃ 넘는 시간"), ({ r }) => t("{h}시간", { h: r.hot_h })], [t("추운 날 최저"), ({ r }) => `${r.cold_min}℃`], [t("수당 풍량"), ({ r }) => `${r.q_bird}㎥/h`], [t("1년 팬 전력"), ({ r }) => (r.kwh_year == null ? "–" : `${n0(r.kwh_year)}kWh`)],
  ];
  return (
    <div className="sh-scroll"><table className="sh-table ol-table"><thead><tr><th />{rows.map(({ d }) => <th key={d.id}>{d.name}</th>)}</tr></thead>
      <tbody>{line.map(([l, f]) => <tr key={l}><th scope="row">{l}</th>{rows.map((x) => <td key={x.d.id}>{f(x)}</td>)}</tr>)}</tbody></table></div>
  );
}
