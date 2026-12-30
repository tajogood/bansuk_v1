"use client";

/* 출하: 계란 출고(거래처·규격·판수·단가)와 노계 출하(전량이면 계군 종료).
   농장주 PC·모바일, 반석 모두 쓴다. 반석은 ?farm=ID 로 농장을 고른다. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { loadSession, opsApi, setupApi, type SetupPartner, type Shipments } from "@/lib/api";
import { todayISO, ageText } from "@/lib/format";
import { pickFarm, opsFarms } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../records.css";
import NeedLogin from "@/components/NeedLogin";

const EGG_GRADES = ["jumbo", "xl", "l", "m", "s", "double", "mudae", "muzung", "crack", "mixed"];
const n0 = (v: number | null | undefined) => (v == null ? "–" : Math.round(v).toLocaleString());
const n1 = (v: number | null | undefined) => (v == null ? "–" : v.toLocaleString(undefined, { maximumFractionDigits: 1 }));

export default function ShippingPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [data, setData] = useState<Shipments | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"egg" | "bird">("egg");
  const [msg, setMsg] = useState<string | null>(null);
  const [partners, setPartners] = useState<SetupPartner[]>([]);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const q = new URLSearchParams(window.location.search);
    setFarmId(pickFarm(s, Number(q.get("farm"))));
    if (q.get("tab") === "bird") setTab("bird");
    setReady(true);
  }, []);

  const load = useCallback(() => {
    if (!session || !farmId) return;
    opsApi.shipments(session.token, farmId).then(setData, (e) => setErr((e as Error).message));
    setupApi.get(session.token, farmId).then((d) => setPartners(d.partners.filter((p) => p.active)), () => setPartners([]));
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
  // 최근 30일 (마지막 출고일 기준)
  const lastShip = data?.eggs[0]?.date;
  const from30 = lastShip ? new Date(new Date(lastShip).getTime() - 29 * 864e5).toISOString().slice(0, 10) : "";
  const monthEggs = (data?.eggs ?? []).filter((e) => e.date >= from30);
  const stockTrays = (data?.egg_stock.grades ?? []).reduce((a, g) => a + g.stock, 0);

  return (
    <main className="sh">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("출하")}</h1>
          <p>{farm?.name}</p>
        </div>
        <a className="btn-ghost sh-tools" href={`/outlook/?farm=${farmId}`}>{t("앞으로 나올 양 보기")}</a>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => { setFarmId(Number(e.target.value)); setData(null); }} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>

      <section className="sh-sum">
        <div><span>{t("최근 30일 계란 출고")}</span><strong>{n0(monthEggs.reduce((a, e) => a + e.trays, 0))}<small>{t("판")}</small></strong></div>
        {data?.prices_visible !== false && (
          <div><span>{t("최근 30일 출고 금액")}</span><strong>{n0(monthEggs.reduce((a, e) => a + (e.amount ?? 0), 0))}<small>{t("원")}</small></strong></div>
        )}
        <div><span>{t("계란 재고 (추정)")}</span><strong>{data?.egg_stock.since ? n0(stockTrays) : "–"}<small>{t("판")}</small></strong></div>
        <div><span>{t("노계 출하")}</span><strong>{data?.birds.length ?? "–"}<small>{t("건")}</small></strong></div>
      </section>

      {data?.withdrawals && data.withdrawals.length > 0 && (
        <section className="sh-wd" role="alert">
          <h2>{t("휴약 중인 동이 있습니다. 이 동의 계란은 출고하지 마세요.")}</h2>
          <ul>
            {data.withdrawals.map((w) => (
              <li key={w.id}>
                <strong>{w.houses.join(", ")}</strong>
                <span>{w.medicine}</span>
                <span>{t("{d}까지", { d: w.until.slice(5).replace("-", "/") })}</span>
                <a href={`/records/?farm=${farmId}`}>{t("투약 기록 보기")}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="sh-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "egg"} onClick={() => setTab("egg")}>{t("계란 출고")}</button>
        <button type="button" role="tab" aria-selected={tab === "bird"} onClick={() => setTab("bird")}>{t("노계 출하")}</button>
      </div>
      {msg && <p className="sh-msg" role="status">{msg}</p>}
      {err && <p className="warn warn-error">{err}</p>}

      {!data ? (
        <div className="bh-skeleton" style={{ height: 240 }} />
      ) : tab === "egg" ? (
        <EggTab token={session.token} farmId={farmId} data={data} partners={partners.filter((p) => p.kind === "egg")} onSaved={(m) => { setMsg(m); load(); }} />
      ) : (
        <BirdTab token={session.token} farmId={farmId} data={data} partners={partners.filter((p) => p.kind === "bird")} onSaved={(m) => { setMsg(m); load(); }} />
      )}
    </main>
  );
}

function EggTab({ token, farmId, data, partners, onSaved }: { token: string; farmId: number; data: Shipments; partners: SetupPartner[]; onSaved: (m: string) => void }) {
  const t = useT();
  const showPrice = data.prices_visible !== false;
  const canEdit = data.can_edit !== false;
  const [date, setDate] = useState(todayISO());
  const [buyer, setBuyer] = useState(partners[0]?.name ?? data.buyers[0] ?? "");
  // 규격 버튼은 이 농장이 일보에서 나누는 규격 (없으면 기본 목록)
  const grades = data.farm_grades?.length ? data.farm_grades : EGG_GRADES;
  const [grade, setGrade] = useState(grades.includes("xl") ? "xl" : grades[0]);
  const [trays, setTrays] = useState("");
  const priceFor = (b: string, g: string) => {
    const p = partners.find((x) => x.name === b);
    const v = p?.prices?.[g] ?? data.egg_prices[g];
    return v != null ? String(v) : "";
  };
  const [price, setPrice] = useState(priceFor(partners[0]?.name ?? data.buyers[0] ?? "", "xl"));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const amount = Number(trays) * Number(price) || 0;

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await opsApi.addEgg(token, farmId, { date, buyer, grade, trays: Number(trays), price: !showPrice || price === "" ? null : Number(price), note });
      onSaved(t("{b}에 {g} {n}판 출고를 기록했습니다", { b: buyer, g: t(data.grade_labels[grade]), n: trays }));
      setTrays("");
      setNote("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const del = async (id: number) => {
    if (!window.confirm(t("이 출고 기록을 지울까요?"))) return;
    await opsApi.delEgg(token, id);
    onSaved(t("출고 기록을 지웠습니다"));
  };
  const byBuyer = useMemo(() => {
    const m = new Map<string, { trays: number; amount: number }>();
    for (const e of data.eggs) {
      const v = m.get(e.buyer) ?? { trays: 0, amount: 0 };
      v.trays += e.trays;
      v.amount += e.amount ?? 0;
      m.set(e.buyer, v);
    }
    return [...m.entries()].sort((a, b) => b[1].trays - a[1].trays);
  }, [data.eggs]);

  return (
    <div className="sh-grid">
      {canEdit && <section className="sh-card sh-form">
        <h2>{t("출고 기록")}</h2>
        <label>{t("날짜")}<input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} /></label>
        <label>
          {t("거래처")}
          {partners.length > 0 ? (
            <select value={partners.some((p) => p.name === buyer) ? buyer : "__other"} onChange={(e) => { const b = e.target.value === "__other" ? "" : e.target.value; setBuyer(b); if (b) setPrice(priceFor(b, grade)); }}>
              {partners.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
              <option value="__other">{t("목록에 없음 (직접 입력)")}</option>
            </select>
          ) : null}
          {(partners.length === 0 || !partners.some((p) => p.name === buyer)) && (
            <>
              <input list="sh-buyers" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder={t("예: 한빛유통")} />
              <datalist id="sh-buyers">{data.buyers.map((b) => <option key={b} value={b} />)}</datalist>
            </>
          )}
          <small><a href={`/settings/?farm=${farmId}&tab=partners`}>{t("거래처 관리")}</a>{partners.length === 0 ? ` · ${t("거래처를 등록하면 고르기만 하면 되고 단가도 채워집니다")}` : ""}</small>
        </label>
        <div className="sh-grades" role="radiogroup" aria-label={t("규격")}>
          {grades.map((g) => (
            <button key={g} type="button" role="radio" aria-checked={grade === g} onClick={() => { setGrade(g); setPrice(priceFor(buyer, g)); }}>
              {t(data.grade_labels[g] ?? g)}
            </button>
          ))}
        </div>
        <div className="sh-row">
          <label>{t("판수 (30구)")}<input type="number" inputMode="decimal" value={trays} onChange={(e) => setTrays(e.target.value)} /></label>
          {showPrice && <label>{t("단가 (원/판)")}<input type="number" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} /></label>}
        </div>
        <label>{t("메모")}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
        {showPrice && <p className="sh-amount">{t("금액 (판수 × 단가)")} <strong>{n0(amount)}{t("원")}</strong></p>}
        {err && <p className="warn warn-error">{err}</p>}
        <button type="button" className="btn-primary sh-save" disabled={busy || !buyer.trim() || !(Number(trays) > 0)} onClick={save}>{t("출고 저장")}</button>
      </section>}

      <section className="sh-card">
        <h2>{t("계란 재고")} {data.egg_stock.since && <small>{t("{d}부터 생산 − 출고", { d: data.egg_stock.since.slice(5).replace("-", "/") })}</small>}</h2>
        {!data.egg_stock.since ? (
          <p className="sh-empty">{t("출고를 기록하기 시작하면 그날부터 규격별 재고를 계산합니다.")}</p>
        ) : (
          <table className="sh-table">
            <thead><tr><th>{t("규격")}</th><th>{t("생산")}</th><th>{t("출고")}</th><th>{t("재고")}</th></tr></thead>
            <tbody>
              {data.egg_stock.grades.map((g) => (
                <tr key={g.grade}>
                  <td>{t(g.label)}</td><td>{n1(g.produced)}</td><td>{n1(g.shipped)}</td>
                  <td className={g.stock < 0 ? "neg" : "strong"}>{n1(g.stock)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {byBuyer.length > 0 && (
          <>
            <h3>{t("거래처별 (최근 90일)")}</h3>
            <ul className="sh-buyers">
              {byBuyer.map(([b, v]) => <li key={b}><span>{b}</span><span>{n0(v.trays)}{t("판")}{showPrice ? ` · ${n0(v.amount)}${t("원")}` : ""}</span></li>)}
            </ul>
          </>
        )}
      </section>

      <section className="sh-card sh-wide">
        <h2>{t("출고 내역")} <small>{t("최근 90일")}</small></h2>
        {data.eggs.length === 0 ? (
          <p className="sh-empty">{t("아직 출고 기록이 없습니다")}</p>
        ) : (
          <div className="sh-scroll">
            <table className="sh-table">
              <thead><tr><th>{t("날짜")}</th><th>{t("거래처")}</th><th>{t("규격")}</th><th>{t("판수 (30구)")}</th>{showPrice && <><th>{t("단가 (원/판)")}</th><th>{t("금액 (자동 계산)")}</th></>}<th className="sh-memo">{t("메모")}</th><th /></tr></thead>
              <tbody>
                {data.eggs.map((e) => (
                  <tr key={e.id}>
                    <td>{e.date.slice(5).replace("-", "/")}</td><td>{e.buyer}</td><td>{t(e.grade_label)}</td>
                    <td>{n1(e.trays)}</td>{showPrice && <><td>{n0(e.price)}</td><td className="strong">{n0(e.amount)}</td></>}
                    <td className="sh-memo">{e.note ?? ""}</td>
                    <td>{canEdit && <button type="button" className="sh-del" onClick={() => del(e.id)} aria-label={t("지우기")}>×</button>}</td>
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

function BirdTab({ token, farmId, data, partners, onSaved }: { token: string; farmId: number; data: Shipments; partners: SetupPartner[]; onSaved: (m: string) => void }) {
  const t = useT();
  const showPrice = data.prices_visible !== false;
  const canEdit = data.can_edit !== false;
  const laying = data.targets;
  const [flockId, setFlockId] = useState<number>(laying[0]?.flock_id ?? 0);
  const target = laying.find((x) => x.flock_id === flockId);
  const [date, setDate] = useState(todayISO());
  const [count, setCount] = useState(String(target?.birds ?? ""));
  const [buyer, setBuyer] = useState("");
  const [price, setPrice] = useState("");
  const [weight, setWeight] = useState("");
  const [full, setFull] = useState(true);
  const [reason, setReason] = useState<"shipped" | "culled">("shipped");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { setCount(String(target?.birds ?? "")); }, [flockId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!target) return;
    if (full && !window.confirm(t("{h} 계군을 {d}에 종료합니다. 이후 이 계사는 비어 다음 입추를 받을 수 있습니다. 계속할까요?", { h: target.house, d: date }))) return;
    setBusy(true);
    setErr(null);
    try {
      await opsApi.addBird(token, farmId, {
        flock_id: target.flock_id, date, count: Number(count), buyer, price: price === "" ? null : Number(price),
        avg_weight: weight === "" ? null : Number(weight), full, reason, note,
      });
      onSaved(full ? t("{h} 노계 출하를 기록하고 계군을 종료했습니다", { h: target.house }) : t("{h} 일부 출하를 기록했습니다", { h: target.house }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sh-grid">
      {canEdit && <section className="sh-card sh-form">
        <h2>{t("노계 출하 기록")}</h2>
        {laying.length === 0 ? (
          <p className="sh-empty">{t("출하할 계군이 없습니다")}</p>
        ) : (
          <>
            <div className="sh-houses" role="radiogroup" aria-label={t("계사")}>
              {laying.map((x) => (
                <button key={x.flock_id} type="button" role="radio" aria-checked={flockId === x.flock_id} onClick={() => setFlockId(x.flock_id)}>
                  <strong>{x.house}</strong>
                  <small className="fk-no">{x.flock_code}</small>
                  <small>{ageText(x.age_weeks, x.age_days)} · {n0(x.birds)}{t("수")}</small>
                </button>
              ))}
            </div>
            <div className="sh-seg" role="radiogroup" aria-label={t("구분")}>
              <button type="button" role="radio" aria-checked={reason === "shipped"} onClick={() => setReason("shipped")}>{t("출하")}</button>
              <button type="button" role="radio" aria-checked={reason === "culled"} onClick={() => setReason("culled")}>{t("도태")}</button>
            </div>
            <div className="sh-row">
              <label>{t("날짜")}<input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} /></label>
              <label>{t("수수")}<input type="number" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></label>
            </div>
            <label>{t("거래처")}
              <input list="sh-bbuyers" value={buyer} onChange={(e) => { setBuyer(e.target.value); const p = partners.find((x) => x.name === e.target.value); if (p?.prices?.bird != null) setPrice(String(p.prices.bird)); }} />
              <datalist id="sh-bbuyers">{[...new Set([...partners.map((p) => p.name), ...data.buyers])].map((b) => <option key={b} value={b} />)}</datalist>
              <small><a href={`/settings/?farm=${farmId}&tab=partners`}>{t("거래처 관리")}</a></small>
            </label>
            <div className="sh-row">
              {showPrice && <label>{t("단가 (원/수)")}<input type="number" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} /></label>}
              <label>{t("평균 체중 (kg)")}<input type="number" inputMode="decimal" step="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} /></label>
            </div>
            <label>{t("메모")}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
            <label className="sh-check">
              <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
              <span>{t("전량 출하 (계군 종료)")}<small>{t("일부만 냈으면 해제하세요. 종료는 계군 관리에서 되돌릴 수 있습니다.")}</small></span>
            </label>
            {showPrice && <p className="sh-amount">{t("금액 (수수 × 단가)")} <strong>{n0(Number(count) * Number(price) || 0)}{t("원")}</strong></p>}
            {err && <p className="warn warn-error">{err}</p>}
            <button type="button" className="btn-primary sh-save" disabled={busy || !(Number(count) > 0)} onClick={save}>{full ? t("출하 저장 · 계군 종료") : t("출하 저장")}</button>
          </>
        )}
      </section>}

      <section className="sh-card sh-wide2">
        <h2>{t("노계 출하 내역")}</h2>
        {data.birds.length === 0 ? (
          <p className="sh-empty">{t("아직 출하 기록이 없습니다")}</p>
        ) : (
          <div className="sh-scroll">
            <table className="sh-table">
              <thead><tr><th>{t("날짜")}</th><th>{t("계사")}</th><th>{t("수수")}</th><th>{t("거래처")}</th>{showPrice && <th>{t("단가 (원/수)")}</th>}<th>{t("평균 체중 (kg)")}</th>{showPrice && <th>{t("금액 (자동 계산)")}</th>}<th>{t("구분")}</th><th className="sh-memo">{t("메모")}</th></tr></thead>
              <tbody>
                {data.birds.map((b) => (
                  <tr key={b.id}>
                    <td>{b.date.slice(5).replace("-", "/")}</td><td>{b.house}</td><td>{n0(b.count)}</td><td>{b.buyer ?? "–"}</td>
                    {showPrice && <td>{n0(b.price)}</td>}<td>{b.avg_weight ?? "–"}</td>{showPrice && <td className="strong">{n0(b.amount)}</td>}
                    <td>{b.full ? <span className="sh-tag">{t("계군 종료")}</span> : <span className="sh-tag is-soft">{t("일부")}</span>}</td>
                    <td className="sh-memo">{b.note ?? ""}</td>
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
