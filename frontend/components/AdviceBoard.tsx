"use client";

/* 오늘의 조언: 대시보드 맨 위에 붙는 포스트잇.
   - 왼쪽은 오늘의 조언, 오른쪽은 깜빡하기 쉬운 것. 급한 것은 모두, 나머지는 세 장까지 보이고 더 보기로 편다
   - 종이 색은 종류(급함 분홍, 조언 노랑, 날씨 하늘, 챙길 것 연두)이고, 급한 것은 색 말고 도장으로도 표시한다
   - 농장이 답하면 메모가 떨어지고 아래 '뗀 메모'에 남는다. 며칠 뒤 수치가 돌아왔는지도 거기서 본다
   onMore 가 있으면 휴대폰 첫 화면용으로 가장 급한 한 장만 보인다. */
import { useCallback, useEffect, useState } from "react";
import { adviceApi, type AdviceAnswer, type AdviceNote, type FarmAdvice } from "@/lib/api";
import { useT } from "@/lib/i18n";
import "@/app/gaegu.css";
import "./advice.css";

const SHOW = 3;
const md = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const paper = (n: AdviceNote) => (n.level === "danger" ? "red" : n.group === "care" ? "green" : n.kind === "weather" ? "blue" : "yellow");
const TILT = [-1.3, 0.9, -0.5, 1.4, -1, 0.5];

function linkOf(n: AdviceNote, farmId: number): { href: string; label: string } | null {
  const house = n.houses.find((h) => h.id)?.id, flock = n.houses.find((h) => h.flock_id)?.flock_id;
  switch (n.kind) {
    case "missing": case "data": case "weigh": return n.code === "egg_short" ? { href: `/shipping/?farm=${farmId}`, label: "출하 기록 보기" } : { href: `/?farm=${farmId}&mode=input${house ? `&house=${house}` : ""}`, label: "일보 쓰기" };
    case "stopped": case "cull": return { href: `/shipping/?farm=${farmId}`, label: "출하 화면" };
    case "vaccine": return flock ? { href: `/vaccination/?flock=${flock}`, label: "접종 일정" } : null;
    case "disinfect": return { href: `/records/?farm=${farmId}&tab=disinfect`, label: "방역 기록 쓰기" };
    case "case": return { href: `/cases/?farm=${farmId}`, label: "부검 건 보기" };
    case "mort": return { href: `/cases/?new=1&farm=${farmId}`, label: "폐사 신고" };
    default: return null;
  }
}

export default function AdviceBoard({ token, farmId, onMore }: { token: string; farmId: number; onMore?: () => void }) {
  const t = useT();
  const [d, setD] = useState<FarmAdvice | null>(null);
  const [err, setErr] = useState("");
  const [all, setAll] = useState(false);
  const [off, setOff] = useState<number | null>(null); // 떨어지는 중인 메모
  const load = useCallback(() => { adviceApi.farm(token, farmId).then((x) => { setD(x); setErr(""); }, (e) => setErr((e as Error).message)); }, [token, farmId]);
  useEffect(load, [load]);

  const save = async (n: AdviceNote, a: AdviceAnswer | null, note = "") => {
    const x = await adviceApi.answer(token, n.id, a, note);
    const put = () => setD((cur) => cur && { ...cur, notes: cur.notes.map((y) => (y.id === n.id ? { ...y, ...x } : y)) });
    if (!a || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return put();
    setOff(n.id);
    window.setTimeout(() => { put(); setOff(null); }, 420);
  };

  if (err) return onMore ? null : <p className="bh-err">{err}</p>;
  if (!d) return onMore ? null : <div className="bh-skeleton" style={{ height: 220, marginBottom: 16 }} />;
  const open = d.notes.filter((n) => !n.answer);
  const done = [...d.notes.filter((n) => n.answer), ...d.history];

  if (onMore) {
    if (!open.length) return null;
    const n = open[0];
    return (
      <button type="button" className={`memo memo-one p-${paper(n)}`} onClick={onMore}>
        <b className="memo-title">{n.title}</b>
        <span>{[n.houses.map((h) => h.name).filter(Boolean).join("·"), open.length > 1 ? t("메모 {n}장 더 있습니다", { n: open.length - 1 }) : t("자세히 보기")].filter(Boolean).join(" · ")}</span>
      </button>
    );
  }

  const advice = open.filter((n) => n.group === "advice"), care = open.filter((n) => n.group === "care");
  const cut = (ns: AdviceNote[]) => (all ? ns : ns.filter((n, i) => n.level === "danger" || i < SHOW));
  // 어제 일보가 다 들어와 있을 때만 '별일 없다'고 말한다
  const fresh = !!d.as_of && (Date.parse(d.today) - Date.parse(d.as_of)) / 864e5 <= 1 && !d.notes.some((n) => n.code === "rec_gap");
  const a = cut(advice), c = cut(care);
  const hidden = open.length - a.length - c.length;
  const card = (n: AdviceNote, i: number) => <div key={n.id} className="memo-slot"><Memo n={n} farmId={farmId} tilt={TILT[(n.id + i) % TILT.length]} falling={off === n.id} onAnswer={save} /></div>;
  return (
    <section className="memos" aria-label={t("오늘의 조언")}>
      <header>
        <h2 className="memo-title">{t("오늘의 조언")}</h2>
        <p>{d.as_of ? t("{d} 생산일보와 앞으로 3일 날씨를 보고 골랐습니다", { d: md(d.as_of) }) : t("생산일보를 적으면 다음 날 아침부터 조언이 붙습니다")}</p>
      </header>
      <div className={`memo-wall${care.length && advice.length ? "" : " is-single"}`}>
        <div className="memo-col">
          {a.map(card)}
          {!advice.length && fresh && (
            <article className="memo p-green memo-calm" style={{ rotate: "-0.8deg" }}>
              <h3 className="memo-title">{t("닭도 날씨도 별일 없습니다")}</h3>
              <p>{t("평소 범위를 벗어난 수치가 없고, 대비할 날씨도 없습니다.")}</p>
            </article>
          )}
        </div>
        {c.length > 0 && (
          <div className="memo-care">
            <h3 className="memo-title">{t("깜빡하셨나요?")}</h3>
            <div className="memo-col is-small">{c.map(card)}</div>
          </div>
        )}
      </div>
      {(hidden > 0 || all) && open.length > 0 && (
        <button type="button" className="memo-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("접기") : t("메모 {n}장 더 보기", { n: hidden })}</button>
      )}
      {done.length > 0 && (
        <details className="memo-done">
          <summary>{t("최근 2주에 뗀 메모 {n}장", { n: done.length })}</summary>
          <ul>
            {done.map((n) => (
              <li key={n.id}>
                <span>{md(n.day)}</span>
                <b>{n.houses.map((h) => h.name).filter(Boolean).join("·")} {n.title}</b>
                <span>{t({ found: "문제가 있었음", ok: "이상 없었음", done: "했음" }[n.answer!])}{n.answer_note && `: ${n.answer_note}`}</span>
                {n.result && n.result.status !== "unknown" && <em className={`r-${n.result.status}`}>{t({ recovered: "수치가 평소로 돌아옴", same: "아직 평소보다 벗어남", worse: "더 나빠짐" }[n.result.status as "same"])}</em>}
                {n.day === d.today && n.can_answer && <button type="button" onClick={() => save(n, null)}>{t("다시 붙이기")}</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Memo({ n, farmId, tilt, falling, onAnswer }: { n: AdviceNote; farmId: number; tilt: number; falling: boolean; onAnswer: (n: AdviceNote, a: AdviceAnswer, note?: string) => Promise<void> }) {
  const t = useT();
  const [ask, setAsk] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const names = n.houses.filter((h) => h.name);
  const link = linkOf(n, farmId);
  const care = n.group === "care";
  const send = (a: AdviceAnswer, note = "") => { setErr(""); onAnswer(n, a, note).catch((e) => setErr((e as Error).message)); };
  return (
    <article className={`memo p-${paper(n)}${falling ? " is-off" : ""}`} style={{ rotate: `${tilt}deg` }}>
      {(names.length > 0 || n.level === "danger" || n.days > 1) && (
        <div className="memo-tags">
          {n.level === "danger" && <span className="memo-stamp">{t("급함")}</span>}
          {names.map((h) => <b key={h.id}>{h.name}</b>)}
          {n.days > 1 && <small>{t("{n}일째", { n: n.days })}</small>}
        </div>
      )}
      <h3 className="memo-title">{n.title}</h3>
      <ul className="memo-facts">
        {n.houses.slice(0, 3).map((h, i) => <li key={h.id ?? i}>{names.length > 1 && <b>{h.name} </b>}{h.facts[0]}</li>)}
        {n.houses.length > 3 && <li>{t("외 {n}건", { n: n.houses.length - 3 })}</li>}
      </ul>
      {!care && n.todo.length > 0 && <ol className="memo-todo">{n.todo.slice(0, 3).map((x) => <li key={x}>{x}</li>)}</ol>}
      <details className="memo-why">
        <summary>{t("왜 이런 말을 하나요?")}</summary>
        {n.why && <p>{n.why}</p>}
        {n.houses.some((h) => h.facts.length > 1) && <ul>{n.houses.flatMap((h) => h.facts.slice(1).map((f) => <li key={`${h.id}${f}`}>{names.length > 1 && <b>{h.name} </b>}{f}</li>))}</ul>}
        {(care ? n.todo : n.todo.slice(3)).length > 0 && <ul>{(care ? n.todo : n.todo.slice(3)).map((x) => <li key={x}>{x}</li>)}</ul>}
        {n.source && <p className="memo-src">{t("근거")}: {n.source_url ? <a href={n.source_url} target="_blank" rel="noreferrer">{n.source}</a> : n.source}</p>}
      </details>
      {ask ? (
        <form className="memo-ask" onSubmit={(e) => { e.preventDefault(); send("found", text); }}>
          <label>{t("무엇이 문제였나요? 적어 두면 담당 수의사도 함께 봅니다")}<input autoFocus value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder={t("예: 필터가 막혀 있었음")} /></label>
          <div><button type="submit">{t("남기기")}</button><button type="button" onClick={() => setAsk(false)}>{t("취소")}</button></div>
        </form>
      ) : (
        <div className="memo-acts">
          {link && <a href={link.href}>{t(link.label)}</a>}
          {n.can_answer && (care
            ? <button type="button" onClick={() => send("done")}>{t("했어요")}</button>
            : ["weather", "hpai", "withdrawal", "cull"].includes(n.kind)
            ? <button type="button" onClick={() => send("done")}>{t("챙겼어요")}</button>
            : <><button type="button" onClick={() => setAsk(true)}>{t("문제 있었어요")}</button><button type="button" onClick={() => send("ok")}>{t("이상 없었어요")}</button></>)}
        </div>
      )}
      {err && <p className="memo-err" role="alert">{err}</p>}
    </article>
  );
}
