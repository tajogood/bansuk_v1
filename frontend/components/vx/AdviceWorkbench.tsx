"use client";

/* 백신프로그램 추천: 계군(또는 다음 입추 계획)을 고르면 근거(유행·혈청·농장 특성)와 규칙별 제안을 보여 주고,
   고른 제안을 반영한 일정을 미리 본 뒤 새 버전으로 만든다 (계군에 바로 적용 가능). */
import { ageOf } from "@/lib/format";
import { Tip } from "@/components/help/Help";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, vaccinesApi } from "@/lib/api";
import { k, useLang, useT } from "@/lib/i18n";
import type { Advice, AdviceItem, AdviceSignal, AdviceSuggestion, DiffRow, PlanTarget, ProgramSummary, Validation } from "@/lib/types";
import { ageWeeks } from "@/lib/vaccines";
import ProgramSheet from "./ProgramSheet";
import { useProgramView } from "./programView";
import ProgramTimeline from "./ProgramTimeline";
import { DiffChips, RuleTag, ScheduleTable, ValidationList, fmtDate } from "./parts";

const SOURCE: Record<string, { label: string; icon: string }> = {
  epidemic: { label: k("진단 데이터"), icon: "M4 20V4M4 20h16M8 16l4-5 3 3 5-7" },
  manual: { label: k("수의사 등록"), icon: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4" },
  lab: { label: k("혈청 검사"), icon: "M8 3v7l-4 9a2 2 0 0 0 1.8 3h12.4a2 2 0 0 0 1.8-3l-4-9V3M6 3h12" },
  profile: { label: k("농장 특성"), icon: "M3 21V10l6-4 6 4v11M15 21V13l3-2 3 2v8M2 21h20" },
};
const LEVEL: Record<string, string> = {
  flock: k("이 계군"), farm: k("이 농장"), region: k("같은 지역"), all: k("전체 농장"), national: k("국내"), profile: k("농장 특성"),
};
const SEV: Record<string, string> = { high: k("중요"), medium: k("권장"), info: k("메모") };

function plusDays(iso: string, n: number) {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function AdviceWorkbench({
  token,
  programs,
  initFlock,
  onCreated,
}: {
  token: string;
  programs: ProgramSummary[];
  initFlock?: number | null;
  onCreated: (programId: number, msg: string) => void;
}) {
  const t = useT();
  const lang = useLang();
  const [targets, setTargets] = useState<PlanTarget[]>([]);
  const [mode, setMode] = useState<"flock" | "plan">("flock");
  const [flockId, setFlockId] = useState<number | null>(initFlock ?? null);
  const [farmId, setFarmId] = useState<number | null>(null);
  const [planDate, setPlanDate] = useState("");
  const [programId, setProgramId] = useState<number | null>(null);
  const [data, setData] = useState<Advice | null>(null);
  const [loading, setLoading] = useState(false);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ items: AdviceItem[]; validation: Validation[]; diff: DiffRow[] } | null>(null);
  const [showInfo, setShowInfo] = useState(true);
  const [view, setView] = useProgramView();
  const [reason, setReason] = useState("");
  const [newName, setNewName] = useState("");
  const [assign, setAssign] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    vaccinesApi
      .targets(token)
      .then((r) => {
        setTargets(r.farms);
        if (!initFlock) {
          const rear = r.farms.flatMap((f) => f.flocks).find((f) => f.house_kind === "rearing") ?? r.farms[0]?.flocks[0];
          if (rear) setFlockId(rear.id);
        }
        if (r.farms[0]) setFarmId(r.farms[0].farm.id);
      })
      .catch(() => {});
  }, [token, initFlock]);

  useEffect(() => {
    if (data?.context.today && !planDate) setPlanDate(plusDays(data.context.today, 14));
  }, [data, planDate]);

  // 근거·제안 불러오기
  useEffect(() => {
    if (mode === "flock" && !flockId) return;
    if (mode === "plan" && !farmId) return;
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    const q = mode === "flock" ? { flock_id: flockId!, program_id: programId ?? undefined } : { farm_id: farmId!, program_id: programId ?? undefined, as_of: planDate || undefined };
    vaccinesApi
      .advice(token, q)
      .then((d) => {
        if (my !== seq.current) return;
        setData(d);
        setAccepted(new Set(d.suggestions.filter((s) => s.applicable && !s.missing_vaccine && s.severity !== "info").map((s) => s.id)));
        if (!programId && d.context.program) setProgramId(d.context.program.id);
      })
      .catch((e) => my === seq.current && setError((e as Error).message))
      .finally(() => my === seq.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, mode, flockId, farmId, planDate, programId, lang]);

  // 고른 제안을 반영한 일정 미리보기
  useEffect(() => {
    if (!data) return;
    const body = {
      accepted: [...accepted],
      program_id: data.context.program?.id,
      ...(mode === "flock" ? { flock_id: flockId! } : { farm_id: farmId!, as_of: planDate || undefined }),
    };
    if (!accepted.size) {
      setPreview(null);
      return;
    }
    const h = window.setTimeout(() => {
      vaccinesApi.advicePreview(token, body).then(setPreview).catch(() => setPreview(null));
    }, 200);
    return () => window.clearTimeout(h);
  }, [accepted, data, token, mode, flockId, farmId, planDate]);

  const sigByCode = useMemo(() => new Map((data?.signals ?? []).map((s) => [s.code, s])), [data]);
  const usedBy = useMemo(() => {
    const m = new Map<string, Set<string>>();
    (data?.suggestions ?? []).forEach((s) => s.evidence.forEach((c) => m.set(c, new Set([...(m.get(c) ?? []), s.rule]))));
    return m;
  }, [data]);

  const toggle = (id: string) => {
    const n = new Set(accepted);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setAccepted(n);
  };

  const ctx = data?.context;
  const items = preview?.items ?? data?.items ?? [];
  const validation = preview?.validation ?? data?.validation ?? [];
  const diff = preview?.diff ?? [];
  const suggestions = (data?.suggestions ?? []).filter((s) => showInfo || s.severity !== "info");
  const usable = (data?.suggestions ?? []).filter((s) => s.applicable && !s.missing_vaccine);
  const past = (data?.suggestions ?? []).filter((s) => !s.applicable);
  const nextVersion = ctx?.program ? Math.max(...programs.filter((p) => p.name === ctx.program!.name).map((p) => p.version), ctx.program.version) + 1 : 1;

  const create = async () => {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const r = await vaccinesApi.adviceApply(token, {
        accepted: [...accepted],
        program_id: ctx?.program?.id,
        ...(mode === "flock" ? { flock_id: flockId!, assign } : { farm_id: farmId!, as_of: planDate || undefined, assign: false }),
        reason: reason.trim() || null,
        name: ctx?.program ? null : newName.trim() || null,
      });
      setReason("");
      onCreated(
        r.program.id,
        r.assigned ? t("{label}을 만들어 계군에 적용했습니다", { label: r.program.label }) : t("{label}을 만들었습니다", { label: r.program.label }),
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ad-wb">
      <section className="panel ad-target">
        <div className="ad-target-row">
          <div className="seg" role="group" aria-label={t("추천 대상")}>
            <button type="button" aria-pressed={mode === "flock"} onClick={() => setMode("flock")}>
              {t("진행 중 계군")}
            </button>
            <button type="button" aria-pressed={mode === "plan"} onClick={() => setMode("plan")}>
              {t("다음 입추 계획")}
            </button>
          </div>
          {mode === "flock" ? (
            <label className="ad-field ad-grow">
              <span>{t("계군")}</span>
              <select value={flockId ?? ""} onChange={(e) => { setFlockId(Number(e.target.value)); setProgramId(null); }}>
                {targets.map((f) => (
                  <optgroup key={f.farm.id} label={f.farm.name}>
                    {f.flocks.map((fl) => (
                      <option key={fl.id} value={fl.id}>
                        {[fl.house, fl.house_kind === "rearing" ? t("육성동") : t("산란동"), fl.code ?? fl.name, ageOf(fl.age_days)].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label className="ad-field ad-grow">
                <span>{t("농장")}</span>
                <select value={farmId ?? ""} onChange={(e) => setFarmId(Number(e.target.value))}>
                  {targets.map((f) => (
                    <option key={f.farm.id} value={f.farm.id}>
                      {f.farm.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ad-field">
                <span>{t("입추 예정일")}</span>
                <input type="date" value={planDate} onChange={(e) => setPlanDate(e.target.value)} />
              </label>
            </>
          )}
          <label className="ad-field ad-grow">
            <span>{t("기준 프로그램")}<Tip text={t("다음 입추 계군에 쓸 프로그램의 출발점. 제안을 반영하면 이 프로그램의 새 버전이 만들어집니다.")} /></span>
            <select value={programId ?? ""} onChange={(e) => setProgramId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t("고르세요")}</option>
              {programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.status === "draft" ? ` (${t("초안")})` : p.active ? "" : ` (${t("사용 안 함")})`}
                </option>
              ))}
            </select>
          </label>
        </div>
        {ctx && (
          <div className="ad-ctx">
            {ctx.farm && <span className="ad-chip">{ctx.farm.name}{ctx.farm.region ? ` · ${ctx.farm.region}` : ""}</span>}
            {ctx.flock && (
              <>
                <span className={`ad-chip ${ctx.flock.house_kind === "rearing" ? "is-rear" : "is-lay"}`}>
                  {ctx.flock.house} · {ctx.flock.house_kind === "rearing" ? t("육성동") : t("산란동")}
                </span>
                <span className="ad-chip">{t("입추 {d}", { d: fmtDate(ctx.flock.placed_on) })} · {ctx.flock.placed_count.toLocaleString()}{t("수")}</span>
                <span className="ad-chip is-strong">
                  {t("오늘 {d}일령", { d: ctx.current_age ?? 0 })} · {ageWeeks(ctx.current_age ?? 0)}
                </span>
              </>
            )}
            {!ctx.flock && <span className="ad-chip is-strong">{t("입추 예정 {d}", { d: fmtDate(ctx.as_of) })}</span>}
            {ctx.program ? <span className="ad-chip">{t("지금 프로그램 {p}", { p: ctx.program.label })}</span> : <span className="ad-chip is-warn">{t("적용한 프로그램이 없습니다.")}</span>}
          </div>
        )}
      </section>

      {error && <p className="warn warn-error">{error}</p>}
      {!data ? (
        <p className="cs-muted">{loading ? t("불러오는 중") : t("계군을 고르세요")}</p>
      ) : (
        <div className={`ad-grid${loading ? " is-loading" : ""}`}>
          <section className="panel ad-signals">
            <div className="panel-head">
              <h2>{t("근거")}<Tip term="signal" /></h2>
              <span className="cs-muted">{t("{n}건", { n: data.signals.length })}</span>
            </div>
            {data.signals.length === 0 && <p className="cs-empty">{t("지금 반영할 상황이 없습니다. 기준 프로그램을 그대로 써도 됩니다.")}</p>}
            <ul className="ad-siglist">
              {data.signals.map((s: AdviceSignal) => {
                const rules = usedBy.get(s.code);
                return (
                  <li key={s.code} className={`src-${s.source}${rules ? " is-used" : ""}`}>
                    <span className="ad-sigicon" aria-hidden>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d={SOURCE[s.source]?.icon} />
                      </svg>
                    </span>
                    <div>
                      <strong>{s.title}</strong>
                      <span className="ad-siglevel">
                        {s.source === "profile" ? t(SOURCE.profile.label) : `${t(SOURCE[s.source]?.label ?? "")} · ${t(LEVEL[s.level] ?? s.level)}`}
                      </span>
                      {s.detail && <span className="ad-sigdetail">{s.detail}</span>}
                    </div>
                    {rules && (
                      <span className="ad-sigrules">
                        {[...rules].map((r) => (
                          <RuleTag key={r} rule={r} />
                        ))}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="panel ad-sugs">
            <div className="panel-head">
              <h2>{t("제안")}</h2>
              <div className="ad-sughead">
                <span className="cs-muted">{t("적용 가능 {a}건 · 지난 일령 {b}건", { a: usable.length, b: past.length })}</span>
                <label className="vx-toggle ad-mini">
                  <input type="checkbox" checked={showInfo} onChange={(e) => setShowInfo(e.target.checked)} />
                  {t("메모 제안도 보기")}
                </label>
              </div>
            </div>
            {suggestions.length === 0 && <p className="cs-empty">{t("규칙에 걸리는 변경이 없습니다.")}</p>}
            <ul className="ad-suglist">
              {suggestions.map((s: AdviceSuggestion) => {
                const disabled = !s.applicable || !!s.missing_vaccine;
                const on = accepted.has(s.id) && !disabled;
                return (
                  <li key={s.id} className={`sev-${s.severity}${on ? " is-on" : ""}${disabled ? " is-off" : ""}`}>
                    <label>
                      <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(s.id)} />
                      <span className="ad-sugbody">
                        <span className="ad-sugtop">
                          <RuleTag rule={s.rule} />
                          <span className={`ad-sev sv-${s.severity}`}>{t(SEV[s.severity])}</span>
                          <strong>{s.title}</strong>
                        </span>
                        <span className="ad-reason">{s.reason}</span>
                        {s.action.vaccine && (s.action.type === "add" || s.action.type === "replace") && (
                          <span className="ad-vac">→ {s.action.vaccine}</span>
                        )}
                        {s.evidence.length > 0 && (
                          <span className="ad-ev">
                            {s.evidence.map((c) => (
                              <span key={c}>{sigByCode.get(c)?.title ?? c}</span>
                            ))}
                          </span>
                        )}
                        {!s.applicable && <span className="ad-past">{t("이미 지난 일령입니다. 다음 입추 계군 프로그램에 반영하세요.")}</span>}
                        {s.missing_vaccine && <span className="ad-missing">{s.missing_vaccine}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="panel ad-preview">
            <div className="panel-head">
              <div>
                <h2>{accepted.size ? t("반영한 일정 미리보기") : t("지금 일정")}</h2>
                <span className="cs-muted">
                  {accepted.size ? t("고른 제안 {n}건 반영 · 바뀐 곳은 테두리로 표시", { n: accepted.size }) : ctx?.program?.label}
                </span>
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
            {view === "timeline" ? (
              <ProgramTimeline items={items} diff={diff} currentAge={ctx?.current_age ?? null} validation={validation} />
            ) : view === "sheet" ? (
              <ProgramSheet title={ctx?.program?.name ?? t("새 프로그램")} version={accepted.size ? t("제안 {n}건 반영 (저장 전)", { n: accepted.size }) : ctx?.program ? `v${ctx.program.version}` : undefined}
                items={items} diff={diff} placedOn={ctx?.flock?.placed_on ?? ctx?.as_of} fileName={ctx?.program?.label ?? "program"} />
            ) : (
              <ScheduleTable items={items} diff={diff} placedOn={ctx?.flock?.placed_on ?? ctx?.as_of} />
            )}
            <DiffChips diff={diff} />
            <h3 className="ad-h3">{t("프로그램 점검")}</h3>
            <ValidationList list={validation} empty={t("매뉴얼 원칙에 어긋나는 곳이 없습니다")} />
          </section>

          <section className="panel ad-commit">
            <div className="ad-commit-sum">
              <strong>
                {ctx?.program ? t("{name} v{v} 새 버전", { name: ctx.program.name, v: nextVersion }) : t("새 프로그램")}
              </strong>
              <span className="cs-muted">{t("고른 제안 {n}건이 변경 기록에 근거와 함께 남습니다", { n: accepted.size })}</span>
            </div>
            {!ctx?.program && (
              <input className="ad-input" placeholder={t("새 프로그램 이름")} value={newName} onChange={(e) => setNewName(e.target.value)} />
            )}
            <input
              className="ad-input ad-grow"
              placeholder={t("수의사 판단·추가 사유 (선택, 예: 부화장 병력 반영)")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            {mode === "flock" && ctx?.flock && (
              <label className="vx-toggle ad-mini">
                <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} />
                {t("이 계군에 바로 적용 (오늘부터)")}
              </label>
            )}
            <button type="button" className="btn-primary" disabled={busy || (!accepted.size && !reason.trim())} onClick={create}>
              {busy ? t("만드는 중") : t("새 버전 만들기")}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
