"use client";

/* 계사 만들기: 크기·구조 → 환기 → 배치 → 센서·기록. 오른쪽(아래)에서 바로 3D 로 확인한다. */
import { useEffect, useMemo, useRef, useState } from "react";
import { barnApi, type BarnHouse, type BarnItem, type BarnKind, type BarnLayout, type Barns, type VentSpec, type VentStep } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { TierSelect } from "../vent/Tiers";
import Barn3D, { type Edit, type Look } from "../vent/Barn3D";
import { barnOf, cageRows, quickField, r2, seedItems, spotsOf, STRUCT } from "../vent/barn.ts";
import Kinds, { kindOf } from "../vent/Kinds";
import Tip from "../vent/Tip";
import { GROUPS, KIND, make } from "./kinds";
import { draw, hold, lowOf, marks, near } from "./move";
import { Plan, Section, type Draft } from "./Plan";

type Num = { [K in keyof VentSpec]-?: VentSpec[K] extends number ? K : never }[keyof VentSpec];
const BLANK: VentStep = { at: "", out: 0, out_rh: 0, zones: [], cells: Array(72).fill(20), cells_rh: Array(72).fill(60), layers: [], mean: 20, lo: 20, hi: 20, tmin: 20, tmax: 20, et: 20, rh: 60, rh_max: 60, co2: 1000, nh3: 0, arc: 0, fans: 0, opening: 0, dp: 0, q: 0, v: 0, kw: 0, pad: false, end: false, bc: [] };
const STRUCTURAL = new Set<string>(STRUCT);
const isStruct = (i: BarnItem) => STRUCTURAL.has(i.kind);

function N({ l, u, v, on, step = 1, tip, min, max }: { l: string; u: string; v: number; on: (v: number) => void; step?: number; tip?: string; min?: number; max?: number }) {
  const [txt, setTxt] = useState<string | null>(null);
  const fit = (x: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, x));
  return <label><i>{l}{tip && <Tip k={tip} />}</i><span><input type="number" inputMode="decimal" step={step} min={min} max={max} value={txt ?? v} onChange={(e) => { setTxt(e.target.value); const x = Number(e.target.value); if (e.target.value && Number.isFinite(x) && fit(x) === x) on(x); }} onBlur={() => { if (txt && Number.isFinite(Number(txt))) on(fit(Number(txt))); setTxt(null); }} /><em>{u}</em></span></label>;
}

export default function BarnEditor({ first = 0, token, farmId, house, data, onClose, onSaved }: { first?: number; token: string; farmId: number; house: BarnHouse; data: Barns; onClose: () => void; onSaved: (l: BarnLayout | null) => void }) {
  const t = useT();
  const [d, setD] = useState<BarnLayout>(() => house.layout ? { ...house.layout, spec: { ...house.layout.spec, items: undefined } } : { spec: house.start, control: null, items: [...seedItems(house.start), ...starter(house.start, t)], options: { means: "unknown", sensor: null } });
  const [tab, setTab] = useState(first);
  const [sel, setSel] = useState<string | null>(null);
  const [inside, setInside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [past, setPast] = useState<BarnLayout[]>([]);
  const [dirty, setDirty] = useState(!house.layout);
  const spec = d.spec, items = d.items, fanMm = data.fans.find((f) => f.id === spec.fan_id)?.size_mm ?? 1380, picked = items.find((i) => i.id === sel) ?? null;
  const [tool, setTool] = useState<BarnKind | null>(null); // 새로 놓을 것
  const [ghost, setGhost] = useState<BarnItem | null>(null);
  const [moving, setMoving] = useState(false);
  const step = useRef<boolean | null>(null); // 끄는 동안의 변화는 되돌리기 한 번으로 묶는다. true: 이미 적어 둠
  const put = (n: BarnLayout) => { if (step.current !== true) setPast((p) => [...p.slice(-40), d]); if (step.current === false) step.current = true; setD(n); setDirty(true); };
  const grab = () => { step.current = false; setMoving(true); }, release = () => { step.current = null; setMoving(false); };
  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);

  /** 구조가 바뀌면 자동으로 놓은 것은 다시 놓고, 손으로 옮긴 것이 있으면 크기만 맞춘다 */
  const setSpec = (p: Partial<VentSpec>) => {
    const next = { ...spec, ...p }, keep = items.filter((i) => !isStruct(i)), old = items.filter(isStruct);
    const changed = (["length", "width", "height", "tiers", "rows", "housing", "cage_form", "nests", "perch", "floors", "floor_kind", "void_width"] as const).some((x) => next[x] !== spec[x]);
    if (!changed) { put({ ...d, spec: next }); return; }
    const inn = (i: BarnItem): BarnItem => (i.kind === "silo" ? i : { ...i, len: Math.min(i.len, next.length), x: i.kind === "fan" && i.x === spec.length ? next.length : r2(Math.min(i.x, next.length - 0.1)), z: i.kind === "fan" && i.z === spec.width ? next.width : r2(Math.min(i.z, next.width - 0.1)), y: r2(Math.min(i.y, next.height - 0.3)), q: Math.min(i.q, next.floors - 1) });
    const fresh = next.housing !== spec.housing || next.cage_form !== spec.cage_form || next.rows !== spec.rows || next.nests !== spec.nests || next.perch !== spec.perch || old.every((i) => i.auto);
    const g = cageRows(barnOf({ ...next, items: undefined }));
    put({ ...d, spec: next, items: [...(fresh ? seedItems(next) : old.map(inn).map((i) => (i.kind === "cage" ? { ...i, y: r2(g.bands[0][0]), hei: r2(g.bands[0][1] - g.bands[0][0]) } : i))), ...keep.map(inn)] });
  };
  const n = (key: Num) => ({ v: spec[key], on: (v: number) => setSpec({ [key]: v } as Partial<VentSpec>) });
  const setItems = (list: BarnItem[]) => { const fans = list.filter((i) => i.kind === "fan").length; put({ ...d, items: list, spec: fans ? { ...spec, fans } : spec }); };
  const edit = (id: string, p: Partial<BarnItem>) => setItems(items.map((i) => (i.id === id ? { ...i, ...p, auto: false } : i)));
  const addOne = (kind: BarnKind) => { const i = make(kind, spec, 0), same = items.filter((x) => x.kind === kind).length; if (kind === "sensor") i.name = t("센서 {n}", { n: same + 1 }); if (kind === "cage") { const g = cageRows(barnOf({ ...spec, items: undefined })); i.y = r2(g.bands[0][0]); i.wid = r2(g.wide); i.hei = r2(g.bands[0][1] - g.bands[0][0]); } setItems([...items, i]); setSel(i.id); };
  const drop = () => { if (picked) { setItems(items.filter((i) => i.id !== picked.id)); setSel(null); } };
  const twin = () => { if (!picked) return; const c = make(picked.kind, spec, picked.q), i = { ...picked, id: c.id, auto: false, z: picked.kind === "fan" && picked.x < spec.length ? picked.z : r2(Math.min(spec.width - picked.wid / 2, picked.z + Math.max(0.5, picked.wid + 0.5))) }; setItems([...items, i]); setSel(i.id); };
  /** 같은 종류를 폭 방향으로 고르게 */
  const spread = (kind: BarnKind) => { const same = items.filter((i) => i.kind === kind).sort((a, b) => a.z - b.z), w = same.reduce((a, i) => a + i.wid, 0), gap = (spec.width - w) / (same.length + 1); let z = 0; const at = new Map(same.map((i) => { z += gap + i.wid; return [i.id, r2(z - i.wid / 2)]; })); setItems(items.map((i) => (at.has(i.id) ? { ...i, z: at.get(i.id)!, auto: false } : i))); };
  const ownFans = () => { const spots = spotsOf(barnOf({ ...spec, floors: 1, items: undefined }), fanMm); setItems([...items, ...spots.map((p) => { const i = make("fan", spec, 0); return { ...i, x: r2(p.x), z: r2(p.z), y: r2(Math.max(0, p.y - fanMm / 2000)), wid: r2(fanMm / 1000), hei: r2(fanMm / 1000) }; })]); };

  const add = (i: BarnItem) => { const same = items.filter((x) => x.kind === i.kind).length; setItems([...items, i.kind === "sensor" ? { ...i, name: t("센서 {n}", { n: same + 1 }) } : i]); setSel(i.id); setTool(null); setGhost(null); };
  const arm = (k: BarnKind | null) => { setTool((x) => (x === k ? null : k)); setGhost(null); setSel(null); };
  const barn = useMemo(() => barnOf({ ...spec, items, floors: 1 }), [spec, items]);
  // 끄는 동안 3D 는 그대로 두고 테두리만 따라가게 한 뒤, 놓으면 다시 그린다
  const still = useRef(barn);
  if (!moving) still.current = barn;
  const solid = still.current;
  const cages = spec.housing === "cage" ? cageRows(barn) : null, clash = !!cages && cages.at.slice(1).some((z, i) => z - cages.at[i] < cages.wide + 0.3);
  const scene = useMemo(() => [{ step: BLANK, field: quickField(BLANK) }], []);
  const look = useMemo<Look>(() => ({ view: "flow", metric: "temp", plane: "cross", pos: 0.5, solid: "fog", dense: 0.5, wind: false, range: null, body: "solid", inside, walk: 0.1, tier: null }), [inside]);
  const sensors = items.filter((i) => i.kind === "sensor");
  const pins = useMemo(() => items.filter((i) => i.kind === "sensor").map((i) => ({ id: i.id, f: 0, x: i.x, y: i.y + 0.5, z: i.z, node: <span className="b3-pin is-plain">{i.name || t("센서")}</span> })), [items, t]);
  const from = useRef<[number, number] | null>(null), last = useRef<BarnItem | null>(null), edge = picked ? { ...picked, y: lowOf(picked) } : null;
  const edit3: Edit = {
    tool: !!tool, ghost: ghost ? { ...ghost, y: lowOf(ghost) } : moving ? edge : null,
    press: (x, z) => { if (tool) { from.current = [x, z]; last.current = draw(spec, tool, null, [x, near(z, marks(spec, items, tool, null).z, 0.4)[0]]); } else if (picked) { from.current = [x - picked.x, z - picked.z]; grab(); } },
    over: (x, z) => {
      if (tool) { last.current = draw(spec, tool, from.current, [x, near(z, marks(spec, items, tool, null).z, 0.4)[0]]); setGhost(last.current); return; }
      const o = from.current; if (o && picked) edit(picked.id, hold(spec, picked, near(x - o[0], [], 0)[0], near(z - o[1], marks(spec, items, picked.kind, picked.id).z, 0.3)[0]));
    },
    drop: () => { from.current = null; if (tool) { if (last.current) add(last.current); last.current = null; } else release(); },
  };
  const draft: Draft = { spec, items, sel, tool, ghost, fanMm, onSel: setSel, onMove: edit, onGrab: grab, onDrop: release, onGhost: setGhost, onAdd: add };

  const save = async () => {
    setBusy(true); setErr(null);
    try { const { items: _, ...clean } = spec; onSaved(await barnApi.save(token, farmId, house.id, { ...d, spec: clean })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm(t("이 계사의 3D 배치를 지울까요? 생산 기록과 센서 값은 그대로 남습니다."))) return;
    try { await barnApi.remove(token, farmId, house.id); onSaved(null); } catch (e) { setErr((e as Error).message); }
  };
  const close = () => { if (!dirty || window.confirm(t("저장하지 않은 것이 있습니다. 닫을까요?"))) onClose(); };
  const undo = () => { const p = past[past.length - 1]; if (p) { setD(p); setPast(past.slice(0, -1)); } };

  return (
    <div className="be" role="dialog" aria-modal="true" aria-label={t("{n} 만들기", { n: house.name })} onKeyDown={(e) => { if (e.key === "Escape") { if (tool) arm(null); else close(); } if ((e.key === "Delete" || e.key === "Backspace") && picked && !(e.target as HTMLElement).matches("input, select")) drop(); if ((e.metaKey || e.ctrlKey) && e.key === "z" && !(e.target as HTMLElement).matches("input")) { e.preventDefault(); undo(); } }}>
      <header>
        <h2>{t("{n} 3D 계사", { n: house.name })}</h2>
        <nav>{[t("크기와 구조"), t("환기"), t("배치"), t("센서와 기록")].map((x, i) => <button key={x} type="button" aria-pressed={tab === i} onClick={() => setTab(i)}><b>{i + 1}</b>{x}</button>)}</nav>
        <div className="be-act">
          <button type="button" className="btn-ghost" onClick={undo} disabled={!past.length}>{t("되돌리기")}</button>
          {house.layout && <button type="button" className="btn-ghost" onClick={remove}>{t("지우기")}</button>}
          <button type="button" className="btn-ghost" onClick={close}>{t("닫기")}</button>
          <button type="button" className="btn-primary" onClick={save} disabled={busy || clash}>{busy ? t("저장 중") : t("저장")}</button>
        </div>
      </header>
      {err && <p className="warn warn-error">{err}</p>}
      <div className={`be-body${tab === 2 ? " is-plan" : ""}`}>
        <section className="be-side">
          {tab === 0 && <>
            {!house.layout && <p className="be-note">{t("이 동의 기록에서 아는 값(면적, 수수, 사육 방식)을 채워 두었습니다. 실제 치수로 고쳐 주세요.")}</p>}
            {house.designs.length > 0 && <label className="be-wide">{t("환기 시뮬레이션에서 저장한 설계 가져오기")}<select value="" onChange={(e) => { const x = house.designs.find((q) => q.id === Number(e.target.value)); if (x) put({ ...d, spec: x.spec, items: [...seedItems(x.spec), ...items.filter((i) => !isStruct(i))] }); }}><option value="">{t("고르세요")}</option>{house.designs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
            <Kinds spec={spec} on={(s) => setSpec(s)} />
            <div className="be-form">
              <N l={t("길이")} u="m" min={10} max={300} {...n("length")} /><N l={t("폭")} u="m" step={0.5} min={5} max={60} {...n("width")} /><N tip="height" l={t("처마 높이")} u="m" step={0.1} min={2} max={20} {...n("height")} />
              {spec.housing === "cage" ? <><TierSelect spec={spec} on={(tiers) => setSpec({ tiers })} /><label>{t("케이지 줄 수")}<select value={spec.rows} onChange={(e) => setSpec({ rows: Number(e.target.value) })}><option value={0}>{t("폭에 맞춰 자동")}</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{t("{n}줄", { n: i + 1 })}</option>)}</select></label></>
                : <><label>{t("산란상")}<select value={spec.nests} onChange={(e) => setSpec({ nests: e.target.value as VentSpec["nests"] })}><option value="none">{t("없음")}</option><option value="one">{t("한쪽 벽")}</option><option value="both">{t("양쪽 벽")}</option></select></label><label>{t("횃대")}<select value={spec.perch ? 1 : 0} onChange={(e) => setSpec({ perch: e.target.value === "1" })}><option value={1}>{t("있음")}</option><option value={0}>{t("없음")}</option></select></label></>}
              <label><i>{t("단열·틈새")}<Tip k="tight" /></i><select value={spec.tightness} onChange={(e) => setSpec({ tightness: e.target.value as VentSpec["tightness"] })}><option value="tight">{t("새 건물, 틈새 적음")}</option><option value="normal">{t("보통")}</option><option value="loose">{t("오래됨, 틈새 많음")}</option></select></label>
              <N tip="u" l={t("벽 열관류율")} u="W/㎡K" step={0.05} min={0.1} max={6} {...n("u_wall")} /><N tip="u" l={t("지붕 열관류율")} u="W/㎡K" step={0.05} min={0.1} max={6} {...n("u_roof")} />
            </div>
            {cages && <p className="be-info">{t("{n}줄, 통로 {a}m, 층 간격 {p}cm, 케이지 높이 {h}m", { n: cages.at.length, a: cages.aisle.toFixed(2), p: Math.round(cages.pitch * 100), h: cages.bands[0][1].toFixed(1) })}{cages.pitch < (cages.stair ? 0.42 : 0.55) && <b> {t("처마가 낮아 케이지 층 간격이 실제보다 좁습니다. {n}층이면 처마 높이가 {h}m 이상이어야 합니다.", { n: spec.tiers, h: ((cages.stair ? 0.45 : 0.59) * spec.tiers + 0.35).toFixed(1) })}</b>}</p>}
            <p className="be-info">{t("수수, 체중, 산란량은 날마다 입력하는 기록에서 가져옵니다.")}</p>
          </>}
          {tab === 1 && <div className="be-form">
            <label className="be-wide"><i>{t("팬 모델")}<Tip k="curve" /></i><select value={spec.fan_id} onChange={(e) => setSpec({ fan_id: e.target.value })}>{data.fans.map((f) => <option key={f.id} value={f.id}>{f.maker} {f.name}</option>)}{spec.fan_id === "custom" && <option value="custom">{t("풍량표 직접 입력")}</option>}</select></label>
            {items.some((i) => i.kind === "fan") ? <p className="be-info be-wide">{t("팬 {n}대를 배치에서 직접 놓았습니다.", { n: spec.fans })}</p> : <N l={t("설치 대수")} u={t("대")} min={1} max={80} {...n("fans")} />}
            <N tip="cond" l={t("팬 상태 (새것 100)")} u="%" min={30} max={110} {...n("fan_condition")} />
            <label className="be-wide"><i>{t("입기 방식")}<Tip k="inlet" /></i><select value={spec.inlet} onChange={(e) => setSpec({ inlet: e.target.value as VentSpec["inlet"] })}><option value="combi">{t("추울 땐 측벽, 더울 땐 터널")}</option><option value="end">{t("언제나 앞쪽 끝에서 (터널)")}</option><option value="side">{t("언제나 측벽에서")}</option></select></label>
            {spec.inlet !== "end" && <N tip="area" l={t("측벽 입기창 전체 넓이")} u="㎡" min={0.5} max={500} {...n("side_area")} />}
            {spec.inlet !== "side" && <><N tip="area" l={t("앞쪽 입기구 전체 넓이")} u="㎡" min={0.5} max={500} {...n("inlet_area")} /><N tip="pad" l={t("쿨링패드 넓이 (없으면 0)")} u="㎡" min={0} max={500} {...n("pad_area")} /></>}
            <fieldset className="be-wide"><legend>{t("팬을 어떻게 돌리나요?")}</legend>
              <label className="be-pick"><input type="radio" checked={!d.control} onChange={() => put({ ...d, control: null })} /><span><b>{t("자동 조절기")}</b>{t("목표 온도에 맞춰 팬과 입기창이 저절로 바뀝니다.")}</span></label>
              <label className="be-pick"><input type="radio" checked={!!d.control} onChange={() => put({ ...d, control: { fans: Math.max(1, Math.round(spec.fans / 2)), speed: 100, opening: 50, night_fans: null, night_from: 20, night_to: 7 } })} /><span><b>{t("손으로 켬")}</b>{t("정해 둔 대수를 계속 돌립니다. 대수를 바꾸면 여기도 고쳐 주세요.")}</span></label>
            </fieldset>
            {d.control && <><N l={t("도는 팬")} u={t("대")} min={0} max={spec.fans} v={d.control.fans} on={(v) => put({ ...d, control: { ...d.control!, fans: v } })} /><N tip="opening" l={t("입기창 열림")} u="%" min={1} max={100} v={d.control.opening} on={(v) => put({ ...d, control: { ...d.control!, opening: v } })} /></>}
            <N tip="target" l={t("목표 온도")} u="℃" step={0.5} min={10} max={34} {...n("target")} /><N tip="co2max" l={t("CO₂ 상한")} u="ppm" step={100} min={1000} max={10000} {...n("co2_max")} /><N l={t("습도 상한")} u="%" min={40} max={100} {...n("rh_max")} />
            <p className="be-info be-wide">{t("상한을 넘는 때가 예보되면 대시보드에 경고가 나옵니다.")}</p>
          </div>}
          {tab === 2 && <>
            {GROUPS.map(([g, name]) => <div key={g} className="be-pal"><h3>{t(name)}</h3><div>{(Object.keys(KIND) as BarnKind[]).filter((k) => KIND[k].group === g && (!KIND[k].only || KIND[k].only === spec.housing)).map((k) => <button key={k} type="button" aria-pressed={tool === k} onPointerDown={(e) => { if (!e.button) arm(k); }} onClick={(e) => { if (!e.detail) addOne(k); }} title={t(KIND[k].note)}><i style={{ background: KIND[k].color }} />{t(KIND[k].name)}</button>)}</div></div>)}
            <div className="be-tools">
              {(spec.housing === "cage" ? (["cage"] as const) : (["feed", "water"] as const)).map((k) => <button key={k} type="button" className="btn-ghost" onClick={() => spread(k)}>{t("{n} 고르게", { n: t(KIND[k].name) })}</button>)}
              {!items.some((i) => i.kind === "fan") && <button type="button" className="btn-ghost" onClick={ownFans}>{t("환기팬 자리 직접 정하기")}</button>}
              <button type="button" className="btn-ghost" onClick={() => put({ ...d, items: [...seedItems(spec), ...items.filter((i) => !isStruct(i))] })}>{t("구조물 자동으로 다시 놓기")}</button>
            </div>
          </>}
          {tab === 3 && <>
            <h3>{t("일일기록과 엑셀의 온도는 무엇인가요?")}</h3>
            <p className="be-info">{t("농장마다 적는 값이 다릅니다. 여기서 정한 뜻대로 계산과 비교합니다.")}</p>
            {house.looks_set && d.options.means !== "set" && <p className="be-note">{t("최근 기록의 온도가 날마다 똑같습니다. 잰 값이 아니라 설정값일 수 있습니다.")}</p>}
            {([["mean", t("센서 여러 개의 평균"), t("계사 전체 평균과 비교합니다.")], ["set", t("조절기 설정값"), t("잰 값이 아니므로 비교하지 않고, 계산의 목표 온도로 씁니다.")], ["sensor", t("센서 한 개의 값"), t("그 센서 자리의 계산값과 비교합니다.")], ["unknown", t("잘 모름"), t("계사 평균과 견줘 참고로만 보여 줍니다.")]] as const).map(([k, a, b]) => <label key={k} className="be-pick"><input type="radio" checked={d.options.means === k} onChange={() => put({ ...d, options: { means: k, sensor: k === "sensor" ? d.options.sensor ?? sensors[0]?.id ?? null : null } })} /><span><b>{a}</b>{b}</span></label>)}
            {d.options.means === "sensor" && <label className="be-wide">{t("어느 센서인가요?")}<select value={d.options.sensor ?? ""} onChange={(e) => put({ ...d, options: { ...d.options, sensor: e.target.value || null } })}><option value="">{t("고르세요")}</option>{sensors.map((i) => <option key={i.id} value={i.id}>{i.name || t("센서")}</option>)}</select></label>}
            <h3>{t("센서")} <small>{t("{n}개", { n: sensors.length })}</small></h3>
            <ul className="be-list">{sensors.map((i) => <li key={i.id}><button type="button" aria-pressed={sel === i.id} onClick={() => setSel(i.id)}>{i.name || t("센서")}<small>{t("앞에서 {x}m, 왼벽에서 {z}m, 높이 {y}m", { x: i.x, z: i.z, y: i.y })}</small></button></li>)}</ul>
            <button type="button" className="btn-ghost" aria-pressed={tool === "sensor"} onPointerDown={(e) => { if (!e.button) arm("sensor"); }} onClick={(e) => { if (!e.detail) addOne("sensor"); }}>{t("센서 더하기")}</button>
          </>}
        </section>
        <section className="be-view">
          <div className="be-top">
          <div className="be-3d">
            <Barn3D edit={tab >= 2 ? edit3 : undefined} playing={false} spec={solid} floors={scene} only={null} fanMm={fanMm} look={look} onFail={() => setErr(t("이 기기에서는 3D 그림을 그리지 못합니다."))} label={t("계사 3D 미리 보기")} sel={sel} pins={pins} onHover={() => undefined} onPick={(h) => { if (h.id && !tool) { setSel(h.id); if (tab < 2) setTab(2); } }} />
            <div className="vt-toggle be-eye" role="group" aria-label={t("보는 자리")}><button type="button" aria-pressed={!inside} onClick={() => setInside(false)}>{t("밖에서")}</button><button type="button" aria-pressed={inside} onClick={() => setInside(true)}>{t("통로에서")}</button></div>
          </div>
            {tab >= 2 && <aside className="be-cut">
              <h3>{t("앞에서 본 모습")}<small>{t("좌우와 높이")}</small></h3>
              <Section {...draft} />
              {picked ? <Props key={picked.id} t={t} i={picked} spec={spec} on={(p) => edit(picked.id, p)} drop={drop} twin={twin} /> : <p className="be-info">{t("물건을 누르면 이름과 숫자가 여기에 나옵니다.")}</p>}
            </aside>}
          </div>
          {tab >= 2 && <>
            {clash && <p className="warn warn-error">{t("케이지 줄이 겹치거나 통로가 너무 좁습니다. 간격을 벌려 주세요.")}</p>}
            <div className="bp">
              <div className="bp-top"><h3>{t("위에서 본 모습")}<small>{t("왼쪽이 앞 끝, 오른쪽이 팬 쪽")}</small></h3><p className={tool ? "bp-hint is-on" : "bp-hint"}>{tool ? <><b>{t(KIND[tool].name)}</b> {KIND[tool].len === "long" ? t("놓을 곳을 누르세요. 누른 채 끌면 그 길이만큼 놓입니다.") : t("놓을 곳을 누르세요.")} <button type="button" onClick={() => arm(null)}>{t("그만")}</button></> : t("끌면 옮겨지고, 고른 것의 네모를 끌면 길이가 바뀝니다. 휠로 확대합니다.")}</p></div>
              <Plan {...draft} />
            </div>
          </>}
        </section>
      </div>
    </div>
  );
}

/** 처음 만들 때 넣어 두는 센서 셋과 조명, 조절기 */
function starter(s: VentSpec, t: ReturnType<typeof useT>): BarnItem[] {
  const g = cageRows(barnOf({ ...s, items: undefined })), z = r2(g.lanes.length > 1 ? (g.lanes[Math.floor(g.lanes.length / 2)][0] + g.lanes[Math.floor(g.lanes.length / 2)][1]) / 2 : s.width / 2);
  return [...[[0.15, t("앞")], [0.5, t("가운데")], [0.85, t("뒤")]].map(([p, name]) => ({ ...make("sensor", s, 0), name: name as string, x: r2(s.length * (p as number)), z })), { ...make("light", s, 0), z, y: r2(s.height - 0.6) }, make("panel", s, 0), make("silo", s, 0)];
}

function Props({ t, i, spec, on, drop, twin }: { t: ReturnType<typeof useT>; i: BarnItem; spec: VentSpec; on: (p: Partial<BarnItem>) => void; drop: () => void; twin: () => void }) {
  const c = KIND[i.kind], fixed = i.kind === "cage";
  return (
    <div className="be-props">
      <h3><i style={{ background: c.color }} />{t(c.name)}</h3>
      <p className="be-info">{t(c.note)}{i.kind === "cage" && kindOf(spec) === "h" ? `. ${t("바람이 케이지 사이로 돌아갑니다.")}` : ""}</p>
      <div className="be-form">
        <label className="be-wide">{t("이름")}<input value={i.name} maxLength={40} onChange={(e) => on({ name: e.target.value })} placeholder={t(c.name)} /></label>
      </div>
      <details><summary>{t("숫자로 정하기")}</summary><div className="be-form">
        <N l={t("앞 끝에서")} u="m" step={0.1} v={i.x} min={i.kind === "silo" ? -20 : 0} max={spec.length + (i.kind === "silo" ? 20 : 0)} on={(x) => on({ x })} /><N l={t("왼벽에서")} u="m" step={0.1} v={i.z} min={i.kind === "silo" ? -20 : 0} max={spec.width + (i.kind === "silo" ? 20 : 0)} on={(z) => on({ z })} />
        {!fixed && i.kind !== "silo" && i.kind !== "feed" && i.kind !== "water" && <N l={t("바닥에서 높이")} u="m" step={0.1} v={i.y} min={0} max={spec.height} on={(y) => on({ y })} />}
        {i.kind !== "sensor" && i.kind !== "camera" && i.kind !== "fan" && <N l={t("길이")} u="m" step={0.1} v={i.len} min={0.05} max={spec.length} on={(len) => on({ len })} />}
        {!fixed && !["sensor", "camera", "feed", "water", "light", "fan"].includes(i.kind) && <><N l={t("폭")} u="m" step={0.1} v={i.wid} min={0.05} max={spec.width} on={(wid) => on({ wid })} /><N l={t("높이")} u="m" step={0.1} v={i.hei} min={0.05} max={i.kind === "silo" ? 20 : spec.height} on={(hei) => on({ hei })} /></>}
      </div></details>
      <div className="be-tools"><button type="button" className="btn-ghost" onClick={twin}>{t("하나 더")}</button><button type="button" className="btn-ghost" onClick={drop}>{t("빼기")}</button></div>
    </div>
  );
}
