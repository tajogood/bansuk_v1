"use client";

/* 계사 환기 시뮬레이션: 팬 대수·입기창을 바꾸면 바깥 날씨에 따라 계사 안이 어떻게 되는지 3D와 그래프로 본다.
   '내 설정'(정해 둔 값으로 계속)과 '자동 조절'(바깥에 맞춰 대수를 바꿈)을 늘 나란히 계산한다. 팬을 직접 움직이지는 않는다. */
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import FanChoice from "@/components/vent/FanChoice";
import { FloorHint, TierSelect, TierTable, tierKey, tierOf, tierOptions, tierPins, type TierPick } from "@/components/vent/Tiers";
import Kinds from "@/components/vent/Kinds";
import { PART, type Body } from "@/components/vent/color";
import Tip from "@/components/vent/Tip";
import TimeChart from "@/components/vent/TimeChart";
import type { Look } from "@/components/vent/Barn3D";
import Slice, { type Plane } from "@/components/vent/Slice";
import { barnOf, cageRows, quickField, type Report } from "@/components/vent/barn";
import type { Setup } from "@/components/vent/cfd.worker";
import { useCfd } from "@/components/vent/useCfd";
import { FULL, legendCss, show, spanOf, tempCss, type Metric } from "@/components/vent/color";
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
type Res = { floors: { mine: VentRun; auto: VentRun; empty: boolean }[]; shared: boolean; weather_source: "hourly" | "daily" | "manual" };
type Num = { [K in keyof VentSpec]-?: VentSpec[K] extends number ? K : never }[keyof VentSpec];

export default function VentilationPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [o, setO] = useState<VentOptions | null>(null);
  const [spec, setSpec] = useState<VentSpec | null>(null);
  const [ctl, setCtl] = useState<VentControl | null>(null);
  const [quote, setQuote] = useState<VentQuote | null>(null);
  const [tier, setTier] = useState<TierPick>(null); // 볼 케이지 층
  const [only, setOnly] = useState<number | null>(null); // 한 층만 볼 때 그 층 (0부터). null 이면 모두
  const [pick, setPick] = useState("new"); // new | h{계사} | d{설계}
  const [name, setName] = useState("");
  const [wx, setWx] = useState<VentWx>({ kind: "live" });
  const [all, setAll] = useState<Res | null>(null);
  const [who, setWho] = useState<"mine" | "auto">("mine");
  const [i, setI] = useState(0);
  const [play, setPlay] = useState(false);
  const [view, setView] = useState<Look["view"]>("flow");
  const [metric, setMetric] = useState<Metric>("temp");
  const [plane, setPlane] = useState<Plane>("long");
  const [pos, setPos] = useState(0.5); // 자르는 자리 0~1
  const [setup, setSetup] = useState<Setup>({ model: "rng", level: 1 }); // CFD 난류 모델과 해상도
  const [solid, setSolid] = useState<Look["solid"]>("fog");
  const [dense, setDense] = useState(0.5); // 반투명 히트맵의 진하기 0~1
  const [wind, setWind] = useState(true);
  const [boost, setBoost] = useState(true); // 히트맵에서 작은 차이도 보이게
  const [flat, setFlat] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [chk, setChk] = useState<VentCheck | null>(null);
  const [obs, setObs] = useState<VentObs[]>([{ hour: 5, t_out: 0, rh_out: 70, fans: 3, t_in: 18 }]);
  const [cal, setCal] = useState<VentCal | null>(null);
  const [cmp, setCmp] = useState<Record<string, VentCheckRow> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [bodies, setBodies] = useState<Record<Look["view"], Body>>({ flow: "solid", heat: "solid" }); // 구조물 보기
  const [inside, setInside] = useState(false);
  const [walk, setWalk] = useState(0.1);
  const seq = useRef(0);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
    if (window.innerWidth < 700) setSetup({ model: "rng", level: 0 }); // 휴대폰은 성긴 칸부터
    setReady(true);
  }, []);

  const start = useCallback((opt: VentOptions, key: string) => {
    setPick(key);
    setChk(null);
    setCal(null);
    setMsg(null);
    setOnly(null);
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
    setAll(null);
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
      ventApi.simulate(session.token, farmId, { spec, control: { ...ctl, fans: Math.min(ctl.fans, spec.fans) }, weather: wx }).then((r) => {
        if (me !== seq.current) return;
        setAll((old) => {
          if (!old || old.floors[0].mine.steps[0].at !== r.floors[0].mine.steps[0].at || old.floors[0].mine.steps.length !== r.floors[0].mine.steps.length) setI(Math.max(0, r.floors[0].mine.steps.findIndex((s) => s.at === r.floors[0].mine.summary.min_at)));
          return r;
        });
        setErr(null);
      }, (e) => { if (me === seq.current) setErr((e as Error).message); });
    }, 220);
    return () => clearTimeout(id);
  }, [session, farmId, spec, ctl, wx, o]);

  // 아래 숫자와 그래프는 한 층의 것: 모두 볼 때는 가장 추운 층
  const cur = all ? Math.min(only ?? all.floors.reduce((a, f, n) => (!f.empty && (all.floors[a].empty || f[who].summary.min < all.floors[a][who].summary.min) ? n : a), 0), all.floors.length - 1) : 0;
  const res = useMemo(() => (all ? { ...all.floors[cur], weather_source: all.weather_source } : null), [all, cur]);
  const run = res?.[who];
  const total = run?.steps.length ?? 0;
  useEffect(() => {
    if (!play || !total) return;
    const id = setInterval(() => setI((x) => (x + 1) % total), 160);
    return () => clearInterval(id);
  }, [play, total]);

  const step = run?.steps[Math.min(i, total - 1)];
  const fanMm = o?.fans.find((f) => f.id === spec?.fan_id)?.size_mm ?? 1380;
  const now = useMemo(() => all?.floors.map((f) => f[who].steps[Math.min(i, total - 1)]) ?? null, [all, who, i, total]);
  // 한 공간인 여러 층은 건물 하나를 통째로 푼다
  const one = !!all?.shared, cases = useMemo(() => (now && one ? now.slice(0, 1) : now), [now, one]);
  const barn = useMemo(() => (spec ? barnOf(one ? spec : { ...spec, floors: 1 }) : null), [spec, one]);
  const cages = barn && barn.housing === "cage" ? cageRows(barn) : null;
  const cfd = useCfd(spec, play || flat ? null : cases, fanMm, setup);
  const solved = cfd.reports.length > 0 && cfd.reports.every((r) => r?.done);
  const cfdKey = cfd.reports.map((r) => (r ? r.progress : -1)).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scene = useMemo(() => cases?.map((s, f) => ({ step: s, field: (!play && cfd.reports[f]?.field) || quickField(s) })) ?? [], [cases, cfdKey, play]);
  const range = useMemo(() => (boost && scene.length ? spanOf(scene.filter((_, f) => one || only === null || only === f).map((x) => x.field), metric) : null), [boost, scene, only, metric, one]);
  const body = bodies[view];
  const look = useMemo<Look>(() => ({ view, metric, plane, pos, solid, dense, wind, range, body, inside, walk, tier }), [view, metric, plane, pos, solid, dense, wind, range, body, inside, walk, tier]);
  const pins = useMemo(() => (barn && inside ? tierPins(t, barn, walk, one ? 0 : only ?? 0, one ? only ?? 0 : 0, tier) : undefined), [barn, inside, walk, one, only, tier, t]);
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
  const span = (f: number, s: VentRun["steps"][number]) => { const r = play ? null : cfd.reports[one ? 0 : f], v = r && (one ? r.floors[f] : [r.lo, r.hi]); return v ? `${v[0].toFixed(1)}~${v[1].toFixed(1)}℃` : `${s.tmin.toFixed(0)}~${s.tmax.toFixed(0)}℃`; }; // CFD 가 있으면 그 값
  const meanOf = (f: number, s: VentRun["steps"][number]) => { const r = play ? null : cfd.reports[one ? 0 : f]; return r?.done ? r.floors[one ? f : 0][2] : s.mean; }; // 다 풀었으면 CFD 의 닭 자리 평균
  // 층마다 수수: 하나라도 다르면 목록으로 두고, 모두 같으면 비운다
  const hens = spec ? Array.from({ length: spec.floors }, (_, f) => spec.floor_birds?.[f] ?? spec.birds) : [];
  const setHens = (f: number, v: number) => setSpec((s) => { if (!s) return s; const a = Array.from({ length: s.floors }, (_, n) => (n === f ? v : s.floor_birds?.[n] ?? s.birds)); return { ...s, floor_birds: a.every((x) => x === s.birds) ? null : a }; });
  const nameOf = (f: number) => t("건물 {n}층", { n: f + 1 });
  // 동 기록에서 가져온 수수는 동 전체이므로 층수를 바꾸면 층마다 나눠 담는다
  // 여러 층은 칸이 많아 오래 걸리므로 성긴 칸부터
  const setFloors = (n: number) => { if (n > 1) setSetup((x) => ({ ...x, level: 0 })); setSpec((s) => (s ? { ...s, floors: n, floor_birds: null, birds: pick === "new" ? s.birds : Math.max(100, Math.round((s.birds * s.floors) / n)) } : s)); setChk(null); setOnly(null); };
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

          <section className="vt-inner"><h2>{t("계사 안 구조")}<Tip k="inner" /></h2><Kinds spec={spec} on={(s) => { setSpec(s); setChk(null); setOnly(null); setTier(null); }} /><p>{spec.housing === "cage" ? <><TierSelect spec={spec} on={(n) => { set("tiers", n); setTier(null); }} /><label>{t("케이지 줄 수")}<select value={spec.rows} onChange={(e) => set("rows", Number(e.target.value))}><option value={0}>{t("폭에 맞춰 자동")}</option>{Array.from({ length: 12 }, (_, n) => <option key={n + 1} value={n + 1}>{t("{n}줄", { n: n + 1 })}</option>)}</select></label>{cages && <span>{t("{n}줄, 통로 {a}m, 층 간격 {p}cm, 케이지 높이 {h}m", { n: cages.at.length, a: cages.aisle.toFixed(2), p: Math.round(cages.pitch * 100), h: cages.bands[0][1].toFixed(1) })}{cages.pitch < (cages.stair ? 0.42 : 0.55) && <b className="is-bad"> {t("처마가 낮아 케이지 층 간격이 실제보다 좁습니다. {n}층이면 처마 높이가 {h}m 이상이어야 합니다.", { n: spec.tiers, h: ((cages.stair ? 0.45 : 0.59) * spec.tiers + 0.35).toFixed(1) })}</b>}{cages.aisle < 0.8 && <b className="is-bad"> {t("통로가 좁습니다. 줄 수를 줄이거나 폭을 넓히세요.")}</b>}</span>}</> : <><label>{t("산란상")}<select value={spec.nests} onChange={(e) => set("nests", e.target.value as VentSpec["nests"])}><option value="none">{t("없음")}</option><option value="one">{t("한쪽 벽")}</option><option value="both">{t("양쪽 벽")}</option></select></label><label className="vt-boost"><input type="checkbox" checked={spec.perch} onChange={(e) => set("perch", e.target.checked)} />{t("횃대")}</label></>}</p><FloorHint spec={spec} on={(n) => { setSpec((s) => (s ? { ...s, housing: "cage", cage_form: s.housing === "cage" ? s.cage_form : "h", rows: 0, tiers: n, floors: 1, floor_birds: null, birds: pick === "new" ? s.birds : s.birds * s.floors } : s)); setChk(null); setOnly(null); setTier(null); }} /></section>

          <div className="vt-main">
            <section className="vt-stage">
              <div className="vt-tools">
              <div className="vt-toggle" role="group" aria-label={t("보는 운전")}>
                <button type="button" aria-pressed={who === "mine"} onClick={() => setWho("mine")}>{t("내 설정")}</button>
                <button type="button" aria-pressed={who === "auto"} onClick={() => setWho("auto")}>{t("자동 조절")}</button>
              </div>
              {spec.floors > 1 && !one && (
                <div className="vt-toggle" role="group" aria-label={t("보는 건물 층")}>
                  <button type="button" aria-pressed={only === null} onClick={() => setOnly(null)}>{t("모두")}</button>
                  {Array.from({ length: spec.floors }, (_, f) => <button key={f} type="button" aria-pressed={only === f} onClick={() => setOnly(f)}>{nameOf(f)}</button>)}
                </div>
              )}
              {!flat && (
                <div className="vt-toggle" role="group" aria-label={t("보기 방식")}>
                  <button type="button" aria-pressed={view === "flow"} onClick={() => setView("flow")}>{t("공기 흐름")}</button>
                  <button type="button" aria-pressed={view === "heat"} onClick={() => setView("heat")}>{t("히트맵")}</button>
                </div>
              )}
              {!flat && (
                <div className="vt-toggle" role="group" aria-label={t("보는 자리")}>
                  <button type="button" aria-pressed={!inside} onClick={() => setInside(false)}>{t("밖에서")}</button>
                  <button type="button" aria-pressed={inside} onClick={() => setInside(true)}>{t("통로에서")}</button>
                </div>
              )}
              {!flat && (
                <div className="vt-toggle" role="group" aria-label={t("구조물")}>
                  {([["solid", t("구조물 진하게")], ["faint", t("흐리게")], ["off", t("끄기")]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={body === k} onClick={() => setBodies({ ...bodies, [view]: k })}>{l}</button>)}
                </div>
              )}
              {!flat && spec.housing === "cage" && <div className="vt-toggle" role="group" aria-label={t("보는 케이지 층")}>{tierOptions(t, spec.tiers).map(([k, l]) => <button key={k} type="button" aria-pressed={tierKey(tier) === k} onClick={() => setTier(tierOf(k))}>{l}</button>)}</div>}
              <div className="vt-toggle" role="group" aria-label={t("색으로 볼 값")}>
                {([["temp", t("온도")], ["rh", t("습도")], ["speed", t("풍속")], ["co2", "CO₂"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)}>{l}</button>)}
              </div>
              <Tip k={view === "heat" && !flat ? "heatmap" : "scene"} />
              {!flat && view === "heat" && (tier === null || spec.housing !== "cage") && (
                <div className="vt-toggle" role="group" aria-label={t("히트맵 모양")}>
                  {([["fog", t("반투명")], ["block", t("덩어리")], ["many", t("여러 단면")], ["one", t("한 단면")]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={solid === k} onClick={() => setSolid(k)}>{l}</button>)}
                </div>
              )}
              <label className="vt-boost"><input type="checkbox" checked={boost} onChange={(e) => setBoost(e.target.checked)} />{t("차이 강조")}<Tip k="boost" /></label>
              </div>
              {step ? (
                <>
                  {!flat && scene.length > 0 && barn && <div className="vt-scene"><Barn3D pins={pins} playing={play || cfd.failed} spec={barn} floors={scene} only={only !== null && only < scene.length ? only : null} fanMm={fanMm} look={look} onFail={() => setFlat(true)} label={view === "heat" ? t("계사 안 히트맵") : t("계사 안 온도와 공기 흐름")} /><Loading t={t} reports={cfd.reports} failed={cfd.failed} play={play} /></div>}
                  {!flat && inside && <div className="vt-cut"><Range label={t("통로에서 선 자리")} unit="m" min={0} max={Math.round(spec.length)} v={Math.round(walk * spec.length)} on={(v) => setWalk(v / spec.length)} /></div>}
                  {!flat && body !== "off" && <p className="vt-parts">{(spec.housing === "cage" ? [[PART.feed, t("급이통")], [PART.egg, t("집란벨트")], ...(spec.cage_form === "h" ? [[PART.manure, t("분뇨벨트")]] : []), ...(barn && barn.levels > 1 ? [[PART.deck, t("층 바닥")]] : cages?.walks.length ? [[PART.deck, t("통로 발판")]] : [])] : [[PART.pan, t("급이라인")], [PART.water, t("급수라인")], ...(spec.nests !== "none" ? [[PART.nest, t("산란상")]] : []), ...(spec.perch ? [[PART.perch, t("횃대")]] : [])]).map(([c, l]) => <span key={l}><i style={{ background: c }} />{l}</span>)}</p>}
                  <div className="vt-legend"><div><i style={{ background: legendCss(metric, range) }} /><p>{[0, 0.25, 0.5, 0.75, 1].map((p) => { const [a, b] = range ?? FULL[metric]; return <span key={p}>{show(metric, a + (b - a) * p)}</span>; })}</p></div><span className="is-note">{range ? ((one || scene.length > 1) && only === null ? t("모든 층을 같은 눈금으로 칠했습니다") : t("지금 계사 안의 차이를 넓혀 칠한 색입니다")) : ""}</span></div>
                  {!flat && view === "heat" && solid === "fog" && (tier === null || spec.housing !== "cage") && <div className="vt-cut vt-fog"><Range label={t("진하기")} unit="%" min={0} max={100} v={Math.round(dense * 100)} on={(v) => setDense(v / 100)} /><label className="vt-boost"><input type="checkbox" checked={wind} onChange={(e) => setWind(e.target.checked)} />{t("바람도 함께")}</label></div>}
                  {!flat && view === "heat" && (solid === "block" || solid === "one") && (tier === null || spec.housing !== "cage") && <div className="vt-cut"><CutBar t={t} spec={barn ?? spec} plane={plane} pos={pos} onPlane={setPlane} onPos={setPos} /></div>}
                  <Cfd t={t} reports={cfd.reports} failed={cfd.failed} play={play} setup={setup} onSetup={setSetup} nameOf={nameOf} />
                  <div className="vt-time">
                    <button type="button" className="btn-ghost" disabled={!play && !flat && !cfd.failed && !solved} title={!play && !flat && !cfd.failed && !solved ? t("공기 흐름 계산이 끝나면 누를 수 있습니다") : undefined} onClick={() => setPlay(!play)} aria-label={play ? t("멈춤") : t("시간 흘려 보기")}>{play ? "❚❚" : "▶"}</button>
                    <input type="range" min={0} max={total - 1} value={Math.min(i, total - 1)} onChange={(e) => { setPlay(false); setI(Number(e.target.value)); }} aria-label={t("시각")} />
                    <b>{when(step.at)}</b>
                  </div>
                  {cages && barn && scene[one ? 0 : cur]?.field.real && <TierTable barn={barn} field={scene[one ? 0 : cur].field} storey={one ? cur : 0} pick={tier} onPick={setTier} />}
                  {now && now.length > 1 && (
                    <table className="vt-floors"><thead><tr><th>{t("건물 층")}</th><th>{t("닭")}<Tip k="floorbirds" /></th><th>{t("평균 온도")}</th><th>{t("닭 자리 온도")}</th><th>{t("습도")}</th><th>CO₂</th><th>{one ? t("도는 팬 (건물 전체)") : t("도는 팬")}</th></tr></thead>
                      <tbody>{now.map((x, f) => ({ x, f })).reverse().map(({ x, f }) => <tr key={f} className={f === cur ? "is-now" : undefined}><th scope="row"><button type="button" onClick={() => setOnly(f)}>{nameOf(f)}</button></th><td><label className="vt-hen"><input type="checkbox" checked={hens[f] > 0} onChange={(e) => setHens(f, e.target.checked ? spec.birds : 0)} />{hens[f] > 0 ? t("{n}수", { n: n0(hens[f]) }) : t("빈 층")}</label></td><td><b>{meanOf(f, x).toFixed(1)}℃</b></td><td>{span(f, x)}</td><td>{x.rh}%</td><td>{n0(x.co2)}ppm</td><td>{fansText(x.fans)}</td></tr>)}</tbody></table>
                  )}
                  <dl className="vt-now">
                    <div><dt>{t("바깥")}</dt><dd>{step.out.toFixed(1)}℃<small>{step.out_rh}%</small></dd></div>
                    <div className="is-main"><dt>{t("계사 안 평균")}<Tip k="mean" /></dt><dd style={{ color: "var(--bs-ink)" }}><i style={{ background: tempCss(meanOf(cur, step)) }} />{meanOf(cur, step).toFixed(1)}℃<small>({step.lo.toFixed(0)}~{step.hi.toFixed(0)})</small></dd></div>
                    <div><dt>{t("자리별 온도")}<Tip k="spot" /></dt><dd>{span(cur, step)}</dd></div>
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
              {spec.floors > 1 && <p className="vt-other">{t("아래는 {n}의 결과입니다.", { n: nameOf(cur) })} {only === null && (all?.floors.some((f) => f.empty) ? t("닭이 있는 층 가운데 가장 추운 층을 골랐습니다.") : t("가장 추운 층을 골랐습니다."))}</p>}
              {res && <Verdict t={t} a={res.mine.summary} b={res.auto.summary} spec={spec} fansText={fansText} go={(at) => { setWho("mine"); setPlay(false); setI(Math.max(0, res.mine.steps.findIndex((s) => s.at === at))); }} />}
            </section>
          </div>

          {scene.length > 0 && (
            <section className="sh-card fr-gap">
              <div className="fr-tools">
                <h2>{t("잘라 보기")}<Tip k="heatmap" /> <small>{step && when(step.at)}</small></h2>
              </div>
              <CutBar t={t} spec={barn ?? spec} plane={plane} pos={pos} onPlane={setPlane} onPos={setPos} />
              <div className="vs-list">{scene.map((x, f) => ({ x, f })).filter(({ x, f }) => (one || only === null || only === f) && (x.field.real || play || cfd.failed)).reverse().map(({ x, f }) => <Slice key={f} spec={barn!} field={x.field} plane={plane} pos={pos} metric={metric} range={range} label={scene.length > 1 ? nameOf(f) : plane === "cross" ? t("팬 쪽에서 본 단면") : plane === "long" ? t("옆에서 본 단면") : t("위에서 본 단면")} />)}</div>
              <p className="vt-cap">{t("색은 위에서 고른 값, 화살표는 바람의 방향입니다.")} {spec.housing === "cage" ? (spec.cage_form === "h" ? t("네모는 케이지, 그 밑의 굵은 선은 공기가 못 지나는 분뇨벨트입니다.") : t("네모는 케이지입니다.")) : t("갈색은 산란상과 횃대, 빨간 것은 급이기입니다.")} {barn && barn.levels > 1 && plane !== "flat" && t("굵은 가로선은 층 바닥이고, 점선은 구멍 난 바닥입니다.")} {plane === "long" && t("보기 쉽게 높이를 늘려 그렸습니다.")} {plane !== "cross" && t("왼쪽이 앞 끝, 오른쪽이 팬 쪽입니다.")}</p>
            </section>
          )}

          {res && (
            <section className="sh-card fr-gap">
              <h2>{t("시간에 따라")} <small>{t("그래프를 누르면 그 시각의 계사를 보여 줍니다")}</small></h2>
              <TimeChart label={t("계사 안 온도")} times={res.mine.steps.map((s) => s.at)} cursor={i} onCursor={(x) => { setPlay(false); setI(x); }} band={o.comfort} unit="℃" digits={1} height={240} lines={[
                { name: t("바깥"), color: "#8a9a92", values: res.mine.steps.map((s) => s.out), dash: true },
                { name: t("내 설정"), color: "#d9730d", values: res.mine.steps.map((s) => s.mean), lo: res.mine.steps.map((s) => s.lo), hi: res.mine.steps.map((s) => s.hi) },
                { name: t("자동 조절"), color: "#2a9d6f", values: res.auto.steps.map((s) => s.mean), lo: res.auto.steps.map((s) => s.lo), hi: res.auto.steps.map((s) => s.hi) },
              ]} />
              <p className="vt-cap">{t("선 둘레의 옅은 폭은 계산이 틀릴 수 있는 범위입니다.")} {t("초록 띠는 닭에게 알맞은 {a}~{b}℃ (농촌진흥청)", { a: o.comfort[0], b: o.comfort[1] })}. {res.weather_source === "hourly" ? t("시간별 예보로 계산했습니다.") : t("하루 최저·최고 기온으로 시간대 흐름을 그려 계산했습니다.")}</p>
              {all && all.floors.length > 1 && <TimeChart label={t("층마다 평균 온도")} times={res.mine.steps.map((s) => s.at)} cursor={i} onCursor={(x) => { setPlay(false); setI(x); }} band={o.comfort} unit="℃" digits={1} height={200} lines={[{ name: t("바깥"), color: "#8a9a92", values: res.mine.steps.map((s) => s.out), dash: true }, ...all.floors.map((f, n) => ({ name: nameOf(n), color: ["#3a7bd5", "#2a9d6f", "#d9730d"][n], values: f[who].steps.map((s) => s.mean) }))]} />}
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
            {spec.floors > 1 && <p className="vt-note">{t("아래 값은 모두 한 층 기준입니다. 건물 전체로는 {a}수, 팬 {b}대입니다.", { a: n0(hens.reduce((x, y) => x + y, 0)), b: spec.fans * spec.floors })}</p>}
            <div className="vt-form">
              <fieldset><legend>{t("계사")}</legend>
                <label><i>{t("건물 층수")}<Tip k="floors" /></i><select value={spec.floors} onChange={(e) => setFloors(Number(e.target.value))}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n === 1 ? t("단층 건물") : t("{n}층 건물", { n })}</option>)}</select></label>
                {spec.floors > 1 && <label><i>{t("층 바닥 모양")}<Tip k="kind" /></i><select value={spec.housing === "floor" && spec.floor_kind === "walk" ? "sealed" : spec.floor_kind} onChange={(e) => set("floor_kind", e.target.value as VentSpec["floor_kind"])}>{spec.housing === "cage" && <option value="walk">{t("복도에만 바닥 (한 공간)")}</option>}<option value="side">{t("양옆 바닥, 가운데 뚫림 (한 공간)")}</option><option value="sealed">{t("층마다 막힌 바닥")}</option></select></label>}
                {((one && spec.floor_kind === "walk") || !!cages?.walks.length) && <F tip="deck" s={spec} k="deck_open" l={t("복도 바닥의 구멍 비율")} u="%" step={5} on={set} />}
                {spec.floors > 1 && spec.floor_kind === "side" && <F s={spec} k="void_width" l={t("가운데 뚫린 폭")} u="m" step={0.5} on={set} />}
                {spec.floors > 1 && spec.floor_kind === "sealed" && <F tip="shaft" s={spec} k="shaft_area" l={t("층 사이 뚫린 넓이")} u="㎡" step={0.5} on={set} />}
                <F s={spec} k="length" l={t("길이")} u="m" on={set} /><F s={spec} k="width" l={t("폭")} u="m" on={set} /><F tip="height" s={spec} k="height" l={t("처마 높이")} u="m" step={0.1} on={set} />
                <label><i>{t("단열·틈새")}<Tip k="tight" /></i><select value={spec.tightness} onChange={(e) => set("tightness", e.target.value as VentSpec["tightness"])}><option value="tight">{t("새 건물, 틈새 적음")}</option><option value="normal">{t("보통")}</option><option value="loose">{t("오래됨, 틈새 많음")}</option></select></label>
                <F tip="u" s={spec} k="u_wall" l={t("벽 열관류율")} u="W/㎡K" step={0.05} on={set} /><F tip="u" s={spec} k="u_roof" l={t("지붕 열관류율")} u="W/㎡K" step={0.05} on={set} />
                <F tip="free" s={spec} k="free_area" l={t("공기 지나는 단면")} u="%" on={set} />
              </fieldset>
              <fieldset><legend>{t("닭")}</legend>
                <F s={spec} k="birds" l={spec.floors > 1 ? t("한 층을 채운 수수") : t("수수")} u={t("수")} step={1000} on={set} />{spec.floors > 1 && hens.map((h, f) => <label key={f}><i>{t("건물 {n}층 수수", { n: f + 1 })}{f === 0 && <Tip k="floorbirds" />}</i><span><input type="number" inputMode="numeric" min={0} max={500000} step={1000} value={h} onChange={(e) => setHens(f, Math.max(0, Math.min(500000, Math.round(Number(e.target.value) || 0))))} /><em>{t("수")}</em></span></label>)}<F s={spec} k="weight_kg" l={t("체중")} u="kg" step={0.05} on={set} /><F tip="egg" s={spec} k="egg_kg" l={t("수당 산란량")} u={t("kg/일")} step={0.005} on={set} />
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
            <p><b>{t("며칠의 변화")}</b> {t("계사를 {n}칸(길이 12 × 높이 3 × 벽 쪽과 가운데)으로 나눠, 칸마다 열·습기·CO₂·암모니아가 들고 나는 양을 15분마다 맞춥니다. 바닥 콘크리트와 케이지가 품는 열, 바람과 온도 차로 새는 공기, 지붕에 드는 햇볕도 넣습니다.", { n: o.zones })}</p>
            <p><b>{t("고른 시각의 공기 흐름 (CFD)")}</b> {t("층마다 수만~수십만 칸에서 공기의 속도와 압력(나비에·스토크스 식), 부력, 온도·습기·CO₂를 함께 풉니다. 벽 가까이는 칸을 잘게 나누고 벽법칙으로 마찰을 셈합니다. 케이지는 바람을 막는 다공질(Tong 외 2019의 현장 맞춤값)로 봅니다. 풍량과 정압은 위 계산에서 받습니다. 이 기기에서 직접 계산합니다.")}</p>
            <p><b>{t("CFD 를 믿을 수 있나요?")}</b> {t("답이 알려진 문제를 풀어 견준 결과입니다. 상용 프로그램을 점검할 때도 쓰는 문제들입니다.")}</p>
            <div className="sh-scroll"><table className="sh-table ol-table">
              <thead><tr><th>{t("난류 모델")}</th><th>{t("계단 뒤 바람이 다시 붙는 거리")}<br /><small>{t("실험 7.0±0.5")}</small></th><th>{t("방 바닥의 되돌이 바람")}<br /><small>{t("실험 약 0.32")}</small></th><th>{t("벽 마찰")}<br /><small>{t("실험식 0.0041")}</small></th></tr></thead>
              <tbody>{CHECKS.map(([m, a, b, c]) => <tr key={m}><th scope="row">{t(m)}</th><td>{a}</td><td>{b}</td><td>{c}</td></tr>)}</tbody>
            </table></div>
            <p>{t("온도 차로 도는 공기의 표준문제(de Vahl Davis 1983)에서는 열전달이 1% 안으로 맞았습니다. 하지만 실제 계사에서 잰 바람과는 아직 견주지 못했습니다. 팬 날개, 닭 한 마리, 입기창 모서리처럼 칸보다 작은 것은 풀지 않습니다. 시공을 확정하는 보고서용 해석은 전문 업체의 검토를 받으세요.")}</p>
            <p><b>{t("보여 주지 못하는 것")}</b> {t("바람이 부는 방향, 긴 통로에서 생기는 압력 손실은 계산하지 않습니다.")}</p>
            <p><b>{t("여러 층은 어떻게 보나요?")}</b> {t("'한 공간'은 건물 하나를 통째로 풀고, 층 바닥이 있는 자리에서 공기가 막히거나 구멍으로 새어 지나가게 합니다. 국내 2층 계사를 잰 연구(2026)의 건물도 5줄 8단 케이지를 층마다 4단씩 나눈 구조였고, 축산 시설기준은 케이지 3~5단마다 고정식 복도를 두게 합니다. '층마다 막힌 바닥'은 층을 따로 풀고 계단이나 벨트 구멍으로 오르는 공기와 바닥을 지나는 열로 잇습니다.")} {t("아래층에서 빠진 공기가 위층 입기창으로 다시 드는 것은 넣지 않습니다.")}</p>
            <p><b>{t("근거 자료 없이 가정한 값")}</b> {o.assume.map((a) => `${t(a.label)} ${a.value}${t(a.unit)}`).join(", ")}</p>
          </details>
        </>
      )}
    </main>
  );
}

/** 그림 위에 크게 띄우는 진행 상황 */
function Loading({ t, reports, failed, play }: { t: T; reports: (Report | null)[]; failed: boolean; play: boolean }) {
  const got = reports.filter((r) => r !== null), done = got.length > 0 && got.length === reports.length && got.every((r) => r.done), p = Math.round((reports.reduce((a, r) => a + (r?.progress ?? 0), 0) / Math.max(1, reports.length)) * 100), left = Math.max(0, ...got.map((r) => r.left));
  if (play) return <div className="vt-load is-side" role="status"><b>{t("시간 흘려 보는 중")}</b><span>{t("온도만 어림해 보여 줍니다. 멈추면 그 시각의 바람을 계산합니다.")}</span></div>;
  if (failed) return <div className="vt-load is-side" role="status"><b>{t("이 기기에서는 바람을 계산하지 못합니다")}</b><span>{t("온도만 어림해 보여 줍니다.")}</span></div>;
  if (done) return null;
  const ready = got.length > 0;
  return (
    <div className={`vt-load${ready ? " is-side" : ""}`} role="status">
      <b>{t("공기 흐름 계산 중")} {p}%</b>
      <progress max={100} value={p} />
      <span>{ready ? t("지금 보이는 바람은 중간 결과입니다. 남은 시간 약 {s}", { s: left < 90 ? t("{n}초", { n: Math.max(5, Math.ceil(left / 5) * 5) }) : t("{n}분", { n: Math.round(left / 60) }) }) : t("곧 바람이 나타납니다")}</span>
    </div>
  );
}

/** 자르는 방향과 자리 (히트맵과 잘라 보기가 같이 쓴다) */
function CutBar({ t, spec, plane, pos, onPlane, onPos }: { t: T; spec: VentSpec; plane: Plane; pos: number; onPlane: (p: Plane) => void; onPos: (v: number) => void }) {
  const len = plane === "cross" ? spec.length : plane === "long" ? spec.width : spec.height;
  return (
    <div className="vt-cutbar">
      <div className="vt-toggle" role="group" aria-label={t("자르는 방향")}>
        {([["cross", t("폭으로")], ["long", t("길이로")], ["flat", t("바닥과 나란히")]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={plane === k} onClick={() => { onPlane(k); onPos(k === "flat" ? 0.35 : 0.5); }}>{l}</button>)}
      </div>
      <Range label={plane === "cross" ? t("앞 끝에서") : plane === "long" ? t("왼쪽 벽에서") : t("바닥에서")} unit="m" min={0} max={len} step={plane === "cross" ? 1 : 0.1} v={Math.round(pos * len * 10) / 10} on={(v) => onPos(Math.min(0.999, v / len))} />
    </div>
  );
}

/** CFD 진행과 결과 한 줄 */
function Cfd({ t, reports, failed, play, setup, onSetup, nameOf }: { t: T; reports: (Report | null)[]; failed: boolean; play: boolean; setup: Setup; onSetup: (v: Setup) => void; nameOf: (f: number) => string }) {
  const got = reports.filter((r) => r !== null), done = got.length === reports.length && got.every((r) => r.done), p = reports.reduce((a, r) => a + (r?.progress ?? 0), 0) / Math.max(1, reports.length);
  const left = Math.max(0, ...got.map((r) => r.left)), wait = left < 90 ? t("{n}초", { n: Math.ceil(left / 5) * 5 }) : t("{n}분", { n: Math.round(left / 60) });
  return (
    <div className="vt-cfd">
      <p role="status">
        <b>{t("CFD")}</b><Tip k="cfd" />{" "}
        {failed ? t("이 기기에서는 CFD 를 돌리지 못해 72칸 빠른 계산으로 보여 줍니다.") : play ? t("재생하는 동안에는 72칸 빠른 계산으로 보여 줍니다. 멈추면 그 시각을 CFD 로 풉니다.") : done
          ? <>{t("{n}칸 계산 끝.", { n: n0(got.reduce((a, r) => a + r.cells, 0)) })} {t("닭 자리 온도")} {got.map((r, f) => `${got.length > 1 ? `${nameOf(f)} ` : ""}${r.lo.toFixed(1)}~${r.hi.toFixed(1)}℃`).join(", ")}. {t("들고 난 열의 차이 {p}%", { p: (Math.max(...got.map((r) => r.gap)) * 100).toFixed(1) })}</>
          : <>{t("공기 흐름을 푸는 중 {p}%. 다 되기 전에도 그림은 계속 정확해집니다.", { p: Math.round(p * 100) })} {got.length > 0 && t("남은 시간 약 {s}", { s: wait })}</>}
      </p>
      {!failed && !play && !done && <progress max={1} value={p} />}
      <label>{t("난류 모델")}<Tip k="model" /><select value={setup.model} onChange={(e) => onSetup({ ...setup, model: e.target.value as Setup["model"] })}><option value="zero">{t("0방정식 (단순, 빠름)")}</option><option value="ke">{t("표준 k-ε")}</option><option value="rng">{t("RNG k-ε (권장)")}</option><option value="sst">k-ω SST</option><option value="les">{t("LES (소용돌이를 직접 풂)")}</option></select></label>
      <label>{t("해상도")}<Tip k="grid" /><select value={setup.level} onChange={(e) => onSetup({ ...setup, level: Number(e.target.value) })}><option value={0}>{t("하")}</option><option value={1}>{t("중")}</option><option value={2}>{t("상 (몇 분)")}</option><option value={3}>{t("최상 (수십 분)")}</option></select></label>
    </div>
  );
}

/** 표준문제 검증 결과 (scripts/check-cfd.mjs): 계단 재부착 거리/계단 높이, 방 바닥 되돌이 속도/분출 속도, 마찰계수 */
const CHECKS = [["0방정식", "4.7", "0.10", "–"], ["표준 k-ε", "6.1", "0.32", "0.0040"], ["RNG k-ε", "8.5", "0.38", "0.0039"], ["k-ω SST", "7.1", "0.42", "0.0040"]] as const;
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
    [t("크기"), ({ d }) => `${d.spec.length}×${d.spec.width}×${d.spec.height}m`], [t("건물 층수"), ({ d }) => (d.spec.floors === 1 ? t("단층 건물") : t("{n}층 건물", { n: d.spec.floors }))], [t("케이지 층수"), ({ d }) => (d.spec.housing === "cage" ? t("{n}층", { n: d.spec.tiers }) : t("평사"))], [t("전체 수수"), ({ d }) => n0(Array.from({ length: d.spec.floors }, (_, f) => d.spec.floor_birds?.[f] ?? d.spec.birds).reduce((a, b) => a + b, 0))],
    [t("팬"), ({ d }) => `${fans.find((f) => f.id === d.spec.fan_id)?.name ?? t("직접 입력")} ${d.spec.fans * d.spec.floors}`], [t("쿨링패드"), ({ d }) => (d.spec.pad_area ? `${d.spec.pad_area}㎡` : t("없음"))],
    [t("더운 날 최고"), ({ r }) => `${r.hot_max}℃`], [t("30℃ 넘는 시간"), ({ r }) => t("{h}시간", { h: r.hot_h })], [t("추운 날 최저"), ({ r }) => `${r.cold_min}℃`], [t("수당 풍량"), ({ r }) => `${r.q_bird}㎥/h`], [t("1년 팬 전력"), ({ r }) => (r.kwh_year == null ? "–" : `${n0(r.kwh_year)}kWh`)],
  ];
  return (
    <div className="sh-scroll"><table className="sh-table ol-table"><thead><tr><th />{rows.map(({ d }) => <th key={d.id}>{d.name}</th>)}</tr></thead>
      <tbody>{line.map(([l, f]) => <tr key={l}><th scope="row">{l}</th>{rows.map((x) => <td key={x.d.id}>{f(x)}</td>)}</tr>)}</tbody></table></div>
  );
}
