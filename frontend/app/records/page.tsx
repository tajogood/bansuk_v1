"use client";

/* 방역·투약 기록부: 투약(휴약 자동 계산), 소독 실시, 출입자·차량.
   HACCP·축산물 PLS 점검 때 그대로 인쇄해 보여 줄 수 있게 만든다. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { loadSession, recordsApi, setupApi, type BioLog, type MedLog, type SetupHouse, type SetupMed, type Withdrawal } from "@/lib/api";
import { todayISO } from "@/lib/format";
import { isBansukRole, pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../records.css";
import NeedLogin from "@/components/NeedLogin";

type Tab = "med" | "disinfect" | "visit";
const md = (d: string) => d.slice(5).replace("-", "/");
const addDays = (d: string, n: number) => {
  const x = new Date(d + "T00:00:00");
  x.setDate(x.getDate() + n);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const ROUTES = ["water", "feed", "injection", "spray", "other"] as const;
const ROUTE_LABEL: Record<string, string> = { water: "음수", feed: "사료 혼합", injection: "주사", spray: "분무", other: "기타" };
const AREAS = ["농장 입구", "출입 차량", "계사 내부", "계사 주변", "집란실", "사료빈", "전실·탈의실"];
const PURPOSES = ["사료 배송", "계란 수거", "노계 출하", "수의사 방문", "약품 배송", "수리·점검", "공무"];

export default function RecordsPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [tab, setTab] = useState<Tab>("med");
  const [houses, setHouses] = useState<SetupHouse[]>([]);
  const [meds, setMeds] = useState<SetupMed[]>([]);
  const [medLog, setMedLog] = useState<{ items: MedLog[]; active: Withdrawal[]; can_edit: boolean } | null>(null);
  const [bio, setBio] = useState<{ items: BioLog[]; last_disinfect: string | null; can_edit: boolean } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const q = new URLSearchParams(window.location.search);
    setFarmId(pickFarm(s, Number(q.get("farm"))));
    const tb = q.get("tab");
    if (tb === "disinfect" || tb === "visit") setTab(tb);
    setReady(true);
  }, []);

  const load = useCallback(() => {
    if (!session || !farmId) return;
    recordsApi.meds(session.token, farmId).then(setMedLog, (e) => setErr((e as Error).message));
    recordsApi.bio(session.token, farmId, 365).then(setBio, (e) => setErr((e as Error).message));
    setupApi.get(session.token, farmId).then((d) => { setHouses(d.houses.filter((h) => h.active)); setMeds(d.medicines.filter((m) => m.active)); }, () => undefined);
  }, [session, farmId]);
  useEffect(load, [load]);

  if (!ready) return null;
  if (!session)
    return (
      <main className="sh">
        <p><NeedLogin /></p>
      </main>
    );
  const farm = session.farms.find((f) => f.id === farmId);
  const saved = (m: string) => { setMsg(m); setErr(null); load(); };
  const canEdit = medLog?.can_edit ?? false;

  return (
    <main className="sh rc">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("방역·투약 기록")}</h1>
          <p>{farm?.name}</p>
        </div>
        <div className="rc-print sh-tools">
          {(session.user.role === "farm_owner" || session.user.role === "farm_manager" || isBansukRole(session.user.role)) && <a className="btn-ghost" href={`/documents/?farm=${farmId}`}>{t("점검 서류 한 번에 뽑기")}</a>}
          <button type="button" className="btn-ghost" onClick={() => window.print()}>{t("기록부 인쇄")}</button>
        </div>
      </header>

      {medLog && medLog.active.length > 0 && (
        <section className="rc-wd" aria-label={t("휴약 중인 동")}>
          <h2>{t("계란 출고 금지")}</h2>
          <ul>
            {medLog.active.map((w) => (
              <li key={w.id}>
                <strong>{w.houses.join(", ")}</strong>
                <span>{w.medicine}</span>
                <span className="rc-pill is-bad">{w.dosing ? t("투약 중") : t("휴약 중")}</span>
                <span>{t("{d}까지", { d: md(w.until) })} <small>({t("{n}일 남음", { n: w.days_left })})</small></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="sh-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "med"} onClick={() => setTab("med")}>{t("투약")}</button>
        <button type="button" role="tab" aria-selected={tab === "disinfect"} onClick={() => setTab("disinfect")}>{t("소독")}</button>
        <button type="button" role="tab" aria-selected={tab === "visit"} onClick={() => setTab("visit")}>{t("출입자·차량")}</button>
      </div>
      {msg && <p className="sh-msg" role="status">{msg}</p>}
      {err && <p className="warn warn-error">{err}</p>}

      {!medLog || !bio ? (
        <div className="bh-skeleton" style={{ height: 240 }} />
      ) : tab === "med" ? (
        <MedTab token={session.token} farmId={farmId} houses={houses} meds={meds.filter((m) => m.kind !== "disinfectant")} log={medLog.items} canEdit={canEdit} onSaved={saved} />
      ) : (
        <BioTab key={tab} kind={tab} token={session.token} farmId={farmId} houses={houses} meds={meds.filter((m) => m.kind === "disinfectant")} log={bio.items} lastDis={bio.last_disinfect} canEdit={bio.can_edit} onSaved={saved} />
      )}
    </main>
  );
}

function HousePick({ houses, value, onChange }: { houses: SetupHouse[]; value: number[]; onChange: (v: number[]) => void }) {
  const t = useT();
  const all = houses.length > 0 && value.length === houses.length;
  return (
    <div className="rc-houses" role="group" aria-label={t("계사")}>
      <button type="button" aria-pressed={all} onClick={() => onChange(all ? [] : houses.map((h) => h.id))}>{t("전체")}</button>
      {houses.map((h) => (
        <button key={h.id} type="button" aria-pressed={value.includes(h.id)} onClick={() => onChange(value.includes(h.id) ? value.filter((x) => x !== h.id) : [...value, h.id])}>
          {h.name}
        </button>
      ))}
    </div>
  );
}

function MedTab({ token, farmId, houses, meds, log, canEdit, onSaved }: { token: string; farmId: number; houses: SetupHouse[]; meds: SetupMed[]; log: MedLog[]; canEdit: boolean; onSaved: (m: string) => void }) {
  const t = useT();
  const today = todayISO();
  const [medId, setMedId] = useState<number | "">(meds[0]?.id ?? "");
  const [name, setName] = useState("");
  const [hs, setHs] = useState<number[]>([]);
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [route, setRoute] = useState<string>("water");
  const [dose, setDose] = useState("");
  const [wd, setWd] = useState(meds[0]?.withdrawal_days != null ? String(meds[0].withdrawal_days) : "");
  const [reason, setReason] = useState("");
  const [vet, setVet] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const until = wd !== "" && end ? addDays(end, Number(wd)) : null;
  // 약품 목록이 늦게 오면 첫 약품을 고른다
  useEffect(() => {
    if (medId === "" && !name && meds[0]) {
      setMedId(meds[0].id);
      setWd(meds[0].withdrawal_days != null ? String(meds[0].withdrawal_days) : "");
    }
  }, [meds]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickMed = (v: string) => {
    const id = v === "" ? "" : Number(v);
    setMedId(id);
    const m = meds.find((x) => x.id === id);
    setWd(m?.withdrawal_days != null ? String(m.withdrawal_days) : "");
  };
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await recordsApi.addMed(token, farmId, {
        medicine_id: medId === "" ? null : medId, medicine_name: medId === "" ? name : null, house_ids: hs, start_date: start, end_date: end,
        route, dose: dose || null, withdrawal_days: wd === "" ? null : Number(wd), reason: reason || null, prescriber: vet || null,
      });
      onSaved(t("{m} 투약을 기록했습니다. {d}까지 해당 동 계란은 출고하지 마세요.", { m: r.medicine, d: md(r.until) }));
      setHs([]);
      setDose("");
      setReason("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const del = async (m: MedLog) => {
    if (!window.confirm(t("{m} 투약 기록을 지울까요? 휴약 경고도 함께 사라집니다.", { m: m.medicine }))) return;
    try {
      await recordsApi.delMed(token, farmId, m.id);
      onSaved(t("투약 기록을 지웠습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="sh-grid">
      {canEdit && (
        <section className="sh-card sh-form">
          <h2>{t("투약 기록")}</h2>
          <label>
            {t("약품")}
            <select value={medId} onChange={(e) => pickMed(e.target.value)}>
              {meds.map((m) => <option key={m.id} value={m.id}>{m.name}{m.withdrawal_days != null ? ` (${t("휴약 {n}일", { n: m.withdrawal_days })})` : ""}</option>)}
              <option value="">{t("목록에 없음 (직접 입력)")}</option>
            </select>
            {medId === "" && <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("약품 이름")} maxLength={100} />}
            <small><a href={`/settings/?farm=${farmId}&tab=medicines`}>{t("약품 관리")}</a> · {t("약품에 휴약일수를 적어 두면 자동으로 채워집니다")}</small>
          </label>
          <div className="rc-field">
            <span>{t("투약한 동")}</span>
            <HousePick houses={houses} value={hs} onChange={setHs} />
          </div>
          <div className="sh-row">
            <label>{t("시작일")}<input type="date" value={start} max={today} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value); }} /></label>
            <label>{t("마지막 투약일")}<input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          <div className="sh-seg" role="radiogroup" aria-label={t("투약 방법")}>
            {ROUTES.map((r) => <button key={r} type="button" role="radio" aria-checked={route === r} onClick={() => setRoute(r)}>{t(ROUTE_LABEL[r])}</button>)}
          </div>
          <div className="sh-row">
            <label>{t("용량")}<input value={dose} onChange={(e) => setDose(e.target.value)} placeholder={t("예: 물 1톤당 500g")} maxLength={100} /></label>
            <label>{t("휴약일수")}<input type="number" inputMode="numeric" min={0} value={wd} onChange={(e) => setWd(e.target.value)} /></label>
          </div>
          <div className="sh-row">
            <label>{t("사유")}<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("예: 대장균증 치료")} maxLength={200} /></label>
            <label>{t("처방 수의사")}<input value={vet} onChange={(e) => setVet(e.target.value)} maxLength={60} /></label>
          </div>
          <p className="rc-until">
            {until ? <>{t("휴약 종료")} <strong>{md(until)}</strong> <small>{t("이 날까지 낳은 계란은 출고하지 않습니다")}</small></> : t("휴약일수를 적으면 출고 금지 기간을 계산합니다")}
          </p>
          {err && <p className="warn warn-error">{err}</p>}
          <button type="button" className="btn-primary sh-save" disabled={busy || hs.length === 0 || (medId === "" && !name.trim()) || wd === ""} onClick={save}>{t("투약 저장")}</button>
        </section>
      )}
      <section className={`sh-card${canEdit ? "" : " rc-wide"}`}>
        <h2>{t("투약 내역")} <small>{t("{n}건", { n: log.length })}</small></h2>
        {log.length === 0 ? (
          <p className="sh-empty">{t("아직 투약 기록이 없습니다. 투약하면 그날 바로 적어 두세요. 휴약 기간 계산과 잔류검사 대비에 쓰입니다.")}</p>
        ) : (
          <table className="sh-table rc-table">
            <thead><tr><th>{t("기간")}</th><th>{t("동")}</th><th>{t("약품")}</th><th>{t("방법·용량")}</th><th>{t("휴약 종료")}</th><th /></tr></thead>
            <tbody>
              {log.map((m) => (
                <tr key={m.id}>
                  <td>{md(m.start_date)}{m.end_date !== m.start_date ? ` ~ ${md(m.end_date)}` : ""}</td>
                  <td>{m.houses.join(", ")}</td>
                  <td><strong>{m.medicine}</strong>{m.reason && <small className="rc-sub">{m.reason}</small>}</td>
                  <td>{t(ROUTE_LABEL[m.route] ?? m.route)}{m.dose && <small className="rc-sub">{m.dose}</small>}</td>
                  <td>{m.active ? <span className="rc-pill is-bad">{md(m.until)}</span> : <span className="rc-pill">{md(m.until)} {t("끝남")}</span>}</td>
                  <td className="rc-act">{canEdit && <button type="button" className="link" onClick={() => del(m)}>{t("지우기")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function BioTab({ kind, token, farmId, houses, meds, log, lastDis, canEdit, onSaved }: {
  kind: "disinfect" | "visit"; token: string; farmId: number; houses: SetupHouse[]; meds: SetupMed[]; log: BioLog[]; lastDis: string | null; canEdit: boolean; onSaved: (m: string) => void;
}) {
  const t = useT();
  const today = todayISO();
  const now = new Date();
  const [date, setDate] = useState(today);
  const [time, setTime] = useState(`${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
  const [vk, setVk] = useState<"visitor" | "vehicle">("vehicle");
  const [area, setArea] = useState(AREAS[0]);
  const [hs, setHs] = useState<number[]>([]);
  const [medId, setMedId] = useState<number | "">(meds[0]?.id ?? "");
  const [product, setProduct] = useState("");
  const [dilution, setDilution] = useState("");
  const [person, setPerson] = useState("");
  const [org, setOrg] = useState("");
  const [phone, setPhone] = useState("");
  const [purpose, setPurpose] = useState(PURPOSES[0]);
  const [vno, setVno] = useState("");
  const [dis, setDis] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (medId === "" && !product && meds[0]) setMedId(meds[0].id);
  }, [meds]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => log.filter((b) => (kind === "disinfect" ? b.kind === "disinfect" : b.kind !== "disinfect")), [log, kind]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (kind === "disinfect") {
        await recordsApi.addBio(token, farmId, { date, time: time || null, kind: "disinfect", area, house_ids: hs, medicine_id: medId === "" ? null : medId, product: medId === "" ? product : null, dilution: dilution || null, person: person || null });
        onSaved(t("{a} 소독을 기록했습니다", { a: area }));
        setHs([]);
      } else {
        await recordsApi.addBio(token, farmId, { date, time: time || null, kind: vk, person: person || null, org: org || null, phone: phone || null, purpose, vehicle_no: vno || null, disinfected: dis });
        onSaved(vk === "vehicle" ? t("차량 {v} 출입을 기록했습니다", { v: vno || person }) : t("{p} 방문을 기록했습니다", { p: person }));
        setPerson(""); setOrg(""); setPhone(""); setVno("");
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const del = async (b: BioLog) => {
    if (!window.confirm(t("이 기록을 지울까요?"))) return;
    try {
      await recordsApi.delBio(token, farmId, b.id);
      onSaved(t("기록을 지웠습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const ok = kind === "disinfect" ? !!(medId !== "" || product.trim()) : !!(person.trim() || vno.trim());

  return (
    <div className="sh-grid">
      {canEdit && (
        <section className="sh-card sh-form">
          <h2>{kind === "disinfect" ? t("소독 실시") : t("출입 기록")}</h2>
          <div className="sh-row">
            <label>{t("날짜")}<input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></label>
            <label>{t("시각")}<input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
          </div>
          {kind === "disinfect" ? (
            <>
              <div className="rc-field">
                <span>{t("소독한 곳")}</span>
                <div className="rc-houses" role="radiogroup">
                  {AREAS.map((a) => <button key={a} type="button" role="radio" aria-checked={area === a} aria-pressed={area === a} onClick={() => setArea(a)}>{t(a)}</button>)}
                </div>
              </div>
              {(area === "계사 내부" || area === "계사 주변") && (
                <div className="rc-field">
                  <span>{t("계사")}</span>
                  <HousePick houses={houses} value={hs} onChange={setHs} />
                </div>
              )}
              <label>
                {t("소독제")}
                <select value={medId} onChange={(e) => setMedId(e.target.value === "" ? "" : Number(e.target.value))}>
                  {meds.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="">{t("목록에 없음 (직접 입력)")}</option>
                </select>
                {medId === "" && <input value={product} onChange={(e) => setProduct(e.target.value)} placeholder={t("소독제 이름")} maxLength={100} />}
              </label>
              <div className="sh-row">
                <label>{t("희석배수")}<input value={dilution} onChange={(e) => setDilution(e.target.value)} placeholder={t("예: 1:200")} maxLength={40} /></label>
                <label>{t("실시자")}<input value={person} onChange={(e) => setPerson(e.target.value)} maxLength={60} /></label>
              </div>
            </>
          ) : (
            <>
              <div className="sh-seg" role="radiogroup" aria-label={t("구분")}>
                <button type="button" role="radio" aria-checked={vk === "vehicle"} onClick={() => setVk("vehicle")}>{t("차량")}</button>
                <button type="button" role="radio" aria-checked={vk === "visitor"} onClick={() => setVk("visitor")}>{t("사람")}</button>
              </div>
              <div className="rc-field">
                <span>{t("목적")}</span>
                <div className="rc-houses" role="radiogroup">
                  {PURPOSES.map((p) => <button key={p} type="button" role="radio" aria-checked={purpose === p} aria-pressed={purpose === p} onClick={() => setPurpose(p)}>{t(p)}</button>)}
                </div>
              </div>
              {vk === "vehicle" && <label>{t("차량 번호")}<input value={vno} onChange={(e) => setVno(e.target.value)} placeholder={t("예: 12가 3456")} maxLength={20} /></label>}
              <div className="sh-row">
                <label>{vk === "vehicle" ? t("운전자") : t("이름")}<input value={person} onChange={(e) => setPerson(e.target.value)} maxLength={60} /></label>
                <label>{t("소속")}<input value={org} onChange={(e) => setOrg(e.target.value)} maxLength={100} /></label>
              </div>
              <label>{t("연락처")}<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} /></label>
              <label className="rc-check"><input type="checkbox" checked={dis} onChange={(e) => setDis(e.target.checked)} /> {t("들어올 때 소독함")}</label>
            </>
          )}
          {err && <p className="warn warn-error">{err}</p>}
          <button type="button" className="btn-primary sh-save" disabled={busy || !ok} onClick={save}>{t("기록 저장")}</button>
        </section>
      )}
      <section className={`sh-card${canEdit ? "" : " rc-wide"}`}>
        <h2>
          {kind === "disinfect" ? t("소독 실시 기록부") : t("출입 기록부")} <small>{t("최근 1년 {n}건", { n: rows.length })}</small>
        </h2>
        {kind === "disinfect" && (
          <p className={`rc-last${!lastDis || (Date.parse(today) - Date.parse(lastDis)) / 864e5 >= 3 ? " is-late" : ""}`}>
            {lastDis ? t("마지막 소독 {d}", { d: md(lastDis) }) : t("소독 기록이 아직 없습니다")}
          </p>
        )}
        {rows.length === 0 ? (
          <p className="sh-empty">{kind === "disinfect" ? t("소독할 때마다 구역·소독제·희석배수를 남겨 두면 방역 점검에 그대로 쓸 수 있습니다.") : t("농장에 들어온 사람과 차량을 남겨 두세요. 질병이 생겼을 때 역학조사의 출발점입니다.")}</p>
        ) : kind === "disinfect" ? (
          <table className="sh-table rc-table">
            <thead><tr><th>{t("일시")}</th><th>{t("구역")}</th><th>{t("소독제")}</th><th>{t("희석")}</th><th>{t("실시자")}</th><th /></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td>{md(b.date)} {b.time && <small className="rc-sub">{b.time}</small>}</td>
                  <td>{b.area}{b.houses.length > 0 && <small className="rc-sub">{b.houses.join(", ")}</small>}</td>
                  <td>{b.product}</td>
                  <td>{b.dilution ?? "–"}</td>
                  <td>{b.person ?? "–"}</td>
                  <td className="rc-act">{canEdit && <button type="button" className="link" onClick={() => del(b)}>{t("지우기")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="sh-table rc-table">
            <thead><tr><th>{t("일시")}</th><th>{t("구분")}</th><th>{t("누가")}</th><th>{t("목적")}</th><th>{t("소독")}</th><th /></tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td>{md(b.date)} {b.time && <small className="rc-sub">{b.time}</small>}</td>
                  <td>{b.kind === "vehicle" ? t("차량") : t("사람")}</td>
                  <td><strong>{b.vehicle_no || b.person}</strong>{(b.vehicle_no ? b.person : null) || b.org ? <small className="rc-sub">{[b.vehicle_no ? b.person : null, b.org].filter(Boolean).join(" · ")}</small> : null}</td>
                  <td>{b.purpose ?? "–"}</td>
                  <td>{b.disinfected ? <span className="rc-pill is-ok">{t("함")}</span> : <span className="rc-pill is-bad">{t("안 함")}</span>}</td>
                  <td className="rc-act">{canEdit && <button type="button" className="link" onClick={() => del(b)}>{t("지우기")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
