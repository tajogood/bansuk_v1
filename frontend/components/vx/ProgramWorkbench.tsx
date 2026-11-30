"use client";

/* 백신프로그램 편집기 (편집 엔진 화면)
   - 타임라인에서 점을 끌어 일령을 바꾸고, 표에서 세부(경로·용량·묶음·조건부·허용 범위·메모)를 고친다.
   - 여러 줄을 골라 한꺼번에 옮기기·복제·지우기·묶기, 반복 접종 한 번에 넣기, 되돌리기/다시 하기.
   - 고치는 동안 서버 점검 엔진이 매뉴얼·일반 원칙 점검, 질병별 커버리지, 저장본과 바뀐 곳을 계속 보여 준다.
   - 저장: 초안 저장 / 확정 / 새 버전(초안·확정) — 모든 저장은 이력으로 남는다. */
import { Tip, openHelp } from "@/components/help/Help";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, vaccinesApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { tr, useT } from "@/lib/i18n";
import type { AdviceItem, Coverage, DiffRow, ProgramItemRow, ProgramSummary, Validation, VaccineItem } from "@/lib/types";
import { KINDS, ROUTES, ageWeeks } from "@/lib/vaccines";
import VaccinePicker, { recDose } from "./VaccinePicker";
import ProgramTimeline from "./ProgramTimeline";
import { DiffChips, ValidationList } from "./parts";
import VaccineInfoCard, { useVaccineInfo } from "./VaccineInfo";

type Row = ProgramItemRow & { key: string };
let seq = 0;
const nk = () => `r${++seq}`;
const GROUPS = ["A", "B", "C", "D", "E", "F", "G", "H"];

function toRows(items: ProgramItemRow[] | undefined): Row[] {
  return (items ?? []).map((i) => ({
    key: nk(), age_days: i.age_days, vaccine_id: i.vaccine_id, route: i.route ?? null, note: i.note ?? null, dose: i.dose ?? null,
    mix_group: i.mix_group ?? null, optional: !!i.optional, condition: i.condition ?? null, window_days: i.window_days ?? null,
  }));
}
const payload = (rows: Row[]) =>
  rows
    .filter((r) => r.vaccine_id)
    .map((r) => ({ age_days: r.age_days, vaccine_id: r.vaccine_id, route: r.route || null, note: r.note || null, dose: r.dose || null, mix_group: r.mix_group || null, optional: !!r.optional, condition: r.condition || null, window_days: r.window_days ?? null }));

export default function ProgramWorkbench({
  token,
  program,
  vaccines,
  onClose,
  onSaved,
}: {
  token: string;
  program: ProgramSummary | null;
  vaccines: VaccineItem[];
  onClose: () => void;
  onSaved: (p: ProgramSummary, msg: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState(program?.name ?? "");
  const [desc, setDesc] = useState(program?.description ?? "");
  const [active, setActive] = useState(program?.active ?? true);
  const [farmId, setFarmId] = useState<number | null>(program?.farm_id ?? null);
  const [farms, setFarms] = useState<{ id: number; name: string }[]>([]);
  const [rows, setRowsRaw] = useState<Row[]>(() => toRows(program?.items));
  const [past, setPast] = useState<Row[][]>([]);
  const [future, setFuture] = useState<Row[][]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [checks, setChecks] = useState<{ validation: Validation[]; coverage: Coverage[]; diff: DiffRow[] }>({ validation: program?.validation ?? [], coverage: program?.coverage ?? [], diff: [] });
  const [side, setSide] = useState<"check" | "coverage" | "diff" | "info">("check");
  const [infoKey, setInfoKey] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [retire, setRetire] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shift, setShift] = useState(7);
  const [rep, setRep] = useState<{ vaccine_id: number; from: number; every: number; until: number } | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  const vmap = useMemo(() => new Map(vaccines.map((v) => [v.id, v])), [vaccines]);
  const infoRow = rows.find((r) => r.key === infoKey) ?? null;
  const info = useVaccineInfo(token, infoRow?.vaccine_id || null, infoRow ? infoRow.route || vmap.get(infoRow.vaccine_id)?.route : null, infoRow?.age_days ?? null);
  const showInfo = (key: string) => {
    setInfoKey(key);
    setSide("info");
  };
  const original = useMemo(() => JSON.stringify(payload(toRows(program?.items))), [program]);
  const dirty = JSON.stringify(payload(rows)) !== original;
  const metaDirty = (program?.name ?? "") !== name || (program?.description ?? "") !== (desc || "") || (program?.active ?? true) !== active || (program?.farm_id ?? null) !== farmId;
  const status = program?.status ?? "new";
  const used = (program?.flocks ?? 0) > 0;

  useEffect(() => {
    vaccinesApi.signals(token).then((d) => setFarms(d.farms.map((f) => ({ id: f.id, name: f.name })))).catch(() => {});
  }, [token]);

  const setRows = useCallback((next: Row[] | ((r: Row[]) => Row[])) => {
    setRowsRaw((cur) => {
      const n = typeof next === "function" ? next(cur) : next;
      setPast((p) => [...p.slice(-60), cur]);
      setFuture([]);
      return n;
    });
  }, []);
  const undo = useCallback(() => {
    setPast((p) => {
      if (!p.length) return p;
      setRowsRaw((cur) => {
        setFuture((f) => [cur, ...f]);
        return p[p.length - 1];
      });
      return p.slice(0, -1);
    });
  }, []);
  const redo = useCallback(() => {
    setFuture((f) => {
      if (!f.length) return f;
      setRowsRaw((cur) => {
        setPast((p) => [...p, cur]);
        return f[0];
      });
      return f.slice(1);
    });
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [undo, redo, onClose]);

  // 점검 엔진 (서버) — 고칠 때마다
  useEffect(() => {
    const h = window.setTimeout(() => {
      vaccinesApi
        .checkDraft(token, payload(rows), program?.id ?? null)
        .then((r) => setChecks({ validation: r.validation, coverage: r.coverage, diff: r.diff ?? [] }))
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(h);
  }, [rows, token, program?.id]);

  const sorted = useMemo(() => [...rows].sort((a, b) => a.age_days - b.age_days), [rows]);
  const tl: AdviceItem[] = sorted.map((r) => {
    const v = vmap.get(r.vaccine_id);
    return { age_days: r.age_days, vaccine_id: r.vaccine_id, vaccine: v?.name ?? "", kind: v?.kind ?? null, diseases: (v?.components ?? []).map((c) => c.disease), route: r.route, default_route: v?.route ?? null, note: r.note, dose: r.dose, mix_group: r.mix_group, optional: r.optional, condition: r.condition };
  });
  const selIdx = sorted.map((r, i) => (sel.has(r.key) ? i : -1)).filter((i) => i >= 0);
  const warnAges = new Map<number, string>();
  checks.validation.forEach((v) => v.ages.forEach((a) => warnAges.set(a, warnAges.get(a) === "error" ? "error" : v.level)));

  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const add = (r?: Partial<Row>) => {
    const last = sorted[sorted.length - 1];
    const row: Row = { key: nk(), age_days: r?.age_days ?? (last ? last.age_days + 7 : 1), vaccine_id: r?.vaccine_id ?? 0, route: null, note: null, dose: null, mix_group: null, optional: false, condition: null, window_days: null, ...r };
    setRows((rs) => [...rs, row]);
    setSel(new Set([row.key]));
    window.setTimeout(() => tableRef.current?.querySelector(`[data-key="${row.key}"] select`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
  };
  const selRows = rows.filter((r) => sel.has(r.key));
  const freeGroup = GROUPS.find((g) => !rows.some((r) => r.mix_group === g)) ?? "Z";

  const focusAges = (ages: number[]) => {
    const keys = rows.filter((r) => ages.includes(r.age_days)).map((r) => r.key);
    setSel(new Set(keys));
    window.setTimeout(() => tableRef.current?.querySelector(`[data-key="${keys[0]}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 30);
  };

  const run = async (fn: () => Promise<ProgramSummary>, msg: (p: ProgramSummary) => string) => {
    setBusy(true);
    setError(null);
    try {
      const p = await fn();
      onSaved(p, msg(p));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const body = (extra: object = {}) => ({ name: name.trim(), description: desc || null, active, farm_id: farmId, reason: reason.trim() || null, items: payload(rows), ...extra });
  const missingVaccine = rows.some((r) => !r.vaccine_id);
  const blocked = busy || !name.trim() || missingVaccine;

  const saveDraftNew = () => run(() => vaccinesApi.createProgram(token, body({ draft: true })), (p) => tr("{l} 초안을 저장했습니다", { l: p.label }));
  const savePublishedNew = () => run(() => vaccinesApi.createProgram(token, body()), (p) => tr("{l}을 확정했습니다", { l: p.label }));
  const saveInPlace = () => run(() => vaccinesApi.updateProgram(token, program!.id, body()), (p) => tr("{l}을 저장했습니다 (이력 남음)", { l: p.label }));
  const publishDraft = () =>
    run(async () => {
      if (dirty || metaDirty) await vaccinesApi.updateProgram(token, program!.id, body());
      return vaccinesApi.publish(token, program!.id, { reason: reason.trim() || null, retire_previous: retire });
    }, (p) => tr("{l}을 확정했습니다", { l: p.label }));
  const newVersion = (draft: boolean) =>
    run(async () => {
      if (draft || !retire) return vaccinesApi.newVersion(token, program!.id, body({ draft }));
      const p = await vaccinesApi.newVersion(token, program!.id, body({ draft: true }));
      return vaccinesApi.publish(token, p.id, { retire_previous: true });
    }, (p) => (draft ? tr("{l} 초안을 만들었습니다", { l: p.label }) : tr("{l}을 확정했습니다", { l: p.label })));
  const discard = () => run(async () => {
    await vaccinesApi.discard(token, program!.id, reason.trim() || null);
    return program!;
  }, () => tr("초안을 버렸습니다 (이력은 남음)"));

  const counts = {
    error: checks.validation.filter((v) => v.level === "error").length,
    warn: checks.validation.filter((v) => v.level === "warn").length,
    info: checks.validation.filter((v) => v.level === "info").length,
  };
  const live = tl.filter((i) => i.kind === "live" || i.kind === "vector").length;
  const inact = tl.filter((i) => i.kind === "inactivated").length;
  const inj = tl.filter((i) => (i.route || i.default_route || "").startsWith("injection")).length;
  const kindsOrder = ["live", "vector", "inactivated", "other"];
  const vaccineOptions = [...vaccines].sort((a, b) => kindsOrder.indexOf(a.kind) - kindsOrder.indexOf(b.kind) || a.name.localeCompare(b.name));

  return (
    <div className="pw-overlay" role="dialog" aria-modal="true" aria-label={t("백신프로그램 편집")}>
      <header className="pw-head">
        <div className="pw-title">
          <input className="pw-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("프로그램 이름")} aria-label={t("프로그램 이름")} />
          <div className="pw-sub">
            {program ? <span className="pw-ver">v{program.version}</span> : <span className="pw-ver">{t("새 프로그램")}</span>}
            <span className={`pw-status st-${status}`}>{status === "draft" ? t("초안") : status === "published" ? t("확정") : status === "new" ? t("작성 중") : t("버림")}</span>
            {used && <span className="pw-status st-used">{t("계군 {n}개 적용 중", { n: program!.flocks })}</span>}
            {program?.revisions ? <span className="cs-muted">{t("저장 이력 {n}건", { n: program.revisions })}</span> : null}
            {(dirty || metaDirty) && <span className="pw-dirty">● {t("저장 안 한 변경")}</span>}
          </div>
        </div>
        <div className="pw-headtools">
          <button type="button" className="pw-icon" onClick={undo} disabled={!past.length} title={t("되돌리기 (⌘Z)")} aria-label={t("되돌리기")}>
            ↶
          </button>
          <button type="button" className="pw-icon" onClick={redo} disabled={!future.length} title={t("다시 하기 (⇧⌘Z)")} aria-label={t("다시 하기")}>
            ↷
          </button>
          <button type="button" className="ln-ghost" onClick={() => openHelp("vaccines-editor")} title={t("편집기 사용법")}>
            ? {t("사용법")}
          </button>
          <button type="button" className="ln-ghost" onClick={onClose}>
            {t("닫기")}
          </button>
        </div>
      </header>

      <div className="pw-body">
        <div className="pw-main">
          <section className="panel pw-meta">
            <label className="ad-field ad-grow">
              <span>{t("설명")}</span>
              <input value={desc ?? ""} onChange={(e) => setDesc(e.target.value)} placeholder={t("예: 2025년 1월 입추 계군 기준, 평사 육성")} />
            </label>
            <label className="ad-field">
              <span>{t("전용 농장")}</span>
              <select value={farmId ?? ""} onChange={(e) => setFarmId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">{t("공용")}</option>
                {farms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="vx-toggle ad-mini pw-active">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              {t("사용 중")}
            </label>
          </section>

          <section className="panel pw-tl">
            <div className="pw-tl-head">
              <h2>{t("타임라인")}</h2>
              <span className="cs-muted">{t("점을 좌우로 끌면 일령이 바뀌고, 누르면 표에서 그 줄을 고릅니다 (Shift로 여러 개)")}</span>
              <span className="cs-spacer" />
              <span className="pw-stat">{t("생독 {a} · 사독 {b} · 주사 {c}회", { a: live, b: inact, c: inj })}</span>
            </div>
            <ProgramTimeline
              items={tl}
              diff={checks.diff}
              validation={checks.validation}
              editable
              selected={selIdx}
              height={200}
              onMove={(i, age) => {
                const key = sorted[i].key;
                const r = rows.find((x) => x.key === key)!;
                // 같은 묶음은 같이 옮긴다
                const delta = age - r.age_days;
                setRows((rs) => rs.map((x) => (x.key === key || (r.mix_group && x.mix_group === r.mix_group && x.age_days === r.age_days) ? { ...x, age_days: x.age_days + delta } : x)));
              }}
              onSelect={(i, additive) => {
                const key = sorted[i].key;
                if (!additive) showInfo(key);
                setSel((s) => {
                  const n = new Set(additive ? s : []);
                  if (additive && s.has(key)) n.delete(key);
                  else n.add(key);
                  return n;
                });
                window.setTimeout(() => tableRef.current?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 30);
              }}
            />
          </section>

          <section className="panel pw-table">
            <div className="pw-toolbar">
              <button type="button" className="btn-primary" onClick={() => add()}>
                + {t("항목")}
              </button>
              <button type="button" className="ln-ghost" onClick={() => setRep(rep ? null : { vaccine_id: 0, from: 165, every: 49, until: 500 })}>
                {t("반복 접종 넣기")}
              </button>
              <span className="pw-sep" />
              <span className="cs-muted">{t("고른 줄 {n}개", { n: sel.size })}</span>
              <div className="pw-shift">
                <button type="button" className="ln-ghost" disabled={!sel.size} onClick={() => setRows((rs) => rs.map((r) => (sel.has(r.key) ? { ...r, age_days: Math.max(0, r.age_days - shift) } : r)))}>
                  −
                </button>
                <input type="number" min={1} value={shift} onChange={(e) => setShift(Math.max(1, Number(e.target.value) || 1))} aria-label={t("옮길 일수")} />
                <span>{t("일")}</span>
                <button type="button" className="ln-ghost" disabled={!sel.size} onClick={() => setRows((rs) => rs.map((r) => (sel.has(r.key) ? { ...r, age_days: r.age_days + shift } : r)))}>
                  +
                </button>
              </div>
              <button type="button" className="ln-ghost" disabled={sel.size < 2} onClick={() => setRows((rs) => rs.map((r) => (sel.has(r.key) ? { ...r, mix_group: freeGroup } : r)))}>
                {t("묶기")}
              </button>
              <button type="button" className="ln-ghost" disabled={!selRows.some((r) => r.mix_group)} onClick={() => setRows((rs) => rs.map((r) => (sel.has(r.key) ? { ...r, mix_group: null } : r)))}>
                {t("묶음 풀기")}
              </button>
              <button type="button" className="ln-ghost" disabled={!sel.size} onClick={() => setRows((rs) => [...rs, ...rs.filter((r) => sel.has(r.key)).map((r) => ({ ...r, key: nk() }))])}>
                {t("복제")}
              </button>
              <button
                type="button"
                className="ln-ghost cs-danger"
                disabled={!sel.size}
                onClick={() => {
                  setRows((rs) => rs.filter((r) => !sel.has(r.key)));
                  setSel(new Set());
                }}
              >
                {t("지우기")}
              </button>
            </div>
            {rep && (
              <div className="pw-repeat">
                <strong>{t("반복 접종")}</strong>
                <select value={rep.vaccine_id || ""} onChange={(e) => setRep({ ...rep, vaccine_id: Number(e.target.value) })} aria-label={t("백신")}>
                  <option value="">{t("백신")}</option>
                  {vaccineOptions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <label>
                  {t("시작")}
                  <input type="number" value={rep.from} onChange={(e) => setRep({ ...rep, from: Number(e.target.value) || 0 })} />
                  {t("일령")}
                </label>
                <label>
                  {t("간격")}
                  <input type="number" value={rep.every} onChange={(e) => setRep({ ...rep, every: Math.max(7, Number(e.target.value) || 7) })} />
                  {t("일")}
                </label>
                <label>
                  {t("끝")}
                  <input type="number" value={rep.until} onChange={(e) => setRep({ ...rep, until: Number(e.target.value) || 0 })} />
                  {t("일령")}
                </label>
                <span className="cs-muted">{t("{n}회", { n: rep.until >= rep.from ? Math.floor((rep.until - rep.from) / rep.every) + 1 : 0 })}</span>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!rep.vaccine_id || rep.until < rep.from}
                  onClick={() => {
                    const add: Row[] = [];
                    for (let a = rep.from; a <= rep.until; a += rep.every)
                      add.push({ key: nk(), age_days: a, vaccine_id: rep.vaccine_id, route: null, note: tr("정기 접종 ({d}일 간격)", { d: rep.every }), dose: null, mix_group: null, optional: false, condition: null, window_days: 7 });
                    setRows((rs) => [...rs, ...add]);
                    setRep(null);
                  }}
                >
                  {t("넣기")}
                </button>
              </div>
            )}
            <div className="pw-grid-wrap" ref={tableRef}>
              <table className="pw-grid">
                <thead>
                  <tr>
                    <th className="c-sel">
                      <input type="checkbox" checked={sel.size > 0 && sel.size === rows.length} onChange={(e) => setSel(new Set(e.target.checked ? rows.map((r) => r.key) : []))} aria-label={t("모두 고르기")} />
                    </th>
                    <th className="c-age">{t("일령")}<Tip term="age" /></th>
                    <th className="c-vac">{t("백신")}</th>
                    <th className="c-route">{t("경로")}</th>
                    <th className="c-dose">{t("용량")}<Tip text={t("1수당 용량. 백신을 고르면 메모의 기본 용량이나 보통 쓰는 용량이 자동으로 들어갑니다. 제품 설명서가 우선입니다.")} /></th>
                    <th className="c-grp">
                      {t("같이 접종")}
                      <Tip term="mix_group" />
                    </th>
                    <th className="c-win">{t("허용 ±일")}<Tip term="window" /></th>
                    <th className="c-opt">{t("조건부")}<Tip term="conditional" /></th>
                    <th className="c-note">{t("메모")}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r) => {
                    const v = vmap.get(r.vaccine_id);
                    const wl = warnAges.get(r.age_days);
                    const idx = rows.findIndex((x) => x.key === r.key);
                    const rd = recDose(v, r.route);
                    return (
                      <tr key={r.key} data-key={r.key} onFocus={() => setInfoKey(r.key)} className={`${sel.has(r.key) ? "is-sel" : ""}${wl ? ` wl-${wl}` : ""}${r.optional ? " is-opt" : ""}`}>
                        <td className="c-sel">
                          <input
                            type="checkbox"
                            checked={sel.has(r.key)}
                            onChange={() => setSel((s) => {
                              const n = new Set(s);
                              if (n.has(r.key)) n.delete(r.key);
                              else n.add(r.key);
                              return n;
                            })}
                            aria-label={t("고르기")}
                          />
                        </td>
                        <td className="c-age">
                          <input type="number" min={0} max={1200} value={r.age_days} onChange={(e) => patch(r.key, { age_days: Math.max(0, Number(e.target.value) || 0) })} aria-label={t("일령")} />
                          <small>{ageWeeks(r.age_days)}</small>
                        </td>
                        <td className="c-vac">
                          <div className="pw-vacrow">
                          <VaccinePicker
                            token={token}
                            vaccines={vaccineOptions}
                            value={r.vaccine_id}
                            age={r.age_days}
                            items={rows.map((x) => ({ age_days: x.age_days, vaccine_id: x.vaccine_id, route: x.route || null, mix_group: x.mix_group || null, optional: !!x.optional, condition: x.condition || null }))}
                            index={idx}
                            onPick={(id, dose) => {
                              patch(r.key, { vaccine_id: id, dose: id === r.vaccine_id ? r.dose : dose ?? recDose(vmap.get(id), null) });
                              showInfo(r.key);
                            }}
                          />
                          {r.vaccine_id ? (
                            <button type="button" className={`pw-info${infoKey === r.key && side === "info" ? " is-on" : ""}`} onClick={() => showInfo(r.key)} title={t("용법·특성 보기")} aria-label={t("용법·특성 보기")}>
                              i
                            </button>
                          ) : null}
                          </div>
                          {v && <small>{v.components.map((c) => label(DISEASES, c.disease)).join(" · ")}</small>}
                        </td>
                        <td className="c-route">
                          <select value={r.route ?? ""} onChange={(e) => patch(r.key, { route: e.target.value || null })} aria-label={t("경로")}>
                            <option value="">{v ? t("기본 ({r})", { r: label(ROUTES, v.route) }) : t("기본")}</option>
                            {ROUTES.map((x) => (
                              <option key={x.code} value={x.code}>
                                {tr(x.label)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="c-dose">
                          <input value={r.dose ?? ""} onChange={(e) => patch(r.key, { dose: e.target.value })} placeholder={rd ? t("추천 {d}", { d: tr(rd) }) : t("예: 0.5 mL")} aria-label={t("용량")} />
                          {rd && r.dose && r.dose !== rd && r.dose !== tr(rd) && (
                            <button type="button" className="pw-dosehint" onClick={() => patch(r.key, { dose: tr(rd) })} title={t("추천 용량으로")}>
                              {t("추천 {d}", { d: tr(rd) })}
                            </button>
                          )}
                        </td>
                        <td className="c-grp">
                          <select value={r.mix_group ?? ""} onChange={(e) => patch(r.key, { mix_group: e.target.value || null })} aria-label={t("묶음")} className={r.mix_group ? `g-${r.mix_group}` : ""}>
                            <option value="">{t("따로")}</option>
                            {GROUPS.map((g) => (
                              <option key={g} value={g}>
                                {t("{g} 묶음", { g })}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="c-win">
                          <input type="number" min={0} max={60} value={r.window_days ?? ""} onChange={(e) => patch(r.key, { window_days: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) })} placeholder="–" aria-label={t("허용 ±일")} />
                        </td>
                        <td className="c-opt">
                          <label className="pw-optbox">
                            <input type="checkbox" checked={!!r.optional} onChange={(e) => patch(r.key, { optional: e.target.checked })} aria-label={t("조건부")} />
                            {r.optional && <input value={r.condition ?? ""} onChange={(e) => patch(r.key, { condition: e.target.value })} placeholder={t("예: ILT 국내 유행 시")} aria-label={t("조건")} />}
                          </label>
                        </td>
                        <td className="c-note">
                          <input value={r.note ?? ""} onChange={(e) => patch(r.key, { note: e.target.value })} aria-label={t("메모")} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {rows.length === 0 && <p className="cs-empty">{t("항목이 없습니다. '+ 항목'으로 시작하세요.")}</p>}
            </div>
          </section>
        </div>

        <aside className="pw-side">
          <div className="seg pw-sidetabs" role="tablist">
            <button type="button" aria-pressed={side === "check"} onClick={() => setSide("check")}>
              {t("점검")} {counts.error + counts.warn > 0 && <b className={counts.error ? "is-err" : "is-warn"}>{counts.error + counts.warn}</b>}
            </button>
            <button type="button" aria-pressed={side === "coverage"} onClick={() => setSide("coverage")}>
              {t("질병별")}
            </button>
            <button type="button" aria-pressed={side === "diff"} onClick={() => setSide("diff")}>
              {t("바뀐 곳")} {checks.diff.length > 0 && <b>{checks.diff.length}</b>}
            </button>
            <button type="button" aria-pressed={side === "info"} onClick={() => setSide("info")}>
              {t("백신 정보")}
            </button>
          </div>
          {side === "info" && (
            <div className="pw-sidebody">
              {infoRow?.vaccine_id ? (
                <>
                  <p className="cs-muted pw-hint">
                    {t("{d}일령 줄", { d: infoRow.age_days })} · {ageWeeks(infoRow.age_days)}
                  </p>
                  <VaccineInfoCard info={info} compact />
                </>
              ) : (
                <p className="cs-empty">{t("표에서 줄을 누르거나 타임라인 점을 누르면 그 백신의 용법·특성이 여기 나옵니다.")}</p>
              )}
            </div>
          )}
          {side === "check" && (
            <div className="pw-sidebody">
              <p className="cs-muted pw-hint">{t("매뉴얼과 산란계 백신 일반 원칙으로 계속 점검합니다. 항목을 누르면 해당 줄을 고릅니다.")}</p>
              {checks.validation.length === 0 ? (
                <ValidationList list={[]} empty={t("어긋나는 곳이 없습니다")} />
              ) : (
                <ul className="vx-checks pw-checks">
                  {checks.validation.map((v, i) => (
                    <li key={i} className={`lv-${v.level}`} onClick={() => focusAges(v.ages)}>
                      <span className="vx-checkicon" aria-hidden>
                        {v.level === "info" ? "i" : "!"}
                      </span>
                      <span>
                        <b>{v.level === "error" ? t("고쳐야 함") : v.level === "warn" ? t("확인 필요") : t("참고")}</b> {v.text}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {side === "coverage" && (
            <div className="pw-sidebody">
              <table className="pw-cov">
                <thead>
                  <tr>
                    <th>{t("질병")}</th>
                    <th>{t("생독")}</th>
                    <th>{t("사독")}</th>
                    <th>{t("일령")}</th>
                  </tr>
                </thead>
                <tbody>
                  {checks.coverage.map((c) => (
                    <tr key={c.disease} className={c.missing ? "is-missing" : ""} onClick={() => focusAges(c.ages)}>
                      <td>
                        {c.label}
                        {c.required && <i title={t("산란계 기본 질병")}>●</i>}
                      </td>
                      <td>{c.live || c.other ? <span className="pw-pill p-live">{c.live + c.other}</span> : "–"}</td>
                      <td>{c.inactivated ? <span className="pw-pill p-inact">{c.inactivated}</span> : "–"}</td>
                      <td className="pw-ages">{c.missing ? t("없음") : c.ages.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="cs-muted pw-hint">{t("● 산란계 기본 질병 (마렉·ND·IB·IBD·AE·계두·EDS). 비어 있으면 빠졌는지 확인하세요.")}</p>
            </div>
          )}
          {side === "diff" && (
            <div className="pw-sidebody">
              {program ? (
                checks.diff.length ? (
                  <DiffChips diff={checks.diff} />
                ) : (
                  <p className="cs-empty">{t("저장된 {l}과 같습니다", { l: program.label })}</p>
                )
              ) : (
                <p className="cs-empty">{t("새 프로그램입니다")}</p>
              )}
            </div>
          )}
        </aside>
      </div>

      <footer className="pw-foot">
        <input className="ad-input ad-grow" placeholder={t("바꾸는 이유 (이력에 남음, 예: 혈청 모니터링에서 MG 야외감염 확인)")} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error && <span className="pw-err">{error}</span>}
        {missingVaccine && <span className="pw-err">{t("백신을 고르지 않은 줄이 있습니다")}</span>}
        {status === "new" && (
          <>
            <button type="button" className="ln-ghost" disabled={blocked} onClick={saveDraftNew}>
              {t("초안으로 저장")}
            </button>
            <button type="button" className="btn-primary" disabled={blocked} onClick={savePublishedNew}>
              {t("확정 저장")}
            </button>
          </>
        )}
        {status === "draft" && (
          <>
            <button type="button" className="ln-ghost cs-danger" disabled={busy} onClick={discard}>
              {t("초안 버리기")}
            </button>
            <label className="vx-toggle ad-mini">
              <input type="checkbox" checked={retire} onChange={(e) => setRetire(e.target.checked)} />
              {t("이전 버전 사용 중지")}
            </label>
            <button type="button" className="ln-ghost" disabled={blocked || (!dirty && !metaDirty)} onClick={saveInPlace}>
              {t("초안 저장")}
            </button>
            <button type="button" className="btn-primary" disabled={blocked || counts.error > 0} onClick={publishDraft} title={counts.error ? t("'고쳐야 함'을 먼저 고치세요") : ""}>
              {t("확정하기")}
            </button>
          </>
        )}
        {status === "published" && (
          <>
            {(!used || !dirty) && (
              <button type="button" className="ln-ghost" disabled={blocked || (!dirty && !metaDirty)} onClick={saveInPlace} title={used ? "" : t("적용한 계군이 없어 이 버전을 고칩니다 (이력 남음)")}>
                {used ? t("정보 저장") : t("이 버전에 저장")}
              </button>
            )}
            <label className="vx-toggle ad-mini">
              <input type="checkbox" checked={retire} onChange={(e) => setRetire(e.target.checked)} />
              {t("이전 버전 사용 중지")}
            </label>
            <button type="button" className="ln-ghost" disabled={blocked || !dirty} onClick={() => newVersion(true)}>
              {t("새 버전 초안")}
            </button>
            <button type="button" className="btn-primary" disabled={blocked || !dirty || counts.error > 0} onClick={() => newVersion(false)}>
              {t("새 버전 확정")}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
