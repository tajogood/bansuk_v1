"use client";

/* 농장 운영 패널: 아침 브리핑(오늘 확인할 것·할 일), 수익성·손익분기, 사료 재고, 단가 설정 창.
   데스크탑 대시보드(BansukFarm)와 휴대폰 대시보드 탭이 같이 쓴다. compact 면 휴대폰용. */
import { useEffect, useState } from "react";
import { opsApi, type Briefing, type Economics, type FeedStock } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { todayISO } from "@/lib/format";

const won = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v).toLocaleString()}원`);
export const man = (v: number | null | undefined) => {
  if (v == null) return "–";
  const a = Math.abs(v);
  if (a >= 100_000_000) return `${(v / 100_000_000).toFixed(2)}억`;
  if (a >= 10_000) return `${Math.round(v / 10_000).toLocaleString()}만`;
  return Math.round(v).toLocaleString();
};

const LEVEL: Record<string, string> = { danger: "위험", warn: "주의", info: "확인" };

/** 동별 기준 비교에 쓸 기준을 화면에서 고른 값 (농장마다 이 브라우저에만 기억, 농장 설정은 바꾸지 않음) */
function readRef(farmId: number): number | null {
  try { const v = localStorage.getItem(`bansuk.refPick.${farmId}`); return v ? Number(v) || null : null; } catch { return null; }
}

export function useBriefing(token: string, farmId: number) {
  const [brief, setBrief] = useState<Briefing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const [ref, setRefState] = useState<number | null>(null);
  useEffect(() => setRefState(readRef(farmId)), [farmId]);
  useEffect(() => {
    let live = true;
    opsApi.briefing(token, farmId, ref).then((b) => live && setBrief(b), (e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [token, farmId, rev, ref]);
  const setRef = (id: number | null) => {
    try { if (id) localStorage.setItem(`bansuk.refPick.${farmId}`, String(id)); else localStorage.removeItem(`bansuk.refPick.${farmId}`); } catch { /* 기억 못 해도 이번 화면에는 쓴다 */ }
    setRefState(id);
  };
  return { brief, err, reload: () => setRev((r) => r + 1), ref, setRef };
}

export function BriefingPanel({ brief, farmId, compact = false }: { brief: Briefing | null; farmId: number; compact?: boolean }) {
  const t = useT();
  if (!brief) return <section className={`panel fb-brief${compact ? " is-compact" : ""}`}><div className="bh-skeleton" style={{ height: compact ? 90 : 150 }} /></section>;
  const shown = compact ? brief.alerts.slice(0, 4) : brief.alerts;
  const todoHref = (k: string, id?: number) =>
    k === "input" ? `/?farm=${farmId}&mode=input` : k === "case" ? `/cases/?id=${id}` : k === "vaccine" ? `/?farm=${farmId}` : k === "disinfect" ? `/records/?farm=${farmId}&tab=disinfect` : k === "prices" ? `/?farm=${farmId}#money` : "#";
  return (
    <section className={`panel fb-brief${compact ? " is-compact" : ""}`}>
      <div className="fb-col">
        <div className="panel-head">
          <h2>{t("오늘 확인할 것")}</h2>
          {brief.as_of && <small className="muted-c">{t("{d} 기록 기준", { d: brief.as_of.slice(5).replace("-", "/") })}</small>}
        </div>
        {brief.alerts.length === 0 ? (
          <p className="fb-ok">✓ {t("이상 신호가 없습니다")}</p>
        ) : (
          <ul className="fb-alerts">
            {shown.map((a, i) => (
              <li key={i} className={`lv-${a.level}`}>
                <span className="fb-lv">{t(LEVEL[a.level])}</span>
                <span className="fb-txt">
                  <strong>{a.house && <b>{a.house}</b>}{a.title}</strong>
                  {a.detail && <small>{a.detail}</small>}
                </span>
              </li>
            ))}
            {compact && brief.alerts.length > shown.length && <li className="fb-more">{t("외 {n}건", { n: brief.alerts.length - shown.length })}</li>}
          </ul>
        )}
      </div>
      <div className="fb-col fb-todo">
        <div className="panel-head"><h2>{t("할 일")}</h2></div>
        {brief.todo.length === 0 ? (
          <p className="fb-ok">✓ {t("밀린 일이 없습니다")}</p>
        ) : (
          <ul>
            {brief.todo.map((d, i) => (
              <li key={i}>
                <a href={todoHref(d.kind, d.case_id)}>
                  <strong>{t(d.title)}</strong>
                  <small>{d.date ? `${d.date.slice(5).replace("-", "/")} · ` : ""}{d.detail}</small>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function MoneyPanel({ brief, token, farmId, onChanged, compact = false }: { brief: Briefing | null; token: string; farmId: number; onChanged: () => void; compact?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // 단가·수익은 농장주에게만 온다 (반석·직원은 money가 비어 있음)
  if (!brief || !brief.money || !brief.economics) return null;
  const f = brief.money.farm;
  const missing = brief.money.missing ?? [];
  const head = (
    <div className="panel-head">
      <h2>{t("수익성")} <small className="muted-c">{t("최근 7일 하루 평균, 사료비·기타 비용 기준")}</small></h2>
      <button type="button" className="btn-ghost btn-s" onClick={() => setOpen(true)}>{t("단가 설정")}</button>
    </div>
  );
  return (
    <section className={`panel fb-money${compact ? " is-compact" : ""}`}>
      {head}
      {missing.length > 0 ? (
        <div className="fb-missing">
          <strong>{t("단가 입력 필요")}</strong>
          <p>{t("빠진 단가: {list}. 넣은 단가로만 계산합니다.", { list: missing.map((m) => t(m)).join(", ") })}</p>
          <button type="button" className="btn-primary btn-s" onClick={() => setOpen(true)}>{t("단가 넣기")}</button>
        </div>
      ) : !f ? (
        <p className="muted-c">{t("계산할 생산 기록이 없습니다")}</p>
      ) : (
        <>
          <div className="fb-mstats">
            <div><span>{t("계란 매출")}</span><strong>{man(f.revenue)}</strong></div>
            <div><span>{t("사료비")}</span><strong>{man(f.feed_cost)}</strong></div>
            <div><span>{t("기타 비용")}</span><strong>{man(f.other_cost)}</strong></div>
            <div className={f.profit >= 0 ? "is-pos" : "is-neg"}><span>{t("하루 이익")}</span><strong>{man(f.profit)}</strong></div>
          </div>
<div className="fb-mscroll">
          <table className={compact ? "md-days fb-mtable" : "dt fb-mtable"}>
            <thead>
              <tr>
                <th>{t("동")}</th>
                <th className="num">{t("하루 이익")}</th>
                <th className="num">{t("판당 사료비")}</th>
                {!compact && <th className="num">{t("손익분기 산란율")}</th>}
                {!compact && <th className="num">{t("지금 산란율")}</th>}
                <th>{t("손익분기 예상")}</th>
              </tr>
            </thead>
            <tbody>
              {brief.money.houses.map((m) => {
                const h = brief.houses.find((x) => x.house_id === m.house_id);
                const near = m.cull && m.cull.days <= 60;
                return (
                  <tr key={m.house_id}>
                    <td className="strong">{m.house}</td>
                    <td className={`num ${m.profit < 0 ? "neg" : ""}`}>{compact ? man(m.profit) : won(m.profit)}</td>
                    <td className="num">{compact ? (m.feed_cost_per_tray ?? 0).toLocaleString() : won(m.feed_cost_per_tray)}</td>
                    {!compact && <td className="num">{m.breakeven_lay != null ? `${m.breakeven_lay}%` : "–"}</td>}
                    {!compact && <td className="num">{h?.lay != null ? `${h.lay.toFixed(1)}%` : "–"}</td>}
                    <td className={near ? "fb-cull is-near" : "fb-cull"}>
                      {!m.cull ? <span className="muted-c">{t("1년 넘음")}</span> : m.cull.days === 0 ? t("이미 아래") : (
                        compact ? <>{m.cull.date.slice(2).replace(/-/g, ".")}</> : <>{t("약 {n}일 뒤", { n: m.cull.days })}<small>{m.cull.date.slice(2).replace(/-/g, ".")}</small></>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          {!compact && (
            <p className="fb-note">
              {t("손익분기 산란율은 계란 매출이 사료비와 기타 비용을 겨우 덮는 산란율입니다. 예상 시점은 최근 8주 산란율 추세로 계산합니다.")}
            </p>
          )}
        </>
      )}
      {open && (
        <EconDialog token={token} farmId={farmId} initial={brief.economics} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); onChanged(); }} />
      )}
    </section>
  );
}

export function FeedStockPanel({ brief, token, farmId, onChanged, compact = false }: { brief: Briefing | null; token: string; farmId: number; onChanged: () => void; compact?: boolean }) {
  const t = useT();
  const [edit, setEdit] = useState<FeedStock | null>(null);
  const [kg, setKg] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!brief || !brief.feed.length) return null;
  const max = Math.max(...brief.feed.map((f) => f.days_left ?? 0), 4);
  const save = async () => {
    if (!edit) return;
    setBusy(true);
    setErr(null);
    try {
      await opsApi.feedStock(token, farmId, { house_id: edit.house_id, date: brief.as_of ?? todayISO(), kg: Number(kg) });
      setEdit(null);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`panel fb-feed${compact ? " is-compact" : ""}`}>
      <div className="panel-head">
        <h2>{t("사료 재고")} <small className="muted-c">{t("입고 − 소비로 추정, 실측하면 더 정확해집니다")}</small></h2>
      </div>
      <ul className="fs-list">
        {brief.feed.map((f) => (
          <li key={f.house_id} className={f.alert ? "is-alert" : ""}>
            <span className="fs-name">{f.house}</span>
            <span className="fs-bar"><i style={{ width: `${Math.min(100, ((f.days_left ?? 0) / max) * 100)}%` }} /></span>
            <span className="fs-days">{f.days_left != null ? t("{n}일분", { n: f.days_left.toFixed(1) }) : "–"}</span>
            {!compact && (
              <span className="fs-meta">
                {f.stock_kg.toLocaleString()}kg · {t("하루 {n}kg", { n: f.daily_use_kg.toLocaleString() })}
                {f.last_in && <> · {t("입고 {d} {kg}t", { d: f.last_in.date.slice(5).replace("-", "/"), kg: (f.last_in.kg / 1000).toFixed(1) })}</>}
              </span>
            )}
            <span className="fs-basis">{f.basis === "measured" ? t("실측 {d}부터", { d: (f.checked_on ?? "").slice(5).replace("-", "/") }) : t("최소 추정")}</span>
            <button type="button" className="link-s" onClick={() => { setEdit(f); setKg(String(f.stock_kg)); }}>{t("실측 입력")}</button>
          </li>
        ))}
      </ul>
      {edit && (
        <div className="fs-edit" role="dialog" aria-label={t("사료 실측 입력")}>
          <label>
            {t("{h} 지금 사일로 재고 (kg)", { h: edit.house })}
            <input type="number" inputMode="numeric" value={kg} onChange={(e) => setKg(e.target.value)} autoFocus />
          </label>
          <button type="button" className="btn-primary btn-s" disabled={busy || kg === ""} onClick={save}>{t("저장")}</button>
          <button type="button" className="btn-ghost btn-s" onClick={() => setEdit(null)}>{t("취소")}</button>
          {err && <p className="warn warn-error">{err}</p>}
        </div>
      )}
    </section>
  );
}

export function EconDialog({ token, farmId, initial, onClose, onSaved }: { token: string; farmId: number; initial: Economics; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const str = (v: number | null | undefined) => (v == null ? "" : String(v));
  const [econ, setEcon] = useState<Economics>(initial);
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(initial.egg_prices).map(([k, v]) => [k, String(v)])));
  const [feed, setFeed] = useState(str(initial.feed_price));
  const [other, setOther] = useState(str(initial.other_cost));
  const [alertDays, setAlertDays] = useState(String(initial.feed_alert_days));
  const [refId, setRefId] = useState<number | null>(initial.reference_set_id);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 고를 수 있는 비교 기준 목록은 단가 화면에서만 받아 온다
  useEffect(() => {
    opsApi.econ(token, farmId).then(setEcon, () => undefined);
  }, [token, farmId]);
  const grades = econ.grades?.length ? econ.grades : Object.keys(econ.grade_labels).filter((g) => g in initial.egg_prices);
  const refs = econ.references ?? [];
  const picked = refs.find((r) => r.id === refId);
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await opsApi.saveEcon(token, farmId, {
        egg_prices: Object.fromEntries(Object.entries(prices).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)])),
        feed_price: num(feed),
        other_cost: num(other),
        feed_alert_days: Number(alertDays),
        reference_set_id: refId,
      });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const empty = (v: string) => v.trim() === "";
  return (
    <div className="pd-backdrop" onClick={onClose}>
      <div className="pd ec" role="dialog" aria-modal="true" aria-label={t("단가 설정")} onClick={(e) => e.stopPropagation()}>
        <h2>{t("단가 설정")}</h2>
        <p className="muted-c">{t("실제 거래 단가를 넣어 주세요. 빈 칸이 있으면 수익과 손익분기를 계산하지 않습니다 (예시 값으로 채우지 않습니다).")}</p>
        <h3>{t("계란 판 단가 (30구, 원)")}</h3>
        <div className="ec-grid">
          {grades.map((g) => (
            <label key={g} className={empty(prices[g] ?? "") ? "is-empty" : ""}>
              {t(econ.grade_labels[g] ?? g)}
              <input type="number" inputMode="numeric" min={0} value={prices[g] ?? ""} placeholder={t("입력")}
                onChange={(e) => setPrices({ ...prices, [g]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="ec-grid ec-grid3">
          <label className={empty(feed) ? "is-empty" : ""}>{t("사료 단가 (원/kg)")}<input type="number" inputMode="numeric" min={0} value={feed} placeholder={t("입력")} onChange={(e) => setFeed(e.target.value)} /></label>
          <label className={empty(other) ? "is-empty" : ""}>{t("기타 비용 (원/수/일)")}<input type="number" inputMode="numeric" min={0} value={other} placeholder={t("입력")} onChange={(e) => setOther(e.target.value)} /><small>{t("인건비·전기·약품·포장 등")}</small></label>
          <label>{t("사료 알림 (남은 일수)")}<input type="number" inputMode="decimal" step="0.5" value={alertDays} onChange={(e) => setAlertDays(e.target.value)} /></label>
        </div>
        <label className="ec-breed">
          {t("비교 기준")}
          <select value={refId ?? ""} onChange={(e) => setRefId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t("자동: 계군 품종에 맞는 기준")}</option>
            {refs.map((r) => <option key={r.id} value={r.id}>{`${t(r.kind_label)} · ${r.name}`}</option>)}
          </select>
          <small>{picked ? picked.source : t("검증을 통과한 이 농장 예측 모델 → 품종이 맞는 품종사 기준표 → 같은 품종 자체 데이터 → 전체 자체 데이터 순으로 고릅니다. 맞는 기준이 없으면 비교하지 않습니다.")}</small>
        </label>
        {err && <p className="warn warn-error">{err}</p>}
        <div className="pd-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>{t("취소")}</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>{t("저장")}</button>
        </div>
      </div>
    </div>
  );
}
