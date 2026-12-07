"use client";

/**
 * 비교 기준 관리. 화면의 '기준 대비'는 모두 여기 등록된 기준에서만 나온다.
 *   품종사 기준표: 품종사 관리 가이드 등 문서의 값을 출처(문서명·발행월)와 함께 등록
 *   자체 데이터: 우리 계군 기록에서 주령별 중앙값·사분위로 계산 (계군 수·기간이 출처)
 *   예측 모델:   모델이 낸 기준 (모델 버전이 출처)
 * 컨설팅사 화면(/references)과 플랫폼 관리자 화면이 같이 쓴다. platform 이면 모든 컨설팅사가 같이 쓰는 품종사 기준표만 다룬다.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import LineChart, { type Series } from "@/components/viz/LineChart";
import { platformRefApi, refApi, type RefIn, type RefKind, type RefList, type RefPoint, type RefPreview, type RefSet } from "@/lib/api";
import { locale, useT } from "@/lib/i18n";
import "../app/analysis.css";
import "../app/admin.css";

const KIND_ORDER: RefKind[] = ["official", "data", "model"];
const KIND_HELP: Record<RefKind, string> = {
  official: "품종사가 펴낸 기준표를 출처와 함께 등록한 것",
  data: "우리 계군 기록에서 주령별로 계산한 것 (가운데: 중앙값, 범위: 하위~상위 25%)",
  model: "농장마다 출하 끝난 사이클로 학습한 '이 농장이라면 이 정도' 곡선. 검증 오차가 전체 계군 곡선보다 작을 때만 그 농장 평가에 씁니다",
};

type Draft = { name: string; breed: string; aliases: string; source_title: string; source_date: string; source_url: string; source_note: string; retrieved_on: string };
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const EMPTY = (): Draft => ({ name: "", breed: "", aliases: "", source_title: "", source_date: "", source_url: "", source_note: "", retrieved_on: today() });

const fmtTime = (s: string | null) =>
  s ? new Date(s + (s.endsWith("Z") || s.includes("+") ? "" : "Z")).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : "";

export default function RefManager({ token, mode, isAdmin }: { token: string; mode: "consultancy" | "platform"; isAdmin: boolean }) {
  const t = useT();
  const api = mode === "platform" ? platformRefApi : refApi;
  const [list, setList] = useState<RefList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<RefSet | null>(null);
  const [metric, setMetric] = useState("lay");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // 품종사 기준표 등록
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<RefPreview | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [formErr, setFormErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api.list(token).then(setList, (e) => setErr((e as Error).message));
  }, [api, token]);
  useEffect(load, [load]);

  const open = async (id: number) => {
    try {
      const s = await api.get(token, id);
      setSel(s);
      setMetric(s.metrics?.includes("lay") ? "lay" : s.metrics?.[0] ?? "lay");
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const recompute = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await refApi.recompute(token);
      setNote(r.made.length ? t("다시 계산했습니다: {list}", { list: r.made.join(", ") }) : t("계산할 수 있는 계군이 부족합니다 (주령마다 계군 3개 이상 필요)"));
      load();
      if (sel) open(sel.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (s: RefSet) => {
    try {
      await api.patch(token, s.id, { active: !s.active });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setFormErr(null);
    setPreview(null);
    try {
      const p = await api.preview(token, f);
      setPreview(p);
      // PDF에서 읽은 문서 정보로 빈 칸을 채운다 (고칠 수 있음)
      const g = p.suggest;
      if (g) setDraft((d) => ({
        ...d, name: d.name || g.name, breed: d.breed || g.breed, aliases: d.aliases || g.breed_aliases.join(", "),
        source_title: d.source_title || g.source_title, source_date: d.source_date || g.source_date, source_note: d.source_note || g.source_note,
      }));
    } catch (e) {
      setFormErr((e as Error).message);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preview) return;
    setBusy(true);
    setFormErr(null);
    const body: RefIn = {
      name: draft.name.trim(), breed: draft.breed.trim(),
      breed_aliases: draft.aliases.split(",").map((a) => a.trim()).filter(Boolean),
      source_title: draft.source_title.trim(), source_date: draft.source_date.trim(),
      source_url: draft.source_url.trim() || null, source_note: draft.source_note.trim() || null,
      retrieved_on: draft.retrieved_on || null, source_file: preview.source_file ?? null, source_sha256: preview.source_sha256 ?? null,
      points: preview.points,
    };
    try {
      const s = await api.create(token, body);
      setAdding(false);
      setPreview(null);
      setDraft(EMPTY());
      load();
      open(s.id);
    } catch (e2) {
      setFormErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const metricLabel = (m: string) => {
    const x = list?.metrics[m];
    return x ? `${t(x.label)} (${x.unit})` : m;
  };

  const chart = useMemo(() => {
    const pts = (sel?.points ?? []).filter((p) => p.metric === metric).sort((a, b) => a.week - b.week);
    const labels = pts.map((p) => String(Math.floor(p.week)));
    const series: Series[] = [{ id: "v", name: t("가운데"), color: "#17614a", values: pts.map((p) => p.value) }];
    if (pts.some((p) => p.low != null)) series.push({ id: "lo", name: t("하한"), color: "#94a3b8", dashed: true, values: pts.map((p) => p.low) });
    if (pts.some((p) => p.high != null)) series.push({ id: "hi", name: t("상한"), color: "#94a3b8", dashed: true, values: pts.map((p) => p.high) });
    return { labels, series, pts };
  }, [sel, metric, t]);

  const groups = KIND_ORDER.map((k) => ({ k, rows: (list?.references ?? []).filter((r) => r.kind === k) }));
  const canEdit = (s: RefSet) => isAdmin && (mode === "platform" ? s.shared : !s.shared);

  return (
    <div className="an-wrap rf">
      <header className="an-head">
        <h1>{mode === "platform" ? t("공용 비교 기준") : t("비교 기준")}</h1>
        <span className="an-spacer" />
        {mode === "consultancy" && (
          <button type="button" className="ad-btn" disabled={busy} onClick={recompute}>{t("자체 데이터 기준 다시 계산")}</button>
        )}
        {isAdmin && (
          <button type="button" className="ad-btn an-primary" onClick={() => { setAdding(true); setPreview(null); setDraft(EMPTY()); setFormErr(null); }}>
            {t("품종사 기준표 등록")}
          </button>
        )}
      </header>
      <p className="an-muted an-pad">
        {mode === "platform"
          ? t("여기 등록한 품종사 기준표는 모든 컨설팅사가 같이 씁니다. 출처(문서명·발행월)가 없으면 등록할 수 없습니다.")
          : t("화면의 '기준 대비'는 여기 있는 기준만 씁니다. 계군마다 검증을 통과한 그 농장 예측 모델을 먼저 쓰고, 없으면 품종이 맞는 품종사 기준표, 같은 품종의 자체 데이터, 전체 자체 데이터 순으로 씁니다. 농장끼리 비교하는 화면은 같은 잣대를 위해 예측 모델을 쓰지 않습니다.")}
      </p>
      {err && <p className="an-error an-pad">{err}</p>}
      {note && <p className="an-muted an-pad rf-note">{note}</p>}

      <div className="rf-body">
        <div className="rf-list">
          {groups.map(({ k, rows }) => (mode === "platform" && k !== "official" ? null : (
            <section key={k} className="an-card">
              <div className="rf-kind">
                <h2 className={`rf-k k-${k}`}>{t(list?.kinds?.[k] ?? ({ official: "품종사 기준표", data: "자체 데이터", model: "예측 모델" } as const)[k])}</h2>
                <p className="an-muted">{t(KIND_HELP[k])}</p>
              </div>
              {k === "model" && (list?.model_evals?.length ?? 0) > 0 ? (
                <ul className="rf-rows">
                  {list!.model_evals!.map((m) => {
                    const lay = m.stats?.metrics?.lay;
                    return (
                      <li key={m.id} className={`${sel?.id === m.id ? "is-sel" : ""}${m.active ? "" : " is-off"}`}>
                        <button type="button" className="rf-row" disabled={!m.active} onClick={() => m.active && open(m.id)}>
                          <strong>{m.farm}<span className={`ad-badge${m.active ? "" : " s-inactive"}`}>{m.active ? t("사용 중") : t("쓰지 않음")}</span></strong>
                          <small>
                            {t("끝난 사이클 {n}개", { n: m.stats?.cycles ?? 0 })}
                            {lay?.mae != null && ` · ${t("검증 오차 산란율 ±{a}%p (전체 계군 곡선 ±{b}%p)", { a: lay.mae.toFixed(2), b: (lay.mae_base ?? 0).toFixed(2) })}`}
                          </small>
                          {!m.active && m.stats?.why && <small>{m.stats.why}</small>}
                          <small className="rf-meta">{m.model_version}</small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : rows.length === 0 ? (
                <p className="an-muted rf-empty">
                  {k === "official" ? (isAdmin ? t("등록된 품종사 기준표가 없습니다. 품종사 관리 가이드 PDF를 올려 등록하세요.") : t("등록된 품종사 기준표가 없습니다."))
                    : k === "data" ? t("아직 계산된 기준이 없습니다. 주령마다 계군 3개 이상 기록이 쌓이면 매일 자동으로 계산합니다.")
                    : t("아직 학습한 농장이 없습니다. 출하 끝난 사이클이 2개 이상 쌓인 농장부터 매일 학습합니다.")}
                </p>
              ) : (
                <ul className="rf-rows">
                  {rows.map((r) => (
                    <li key={r.id} className={`${sel?.id === r.id ? "is-sel" : ""}${r.active ? "" : " is-off"}`}>
                      <button type="button" className="rf-row" onClick={() => open(r.id)}>
                        <strong>{r.name}{r.shared && mode === "consultancy" && <span className="ad-badge">{t("공용")}</span>}{!r.active && <span className="ad-badge s-inactive">{t("사용 안 함")}</span>}</strong>
                        <small>{r.source}</small>
                        <small className="rf-meta">
                          {r.breed ? t("품종 {b}", { b: r.breed }) : t("품종 구분 없음")}
                          {r.weeks ? ` · ${t("{a}~{b}주령", { a: Math.floor(r.weeks[0]), b: Math.floor(r.weeks[1]) })}` : ""}
                          {r.metrics?.length ? ` · ${r.metrics.map((m) => t(list?.metrics[m]?.label ?? m)).join(", ")}` : ""}
                          {r.computed_at ? ` · ${t("계산 {d}", { d: fmtTime(r.computed_at) })}` : ""}
                        </small>
                      </button>
                      {canEdit(r) && (
                        <button type="button" className="ad-btn rf-toggle" onClick={() => toggle(r)}>{r.active ? t("끄기") : t("켜기")}</button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )))}
        </div>

        <section className="an-card rf-detail">
          {!sel ? (
            <p className="an-muted rf-empty">{t("왼쪽에서 기준을 고르면 주령별 곡선과 출처를 보여 줍니다.")}</p>
          ) : (
            <>
              <h2>{sel.name}</h2>
              <dl className="rf-src">
                <dt>{t("종류")}</dt><dd>{t(sel.kind_label)}</dd>
                {sel.kind === "official" && <>
                  <dt>{t("출처")}</dt><dd>{sel.source_url ? <a href={sel.source_url} target="_blank" rel="noreferrer">{sel.source_title}</a> : sel.source_title}</dd>
                  <dt>{t("발행")}</dt><dd>{sel.source_date ?? "–"}</dd>
                  <dt>{t("받은 날")}</dt><dd>{sel.retrieved_on ?? "–"}</dd>
                  <dt>{t("등록일")}</dt><dd>{fmtTime(sel.created_at ?? null)}</dd>
                  {sel.source_file && <><dt>{t("파일")}</dt><dd title={sel.source_sha256 ?? ""}>{sel.source_file}</dd></>}
                  {sel.source_note && <><dt>{t("메모")}</dt><dd>{sel.source_note}</dd></>}
                </>}
                {sel.kind === "data" && <>
                  <dt>{t("계산 방법")}</dt><dd>{sel.method}</dd>
                  <dt>{t("계군 수")}</dt><dd>{sel.sample_flocks ?? "–"}</dd>
                  <dt>{t("계산 시각")}</dt><dd>{fmtTime(sel.computed_at)}</dd>
                </>}
                {sel.kind === "model" && <>
                  <dt>{t("모델 버전")}</dt><dd>{sel.model_version ?? "–"}</dd>
                  <dt>{t("학습 방법")}</dt><dd>{sel.method}</dd>
                  {sel.model_stats && <><dt>{t("지표별 검증")}</dt><dd>
                    {Object.entries(sel.model_stats.metrics).filter(([, v]) => v.mae != null).map(([mk, v]) => (
                      <div key={mk}>{t(list?.metrics[mk]?.label ?? mk)}: ±{v.mae!.toFixed(2)} ({t("전체 곡선")} ±{v.mae_base!.toFixed(2)}) · {v.used ? t("농장 차이 반영") : t("전체 곡선 그대로")}</div>
                    ))}
                  </dd></>}
                </>}
                <dt>{t("품종")}</dt><dd>{sel.breed ?? t("구분 없음")}{sel.breed_aliases?.length ? ` (${sel.breed_aliases.join(", ")})` : ""}</dd>
              </dl>
              {sel.metrics && sel.metrics.length > 1 && (
                <div className="rf-metrics" role="tablist">
                  {sel.metrics.map((m) => (
                    <button key={m} type="button" role="tab" aria-selected={metric === m} className={metric === m ? "on" : ""} onClick={() => setMetric(m)}>
                      {metricLabel(m)}
                    </button>
                  ))}
                </div>
              )}
              {chart.pts.length > 0 ? (
                <>
                  <LineChart dates={chart.labels} series={chart.series} height={260} fmtDate={(d) => t("{n}주", { n: d })}
                    unit={list?.metrics[metric]?.unit ?? ""} label={metricLabel(metric)} />
                  <details className="rf-table">
                    <summary>{t("값 표로 보기 ({n}개 주령)", { n: chart.pts.length })}</summary>
                    <table className="ad-table">
                      <thead><tr><th>{t("주령")}</th><th className="num">{t("가운데")}</th><th className="num">{t("하한")}</th><th className="num">{t("상한")}</th>{sel.kind === "data" && <th className="num">{t("계군 수")}</th>}</tr></thead>
                      <tbody>
                        {chart.pts.map((p: RefPoint) => (
                          <tr key={p.week}><td>{Math.floor(p.week)}</td><td className="num">{p.value}</td><td className="num">{p.low ?? "–"}</td><td className="num">{p.high ?? "–"}</td>{sel.kind === "data" && <td className="num">{p.n ?? "–"}</td>}</tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              ) : <p className="an-muted">{t("이 지표의 값이 없습니다.")}</p>}
            </>
          )}
        </section>
      </div>

      {adding && (
        <div className="ad-drawer-bg" onClick={() => setAdding(false)}>
          <form className="ad-drawer ad-drawer-wide" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2>{t("품종사 기준표 등록")}</h2>
            <ol className="rf-steps">
              <li>
                {t("품종사 관리 가이드 PDF를 그대로 올립니다. 산란기 성적표를 읽고 스스로 검산합니다 (지금은 하이라인 형식).")}
              </li>
              <li>
                {t("PDF 형식이 다르면 양식에 옮겨 적어 올립니다.")}{" "}
                <button type="button" className="ad-btn" onClick={() => refApi.template(token).catch((e) => setFormErr((e as Error).message))}>{t("양식 내려받기")}</button>
              </li>
              <li>
                <input type="file" accept=".pdf,.xlsx" onChange={(e) => onFile(e.target.files?.[0])} />
              </li>
            </ol>
            {preview && (
              <p className="rf-preview">
                {t("{n}개 값을 읽었습니다: {list}", { n: preview.points.length, list: preview.metrics.map((m) => t(list?.metrics[m]?.label ?? m)).join(", ") })}
                {preview.checks && <small>{t("{a}~{b}주령 {r}줄 · 쪽 {p} · 누적 산란수 검산 {ok}/{all} 맞음", {
                  a: preview.checks.weeks[0], b: preview.checks.weeks[1], r: preview.checks.rows, p: preview.checks.pages.join(", "),
                  ok: preview.checks.hen_day_sum_ok, all: preview.checks.hen_day_sum_total })}</small>}
                {preview.ignored_columns.length > 0 && <small>{t("읽지 않은 칸: {list}", { list: preview.ignored_columns.join(", ") })}</small>}
              </p>
            )}
            <div className="rf-form">
              <label>{t("이름")}<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={160} placeholder={t("예: 하이라인 브라운 상업용 기준")} /></label>
              <label>{t("품종")}<input value={draft.breed} onChange={(e) => setDraft({ ...draft, breed: e.target.value })} required maxLength={80} placeholder={t("계군에 적는 품종 이름")} /></label>
              <label className="rf-wide">{t("같은 품종의 다른 이름 (쉼표로)")}<input value={draft.aliases} onChange={(e) => setDraft({ ...draft, aliases: e.target.value })} placeholder={t("예: Hy-Line Brown, 하이라인")} /></label>
              <label className="rf-wide">{t("출처 문서명")}<input value={draft.source_title} onChange={(e) => setDraft({ ...draft, source_title: e.target.value })} required minLength={2} maxLength={300} placeholder={t("기준표가 실린 문서 제목")} /></label>
              <label>{t("발행 (연-월)")}<input value={draft.source_date} onChange={(e) => setDraft({ ...draft, source_date: e.target.value })} required pattern="\d{4}(-\d{2})?" placeholder="2024-01" /></label>
              <label>{t("문서를 받은 날")}<input type="date" value={draft.retrieved_on} onChange={(e) => setDraft({ ...draft, retrieved_on: e.target.value })} required /></label>
              <label>{t("문서 주소 (있으면)")}<input type="url" value={draft.source_url} onChange={(e) => setDraft({ ...draft, source_url: e.target.value })} maxLength={500} /></label>
              <label className="rf-wide">{t("메모 (쪽·표 번호 등)")}<input value={draft.source_note} onChange={(e) => setDraft({ ...draft, source_note: e.target.value })} maxLength={300} /></label>
            </div>
            {formErr && <p className="an-error">{formErr}</p>}
            <div className="an-actions">
              <button type="button" onClick={() => setAdding(false)}>{t("취소")}</button>
              <button type="submit" className="an-primary" disabled={busy || !preview}>{t("등록")}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
