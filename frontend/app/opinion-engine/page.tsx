"use client";

/* 소견 엔진: 성적서 '소견 가이드'가 쓰는 지난 소견을 관리하는 곳 (대표·운영부장·수의사).
   - 모은 소견: 종류(혈청·PCR·세균)·출처(이 시스템 성적서·예전 엑셀)·연도
   - 얼마나 잘 맞히나: 한 건씩 빼고 나머지로 제안해 실제 소견과 맞는지 (기준선과 비교)
   - 문장 사전: 비슷한 문장 묶음, 쓴 횟수, 그때의 평균·흩어짐 범위, '쓰지 않기'
   - 원문 찾기: 소견 글·농장·파일·시트로 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Tip } from "@/components/help/Help";
import { loadSession, opinionEngineApi } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import { antigenName } from "@/lib/lab";
import type { OeCase, OePhrase, OePhraseFam, OeSummary, Session } from "@/lib/types";
import "../sero.css";
import "./oe.css";
import NeedLogin from "@/components/NeedLogin";

const KINDS = [["serology", "혈청"], ["pcr", "PCR"], ["culture", "세균"]] as const;
const ymd = (d: string | null | undefined) => (d ? d.slice(2, 10).replaceAll("-", ".") : "—");

function Meter({ value, base, label }: { value: number | null | undefined; base?: number | null; label: string }) {
  const t = useT();
  if (value == null) return <p className="muted-s">{t("아직 잴 만큼 사례가 없습니다.")}</p>;
  return (
    <div className="oe-meter">
      <div className="oe-meter-top"><b>{value}%</b><span>{label}</span></div>
      <div className="oe-meter-track" aria-hidden="true">
        <span className="oe-meter-fill" style={{ width: `${value}%` }} />
        {base != null && <i className="oe-meter-base" style={{ left: `${base}%` }} title={t("기준선 {b}%", { b: base })} />}
      </div>
      {base != null && <p className="oe-meter-cap">{t("늘 많이 쓴 문장만 냈을 때 {b}% → 특징을 보면 {v}%", { b: base, v: value })}</p>}
    </div>
  );
}

function Years({ years }: { years: Record<string, number> }) {
  const ks = Object.keys(years).sort();
  const max = Math.max(1, ...Object.values(years));
  return (
    <ul className="oe-years" aria-label="연도별 사례">
      {ks.map((y) => (
        <li key={y}><span>{y}</span><i style={{ width: `${(years[y] / max) * 100}%` }} /><b>{years[y]}</b></li>
      ))}
    </ul>
  );
}

function PhraseRow({ p, kind, onToggle }: { p: OePhrase; kind: string; onToggle: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li className={p.excluded ? "is-off" : ""}>
      <div className="oe-ph-main">
        <span className="oe-ph-n" title={t("쓴 횟수")}>{p.count}</span>
        <span className="oe-ph-text">
          {kind === "serology" && p.antigen && <em>{antigenName(p.antigen)}</em>}
          {p.text}
          <small>
            {[p.mean ? t("평균 {a}~{b}군", { a: p.mean[0], b: p.mean[1] }) : "", p.sd ? t("흩어짐 {a}~{b}", { a: p.sd[0], b: p.sd[1] }) : "",
              p.last ? t("최근 {d}", { d: ymd(p.last) }) : "", p.sources.includes("report") ? t("이 시스템 성적서") : t("예전 엑셀")].filter(Boolean).join(" · ")}
          </small>
        </span>
        <span className="oe-ph-act">
          <button type="button" className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? t("접기") : t("사례 보기")}</button>
          <button type="button" className={p.excluded ? "oe-on" : "oe-off"} onClick={onToggle}>{p.excluded ? t("다시 쓰기") : t("쓰지 않기")}</button>
        </span>
      </div>
      {open && (
        <ul className="oe-ex">
          {p.examples.map((e) => (
            <li key={e.case_id}>
              <b>{[e.farm, e.house].filter(Boolean).join(" ") || t("농장 모름")}</b> · {ymd(e.date)}
              {e.file && <small>{e.file}{e.sheet ? ` · ${e.sheet}` : ""}</small>}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** 구절 사전: 지난 혈청 소견을 구절로 나눠 묶은 것, 그 구절을 잘 쓴 조건 */
function PhraseLib({ session, ants }: { session: Session; ants: [string, number][] }) {
  const t = useT();
  const [ag, setAg] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ items: OePhraseFam[]; units: number } | null>(null);
  const [more, setMore] = useState(30);
  const load = useCallback(() => {
    const h = setTimeout(() => opinionEngineApi.phraseLib(session.token, ag || undefined, q.trim() || undefined).then((r) => { setData(r); setMore(30); }).catch(() => setData({ items: [], units: 0 })), 250);
    return () => clearTimeout(h);
  }, [session, ag, q]);
  useEffect(() => load(), [load]);
  const toggle = async (f: OePhraseFam) => {
    const body = { kind: "phrase", antigen: null, text: f.text };
    await (f.excluded ? opinionEngineApi.include(session.token, body) : opinionEngineApi.exclude(session.token, body)).catch(() => {});
    setData((d) => d && { ...d, items: d.items.map((x) => (x.id === f.id ? { ...x, excluded: !x.excluded } : x)) });
  };
  return (
    <section className="panel">
      <header className="sx-h"><div>
        <h2>{t("구절 사전")}<Tip text={t("지난 혈청 소견을 구절(쉼표·마침표·'~하나/~으며' 단위)로 나눠 비슷한 것끼리 묶었습니다. 구절마다 어떤 조건에서 평소보다 자주 썼는지 배워, 성적서의 '조합' 문장을 만들 때 씁니다. 세 번 넘게 쓴 구절만 조합에 씁니다.")} /></h2>
        <p>{t("숫자는 쓴 횟수, 아래는 이 구절을 평소보다 자주 쓴 조건(그 조건일 때 쓴 비율 · 평소 대비 몇 배)입니다.")}</p>
      </div></header>
      <div className="oe-tools">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("구절에서 찾기")} aria-label={t("구절에서 찾기")} />
        {data && <span className="muted-s">{t("구절 묶음 {n}개 · 항원 문장 {u}개에서", { n: data.items.length, u: data.units })}</span>}
      </div>
      {ants.length > 0 && (
        <div className="sx-ants" role="radiogroup" aria-label={t("항원")}>
          <button type="button" aria-pressed={ag === ""} onClick={() => setAg("")}>{t("전체")}</button>
          {ants.map(([a]) => <button key={a} type="button" aria-pressed={ag === a} onClick={() => setAg(a)}>{antigenName(a)}</button>)}
        </div>
      )}
      {!data ? <div className="bh-skeleton" style={{ height: 120 }} /> : (
        <>
          <ul className="oe-ph">
            {data.items.slice(0, more).map((f) => (
              <li key={f.id} className={f.excluded ? "is-off" : ""}>
                <div className="oe-ph-main">
                  <span className="oe-ph-n" title={t("쓴 횟수")}>{f.count}</span>
                  <span className="oe-ph-text">
                    <em>{t(f.topic_name)}</em>{f.text}
                    <small>
                      {f.conditions.length
                        ? f.conditions.map((c) => t("{l}: {s}% · {x}배", { l: c.label, s: Math.round(c.share * 100), x: c.lift })).join("   ")
                        : t("특별히 자주 쓴 조건 없음")}
                      {f.antigens.length > 0 && ` — ${f.antigens.map(antigenName).join(", ")}`}
                      {f.count < 3 && ` — ${t("조합에는 아직 안 씀 (3번 미만)")}`}
                    </small>
                  </span>
                  <span className="oe-ph-act">
                    <button type="button" className={f.excluded ? "oe-on" : "oe-off"} onClick={() => toggle(f)}>{f.excluded ? t("다시 쓰기") : t("쓰지 않기")}</button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {data.items.length > more && <button type="button" className="lb-btn oe-more" onClick={() => setMore((m) => m + 60)}>{t("더 보기 ({n}개 남음)", { n: data.items.length - more })}</button>}
        </>
      )}
    </section>
  );
}

export default function OpinionEnginePage() {
  const t = useT();
  const lang = useLang();
  const [session, setSession] = useState<Session | null>(null);
  const [sum, setSum] = useState<OeSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState<string>("serology");
  const [ag, setAg] = useState<string>("");
  const [q, setQ] = useState("");
  const [qDeb, setQDeb] = useState("");
  const [items, setItems] = useState<OePhrase[] | null>(null);
  const [more, setMore] = useState(40);
  const [cq, setCq] = useState("");
  const [cases, setCases] = useState<{ total: number; items: OeCase[] } | null>(null);
  useEffect(() => setSession(loadSession()), []);
  useEffect(() => {
    if (!session) return;
    opinionEngineApi.summary(session.token).then(setSum).catch((e) => setErr(e.message));
  }, [session, lang]);
  useEffect(() => { const h = setTimeout(() => setQDeb(q.trim()), 300); return () => clearTimeout(h); }, [q]);
  const loadPhrases = useCallback(() => {
    if (!session) return;
    setItems(null);
    setMore(40);
    opinionEngineApi.phrases(session.token, kind, kind === "serology" ? ag || undefined : undefined, qDeb || undefined).then((r) => setItems(r.items)).catch((e) => setErr(e.message));
  }, [session, kind, ag, qDeb]);
  useEffect(() => loadPhrases(), [loadPhrases]);
  useEffect(() => {
    if (!session) return;
    const h = setTimeout(() => opinionEngineApi.cases(session.token, undefined, cq.trim() || undefined).then(setCases).catch((e) => setErr(e.message)), 300);
    return () => clearTimeout(h);
  }, [session, cq]);

  const ants = useMemo(() => Object.entries(sum?.kinds.serology?.antigens ?? {}).sort((a, b) => b[1] - a[1]), [sum]);
  const toggle = async (p: OePhrase) => {
    if (!session) return;
    const body = { kind, antigen: p.antigen, text: p.text };
    await (p.excluded ? opinionEngineApi.include(session.token, body) : opinionEngineApi.exclude(session.token, body)).catch((e) => setErr(e.message));
    setItems((xs) => xs?.map((x) => (x === p ? { ...x, excluded: !x.excluded } : x)) ?? xs);
  };

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  const ev = sum?.eval;
  return (
    <div className="bh oe sx">
      <header className="bh-head">
        <div>
          <h1>{t("소견 엔진")}</h1>
          <div className="ph-meta"><span>{t("성적서의 '소견 가이드'가 쓰는 지난 소견입니다. 발행한 소견은 자동으로 더해지고, 예전 엑셀은 bansuk 폴더의 '소견사례모으기'로 모읍니다.")}</span></div>
        </div>
      </header>
      {err && <p className="bh-err">{err}</p>}

      {!sum ? <div className="bh-skeleton" style={{ height: 220 }} /> : (
        <>
          <div className="oe-tiles">
            {KINDS.map(([k, label]) => {
              const x = sum.kinds[k];
              return (
                <section key={k} className="panel oe-tile">
                  <span className="oe-tile-k">{t(label)}</span>
                  <b>{(x?.cases ?? 0).toLocaleString()}</b>
                  <small>{x ? t("이 시스템 {a} · 예전 엑셀 {b}", { a: x.report, b: x.file }) : t("아직 없음")}</small>
                  {k === "serology" && x && <small>{t("결과 수치까지 붙은 사례 {n}", { n: x.with_features })}</small>}
                </section>
              );
            })}
            <section className="panel oe-tile">
              <span className="oe-tile-k">{t("쓰지 않는 문장")}</span>
              <b>{sum.excluded}</b>
              <small>{t("가이드에서 빠집니다")}</small>
            </section>
          </div>

          <div className="oe-two">
            <section className="panel">
              <header className="sx-h"><div>
                <h2>{t("얼마나 잘 맞히나")}<Tip text={t("지난 사례를 한 건씩 빼고 나머지만으로 가이드를 돌려, 실제로 쓴 소견과 비슷한 문장(글이 {h}% 이상 같음)이 제안에 들어 있는지 셉니다. 혈청은 항원 문장마다 상위 3개, PCR·세균은 첫 제안 기준입니다.", { h: Math.round((ev?.rule.hit ?? 0.6) * 100) })} /></h2>
                <p>{t("한 건씩 빼고 나머지로 맞혀 본 결과입니다. 발행한 소견이 쌓일수록 올라갑니다.")}</p>
              </div></header>
              <h3 className="oe-h3">{t("혈청 — 항원 문장 {n}개, 상위 3개 안에", { n: ev?.serology.units ?? 0 })}</h3>
              <Meter value={ev?.serology.hit3} base={ev?.serology.baseline3} label={t("적중")} />
              {ev?.serology.by_antigen && (
                <ul className="oe-by">
                  {Object.entries(ev.serology.by_antigen).slice(0, 10).map(([a, v]) => (
                    <li key={a}><span>{antigenName(a)}</span><i style={{ width: `${v.hit3}%` }} /><b>{v.hit3}%</b><small>{t("{n}개", { n: v.n })}</small></li>
                  ))}
                </ul>
              )}
              {ev?.compose && (<>
                <h3 className="oe-h3">{t("혈청 구절 조합 — 실제 소견 구절과 겹침 ({n}개 문장)", { n: ev.compose.units })}<Tip text={t("한 건씩 빼고, 그 검사의 조건만 보고 구절을 골라 조합했을 때 실제로 쓴 구절 묶음과 얼마나 겹치는지(F1)입니다. 기준선은 조건을 보지 않고 그 항원에서 자주 쓴 구절을 같은 규칙으로 고른 것입니다.")} /></h3>
                <Meter value={ev.compose.f1} base={ev.compose.baseline_f1} label={t("겹침")} />
              </>)}
              <h3 className="oe-h3">{t("PCR — {n}건, 첫 제안", { n: ev?.pcr.units ?? 0 })}</h3>
              <Meter value={ev?.pcr.hit1} label={t("적중")} />
              {(ev?.culture.units ?? 0) > 0 && (<>
                <h3 className="oe-h3">{t("세균 — {n}건, 첫 제안", { n: ev?.culture.units ?? 0 })}</h3>
                <Meter value={ev?.culture.hit1} label={t("적중")} />
              </>)}
            </section>
            <section className="panel">
              <header className="sx-h"><div><h2>{t("연도별 사례")}</h2><p>{t("소견을 쓴 날(모르면 '모름') 기준입니다.")}</p></div></header>
              {KINDS.map(([k, label]) => sum.kinds[k] ? (
                <div key={k} className="oe-ygroup">
                  <h3 className="oe-h3">{t(label)}</h3>
                  <Years years={sum.kinds[k].years} />
                </div>
              ) : null)}
            </section>
          </div>
        </>
      )}

      <PhraseLib session={session} ants={ants} />

      <section className="panel">
        <header className="sx-h"><div>
          <h2>{t("문장 사전")}</h2>
          <p>{t("비슷한 문장끼리 묶었습니다. 숫자는 쓴 횟수, 아래는 그 문장을 쓸 때의 평균·흩어짐 범위입니다. 맞지 않는 문장은 '쓰지 않기'로 가이드에서 뺄 수 있습니다.")}</p>
        </div></header>
        <div className="oe-tools">
          <div className="seg" role="radiogroup" aria-label={t("종류")}>
            {KINDS.map(([k, label]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setAg(""); }}>{t(label)}</button>)}
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("문장에서 찾기")} aria-label={t("문장에서 찾기")} />
        </div>
        {kind === "serology" && ants.length > 0 && (
          <div className="sx-ants" role="radiogroup" aria-label={t("항원")}>
            <button type="button" aria-pressed={ag === ""} onClick={() => setAg("")}>{t("전체")}</button>
            {ants.map(([a, n]) => <button key={a} type="button" aria-pressed={ag === a} onClick={() => setAg(a)}>{antigenName(a)}<small>{n}</small></button>)}
          </div>
        )}
        {items === null ? <div className="bh-skeleton" style={{ height: 160 }} /> : items.length === 0 ? <p className="muted-s">{t("문장이 없습니다.")}</p> : (
          <>
            <ul className="oe-ph">{items.slice(0, more).map((p, i) => <PhraseRow key={i + p.text} p={p} kind={kind} onToggle={() => toggle(p)} />)}</ul>
            {items.length > more && <button type="button" className="lb-btn oe-more" onClick={() => setMore((m) => m + 60)}>{t("더 보기 ({n}개 남음)", { n: items.length - more })}</button>}
          </>
        )}
      </section>

      <section className="panel">
        <header className="sx-h"><div><h2>{t("원문 찾기")}</h2><p>{t("소견 글·농장·파일·시트 이름에서 찾습니다. 이 시스템 성적서에서 온 소견은 그 성적서로 갈 수 있습니다.")}</p></div></header>
        <div className="oe-tools">
          <input type="search" value={cq} onChange={(e) => setCq(e.target.value)} placeholder={t("예: 균일도 낮음, 청북농장, MG")} aria-label={t("원문 찾기")} />
          {cases && <span className="muted-s">{t("{n}건", { n: cases.total.toLocaleString() })}</span>}
        </div>
        {cases && (
          <ul className="oe-cases">
            {cases.items.map((c) => (
              <li key={c.id}>
                <div className="oe-case-h">
                  <span className="oe-kind">{t(KINDS.find((k) => k[0] === c.kind)?.[1] ?? c.kind)}</span>
                  <b>{[c.farm, c.house].filter(Boolean).join(" ") || t("농장 모름")}</b>
                  <span>{ymd(c.date)}</span>
                  {c.target && <span>{c.target}</span>}
                  <span className="cs-spacer" />
                  {c.submission_id ? <a href={`/lab/?id=${c.submission_id}`}>{t("성적서 보기")}</a> : <small>{[c.file, c.sheet].filter(Boolean).join(" · ")}</small>}
                </div>
                <p>{c.opinion}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
