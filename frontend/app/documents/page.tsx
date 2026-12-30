"use client";

/* 점검 서류: 기간과 서류를 고르면 쌓인 기록을 기록부 모양으로 묶어 PDF 하나로 준다. 빠진 것은 화면에서만 알린다.
   서류 글자는 한국 점검용이라 화면 언어와 상관없이 한국어다. */
import { useEffect, useMemo, useRef, useState } from "react";
import NeedLogin from "@/components/NeedLogin";
import { downloadReport } from "@/components/lab/download";
import { farmReportsApi, loadSession, type FarmDoc, type FarmDocs } from "@/lib/api";
import { isBansukRole, opsFarms, pickFarm } from "@/lib/currentFarm";
import { shiftISO, todayISO } from "@/lib/format";
import { k, useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../farmreports.css";

const KINDS: [string, string, string | null][] = [
  ["flock", k("계군 사육 현황"), null], ["disinfect", k("소독 실시 기록부"), "disinfect"], ["visit", k("출입 기록부 (사람·차량)"), "visit"], ["med", k("동물용의약품 투약 기록부"), "med"],
  ["vacc", k("백신 접종 기록부"), null], ["mort", k("폐사 기록부"), null], ["feed", k("사료 입고 기록부"), null], ["lab", k("질병검사 실시 내역"), null], ["ship", k("계란 출하 기록부"), null],
];
const PERIODS: [number, string][] = [[30, k("1개월")], [91, k("3개월")], [182, k("6개월")], [365, k("1년")]];
const LINES = 43; // A4 한 장에 들어가는 표 줄 수 (줄바꿈된 칸은 그만큼 더 센다)
const dot = (d: string) => d.replaceAll("-", ".");

/** 한글은 2칸, 나머지는 1칸으로 어림한 폭 */
const width = (s: string) => [...s].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);

function pages(d: FarmDoc): string[][][] {
  const sum = d.cols.reduce((a, c) => a + c.w, 0);
  const room = d.cols.map((c) => Math.max(4, (c.w / sum) * 148 - 2.5));
  const out: string[][][] = [[]];
  let used = 0;
  for (const r of d.rows) {
    const n = 1 + 0.7 * (Math.max(1, ...r.map((v, i) => Math.ceil(width(v) / room[i]))) - 1);
    if (used + n > LINES && out[out.length - 1].length) { out.push([]); used = 0; }
    out[out.length - 1].push(r);
    used += n;
  }
  return out;
}

export default function DocumentsPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [to, setTo] = useState(todayISO());
  const [from, setFrom] = useState(shiftISO(todayISO(), -91));
  const [kinds, setKinds] = useState<string[]>(KINDS.map((x) => x[0]).filter((x) => x !== "ship"));
  const [data, setData] = useState<FarmDocs | null>(null);
  const [busy, setBusy] = useState<"make" | "pdf" | null>(null);
  const [step, setStep] = useState<[number, number] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    setFarmId(pickFarm(s, Number(new URLSearchParams(window.location.search).get("farm"))));
    setReady(true);
  }, []);
  const sheets = useMemo(() => (data?.docs ?? []).filter((d) => d.rows.length).flatMap((d) => pages(d).map((rows, i, all) => ({ d, rows, i, n: all.length }))), [data]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;
  const role = session.user.role;
  const staff = isBansukRole(role);
  if (!staff && role !== "farm_owner" && role !== "farm_manager") return <main className="sh"><p>{t("점검 서류는 농장주나 관리인이 만듭니다")}</p></main>;
  const list = KINDS.filter(([c]) => c !== "ship" || !staff);
  const gaps = (data?.docs ?? []).filter((d) => d.gaps.length || !d.rows.length);

  const make = async () => {
    setBusy("make");
    setErr(null);
    try {
      setData(await farmReportsApi.documents(session.token, farmId, from, to, list.map((x) => x[0]).filter((x) => kinds.includes(x))));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const get = async () => {
    if (!ref.current || !data) return;
    setBusy("pdf");
    setErr(null);
    try {
      await downloadReport(ref.current, `${data.farm.name}_점검서류_${data.from}_${data.to}`.replace(/[\\/:*?"<>|\s]+/g, "_"), "pdf", (a, b) => setStep([a, b]));
    } catch (e) {
      setErr(t("파일을 만들지 못했습니다: {e}", { e: (e as Error).message }));
    } finally {
      setBusy(null);
      setStep(null);
    }
  };
  const period = (a: string, b: string) => { setFrom(a); setTo(b); setData(null); };

  return (
    <main className="sh">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("점검 서류")}</h1>
          <p>{t("매일 적은 기록을 점검 때 내보일 기록부로 묶어 PDF 하나로 만듭니다.")}</p>
        </div>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => { setFarmId(Number(e.target.value)); setData(null); }} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>

      <section className="sh-card fr-form">
        <div className="fr-field">
          <h2>{t("기간")}</h2>
          <div className="fr-chips">
            {PERIODS.map(([n, l]) => <button key={n} type="button" aria-pressed={to === todayISO() && from === shiftISO(todayISO(), -n)} onClick={() => period(shiftISO(todayISO(), -n), todayISO())}>{t(l)}</button>)}
            <span className="fr-dates">
              <input type="date" value={from} max={to} onChange={(e) => period(e.target.value, to)} aria-label={t("시작일")} />
              ~
              <input type="date" value={to} min={from} max={todayISO()} onChange={(e) => period(from, e.target.value)} aria-label={t("종료일")} />
            </span>
          </div>
        </div>
        <div className="fr-field">
          <h2>{t("넣을 서류")}</h2>
          <div className="fr-chips">
            {list.map(([c, l]) => <button key={c} type="button" aria-pressed={kinds.includes(c)} onClick={() => { setKinds(kinds.includes(c) ? kinds.filter((x) => x !== c) : [...kinds, c]); setData(null); }}>{t(l)}</button>)}
          </div>
        </div>
        <div className="fr-row">
          <span />
          <button type="button" className="btn-primary" disabled={!!busy || !kinds.length || !from || !to} onClick={make}>{busy === "make" ? t("모으는 중") : t("서류 만들기")}</button>
        </div>
      </section>
      {err && <p className="warn warn-error">{err}</p>}

      {data && (
        <>
          <section className="sh-card fr-gaps">
            <h2>{gaps.length ? t("내기 전에 확인하세요") : t("빠진 기록이 없습니다")} <small>{t("이 목록은 서류에 인쇄되지 않습니다")}</small></h2>
            {gaps.map((d) => {
              const tab = KINDS.find((x) => x[0] === d.key)?.[2];
              return (
                <div key={d.key}>
                  <b>{t(KINDS.find((x) => x[0] === d.key)?.[1] ?? d.title)}</b>
                  <ul>
                    {!d.rows.length && <li>{t("이 기간의 기록이 없어 서류에서 뺐습니다")}</li>}
                    {d.gaps.slice(0, 8).map((g) => <li key={g}>{g}</li>)}
                    {d.gaps.length > 8 && <li>{t("외 {n}건", { n: d.gaps.length - 8 })}</li>}
                  </ul>
                  {d.key === "flock" && <a href={`/flocks/?farm=${farmId}`}>{t("기록 채우기")}</a>}
                  {tab && <a href={`/records/?farm=${farmId}&tab=${tab}`}>{t("기록 채우기")}</a>}
                </div>
              );
            })}
            <p className="sh-empty">{t("지자체가 정한 별지 서식을 내라고 하면 이 내용을 옮겨 적어야 할 수 있습니다. 표 모양은 공식 서식과 다릅니다.")}</p>
          </section>
          {sheets.length > 0 && (
            <section className="fr-result">
              <div className="fr-bar">
                <p>{t("모두 {n}장", { n: sheets.length + 1 })}</p>
                <button type="button" className="btn-primary" disabled={!!busy} onClick={get}>{busy === "pdf" ? (step ? `${t("만드는 중")} ${step[0]}/${step[1]}` : t("만드는 중")) : t("PDF 받기")}</button>
              </div>
              <div className="fr-scroll">
                <div className="cl-doc is-doc" ref={ref}>
                  <article className="cl-sheet dc-cover" data-sheet>
                    <h2>축산농장 기록부</h2>
                    <p className="dc-farm">{data.farm.name}</p>
                    <dl>
                      {data.farm.region && <div><dt>소재지</dt><dd>{data.farm.region}</dd></div>}
                      <div><dt>기간</dt><dd>{dot(data.from)} ~ {dot(data.to)}</dd></div>
                      <div><dt>작성일</dt><dd>{dot(data.made_on)}</dd></div>
                    </dl>
                    <table className="cl-table">
                      <thead><tr><th>순번</th><th>서류</th><th>기록 수</th><th>장수</th></tr></thead>
                      <tbody>{data.docs.filter((d) => d.rows.length).map((d, i) => <tr key={d.key}><td>{i + 1}</td><td className="l">{d.title}</td><td>{(d.rows.length - (d.key.startsWith("mort") ? 1 : 0)).toLocaleString()}건</td><td>{pages(d).length}</td></tr>)}</tbody>
                    </table>
                    <div className="dc-sign"><span>작성자</span><i /><span>서명</span><i /></div>
                  </article>
                  {sheets.map(({ d, rows, i, n }) => (
                    <article className="cl-sheet" data-sheet key={`${d.key}-${i}`}>
                      <header className="dc-head"><h2>{d.title}</h2><p>{data.farm.name}, {dot(data.from)} ~ {dot(data.to)}{n > 1 && ` (${i + 1}/${n})`}</p></header>
                      <table className="cl-table is-doc">
                        <colgroup>{d.cols.map((c, j) => <col key={j} style={{ width: `${(c.w / d.cols.reduce((a, x) => a + x.w, 0)) * 100}%` }} />)}</colgroup>
                        <thead><tr>{d.cols.map((c, j) => <th key={j}>{c.label}</th>)}</tr></thead>
                        <tbody>{rows.map((r, j) => <tr key={j}>{r.map((v, x) => <td key={x}>{v}</td>)}</tr>)}</tbody>
                      </table>
                      {d.note && i === n - 1 && <p className="cl-foot">{d.note}</p>}
                    </article>
                  ))}
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
