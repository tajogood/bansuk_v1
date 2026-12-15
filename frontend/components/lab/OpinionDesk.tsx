"use client";

/* 검사소견 쓰기 (대표·운영부장·수의사). 결과 표는 연구원이 넣고, 소견은 발행하는 사람이 성적서 화면에서 바로 쓴다.
   옆에 '소견 가이드': 항원마다 통계로 만든 문장과 비슷한 지난 소견을 보여 주고 눌러서 넣는다.
   혈청은 "* IB : 문장" 줄 단위로 넣고, 같은 항원 줄이 이미 있으면 바꾼다. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Tip } from "@/components/help/Help";
import { labApi } from "@/lib/api";
import { tr, useT } from "@/lib/i18n";
import { antigenName } from "@/lib/lab";
import type { LabDetail, OpinionAntigen, OpinionGuide, OpinionPast } from "@/lib/types";
import { gradeName } from "./SeroDist";
import "./serodist.css";
import "./opinion.css";

const ymd = (d: string | null | undefined) => (d ? d.slice(2, 10).replaceAll("-", ".") : "");
const labelsOf = (head: string) => head.split(/[,/·]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
const LINE = /^\s*[*•·-]?\s*([A-Za-z0-9가-힣/,·\s-]{1,30}?)\s*[:：]\s*(.*)$/;

/** 소견 글에 '* LABEL : 문장' 줄을 넣거나 같은 항원 줄을 바꾼다. */
export function putLine(text: string, label: string, sentence: string): string {
  const want = label.toUpperCase();
  const lines = text ? text.split("\n") : [];
  const out: string[] = [];
  let done = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(LINE);
    const labs = m ? labelsOf(m[1]) : [];
    if (m && labs.includes(want)) {
      // 이어지는 줄(들여쓰기)은 같은 항원 문장의 일부라 같이 뺀다
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]) && !LINE.test(lines[i + 1])) i++;
      if (labs.length > 1) out.push(`* ${m[1].split(/[,/·]+/).map((x) => x.trim()).filter((x) => x.toUpperCase() !== want).join(", ")} : ${m[2]}`);
      if (!done) { out.push(`* ${label} : ${sentence}`); done = true; }
      continue;
    }
    out.push(lines[i]);
  }
  if (!done) out.push(`* ${label} : ${sentence}`);
  return out.join("\n").replace(/^\n+/, "");
}

function Suggest({ kind, text, meta, onPut, inUse }: { kind: string; text: string; meta?: string; onPut: () => void; inUse: boolean }) {
  const t = useT();
  return (
    <li className={inUse ? "is-used" : ""}>
      <span className={`od-tag ${kind === t("통계") ? "is-stat" : kind === t("조합") ? "is-comp" : ""}`}>{kind}</span>
      <span className="od-text">
        {text}
        {meta && <small>{meta}</small>}
      </span>
      <button type="button" onClick={onPut} disabled={inUse}>{inUse ? t("넣음") : t("넣기")}</button>
    </li>
  );
}

function pastMeta(p: OpinionPast, t: ReturnType<typeof useT>): string {
  const who = [p.farm, p.house].filter(Boolean).join(" ");
  const nums = p.mean != null ? t("평균 {m}군 · 흩어짐 {s}", { m: Number(p.mean).toFixed(1), s: Number(p.sd ?? 0).toFixed(1) }) : "";
  const many = (p.support ?? 1) > 1 ? t("비슷한 문장 {n}건", { n: p.support ?? 1 }) : "";
  return [who, ymd(p.date), nums, many].filter(Boolean).join(" · ");
}

function AntigenCard({ a, text, onPut }: { a: OpinionAntigen; text: string; onPut: (sentence: string) => void }) {
  const t = useT();
  const f = a.features;
  const facts: string[] = [];
  if (a.expect_neg) facts.push(t("양성 {p}/{n}수", { p: f.pos, n: f.n }));
  else {
    facts.push(a.typical ? t("평균 {m}군 (보통 {a}~{b})", { m: f.mean.toFixed(1), a: a.typical.q1, b: a.typical.q3 }) : t("평균 {m}군", { m: f.mean.toFixed(1) }));
    facts.push(t("흩어짐 {s}군", { s: f.sd.toFixed(1) }));
    if (f.low_k) facts.push(t("낮은 개체 {k}수", { k: f.low_k }));
    if (f.split) facts.push(t("두 무리로 갈림"));
    if (f.gap != null && Math.abs(f.gap) >= 0.5) facts.push(t("뒤−앞 {g}군", { g: (f.gap > 0 ? "+" : "") + f.gap.toFixed(1) }));
    if (a.prev) facts.push(t("지난 검사 {d} {m}군", { d: ymd(a.prev.date), m: a.prev.mean.toFixed(1) }));
  }
  const has = (s: string) => text.includes(s);
  return (
    <section className={`od-card g-${a.grade ?? "none"}`}>
      <header>
        <b>{antigenName(a.antigen)}</b>
        <span className={`sd-pill is-small g-${a.grade ?? "none"}`}>{gradeName(a.grade, t)}</span>
      </header>
      <p className="od-facts">{facts.join(" · ")}</p>
      <ul className="od-sugs">
        {a.compose && (
          <Suggest kind={t("조합")} text={a.compose.text} onPut={() => onPut(a.compose!.text)} inUse={has(a.compose.text)}
            meta={a.compose.clauses.map((c) => c.why.length ? t("'{c}' — {w}", { c: c.text.length > 18 ? c.text.slice(0, 18) + "…" : c.text, w: c.why.map((w) => t("{l}: {s}%", { l: w.label, s: Math.round(w.share * 100) })).join(", ") }) : "").filter(Boolean).join(" · ")} />
        )}
        <Suggest kind={t("통계")} text={a.stat} onPut={() => onPut(a.stat)} inUse={has(a.stat)} />
        {a.past.map((p) => (
          <Suggest key={p.case_id + p.text} kind={t("비슷함 {p}%", { p: p.sim })} text={p.text} meta={pastMeta(p, t)} onPut={() => onPut(p.text)} inUse={has(p.text)} />
        ))}
        {a.past.length === 0 && <li className="od-none">{t("이 항원으로 쓴 지난 소견이 없습니다.")}</li>}
      </ul>
    </section>
  );
}

export default function OpinionDesk({ token, d, onSaved, bindSave }: {
  token: string; d: LabDetail; onSaved: (d: LabDetail) => void; bindSave?: (fn: (() => Promise<void>) | null) => void;
}) {
  const t = useT();
  const [text, setText] = useState(d.opinion ?? "");
  const [saved, setSaved] = useState(d.opinion ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [guide, setGuide] = useState<OpinionGuide | null>(null);
  const [gErr, setGErr] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = text.trim() !== saved.trim();

  useEffect(() => {
    labApi.opinionGuide(token, d.id).then(setGuide).catch((e) => setGErr(e.message));
  }, [token, d.id]);

  const save = useCallback(async () => {
    if (!dirty) return;
    setBusy(true);
    setErr(null);
    try {
      const nd = await labApi.saveOpinion(token, d.id, text);
      setSaved(nd.opinion ?? "");
      setAt(new Date().toTimeString().slice(0, 5));
      onSaved(nd);
    } catch (e) {
      setErr((e as Error).message);
      throw e;
    } finally {
      setBusy(false);
    }
  }, [dirty, token, d.id, text, onSaved]);

  useEffect(() => {
    bindSave?.(dirty ? save : null);
    return () => bindSave?.(null);
  }, [bindSave, dirty, save]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  // 글 길이에 맞춰 높이
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(120, el.scrollHeight + 4)}px`;
  }, [text]);

  const put = (label: string, sentence: string) => setText((cur) => putLine(cur, label, sentence));
  const putPlain = (sentence: string) => setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, "")}\n${sentence}` : sentence));
  const fillDraft = () => {
    if (!guide?.draft) return;
    if (text.trim() && !window.confirm(tr("지금 쓴 소견을 가이드 초안으로 바꿀까요?"))) return;
    setText(guide.draft);
  };

  return (
    <section className="od" id="opinion">
      <div className="od-head">
        <h3>{t("검사소견")}</h3>
        <span className="od-who">{t("대표·운영부장·수의사가 쓰고 발행합니다")}</span>
        <span className="cs-spacer" />
        <span className={`od-state${dirty ? " is-dirty" : ""}`}>
          {busy ? t("저장하는 중") : dirty ? t("저장하지 않은 고침이 있습니다") : at ? t("{t}에 저장함", { t: at }) : saved ? t("저장됨") : t("아직 비어 있습니다")}
        </span>
      </div>
      <textarea
        ref={area}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save().catch(() => {}); } }}
        placeholder={d.kind === "serology" ? t("* ND : 항체역가가 균일하게 형성되어 있음.\n* IB : …\n\n아래 가이드에서 문장을 눌러 넣거나 '초안으로 채우기'를 누르세요.") : t("의뢰하신 가검물에서 …\n\n아래 가이드에서 문장을 눌러 넣을 수 있습니다.")}
        aria-label={t("검사소견")}
      />
      <div className="od-bar">
        <button type="button" className="lb-btn" onClick={fillDraft} disabled={!guide?.draft}>{t("초안으로 채우기")}</button>
        {text && <button type="button" className="link-btn" onClick={() => setText(saved)} disabled={!dirty}>{t("저장한 글로 되돌리기")}</button>}
        <span className="cs-spacer" />
        {err && <span className="warn-error">{err}</span>}
        <button type="button" className="cs-primary" onClick={() => save().catch(() => {})} disabled={!dirty || busy}>{t("소견 저장")}</button>
      </div>

      <div className="od-guide">
        <div className="od-guide-head">
          <b>{t("소견 가이드")}</b>
          <Tip text={t("항원마다 세 가지를 보여 줍니다. '조합'은 지난 소견을 구절로 나눠 어떤 조건(수준·균일도·낮은 개체·두 무리·앞뒤 차이·일령대)에서 썼는지 배운 뒤, 이번 검사 조건에 맞는 구절을 골라 이은 문장입니다(구절마다 그 조건일 때 쓴 비율). '통계'는 수치로 만든 문장, '비슷함 %'는 수치가 가장 가까웠던 지난 성적서의 소견 그대로입니다. 초안은 비슷함 {p}% 이상인 지난 소견 → 조합 → 통계 순으로 고릅니다. 발행한 소견은 다음 가이드에 더해집니다.", { p: guide?.past_ok ?? 60 })} />
          {guide && <span className="od-bank">{t("지난 소견 {n}건에서 찾음", { n: guide.bank.toLocaleString() })}</span>}
        </div>
        {gErr ? <p className="warn-error">{gErr}</p> : !guide ? <div className="bh-skeleton" style={{ height: 140 }} /> : guide.antigens ? (
          <div className="od-grid">
            {guide.antigens.map((a) => <AntigenCard key={a.antigen} a={a} text={text} onPut={(s) => put(a.label, s)} />)}
          </div>
        ) : (
          <section className="od-card">
            <header><b>{guide.target}</b>{guide.positive != null && <span className={`sd-pill is-small ${guide.positive ? "g-bad" : "g-good"}`}>{guide.positive ? t("양성 {k}/{n}", { k: guide.k ?? 0, n: guide.n ?? 0 }) : t("음성")}</span>}</header>
            <ul className="od-sugs">
              {guide.stat && <Suggest kind={t("통계")} text={guide.stat} onPut={() => putPlain(guide.stat!)} inUse={text.includes(guide.stat)} />}
              {(guide.past ?? []).map((p) => (
                <Suggest key={p.case_id + p.text} kind={t("{n}건", { n: p.count ?? 1 })} text={p.text}
                  meta={[t("같은 검사·같은 판정에서 쓴 횟수"), p.farm ? t("최근: {f} {d}", { f: p.farm, d: ymd(p.date) }) : ""].filter(Boolean).join(" · ")}
                  onPut={() => putPlain(p.text)} inUse={text.includes(p.text)} />
              ))}
              {!guide.stat && !(guide.past ?? []).length && <li className="od-none">{t("같은 검사로 쓴 지난 소견이 없습니다.")}</li>}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
