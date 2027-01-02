"use client";

/* 농장 설정: 농장 정보 · 계사 · 직원 · 거래처 · 사료 · 약품 · 경보 기준.
   농장주·관리인은 고칠 수 있고, 직원 계정은 농장주만 본다. 동 담당·열람은 보기만. */
import { useCallback, useEffect, useRef, useState } from "react";
import { loadSession, setupApi, statsApi, type AlertSettings, type AlertSettingsPayload, type StatMetric, type FarmSetup, type SetupHouse, type SetupMed, type SetupPartner, type SetupFeed, type SetupStaff, type RefOption } from "@/lib/api";
import { pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../settings.css";
import NeedLogin from "@/components/NeedLogin";

type Tab = "farm" | "houses" | "staff" | "partners" | "feeds" | "medicines" | "alerts";
const EGG_GRADES = ["jumbo", "xl", "l", "m", "s"];
const GRADE_KO: Record<string, string> = { jumbo: "왕란", xl: "특란", l: "대란", m: "중란", s: "소란" };
const ENV: Record<number, string> = { 1: "1 방사", 2: "2 평사", 3: "3 개선 케이지", 4: "4 기존 케이지" };

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export default function SettingsPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [data, setData] = useState<FarmSetup | null>(null);
  const [tab, setTab] = useState<Tab>("farm");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const q = new URLSearchParams(window.location.search);
    setFarmId(pickFarm(s, Number(q.get("farm"))));
    const tb = q.get("tab") as Tab | null;
    if (tb) setTab(tb);
    setReady(true);
  }, []);

  const load = useCallback(() => {
    if (!session || !farmId) return;
    setupApi.get(session.token, farmId).then(setData, (e) => setErr((e as Error).message));
  }, [session, farmId]);
  useEffect(load, [load]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;

  const done = (m: string) => { setMsg(m); setErr(null); load(); };
  const fail = (e: unknown) => setErr((e as Error).message);
  const can = data?.me.can_manage ?? false;
  const tabs: [Tab, string][] = [
    ["farm", t("농장 정보")], ["houses", t("계사")], ...(data?.me.is_owner ? [["staff", t("직원")] as [Tab, string]] : []),
    ["partners", t("거래처")], ["feeds", t("사료")], ["medicines", t("약품")], ["alerts", t("경보 기준")],
  ];

  return (
    <main className="sh st">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("농장 설정")}</h1>
          <p>{data?.farm.name}{!can && data ? ` · ${t("보기만 할 수 있습니다")}` : ""}</p>
        </div>
      </header>
      <div className="sh-tabs st-tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setMsg(null); setErr(null); }}>{l}</button>
        ))}
      </div>
      {msg && <p className="sh-msg" role="status">{msg}</p>}
      {err && <p className="warn warn-error">{err}</p>}
      {!data ? <div className="bh-skeleton" style={{ height: 260 }} /> : (
        <>
          {tab === "farm" && <FarmInfo d={data} can={can} save={(b) => setupApi.info(session.token, farmId, b).then(() => done(t("농장 정보를 저장했습니다")), fail)} />}
          {tab === "houses" && <Houses d={data} can={can} token={session.token} farmId={farmId} done={done} fail={fail} />}
          {tab === "staff" && data.staff && <Staff d={data} token={session.token} farmId={farmId} done={done} fail={fail} />}
          {tab === "partners" && <Partners d={data} can={can} token={session.token} farmId={farmId} done={done} fail={fail} />}
          {tab === "feeds" && <Feeds d={data} can={can} token={session.token} farmId={farmId} done={done} fail={fail} />}
          {tab === "medicines" && <Meds d={data} can={can} token={session.token} farmId={farmId} done={done} fail={fail} />}
          {tab === "alerts" && <Alerts can={can} token={session.token} farmId={farmId} done={done} fail={fail} />}
        </>
      )}
    </main>
  );
}

type Common = { d: FarmSetup; token: string; farmId: number; done: (m: string) => void; fail: (e: unknown) => void };

function FarmInfo({ d, can, save }: { d: FarmSetup; can: boolean; save: (b: Record<string, unknown>) => void }) {
  const t = useT();
  const f = d.farm;
  const [v, setV] = useState({ farm_no: str(f.farm_no), egg_code: str(f.egg_code), housing_env: str(f.housing_env), licensed_birds: str(f.licensed_birds), address: str(f.address), owner_name: str(f.owner_name), phone: str(f.phone) });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const total = d.houses.filter((h) => h.active).reduce((a, h) => a + (h.capacity ?? 0), 0);
  return (
    <section className="sh-card sh-form st-narrow">
      <h2>{t("농장 정보")}</h2>
      <p className="st-hint">{t("난각 표시와 가금 이력 신고에 쓰는 번호입니다. 신고 자료를 만들 때 이 값을 씁니다.")}</p>
      <div className="sh-row">
        <label>{t("농장식별번호 (가금 이력)")}<input value={v.farm_no} onChange={set("farm_no")} disabled={!can} /></label>
        <label>{t("난각 생산자 고유번호 (5자리)")}<input value={v.egg_code} onChange={set("egg_code")} maxLength={10} disabled={!can} /></label>
      </div>
      <div className="sh-row">
        <label>{t("사육환경번호")}
          <select value={v.housing_env} onChange={set("housing_env")} disabled={!can}>
            <option value="">{t("고르세요")}</option>
            {Object.entries(ENV).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
          </select>
        </label>
        <label>{t("허가 사육 두수")}<input type="number" inputMode="numeric" value={v.licensed_birds} onChange={set("licensed_birds")} disabled={!can} />
          {total > 0 && <small>{t("계사 수용 두수 합계 {n}수", { n: total.toLocaleString() })}</small>}
        </label>
      </div>
      <label>{t("주소")}<input value={v.address} onChange={set("address")} disabled={!can} /></label>
      <div className="sh-row">
        <label>{t("대표자")}<input value={v.owner_name} onChange={set("owner_name")} disabled={!can} /></label>
        <label>{t("연락처")}<input value={v.phone} onChange={set("phone")} disabled={!can} /></label>
      </div>
      {can && (
        <button type="button" className="btn-primary sh-save" onClick={() => save({ ...v, housing_env: numOrNull(v.housing_env), licensed_birds: numOrNull(v.licensed_birds) })}>{t("저장")}</button>
      )}
    </section>
  );
}

const emptyHouse = { name: "", kind: "laying", active: true, capacity: "", area_m2: "", housing: "", tiers: "", silo_count: "", silo_t: "", ref: "" };

/** 기준 사양 고르기: 종류(품종사 기준표·자체 데이터·예측 모델)별로 묶어서 */
function RefSelect({ options, value, onChange, empty, disabled }: { options: RefOption[]; value: string; onChange: (v: string) => void; empty: string; disabled?: boolean }) {
  const t = useT();
  const kinds = [...new Set(options.map((o) => o.kind))];
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">{empty}</option>
      {kinds.map((k) => (
        <optgroup key={k} label={t(options.find((o) => o.kind === k)!.kind_label)}>
          {options.filter((o) => o.kind === k).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

function FarmStandard({ d, can, token, farmId, done, fail }: Common & { can: boolean }) {
  const t = useT();
  const opts = d.standards.options;
  const cur = d.standards.farm_default;
  const picked = opts.find((o) => o.id === cur);
  return (
    <section className="sh-card sh-wide st-std">
      <h2>{t("기준 사양")} <small>{t("품종사 사양관리 지침 등 비교 기준")}</small></h2>
      <p className="st-hint">{t("동마다 다른 품종을 키우면 아래 계사 목록에서 계사마다 고르세요. 계사에 고르지 않으면 이 농장 기본값을, 농장 기본값도 없으면 계군 품종에 맞는 기준을 씁니다.")}</p>
      <label className="st-std-pick">
        {t("농장 기본값")}
        <RefSelect options={opts} value={cur ? String(cur) : ""} disabled={!can} empty={t("자동: 계군 품종에 맞는 기준")}
          onChange={(v) => setupApi.standards(token, farmId, { farm_default: v ? Number(v) : null }).then(() => done(t("기준 사양을 저장했습니다")), fail)} />
        {picked && <small>{picked.source}</small>}
      </label>
    </section>
  );
}

function Houses({ d, can, token, farmId, done, fail }: Common & { can: boolean }) {
  const t = useT();
  const [edit, setEdit] = useState<number | "new" | null>(null);
  const [v, setV] = useState<Record<string, string | boolean>>(emptyHouse);
  const open = (h: SetupHouse | null) => {
    setEdit(h ? h.id : "new");
    setV(h ? { name: h.name, kind: h.kind, active: h.active, capacity: str(h.capacity), area_m2: str(h.area_m2), housing: str(h.housing), tiers: str(h.tiers), silo_count: str(h.silo_count), silo_t: str(h.silo_t), ref: str(h.reference_set_id) } : emptyHouse);
  };
  const body = () => ({
    name: v.name, kind: v.kind, active: v.active, housing: v.housing || null,
    capacity: numOrNull(String(v.capacity)), area_m2: numOrNull(String(v.area_m2)), tiers: numOrNull(String(v.tiers)),
    silo_count: numOrNull(String(v.silo_count)), silo_t: numOrNull(String(v.silo_t)),
    reference_set_id: v.ref ? Number(v.ref) : null,
  });
  const opts = d.standards.options;
  const refName = (id: number | null) => {
    const o = id ? opts.find((x) => x.id === id) : null;
    if (o) return o.name;
    const f = opts.find((x) => x.id === d.standards.farm_default);
    return f ? `${t("농장 기본")} · ${f.name}` : t("자동 (계군 품종)");
  };
  const save = () => {
    const p = edit === "new" ? setupApi.addHouse(token, farmId, body()) : setupApi.putHouse(token, farmId, edit as number, body());
    p.then(() => { setEdit(null); done(t("계사를 저장했습니다")); }, fail);
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = d.houses.map((h) => h.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setupApi.order(token, farmId, ids).then(() => done(t("순서를 바꿨습니다")), fail);
  };
  const s = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <div className="sh-grid st-grid">
      <FarmStandard d={d} can={can} token={token} farmId={farmId} done={done} fail={fail} />
      <section className="sh-card sh-wide">
        <div className="st-head">
          <h2>{t("계사")} <small>{t("입력 화면 순서대로")}</small></h2>
          {can && <button type="button" className="btn-primary btn-s" onClick={() => open(null)}>{t("+ 계사 추가")}</button>}
        </div>
        <div className="sh-scroll">
          <table className="sh-table">
            <thead><tr><th>{t("이름")}</th><th>{t("종류")}</th><th>{t("수용 두수")}</th><th>{t("면적 ㎡")}</th><th>{t("마리당 ㎡")}</th><th>{t("사육 방식")}</th><th>{t("기준 사양")}</th><th>{t("사일로")}</th><th>{t("상태")}</th><th /></tr></thead>
            <tbody>
              {d.houses.map((h, i) => (
                <tr key={h.id} className={h.active ? "" : "st-off"}>
                  <td className="strong">{h.name}</td>
                  <td>{h.kind === "rearing" ? t("육성") : t("산란")}</td>
                  <td>{h.capacity?.toLocaleString() ?? "–"}</td>
                  <td>{h.area_m2?.toLocaleString() ?? "–"}</td>
                  <td>{h.capacity && h.area_m2 ? (h.area_m2 / h.capacity).toFixed(3) : "–"}</td>
                  <td>{h.housing ? t(d.labels.housing[h.housing]) : "–"}{h.tiers ? ` · ${t("{n}단", { n: h.tiers })}` : ""}</td>
                  <td className={h.reference_set_id ? "" : "st-muted"}>{refName(h.reference_set_id)}</td>
                  <td>{h.silo_t ? `${h.silo_count ?? ""}${h.silo_count ? t("개") + " · " : ""}${h.silo_t}t` : "–"}</td>
                  <td>{h.active ? t("사용") : t("꺼짐")}</td>
                  <td className="st-act">
                    {can && <>
                      <button type="button" className="sh-del" onClick={() => move(i, -1)} aria-label={t("위로")}>↑</button>
                      <button type="button" className="sh-del" onClick={() => move(i, 1)} aria-label={t("아래로")}>↓</button>
                      <button type="button" className="link-s" onClick={() => open(h)}>{t("고치기")}</button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="st-hint">{t("마리당 면적: 산란계 사육밀도 기준이 0.05㎡에서 0.075㎡로 바뀌는 중입니다 (2027년 9월까지 자율 이행).")}</p>
      </section>
      {edit !== null && (
        <section className="sh-card sh-form sh-wide st-edit">
          <h2>{edit === "new" ? t("계사 추가") : t("계사 고치기")}</h2>
          <div className="st-row3">
            <label>{t("이름")}<input value={String(v.name)} onChange={s("name")} /></label>
            <label>{t("종류")}<select value={String(v.kind)} onChange={s("kind")}><option value="laying">{t("산란")}</option><option value="rearing">{t("육성")}</option></select></label>
            <label>{t("사육 방식")}<select value={String(v.housing)} onChange={s("housing")}><option value="">–</option>{Object.entries(d.labels.housing).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
            <label>{t("수용 두수")}<input type="number" inputMode="numeric" value={String(v.capacity)} onChange={s("capacity")} /></label>
            <label>{t("사육 면적 (㎡)")}<input type="number" inputMode="decimal" value={String(v.area_m2)} onChange={s("area_m2")} /></label>
            <label>{t("케이지 단수")}<input type="number" inputMode="numeric" value={String(v.tiers)} onChange={s("tiers")} /></label>
            <label>{t("사일로 개수")}<input type="number" inputMode="numeric" value={String(v.silo_count)} onChange={s("silo_count")} /></label>
            <label>{t("사일로 전체 용량 (t)")}<input type="number" inputMode="decimal" value={String(v.silo_t)} onChange={s("silo_t")} /></label>
            <label className="st-span2">{t("기준 사양 (품종)")}
              <RefSelect options={opts} value={String(v.ref)} onChange={(x) => setV({ ...v, ref: x })} empty={t("농장 기본값 따름")} />
              <small>{opts.find((o) => String(o.id) === String(v.ref))?.source ?? t("이 동에서 키우는 품종의 사양관리 지침을 고르면, 이 동 계군의 산란율·체중·사료 등을 그 기준과 비교합니다.")}</small>
            </label>
            {edit !== "new" && (
              <label className="sh-check"><input type="checkbox" checked={Boolean(v.active)} onChange={(e) => setV({ ...v, active: e.target.checked })} /><span>{t("사용")}<small>{t("끄면 입력 화면에서 빠집니다. 기록은 남습니다.")}</small></span></label>
            )}
          </div>
          <div className="pd-actions">
            <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>{t("취소")}</button>
            <button type="button" className="btn-primary" disabled={!String(v.name).trim()} onClick={save}>{t("저장")}</button>
          </div>
        </section>
      )}
    </div>
  );
}

function Staff({ d, token, farmId, done, fail }: Common) {
  const t = useT();
  const [v, setV] = useState({ name: "", email: "", phone: "", role: "farm_worker", house_ids: [] as number[] });
  const [pin, setPin] = useState<{ name: string; pin: string } | null>(null);
  const [edit, setEdit] = useState<SetupStaff | null>(null);
  const houses = d.houses.filter((h) => h.active);
  const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const add = () => setupApi.addStaff(token, farmId, v).then((r) => { setPin({ name: r.staff.name, pin: r.temp_pin }); setV({ name: "", email: "", phone: "", role: "farm_worker", house_ids: [] }); done(t("{n} 계정을 만들었습니다", { n: r.staff.name })); }, fail);
  const reset = (s: SetupStaff) => {
    if (!window.confirm(t("{name}님의 비밀번호를 초기화할까요? 지금 로그인된 기기에서도 로그아웃됩니다.", { name: s.name }))) return;
    setupApi.resetStaff(token, farmId, s.id).then((r) => { setPin({ name: s.name, pin: r.temp_pin }); done(t("비밀번호를 초기화했습니다")); }, fail);
  };
  const roleHelp: Record<string, string> = {
    farm_manager: t("관리인: 입력·계군·출하·설정 모두. 단가·수익과 직원 관리는 빼고"),
    farm_worker: t("동 담당: 맡은 동의 일일 기록만 입력"),
    farm_viewer: t("열람: 보기만 (입력·수정 불가)"),
  };
  const hname = (id: number) => d.houses.find((h) => h.id === id)?.name ?? "";
  return (
    <div className="sh-grid">
      <section className="sh-card sh-form">
        <h2>{t("직원 계정 만들기")}</h2>
        <label>{t("이름")}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
        <label>{t("로그인 아이디 (영문 또는 이메일)")}<input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} placeholder={t("예: hong 또는 name@example.com")} /></label>
        <label>{t("휴대폰 번호 (연락처, 선택)")}<input inputMode="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} placeholder="010-0000-0000" /></label>
        <div className="sh-seg st-seg3" role="radiogroup" aria-label={t("권한")}>
          {Object.entries(d.labels.staff_roles).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={v.role === k} onClick={() => setV({ ...v, role: k })}>{t(l)}</button>
          ))}
        </div>
        <p className="st-hint">{roleHelp[v.role]}</p>
        {v.role === "farm_worker" && (
          <div className="sh-grades" role="group" aria-label={t("맡을 계사")}>
            {houses.map((h) => (
              <button key={h.id} type="button" role="checkbox" aria-checked={v.house_ids.includes(h.id)} onClick={() => setV({ ...v, house_ids: toggle(v.house_ids, h.id) })}>{h.name}</button>
            ))}
          </div>
        )}
        <button type="button" className="btn-primary sh-save" disabled={!v.name.trim() || v.email.trim().length < 3 || (v.role === "farm_worker" && !v.house_ids.length)} onClick={add}>{t("계정 만들기")}</button>
        {pin && (
          <div className="st-pin" role="status">
            <strong>{t("{n}님 임시 비밀번호", { n: pin.name })}: {pin.pin}</strong>
            <small>{t("이 번호는 지금 한 번만 보입니다. 본인에게 알려 주세요. 7일 안에 로그인해 새 비밀번호를 정해야 합니다.")}</small>
          </div>
        )}
      </section>
      <section className="sh-card">
        <h2>{t("직원")}</h2>
        <div className="sh-scroll">
          <table className="sh-table">
            <thead><tr><th>{t("이름")}</th><th>{t("권한")}</th><th>{t("아이디")}</th><th>{t("휴대폰")}</th><th>{t("맡은 동")}</th><th>{t("상태")}</th><th /></tr></thead>
            <tbody>
              {(d.staff ?? []).map((s) => (
                <tr key={s.id} className={s.active ? "" : "st-off"}>
                  <td className="strong">{s.name}</td>
                  <td>{t(s.role_label)}</td>
                  <td>{s.email ?? t("아이디 미등록")}</td>
                  <td>{s.phone ?? "–"}</td>
                  <td>{s.role === "farm_worker" ? s.house_ids.map(hname).join(", ") : "–"}</td>
                  <td>{!s.active ? t("꺼짐") : s.must_change_pin ? t("첫 로그인 전") : t("사용")}</td>
                  <td className="st-act">{s.role !== "farm_owner" && <>
                    <button type="button" className="link-s" onClick={() => setEdit(s)}>{t("고치기")}</button>
                    <button type="button" className="link-s" onClick={() => reset(s)}>{t("비밀번호 초기화")}</button>
                  </>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit && (
          <div className="st-edit-inline">
            <h3>{t("{n} 고치기", { n: edit.name })}</h3>
            <div className="sh-seg st-seg3">
              {Object.entries(d.labels.staff_roles).map(([k, l]) => (
                <button key={k} type="button" role="radio" aria-checked={edit.role === k} onClick={() => setEdit({ ...edit, role: k })}>{t(l)}</button>
              ))}
            </div>
            {edit.role === "farm_worker" && (
              <div className="sh-grades">
                {houses.map((h) => (
                  <button key={h.id} type="button" role="checkbox" aria-checked={edit.house_ids.includes(h.id)} onClick={() => setEdit({ ...edit, house_ids: toggle(edit.house_ids, h.id) })}>{h.name}</button>
                ))}
              </div>
            )}
            <label className="sh-check"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /><span>{t("사용 (끄면 바로 로그아웃되고 로그인할 수 없습니다)")}</span></label>
            <div className="pd-actions">
              <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>{t("취소")}</button>
              <button type="button" className="btn-primary" onClick={() => setupApi.editStaff(token, farmId, edit.id, { role: edit.role, house_ids: edit.house_ids, active: edit.active }).then(() => { setEdit(null); done(t("계정을 고쳤습니다")); }, fail)}>{t("저장")}</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function Partners({ d, can, token, farmId, done, fail }: Common & { can: boolean }) {
  const t = useT();
  const blank = { kind: "egg", name: "", biz_no: "", contact: "", phone: "", note: "", active: true, prices: {} as Record<string, string> };
  const [v, setV] = useState(blank);
  const [editId, setEditId] = useState<number | null>(null);
  const [kind, setKind] = useState<string>("all");
  const openEdit = (p: SetupPartner) => { setEditId(p.id); setV({ kind: p.kind, name: p.name, biz_no: str(p.biz_no), contact: str(p.contact), phone: str(p.phone), note: str(p.note), active: p.active, prices: Object.fromEntries(Object.entries(p.prices ?? {}).map(([k, x]) => [k, String(x)])) }); };
  const save = () => {
    const b = { ...v, prices: Object.fromEntries(Object.entries(v.prices).filter(([, x]) => x !== "").map(([k, x]) => [k, Number(x)])) };
    const p = editId ? setupApi.putMaster(token, farmId, "partners", editId, b) : setupApi.addMaster(token, farmId, "partners", b);
    p.then(() => { setEditId(null); setV(blank); done(t("거래처를 저장했습니다")); }, fail);
  };
  const list = d.partners.filter((p) => kind === "all" || p.kind === kind);
  return (
    <div className="sh-grid">
      {can && (
        <section className="sh-card sh-form">
          <h2>{editId ? t("거래처 고치기") : t("거래처 추가")}</h2>
          <label>{t("구분")}<select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{Object.entries(d.labels.partner_kinds).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label>{t("상호")}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
          <div className="sh-row">
            <label>{t("담당자")}<input value={v.contact} onChange={(e) => setV({ ...v, contact: e.target.value })} /></label>
            <label>{t("연락처")}<input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
          </div>
          <label>{t("사업자등록번호")}<input value={v.biz_no} onChange={(e) => setV({ ...v, biz_no: e.target.value })} /></label>
          {v.kind === "egg" && (
            <>
              <h3>{t("기본 단가 (원/판)")}</h3>
              <div className="st-row5">
                {EGG_GRADES.map((g) => (
                  <label key={g}>{t(GRADE_KO[g])}<input type="number" inputMode="numeric" value={v.prices[g] ?? ""} onChange={(e) => setV({ ...v, prices: { ...v.prices, [g]: e.target.value } })} /></label>
                ))}
              </div>
              <small className="st-hint">{t("출하 화면에서 이 거래처를 고르면 단가가 자동으로 채워집니다.")}</small>
            </>
          )}
          {v.kind === "bird" && (
            <label>{t("기본 단가 (원/수)")}<input type="number" inputMode="numeric" value={v.prices.bird ?? ""} onChange={(e) => setV({ ...v, prices: { ...v.prices, bird: e.target.value } })} /></label>
          )}
          <label>{t("메모")}<input value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></label>
          {editId && <label className="sh-check"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /><span>{t("거래 중")}<small>{t("끄면 출하 화면 목록에서 빠집니다.")}</small></span></label>}
          <div className="pd-actions">
            {editId && <button type="button" className="btn-ghost" onClick={() => { setEditId(null); setV(blank); }}>{t("취소")}</button>}
            <button type="button" className="btn-primary" disabled={!v.name.trim()} onClick={save}>{t("저장")}</button>
          </div>
        </section>
      )}
      <section className={`sh-card${can ? "" : " sh-wide"}`}>
        <div className="st-head">
          <h2>{t("거래처")}</h2>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t("구분")}>
            <option value="all">{t("전체")}</option>
            {Object.entries(d.labels.partner_kinds).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
          </select>
        </div>
        {list.length === 0 ? <p className="sh-empty">{t("아직 등록한 거래처가 없습니다")}</p> : (
          <div className="sh-scroll">
            <table className="sh-table">
              <thead><tr><th>{t("상호")}</th><th>{t("구분")}</th><th>{t("담당자")}</th><th>{t("연락처")}</th><th>{t("기본 단가")}</th><th /></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id} className={p.active ? "" : "st-off"}>
                    <td className="strong">{p.name}</td>
                    <td>{t(d.labels.partner_kinds[p.kind])}</td>
                    <td>{p.contact ?? "–"}</td>
                    <td>{p.phone ?? "–"}</td>
                    <td className="st-prices">{Object.entries(p.prices ?? {}).map(([g, x]) => `${t(GRADE_KO[g] ?? (g === "bird" ? "수당" : g))} ${Number(x).toLocaleString()}`).join(" · ") || "–"}</td>
                    <td>{can && <button type="button" className="link-s" onClick={() => openEdit(p)}>{t("고치기")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Feeds({ d, can, token, farmId, done, fail }: Common & { can: boolean }) {
  const t = useT();
  const blank = { name: "", partner_id: "", stage: "", price_per_kg: "", active: true };
  const [v, setV] = useState(blank);
  const [editId, setEditId] = useState<number | null>(null);
  const makers = d.partners.filter((p) => p.kind === "feed");
  const save = () => {
    const b = { name: v.name, partner_id: v.partner_id ? Number(v.partner_id) : null, stage: v.stage || null, price_per_kg: numOrNull(v.price_per_kg), active: v.active };
    (editId ? setupApi.putMaster(token, farmId, "feeds", editId, b) : setupApi.addMaster(token, farmId, "feeds", b))
      .then(() => { setEditId(null); setV(blank); done(t("사료를 저장했습니다")); }, fail);
  };
  return (
    <div className="sh-grid">
      {can && (
        <section className="sh-card sh-form">
          <h2>{editId ? t("사료 고치기") : t("사료 추가")}</h2>
          <label>{t("사료 이름")}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder={t("예: 산란중기")} /></label>
          <label>{t("사료 회사")}
            <select value={v.partner_id} onChange={(e) => setV({ ...v, partner_id: e.target.value })}>
              <option value="">{makers.length ? "–" : t("거래처 탭에서 사료 회사를 먼저 추가하세요")}</option>
              {makers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <div className="sh-row">
            <label>{t("단계")}<select value={v.stage} onChange={(e) => setV({ ...v, stage: e.target.value })}><option value="">–</option>{Object.entries(d.labels.feed_stages).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
            <label>{t("단가 (원/kg)")}<input type="number" inputMode="decimal" value={v.price_per_kg} onChange={(e) => setV({ ...v, price_per_kg: e.target.value })} /></label>
          </div>
          {editId && <label className="sh-check"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /><span>{t("사용")}</span></label>}
          <div className="pd-actions">
            {editId && <button type="button" className="btn-ghost" onClick={() => { setEditId(null); setV(blank); }}>{t("취소")}</button>}
            <button type="button" className="btn-primary" disabled={!v.name.trim()} onClick={save}>{t("저장")}</button>
          </div>
        </section>
      )}
      <section className={`sh-card${can ? "" : " sh-wide"}`}>
        <h2>{t("사료")}</h2>
        {d.feeds.length === 0 ? <p className="sh-empty">{t("아직 등록한 사료가 없습니다")}</p> : (
          <table className="sh-table">
            <thead><tr><th>{t("사료 이름")}</th><th>{t("회사")}</th><th>{t("단계")}</th><th>{t("단가 (원/kg)")}</th><th /></tr></thead>
            <tbody>
              {d.feeds.map((f: SetupFeed) => (
                <tr key={f.id} className={f.active ? "" : "st-off"}>
                  <td className="strong">{f.name}</td>
                  <td>{d.partners.find((p) => p.id === f.partner_id)?.name ?? "–"}</td>
                  <td>{f.stage ? t(d.labels.feed_stages[f.stage]) : "–"}</td>
                  <td>{f.price_per_kg?.toLocaleString() ?? "–"}</td>
                  <td>{can && <button type="button" className="link-s" onClick={() => { setEditId(f.id); setV({ name: f.name, partner_id: str(f.partner_id), stage: str(f.stage), price_per_kg: str(f.price_per_kg), active: f.active }); }}>{t("고치기")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Meds({ d, can, token, farmId, done, fail }: Common & { can: boolean }) {
  const t = useT();
  const blank = { kind: "drug", name: "", ingredient: "", withdrawal_days: "", unit: "", active: true };
  const [v, setV] = useState(blank);
  const [editId, setEditId] = useState<number | null>(null);
  const save = () => {
    const b = { ...v, withdrawal_days: numOrNull(v.withdrawal_days) };
    (editId ? setupApi.putMaster(token, farmId, "medicines", editId, b) : setupApi.addMaster(token, farmId, "medicines", b))
      .then(() => { setEditId(null); setV(blank); done(t("약품을 저장했습니다")); }, fail);
  };
  return (
    <div className="sh-grid">
      {can && (
        <section className="sh-card sh-form">
          <h2>{editId ? t("약품 고치기") : t("약품 추가")}</h2>
          <label>{t("구분")}<select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{Object.entries(d.labels.med_kinds).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label>{t("제품 이름")}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
          <label>{t("주성분")}<input value={v.ingredient} onChange={(e) => setV({ ...v, ingredient: e.target.value })} /></label>
          <div className="sh-row">
            <label>{t("계란 휴약일수")}<input type="number" inputMode="numeric" value={v.withdrawal_days} onChange={(e) => setV({ ...v, withdrawal_days: e.target.value })} /><small>{t("제품 설명서의 산란계 휴약기간")}</small></label>
            <label>{t("단위")}<input value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} placeholder="mL, g, kg" /></label>
          </div>
          {editId && <label className="sh-check"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /><span>{t("사용")}</span></label>}
          <div className="pd-actions">
            {editId && <button type="button" className="btn-ghost" onClick={() => { setEditId(null); setV(blank); }}>{t("취소")}</button>}
            <button type="button" className="btn-primary" disabled={!v.name.trim()} onClick={save}>{t("저장")}</button>
          </div>
        </section>
      )}
      <section className={`sh-card${can ? "" : " sh-wide"}`}>
        <h2>{t("약품·소독제·살충제")}</h2>
        <p className="st-hint">{t("다음 단계의 투약·소독 기록이 이 목록을 씁니다. 휴약일수를 넣어 두면 휴약 중인 동의 계란 출고를 막을 수 있습니다.")}</p>
        {d.medicines.length === 0 ? <p className="sh-empty">{t("아직 등록한 약품이 없습니다")}</p> : (
          <table className="sh-table">
            <thead><tr><th>{t("제품 이름")}</th><th>{t("구분")}</th><th>{t("주성분")}</th><th>{t("휴약일수")}</th><th /></tr></thead>
            <tbody>
              {d.medicines.map((m: SetupMed) => (
                <tr key={m.id} className={m.active ? "" : "st-off"}>
                  <td className="strong">{m.name}</td>
                  <td>{t(d.labels.med_kinds[m.kind])}</td>
                  <td>{m.ingredient ?? "–"}</td>
                  <td>{m.withdrawal_days != null ? t("{n}일", { n: m.withdrawal_days }) : "–"}</td>
                  <td>{can && <button type="button" className="link-s" onClick={() => { setEditId(m.id); setV({ kind: m.kind, name: m.name, ingredient: str(m.ingredient), withdrawal_days: str(m.withdrawal_days), unit: str(m.unit), active: m.active }); }}>{t("고치기")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

const ALERT_METRICS: StatMetric[] = ["lay", "mort", "water", "feed"];
const FIXED_UNIT: Record<StatMetric, string> = {
  lay: "%p 넘게 떨어지면 (지난 7일 평균 대비)",
  water: "% 넘게 줄면 (지난 7일 평균 대비)",
  feed: "% 넘게 줄면 (지난 7일 평균 대비)",
  mort: "% 이상이면 (하루 폐사, 수수 대비)",
};

function Alerts({ can, token, farmId, done, fail }: { can: boolean; token: string; farmId: number; done: (m: string) => void; fail: (e: unknown) => void }) {
  const t = useT();
  const [p, setP] = useState<AlertSettingsPayload | null>(null);
  const [v, setV] = useState<AlertSettings | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    statsApi.alerts(token, farmId).then((r) => { setP(r); setV(r.settings); setSaved(JSON.stringify(r.settings)); }, fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, farmId]);

  // 바꿀 때마다 '지난 90일이면 몇 번' 을 다시 계산한다 (잠깐 기다렸다가)
  const change = (next: AlertSettings) => {
    setV(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { statsApi.preview(token, farmId, next).then(setP, () => {}); }, 450);
  };
  if (!p || !v) return <div className="bh-skeleton" style={{ height: 260 }} />;
  const dirty = JSON.stringify(v) !== saved;
  const setMetric = (m: StatMetric, patch: Partial<AlertSettings["metrics"][StatMetric]>) =>
    change({ ...v, metrics: { ...v.metrics, [m]: { ...v.metrics[m], ...patch } } });
  const save = async () => {
    setBusy(true);
    try {
      const r = await statsApi.saveAlerts(token, farmId, v);
      setP(r); setV(r.settings); setSaved(JSON.stringify(r.settings));
      done(t("경보 기준을 저장했습니다"));
    } catch (e) { fail(e); }
    setBusy(false);
  };
  const SENS: [AlertSettings["sensitivity"], string, string][] = [
    ["low", t("둔감하게"), t("확실한 변화만 알립니다")],
    ["normal", t("보통"), t("평소 흔들림의 3배를 넘으면")],
    ["high", t("민감하게"), t("작은 변화도 일찍 알립니다")],
  ];
  return (
    <>
      <section className="sh-card sh-wide st-alerts">
        <h2>{t("경보 기준")}</h2>
        <p className="st-hint">{t("경보는 계사마다 평소 흔들림 폭에 맞춰 울립니다. 매일 들쭉날쭉한 동은 기준이 넓어지고, 고른 동은 좁아집니다. 산란율은 비교 기준의 주령 곡선을 따라 기대값을 잡습니다 (기준이 없으면 최근 실제 값).")}</p>
        <h3>{t("민감도")}</h3>
        <div className="sh-seg st-seg3" role="radiogroup" aria-label={t("민감도")}>
          {SENS.map(([k, l, help]) => (
            <button key={k} type="button" role="radio" aria-checked={v.sensitivity === k} disabled={!can} onClick={() => change({ ...v, sensitivity: k })}>
              <b>{l}</b><small>{help}</small>
            </button>
          ))}
        </div>
        <table className="st-alert-table">
          <thead>
            <tr><th>{t("지표")}</th><th>{t("판정 방식")}</th><th>{t("고정 기준")}</th><th className="num">{t("지난 {n}일이면", { n: p.preview_days })}</th></tr>
          </thead>
          <tbody>
            {ALERT_METRICS.map((m) => {
              const mc = v.metrics[m];
              const pv = p.preview?.[m];
              return (
                <tr key={m}>
                  <th scope="row">{t(p.labels[m])}</th>
                  <td>
                    <div className="sh-seg st-mode" role="radiogroup" aria-label={t("{m} 판정 방식", { m: t(p.labels[m]) })}>
                      {([["auto", t("자동")], ["fixed", t("고정 기준")], ["off", t("끄기")]] as const).map(([k, l]) => (
                        <button key={k} type="button" role="radio" aria-checked={mc.mode === k} disabled={!can} onClick={() => setMetric(m, { mode: k })}>{l}</button>
                      ))}
                    </div>
                  </td>
                  <td>
                    {mc.mode === "fixed" ? (
                      <label className="st-fixed">
                        <input type="number" inputMode="decimal" step={m === "mort" ? 0.01 : 0.5} min={0} value={mc.fixed} disabled={!can}
                          onChange={(e) => { const x = Number(e.target.value); if (x > 0) setMetric(m, { fixed: x }); }} aria-label={t("{m} 고정 기준", { m: t(p.labels[m]) })} />
                        <span>{t(FIXED_UNIT[m])}</span>
                      </label>
                    ) : mc.mode === "auto" ? <span className="st-hint">{t("계사별 평소 범위")}</span> : <span className="st-hint">{t("알리지 않음")}</span>}
                  </td>
                  <td className="num">
                    {mc.mode === "off" || !pv ? "–" : (
                      <>
                        <b>{t("{n}회", { n: pv.alerts })}</b>
                        {pv.per_house_month != null && <small>{t("계사당 월 {x}회", { x: pv.per_house_month })}</small>}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
            <tr>
              <th scope="row">{t("점등 시간")}</th>
              <td>
                <div className="sh-seg st-mode" role="radiogroup" aria-label={t("{m} 판정 방식", { m: t("점등 시간") })}>
                  {([["auto", t("자동")], ["off", t("끄기")]] as const).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={v.light === k} disabled={!can} onClick={() => change({ ...v, light: k })}>{l}</button>
                  ))}
                </div>
              </td>
              <td><span className="st-hint">{v.light === "off" ? t("알리지 않음") : t("산란동 점등이 그 앞 3주보다 줄어 사흘 이어지면")}</span></td>
              <td className="num">–</td>
            </tr>
          </tbody>
        </table>
        <p className="st-hint">{t("오른쪽 숫자는 지금 설정이면 지난 기록에서 경보가 뜬 날이 며칠이었을지 계산한 값입니다 (모든 계사 합계). 너무 많으면 둔감하게, 놓친 일이 있었다면 민감하게 바꿔 보세요.")}</p>
        {can && (
          <div className="st-alert-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => change(p.defaults)}>{t("기본값으로")}</button>
            <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={save}>{t("저장")}</button>
          </div>
        )}
      </section>
    </>
  );
}
