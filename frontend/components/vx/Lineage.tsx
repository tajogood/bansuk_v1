"use client";

/* 프로그램 계보: 버전별 보기(바뀐 것·사유·점검·적용 계군 산란 성적) · 저장 이력(모든 저장) · 두 버전 비교 */
import { useEffect, useMemo, useState } from "react";
import { ApiError, vaccinesApi } from "@/lib/api";
import { k, tr, useLang, useT } from "@/lib/i18n";
import type { AdviceItem, CompareSide, Coverage, DiffRow, HistoryRow, LineageVersion, ProgramHistory } from "@/lib/types";
import LineChart from "@/components/viz/LineChart";
import ProgramTimeline from "./ProgramTimeline";
import ProgramSheet from "./ProgramSheet";
import { useProgramView } from "./programView";
import { DiffChips, RuleTag, ScheduleTable, ValidationList, fmtDate } from "./parts";

function fmtTime(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso.endsWith("Z") || iso.includes("+") ? iso : iso + "Z");
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const VAL_KO: Record<string, string> = { draft: k("초안"), published: k("확정"), discarded: k("버림"), true: k("사용"), false: k("사용 안 함") };
function metaVal(v: unknown) {
  if (v == null || v === "") return "–";
  const key = String(v);
  return VAL_KO[key] ? tr(VAL_KO[key]) : key;
}

const META_KO: Record<string, string> = { name: k("이름"), description: k("설명"), active: k("사용 여부"), farm_id: k("전용 농장"), status: k("상태") };

function CoverageCompare({ a, b }: { a: Coverage[]; b: Coverage[] }) {
  const t = useT();
  const ds = [...new Set([...a.map((x) => x.disease), ...b.map((x) => x.disease)])];
  const get = (l: Coverage[], d: string) => l.find((x) => x.disease === d);
  return (
    <table className="pw-cov ln-covcmp">
      <thead>
        <tr>
          <th>{t("질병")}</th>
          <th>A</th>
          <th>B</th>
        </tr>
      </thead>
      <tbody>
        {ds.map((d) => {
          const x = get(a, d);
          const y = get(b, d);
          const fmt = (c?: Coverage) => (c && !c.missing ? `${t("생")} ${c.live + c.other} · ${t("사")} ${c.inactivated}` : "–");
          const diff = fmt(x) !== fmt(y);
          return (
            <tr key={d} className={diff ? "is-diff" : ""}>
              <td>{(x ?? y)?.label}</td>
              <td>{fmt(x)}</td>
              <td>{fmt(y)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function Lineage({
  token,
  programId,
  onBack,
  onEdit,
  onAdvise,
  onOpen,
}: {
  token: string;
  programId: number;
  onBack: () => void;
  onEdit: (id: number) => void;
  onAdvise: (id: number) => void;
  onOpen?: (id: number, msg?: string) => void;
}) {
  const t = useT();
  const lang = useLang();
  const [data, setData] = useState<{ name: string; versions: LineageVersion[] } | null>(null);
  const [hist, setHist] = useState<ProgramHistory | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [mode, setMode] = useState<"version" | "history" | "compare">("version");
  const [view, setView] = useProgramView();
  const [openRev, setOpenRev] = useState<{ id: number; items: AdviceItem[] } | null>(null);
  const [cmpA, setCmpA] = useState<string>("");
  const [cmpB, setCmpB] = useState<string>("");
  const [cmp, setCmp] = useState<{ a: CompareSide; b: CompareSide; diff: DiffRow[] } | null>(null);
  const [fork, setFork] = useState<{ name: string; farm_id: number | null } | null>(null);
  const [farms, setFarms] = useState<{ id: number; name: string }[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    vaccinesApi.lineage(token, programId).then((d) => {
      setData(d);
      setSel((s) => s ?? (d.versions.find((v) => v.id === programId)?.id ?? d.versions[d.versions.length - 1]?.id ?? null));
    });
    vaccinesApi.history(token, programId).then(setHist).catch(() => {});
  }, [token, programId, lang]);

  // 비교 기본값: 바로 이전 버전 ↔ 고른 버전
  useEffect(() => {
    if (!data || cmpA || cmpB) return;
    const vs = data.versions;
    const cur = vs.find((v) => v.id === sel) ?? vs[vs.length - 1];
    const i = vs.indexOf(cur);
    if (cur) {
      setCmpB(`p:${cur.id}`);
      setCmpA(`p:${(vs[i - 1] ?? cur).id}`);
    }
  }, [data, sel, cmpA, cmpB]);
  useEffect(() => {
    if (mode !== "compare" || !cmpA || !cmpB) return;
    const parse = (s: string) => (s.startsWith("r:") ? { rev: Number(s.slice(2)) } : { p: Number(s.slice(2)) });
    const a = parse(cmpA);
    const b = parse(cmpB);
    vaccinesApi.compare(token, { a: a.p, a_rev: a.rev, b: b.p, b_rev: b.rev }).then(setCmp).catch(() => setCmp(null));
  }, [mode, cmpA, cmpB, token, lang]);

  const options = useMemo(() => {
    const vs = (data?.versions ?? []).map((v) => ({ value: `p:${v.id}`, label: `${v.label}${v.status === "draft" ? ` (${t("초안")})` : ""} · ${t("지금")}` }));
    const rs = (hist?.revisions ?? []).filter((r) => r.id).map((r) => ({ value: `r:${r.id}`, label: `v${r.version} · ${r.action_label} · ${fmtTime(r.created_at)}` }));
    return { vs, rs };
  }, [data, hist, t]);

  if (!data) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const v = data.versions.find((x) => x.id === sel) ?? data.versions[data.versions.length - 1];
  if (!v) return <p className="cs-muted">{t("버전이 없습니다")}</p>;
  // 버전 비교는 같은 주령끼리만 한다: 어린 계군과 늙은 계군의 평균을 견주면 프로그램이 아니라 주령 차이가 나온다
  const curves = data.versions.map((x, i) => {
    const fl = x.flocks.filter((f) => Object.keys(f.lay_weeks).length > 0);
    const by: Record<string, number> = {};
    for (const w of new Set(fl.flatMap((f) => Object.keys(f.lay_weeks)))) {
      const vs = fl.map((f) => f.lay_weeks[w]).filter((n) => n != null);
      by[w] = vs.reduce((a, b) => a + b, 0) / vs.length;
    }
    return { v: x, by, fl, n: fl.length, color: `var(--bs-c${i % 8})` };
  }).filter((x) => x.n > 0);
  const layWeeks = curves.flatMap((x) => Object.keys(x.by).map(Number));
  const axis = layWeeks.length ? Array.from({ length: Math.max(...layWeeks) - Math.min(...layWeeks) + 1 }, (_, i) => Math.min(...layWeeks) + i) : [];
  const mine = curves.find((x) => x.v.id === v.id);
  const against = (x: (typeof curves)[number]) => {
    const ws = mine ? Object.keys(x.by).filter((w) => w in mine.by).map(Number).sort((a, b) => a - b) : [];
    const mean = (by: Record<string, number>) => ws.reduce((a, w) => a + by[w], 0) / ws.length;
    return ws.length ? { a: ws[0], b: ws[ws.length - 1], n: ws.length, me: mean(mine!.by), it: mean(x.by) } : null;
  };
  const cmpKeys = v.flocks.filter((f) => Object.keys(f.lay_weeks).length > 0).slice(0, 8).map((f) => (f.use_id ? `r${f.use_id}` : `f${f.id}`));

  const doFork = async () => {
    if (!fork) return;
    setErr(null);
    try {
      const p = await vaccinesApi.fork(token, v.id, { name: fork.name.trim(), farm_id: fork.farm_id });
      setFork(null);
      onOpen?.(p.id, t("{l} 초안을 복제해 만들었습니다", { l: p.label }));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : (e as Error).message);
    }
  };

  return (
    <div className="ln-wrap">
      <div className="ln-head">
        <button type="button" className="link-btn" onClick={onBack}>
          ‹ {t("프로그램 목록")}
        </button>
        <h2>{data.name}</h2>
        <div className="seg" role="group" aria-label={t("보기")}>
          <button type="button" aria-pressed={mode === "version"} onClick={() => setMode("version")}>
            {t("버전별")}
          </button>
          <button type="button" aria-pressed={mode === "history"} onClick={() => setMode("history")}>
            {t("저장 이력 {n}", { n: hist?.revisions.length ?? 0 })}
          </button>
          <button type="button" aria-pressed={mode === "compare"} onClick={() => setMode("compare")}>
            {t("비교")}
          </button>
        </div>
        <span className="cs-spacer" />
        <button
          type="button"
          className="ln-ghost"
          onClick={() => {
            setFork({ name: `${data.name} (${t("복제")})`, farm_id: null });
            if (!farms.length) vaccinesApi.signals(token).then((d) => setFarms(d.farms.map((f) => ({ id: f.id, name: f.name })))).catch(() => {});
          }}
        >
          {t("복제해 새 프로그램")}
        </button>
        <button type="button" className="ln-ghost" onClick={() => onAdvise(v.id)}>
          {t("추천 받기")}
        </button>
        <button type="button" className="btn-primary" onClick={() => onEdit(v.id)}>
          {v.status === "draft" ? t("초안 이어서 편집") : t("편집")}
        </button>
      </div>
      {fork && (
        <div className="panel ln-fork">
          <strong>{t("{l}을 복제", { l: v.label })}</strong>
          <input className="ad-input ad-grow" value={fork.name} onChange={(e) => setFork({ ...fork, name: e.target.value })} aria-label={t("새 프로그램 이름")} />
          <select value={fork.farm_id ?? ""} onChange={(e) => setFork({ ...fork, farm_id: e.target.value ? Number(e.target.value) : null })} aria-label={t("전용 농장")}>
            <option value="">{t("공용")}</option>
            {farms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          {err && <span className="pw-err">{err}</span>}
          <button type="button" className="ln-ghost" onClick={() => setFork(null)}>
            {t("취소")}
          </button>
          <button type="button" className="btn-primary" disabled={!fork.name.trim()} onClick={doFork}>
            {t("초안으로 복제")}
          </button>
        </div>
      )}

      <ol className="ln-rail" aria-label={t("버전")}>
        {data.versions.map((x, i) => (
          <li key={x.id} className={`${x.id === v.id ? "is-sel" : ""}${x.active && x.status === "published" ? " is-active" : ""}${x.status === "draft" ? " is-draft" : ""}`}>
            <button type="button" onClick={() => setSel(x.id)}>
              <span className="ln-ver">
                v{x.version}
                {x.status === "draft" && <em className="ln-draft">{t("초안")}</em>}
              </span>
              <span className="ln-date">{x.ref_date ? t("입추 {d}", { d: fmtDate(x.ref_date) }) : fmtDate(x.created_at)}</span>
              <span className="ln-meta">
                {x.diff.length ? t("변경 {n}", { n: x.diff.length }) : i === 0 ? t("처음") : t("변경 없음")}
                {x.validation.filter((w) => w.level !== "info").length > 0 && <i className="ln-warn">!</i>}
                {x.flocks.length > 0 && ` · ${t("계군 {n}", { n: x.flocks.length })}`}
              </span>
            </button>
          </li>
        ))}
      </ol>

      {mode === "version" && (
        <>
          <div className="ln-grid">
            <section className="panel ln-main">
              <div className="panel-head">
                <div>
                  <h2>
                    {v.label} {v.status === "draft" ? <span className="ln-badge is-draft">{t("초안")}</span> : v.active && <span className="ln-badge">{t("사용 중")}</span>}{" "}
                    {v.farm && <span className="ln-badge is-farm">{v.farm}</span>}
                  </h2>
                  <span className="cs-muted">{v.description}</span>
                </div>
                <div className="seg" role="group" aria-label={t("보기")}>
                  <button type="button" aria-pressed={view === "timeline"} onClick={() => setView("timeline")}>
                    {t("타임라인")}
                  </button>
                  <button type="button" aria-pressed={view === "sheet"} onClick={() => setView("sheet")}>
                    {t("한눈에 표")}
                  </button>
                  <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>
                    {t("일정표")}
                  </button>
                </div>
              </div>
              {view === "timeline" ? <ProgramTimeline items={v.items} diff={v.diff} validation={v.validation} />
                : view === "sheet" ? <ProgramSheet title={data.name} version={`v${v.version}${v.status === "draft" ? ` (${t("초안")})` : ""}`} sub={v.farm} items={v.items} diff={v.diff} placedOn={v.ref_date} fileName={`${data.name}_v${v.version}`} />
                : <ScheduleTable items={v.items} diff={v.diff} placedOn={v.ref_date} />}
              {v.diff.length > 0 && (
                <>
                  <h3 className="ad-h3">{t("이전 버전과 달라진 곳")}</h3>
                  <DiffChips diff={v.diff} />
                </>
              )}
            </section>
            <aside className="ln-side">
              <section className="panel">
                <h3 className="ad-h3 is-first">{t("변경 사유")}</h3>
                {v.change_log.length === 0 ? (
                  <p className="cs-empty">{t("기록된 사유가 없습니다")}</p>
                ) : (
                  <ul className="ln-log">
                    {v.change_log.map((c, i) => (
                      <li key={i}>
                        <RuleTag rule={c.rule} />
                        <div>
                          <strong>{c.text}</strong>
                          {c.reason && <span>{c.reason}</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="ln-by cs-muted">{[v.created_by, fmtDate(v.created_at)].filter(Boolean).join(" · ")}</p>
              </section>
              <section className="panel">
                <h3 className="ad-h3 is-first">{t("프로그램 점검")}</h3>
                <ValidationList list={v.validation} empty={t("매뉴얼 원칙에 어긋나는 곳이 없습니다")} />
              </section>
              <section className="panel">
                <h3 className="ad-h3 is-first">{t("적용 계군과 산란 성적")}</h3>
                {v.flocks.length === 0 ? (
                  <p className="cs-empty">{t("이 버전을 적용한 계군이 아직 없습니다")}</p>
                ) : (
                  <ul className="ln-flocks">
                    {v.flocks.map((f) => (
                      <li key={f.id}>
                        <a href={f.left_on ? "/vaccines/?tab=use" : `/vaccination/?flock=${f.id}`}>
                          <strong>
                            {f.farm} · {f.house} {f.name ? `· ${f.name}` : ""}
                          </strong>
                          <span className="cs-muted">
                            {t("입추 {d}", { d: fmtDate(f.placed_on) })} · {t("{d}일령", { d: f.age_days })} · {f.house_kind === "rearing" ? t("육성동") : t("산란동")}
                            {f.origin && <> · {t("{c}에서 나온 계군", { c: f.origin })}</>}
                            {f.left_on && <> · {t("{d} 컨설팅 끝, 보관 기록", { d: f.left_on })}</>}
                          </span>
                        </a>
                        {f.lay ? (
                          <span className="ln-lay">
                            <b>{f.lay.avg_lay}%</b> {t("평균")} · <b>{f.lay.peak7_lay ?? "-"}%</b> {t("최고(7일)")}
                          </span>
                        ) : (
                          <span className="ln-lay cs-muted">{t("산란 기록 전")}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>
          {curves.length > 0 && (
            <section className="panel ln-compare">
              <div className="panel-head">
                <div>
                  <h2>{t("버전별 산란 성적")}</h2>
                  <span className="cs-muted">{t("계군마다 한 줄이고, 색이 버전입니다. 아래 숫자는 같은 주령끼리 평균한 값입니다")}</span>
                </div>
                {cmpKeys.length > 0 && <a className="btn-ghost" href={`/flock-compare/?keys=${cmpKeys.join(",")}`}>{t("{l} 계군끼리 비교", { l: `v${v.version}` })}</a>}
              </div>
              <LineChart dates={axis.map(String)} unit="%" height={260} fmtDate={(w) => t("{n}주", { n: w })} tipDate={(w) => t("{n}주령", { n: w })} label={t("버전별 산란 성적")}
                series={curves.flatMap((x) => x.fl.map((f) => ({ id: `${x.v.id}-${f.id}`, name: `v${x.v.version} ${f.farm ?? ""} ${f.house ?? ""}`, color: x.color, values: axis.map((w) => f.lay_weeks[w] ?? null) })))} />
              <ul className="ln-vs">
                {curves.map((x) => {
                  const r = x.v.id === v.id ? null : against(x);
                  return (
                    <li key={x.v.id}>
                      <i style={{ background: x.color }} />
                      <button type="button" className="link-btn" aria-pressed={x.v.id === v.id} onClick={() => setSel(x.v.id)}>v{x.v.version}</button>
                      <span className="cs-muted">{t("계군 {n}", { n: x.n })}</span>
                      {x.v.id === v.id ? <span>{t("지금 보는 버전")}</span>
                        : r ? <span>{t("같은 {a}~{b}주령에서 {l} {x}%, {o} {y}% ({d}%p)", { a: r.a, b: r.b, l: `v${v.version}`, o: `v${x.v.version}`, x: r.me.toFixed(1), y: r.it.toFixed(1), d: `${r.it - r.me > 0 ? "+" : ""}${(r.it - r.me).toFixed(1)}` })}</span>
                          : <span className="cs-muted">{t("겹치는 주령이 없어 견줄 수 없습니다")}</span>}
                    </li>
                  );
                })}
              </ul>
              <p className="cs-muted">{t("농장과 계절이 다르면 차이가 모두 프로그램 때문은 아닙니다. 계군 수가 적을 때는 참고로만 보세요.")}</p>
            </section>
          )}
        </>
      )}

      {mode === "history" && (
        <section className="panel ln-history">
          <div className="panel-head">
            <div>
              <h2>{t("저장 이력")}</h2>
              <span className="cs-muted">{t("이 프로그램의 모든 버전에서 저장할 때마다 남긴 기록입니다. 그때의 일정을 그대로 열어 보거나 지금과 비교할 수 있습니다.")}</span>
            </div>
          </div>
          {hist?.forks.length ? (
            <p className="ln-forks">
              {t("이 계보에서 복제된 프로그램")}:{" "}
              {hist.forks.map((f) => (
                <button key={f.id} type="button" className="link-btn" onClick={() => onOpen?.(f.id)}>
                  {f.label}
                </button>
              ))}
            </p>
          ) : null}
          <ol className="ln-revs">
            {(hist?.revisions ?? []).map((r: HistoryRow, i) => (
              <li key={`${r.id ?? "b"}-${r.program_id}-${i}`} className={`ac-${r.action}`}>
                <span className="ln-revdot" aria-hidden />
                <div className="ln-revbody">
                  <div className="ln-revtop">
                    <span className="ln-revver">v{r.version}</span>
                    <span className={`ln-revact ac-${r.action}`}>{r.action_label}</span>
                    {r.status === "draft" && <span className="ln-badge is-draft">{t("초안")}</span>}
                    <span className="cs-muted">
                      {fmtTime(r.created_at)}
                      {r.created_by ? ` · ${r.created_by}` : ""}
                      {r.source ? ` · ${t("원본 {l}", { l: r.source })}` : ""}
                    </span>
                    <span className="cs-spacer" />
                    {r.id && (
                      <>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={async () => {
                            if (openRev?.id === r.id) return setOpenRev(null);
                            const d = await vaccinesApi.revision(token, r.id!);
                            setOpenRev({ id: r.id!, items: d.items });
                          }}
                        >
                          {openRev?.id === r.id ? t("접기") : t("그때 일정")}
                        </button>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => {
                            setCmpA(`r:${r.id}`);
                            setCmpB(`p:${data.versions[data.versions.length - 1].id}`);
                            setMode("compare");
                          }}
                        >
                          {t("최신과 비교")}
                        </button>
                      </>
                    )}
                  </div>
                  {r.reason && <p className="ln-revreason">{r.reason}</p>}
                  {r.meta_changes.length > 0 && (
                    <p className="ln-revmeta">
                      {r.meta_changes.map((m, k) => (
                        <span key={k}>
                          {t(META_KO[m.field] ?? m.field)}: {metaVal(m.from)} → {metaVal(m.to)}
                        </span>
                      ))}
                    </p>
                  )}
                  <DiffChips diff={r.diff} />
                  {openRev?.id === r.id && (
                    <div className="ln-revitems">
                      <ScheduleTable items={openRev.items} />
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {mode === "compare" && (
        <section className="panel ln-cmp">
          <div className="ln-cmp-pick">
            {(["A", "B"] as const).map((side) => (
              <label key={side} className="ad-field ad-grow">
                <span>{side}</span>
                <select value={side === "A" ? cmpA : cmpB} onChange={(e) => (side === "A" ? setCmpA(e.target.value) : setCmpB(e.target.value))}>
                  <optgroup label={t("버전 (지금 상태)")}>
                    {options.vs.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={t("저장 이력")}>
                    {options.rs.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
            ))}
          </div>
          {cmp && (
            <>
              <h3 className="ad-h3">{t("A → B 바뀐 곳 {n}", { n: cmp.diff.length })}</h3>
              {cmp.diff.length ? <DiffChips diff={cmp.diff} /> : <p className="cs-empty">{t("두 일정이 같습니다")}</p>}
              <div className="ln-cmp-grid">
                <div>
                  <h3 className="ad-h3">A · {cmp.a.label}</h3>
                  <ProgramTimeline items={cmp.a.items} validation={cmp.a.validation} height={190} />
                  <h3 className="ad-h3">B · {cmp.b.label}</h3>
                  <ProgramTimeline items={cmp.b.items} diff={cmp.diff} validation={cmp.b.validation} height={190} />
                </div>
                <div>
                  <h3 className="ad-h3">{t("질병별 접종 횟수")}</h3>
                  <CoverageCompare a={cmp.a.coverage} b={cmp.b.coverage} />
                  <h3 className="ad-h3">{t("점검 (확인 필요 이상)")}</h3>
                  <p className="ln-cmp-counts">
                    <span>A: {cmp.a.validation.filter((x) => x.level !== "info").length}</span>
                    <span>B: {cmp.b.validation.filter((x) => x.level !== "info").length}</span>
                  </p>
                  <ValidationList list={cmp.b.validation.filter((x) => x.level !== "info")} empty={t("B에 확인할 곳이 없습니다")} />
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
