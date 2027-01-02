"use client";

import { Tip } from "@/components/help/Help";
import { useCallback, useEffect, useState } from "react";
import LangToggle from "@/components/LangToggle";
import NotificationBell from "@/components/NotificationBell";
import { loadSession, vaccinesApi } from "@/lib/api";
import { label } from "@/lib/cases";
import { num, ageOf } from "@/lib/format";
import { tr, useLang, useT } from "@/lib/i18n";
import type { FlockVaccination, ProgramSummary, ScheduleRow, Session, VaccineItem } from "@/lib/types";
import { ROUTES, SCHEDULE_STATUS, ageWeeks, diseasesText } from "@/lib/vaccines";
import "../cases.css";
import "../flocks.css";
import "../vaccines.css";
import "../vx-advice.css";

function todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function RecordSheet({
  token,
  data,
  row,
  vaccines,
  onDone,
  onClose,
}: {
  token: string;
  data: FlockVaccination;
  row: ScheduleRow | null;
  vaccines: VaccineItem[];
  onDone: (d: FlockVaccination) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [date, setDate] = useState(row && row.planned < todayLocal() ? todayLocal() : row?.planned ?? todayLocal());
  const [vaccineId, setVaccineId] = useState<number | "">(row?.vaccine?.id ?? vaccines[0]?.id ?? "");
  const [route, setRoute] = useState(row?.route ?? "");
  const [birds, setBirds] = useState("");
  const [lot, setLot] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(
        await vaccinesApi.record(token, data.flock.id, {
          date,
          vaccine_id: Number(vaccineId),
          route: route || null,
          birds: birds ? Number(birds) : null,
          lot: lot || null,
          program_item_id: row && row.item_id > 0 ? row.item_id : null,
          planned_id: row?.planned_id ?? null,
          note: note || null,
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <form className="fl-sheet" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{row ? t("{age} 접종 기록", { age: ageWeeks(row.age_days) }) : t("프로그램 밖 접종 기록")}</h2>
        {row && <p className="cs-muted">{t("예정일 {d}", { d: row.planned })}</p>}
        <label>
          {t("접종일")}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label>
          {t("백신")}
          <select value={vaccineId} onChange={(e) => setVaccineId(Number(e.target.value))} required>
            {vaccines.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("접종 경로")}
          <select value={route} onChange={(e) => setRoute(e.target.value)}>
            <option value="">{t("백신 기본 경로")}</option>
            {ROUTES.map((r) => (
              <option key={r.code} value={r.code}>
                {tr(r.label)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("접종 수수 (선택)")}
          <input inputMode="numeric" value={birds} onChange={(e) => setBirds(e.target.value.replace(/\D/g, ""))} />
        </label>
        <label>
          {t("로트 번호 (선택)")}
          <input value={lot} onChange={(e) => setLot(e.target.value)} />
        </label>
        <label>
          {t("메모 (선택)")}
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="warn warn-error">{error}</p>}
        <div className="cs-actions">
          <button type="button" onClick={onClose}>
            {t("취소")}
          </button>
          <button type="submit" className="cs-primary" disabled={busy || !vaccineId}>
            {busy ? t("저장 중") : t("접종 기록 저장")}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function VaccinationPage() {
  const t = useT();
  const lang = useLang();
  // 어느 화면에서 들어왔는지 보고 돌아가기 버튼 이름·위치를 정한다
  const [backTo, setBackTo] = useState<{ href: string | null; label: string | null }>({ href: null, label: null });
  useEffect(() => {
    try {
      const r = document.referrer ? new URL(document.referrer) : null;
      if (!r || r.origin !== window.location.origin) return;
      const p = r.pathname;
      const label = p.startsWith("/vaccines")
        ? t("백신 프로그램·접종")
        : p.startsWith("/flocks")
          ? t("계군 관리")
          : p === "/" && r.search.includes("farm=")
            ? t("농장 현황")
            : p === "/"
              ? t("전체 농장 현황")
              : null;
      if (label) setBackTo({ href: r.pathname + r.search, label });
    } catch {
      /* 무시 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [session, setSession] = useState<Session | null>(null);
  const [flockId, setFlockId] = useState<number | null>(null);
  const [data, setData] = useState<FlockVaccination | null>(null);
  const [programs, setPrograms] = useState<ProgramSummary[]>([]);
  const [vaccines, setVaccines] = useState<VaccineItem[]>([]);
  const [sheet, setSheet] = useState<{ row: ScheduleRow | null } | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [pick, setPick] = useState<number | "" | "none">(""); // none: 적용 안 함
  const [from, setFrom] = useState(todayLocal());
  const [reason, setReason] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advice, setAdvice] = useState<{ n: number; high: number } | null>(null);
  useEffect(() => {
    if (!session || !data?.can_edit || data.flock.status === "closed") return;
    vaccinesApi
      .advice(session.token, { flock_id: data.flock.id })
      .then((r) => {
        const ok = r.suggestions.filter((x) => x.applicable && !x.missing_vaccine && x.severity !== "info");
        setAdvice({ n: ok.length, high: ok.filter((x) => x.severity === "high").length });
      })
      .catch(() => setAdvice(null));
  }, [session, data?.can_edit, data?.flock.id, data?.flock.status, data?.current?.program_id]);
  const [toast, setToast] = useState<string | null>(null);
  const [parsed, setParsed] = useState(false);

  useEffect(() => {
    setSession(loadSession());
    setFlockId(Number(new URLSearchParams(window.location.search).get("flock")) || null);
    setParsed(true);
  }, []);
  const load = useCallback(() => {
    if (!session || !flockId) return;
    vaccinesApi
      .flock(session.token, flockId)
      .then((d) => {
        setData(d);
        if (d.can_edit) {
          vaccinesApi.programs(session.token).then((r) => setPrograms(r.programs.filter((p) => p.active))).catch(() => {});
          vaccinesApi.vaccines(session.token).then((r) => setVaccines(r.vaccines.filter((v) => v.active))).catch(() => {});
        }
      })
      .catch((e) => setError(e.message));
  }, [session, flockId]);
  useEffect(() => load(), [load, lang]);

  const flash = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(null), 2400);
  };

  if (!session) return null;
  const d = data;
  const counts = d ? { overdue: d.schedule.filter((s) => s.status === "overdue").length, due: d.schedule.filter((s) => s.status === "due").length } : null;
  const rows = d ? d.schedule.filter((s) => showDone || s.status !== "done") : [];

  return (
    <main className="cs-wrap">
      <header className="cs-head">
        <a
          href={backTo.href ?? (d ? `/flocks/?farm=${d.flock.farm?.id ?? ""}` : "/flocks/")}
          className="cs-back"
          onClick={(e) => {
            // 들어온 화면(접종 일정판, 농장 현황 등)으로 그대로 돌아간다
            if (backTo.href && window.history.length > 1) {
              e.preventDefault();
              window.history.back();
            }
          }}
        >
          ‹ {backTo.label ?? t("계군 관리")}
        </a>
        <h1>{t("백신 접종")}</h1>
        <span className="cs-spacer" />
        <LangToggle />
        <NotificationBell token={session.token} />
      </header>
      <div className="cs-body vx-body">
        {error && <p className="warn warn-error">{error}</p>}
        {parsed && !flockId ? (
          <p className="cs-muted">
            {t("접종을 기록할 계군을 먼저 골라 주세요.")} <a href="/flocks/">{t("계군 관리로 가기")}</a>
          </p>
        ) : !d ? (
          <p className="cs-muted">{t("불러오는 중")}</p>
        ) : (
          <>
            <section className="vx-head">
              <p className="cs-muted">
                {d.flock.farm?.name} · {d.flock.code ?? d.flock.name ?? t("{d} 입추", { d: d.flock.placed_on })} · {num(d.flock.placed_count)}
                {t("수")}
              </p>
              <h2>{ageOf(d.flock.age_days)}</h2>
              <div className="vx-program">
                <span>{t("백신 프로그램")}<Tip term="program_version" /></span>
                <strong>{d.current?.label ?? (d.origin ? t("육성 때 {p} 적용", { p: d.origin.label }) : d.current ? t("적용 안 함") : t("기록 없음"))}</strong>
                {d.current?.label && <small className="cs-muted">{t("{d}부터", { d: d.current.from })}</small>}
                {d.can_edit && (
                  <button type="button" className="link-btn" onClick={() => setAssignOpen(!assignOpen)}>
                    {d.current?.label ? t("프로그램 바꾸기") : t("프로그램 적용")}
                  </button>
                )}
              </div>
              {d.can_edit && advice && advice.n > 0 && (
                <a className="vx-advice-link" href={`/vaccines/?tab=advice&flock=${d.flock.id}`}>
                  <strong>{t("백신프로그램 변경 제안 {n}건", { n: advice.n })}</strong>
                  <span>{advice.high ? t("중요 {n}건 · 유행 질병·혈청 결과·농장 특성 기준", { n: advice.high }) : t("유행 질병·혈청 결과·농장 특성 기준")}</span>
                  <em>{t("추천 보기")} ›</em>
                </a>
              )}
              {counts && (counts.overdue > 0 || counts.due > 0) && (
                <p className={counts.overdue ? "warn warn-error" : "warn"}>
                  {counts.overdue ? t("밀린 접종 {n}건", { n: counts.overdue }) : ""}
                  {counts.overdue && counts.due ? " · " : ""}
                  {counts.due ? t("이번 주 접종 {n}건", { n: counts.due }) : ""}
                </p>
              )}
            </section>

            {assignOpen && d.can_edit && (
              <section className="cs-box">
                <h3>{t("프로그램 적용·변경")}</h3>
                <label>
                  {t("프로그램")}
                  <select value={pick} onChange={(e) => setPick(e.target.value === "none" || !e.target.value ? (e.target.value as "" | "none") : Number(e.target.value))}>
                    <option value="">{t("고르세요")}</option>
                    {programs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                    <option value="none">{d.current?.label ? t("프로그램 중단") : t("적용 안 함")}</option>
                  </select>
                </label>
                <label>
                  {t("적용일")}
                  <input type="date" value={from} min={d.flock.placed_on} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <textarea rows={2} placeholder={t("바꾸는 이유 (예: 지역 IB 유행으로 사독 앞당김)")} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="cs-actions">
                  <button type="button" onClick={() => setAssignOpen(false)}>
                    {t("취소")}
                  </button>
                  <button
                    type="button"
                    className="cs-primary"
                    disabled={pick === ""}
                    onClick={async () => {
                      try {
                        setData(await vaccinesApi.assign(session.token, d.flock.id, { program_id: pick === "none" ? null : Number(pick), from_date: from, reason: reason || null }));
                        setAssignOpen(false);
                        setReason("");
                        flash(t("프로그램을 저장했습니다"));
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    {t("저장")}
                  </button>
                </div>
              </section>
            )}

            <section className="cs-sec">
              <div className="cs-sec-head">
                <h2>{t("접종 일정")}</h2>
                <label className="vx-toggle">
                  <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
                  {t("완료한 것도 보기")}
                </label>
              </div>
              {d.schedule.length === 0 ? (
                <p className="cs-muted">{t("적용한 프로그램이나 잡은 일정이 없습니다.")}</p>
              ) : (
                <ul className="vx-schedule">
                  {rows.map((s) => (
                    <li key={s.item_id} className={`st-${s.status}`}>
                      <div className="vx-when">
                        <strong>{ageWeeks(s.age_days)}</strong>
                        <span>{s.planned}</span>
                      </div>
                      <div className="vx-what">
                        <strong>
                          {s.vaccine?.name}
                          {s.planned_id && <span className="vx-oneoff">{t("개별 일정")}</span>}
                        </strong>
                        <span className="cs-muted">
                          {s.vaccine ? diseasesText(s.vaccine.components) : ""}
                          {s.route ? ` · ${label(ROUTES, s.route)}` : ""}
                          {s.dose ? ` · ${s.dose}` : ""}
                          {s.mix_group ? ` · ${t("묶음 {g}", { g: s.mix_group })}` : ""}
                          {s.note ? ` · ${s.note}` : ""}
                        </span>
                        {s.optional && <span className="vx-cond">{t("조건부: {c}", { c: s.condition || t("조건 미기재") })}</span>}
                        {s.done && <span className="cs-muted">{t("{d} 접종", { d: s.done.date })}{s.done.lot ? ` · ${t("로트")} ${s.done.lot}` : ""}</span>}
                      </div>
                      <div className="vx-state">
                        <span className={`vx-badge vb-${s.status}`}>{t(SCHEDULE_STATUS[s.status])}</span>
                        {d.can_edit && s.status !== "done" && (
                          <button type="button" className="vx-do" onClick={() => setSheet({ row: s })}>
                            {t("접종함")}
                          </button>
                        )}
                        {d.can_edit && s.planned_id && s.status !== "done" && (
                          <button
                            type="button"
                            className="vx-del"
                            onClick={async () => {
                              if (!window.confirm(t("{d} {v} 일정을 지울까요? 되돌릴 수 없습니다.", { d: s.planned, v: s.vaccine?.name ?? "" }))) return;
                              try {
                                await vaccinesApi.removePlan(session!.token, s.planned_id!);
                                setData(await vaccinesApi.flock(session!.token, d.flock.id));
                              } catch (err) {
                                setError((err as Error).message);
                              }
                            }}
                          >
                            {t("일정 삭제")}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                  {rows.length === 0 && <li className="cs-muted">{t("남은 접종이 없습니다.")}</li>}
                </ul>
              )}
            </section>

            <section className="cs-sec">
              <div className="cs-sec-head">
                <h2>{t("접종 기록")}</h2>
                {d.can_edit && (
                  <button type="button" onClick={() => setSheet({ row: null })}>
                    {t("프로그램 밖 접종 추가")}
                  </button>
                )}
              </div>
              {d.vaccinations.length === 0 ? (
                <p className="cs-muted">{t("아직 접종 기록이 없습니다.")}</p>
              ) : (
                <table className="cs-table vx-records">
                  <tbody>
                    {d.vaccinations.map((v) => (
                      <tr key={v.id}>
                        <th>{v.date}</th>
                        <td>
                          <strong>{v.vaccine?.name}</strong>
                          <span className="cs-muted">
                            {v.route ? label(ROUTES, v.route) : ""}
                            {v.birds ? ` · ${num(v.birds)}${t("수")}` : ""}
                            {v.lot ? ` · ${t("로트")} ${v.lot}` : ""}
                            {v.performed_by ? ` · ${v.performed_by}` : ""}
                            {!v.program_item_id ? ` · ${t("프로그램 밖")}` : ""}
                          </span>
                        </td>
                        {d.can_edit && (
                          <td>
                            <button
                              type="button"
                              className="link-btn cs-danger"
                              onClick={async () => {
                                if (!window.confirm(t("이 접종 기록을 지울까요?"))) return;
                                setData(await vaccinesApi.removeRecord(session.token, v.id));
                              }}
                            >
                              {t("지우기")}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            {d.history.length > 0 && (
              <section className="cs-sec">
                <h2>{t("프로그램 변경 이력")}</h2>
                <ul className="vx-history">
                  {d.history.map((h) => (
                    <li key={h.id}>
                      <strong>{h.label ?? t("프로그램 중단")}</strong>
                      <span className="cs-muted">
                        {h.from} ~ {h.to ?? t("지금")}
                        {h.set_by ? ` · ${h.set_by}` : ""}
                      </span>
                      {h.reason && <span>{h.reason}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
      {sheet && d && (
        <RecordSheet
          token={session.token}
          data={d}
          row={sheet.row}
          vaccines={vaccines}
          onClose={() => setSheet(null)}
          onDone={(x) => {
            setData(x);
            setSheet(null);
            flash(t("접종을 기록했습니다"));
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
