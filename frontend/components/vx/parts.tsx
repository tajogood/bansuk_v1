"use client";

/* 백신 추천·이력 화면에서 같이 쓰는 작은 조각들 */
import { label } from "@/lib/cases";
import { k, tr, useT } from "@/lib/i18n";
import type { AdviceItem, DiffRow, Validation } from "@/lib/types";
import { KINDS, ROUTES, ageWeeks } from "@/lib/vaccines";
import { itemColor } from "./ProgramTimeline";

const FIELD_KO: Record<string, string> = { dose: k("용량"), mix_group: k("묶음"), optional: k("조건부"), condition: k("조건"), window_days: k("허용 범위"), note: k("메모") };

export function ValidationList({ list, empty }: { list: Validation[]; empty?: string }) {
  const t = useT();
  if (!list.length) return empty ? <p className="vx-ok">✓ {empty}</p> : null;
  return (
    <ul className="vx-checks">
      {list.map((v, i) => (
        <li key={i} className={`lv-${v.level}`}>
          <span className="vx-checkicon" aria-hidden>
            {v.level === "error" ? "!" : v.level === "warn" ? "!" : "i"}
          </span>
          <span>
            <b>{v.level === "error" ? t("위험") : v.level === "warn" ? t("확인 필요") : t("참고")}</b> {v.text}
            {v.source && (
              <span className={`vx-src src-${v.source}`} title={v.rule ?? ""}>
                {v.source === "manual" ? t("매뉴얼") : v.source === "bansuk" ? t("직접 만든 규칙") : t("일반 지식")}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function RuleTag({ rule }: { rule: string }) {
  const t = useT();
  const txt = rule === "vet" ? t("수의사") : rule === "manual" ? t("매뉴얼") : rule;
  return <span className={`vx-rule${rule === "vet" ? " is-vet" : rule === "manual" ? " is-manual" : ""}`}>{txt}</span>;
}

export function DiffChips({ diff }: { diff: DiffRow[] }) {
  const t = useT();
  if (!diff.length) return null;
  return (
    <ul className="vx-diff">
      {diff.map((d, i) => (
        <li key={i} className={`df-${d.type === "changed" ? "route" : d.type}`}>
          {d.type === "added" && t("+ {d}일령 {v}", { d: d.age_days, v: d.vaccine })}
          {d.type === "removed" && t("− {d}일령 {v}", { d: d.age_days, v: d.vaccine })}
          {d.type === "moved" && t("{v} {a}→{d}일령", { v: d.vaccine, a: d.from_age ?? 0, d: d.age_days })}
          {d.type === "replaced" && t("{d}일령 {a} → {v}", { d: d.age_days, a: d.from ?? "", v: d.vaccine })}
          {d.type === "route" && t("{d}일령 {v}: {a} → {b}", { d: d.age_days, v: d.vaccine, a: label(ROUTES, d.from ?? ""), b: label(ROUTES, d.to ?? "") })}
          {d.type === "changed" && t("{d}일령 {v}: {f} 수정", { d: d.age_days, v: d.vaccine, f: (d.fields ?? []).map((f) => tr(FIELD_KO[f] ?? f)).join("·") })}
        </li>
      ))}
    </ul>
  );
}

/** 매뉴얼 표처럼 보는 일정표. diff가 있으면 바뀐 줄을 표시한다. */
export function ScheduleTable({ items, diff = [], placedOn }: { items: AdviceItem[]; diff?: DiffRow[]; placedOn?: string | null }) {
  const t = useT();
  const mark = (it: AdviceItem) => diff.find((d) => d.vaccine === it.vaccine && d.age_days === it.age_days && d.type !== "removed")?.type;
  const day = (age: number) => {
    if (!placedOn) return null;
    const d = new Date(placedOn + "T00:00:00");
    d.setDate(d.getDate() + age - 1);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };
  return (
    <table className="vx-table">
      <thead>
        <tr>
          <th>{t("일령")}</th>
          {placedOn && <th>{t("월일")}</th>}
          <th>{t("백신")}</th>
          <th>{t("종류")}</th>
          <th>{t("접종 경로")}</th>
          <th>{t("비고")}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((it, i) => {
          const m = mark(it);
          return (
            <tr key={i} className={m ? `tr-${m}` : ""}>
              <td className="num">
                {t("{d}일령", { d: it.age_days })}
                <small>{ageWeeks(it.age_days)}</small>
              </td>
              {placedOn && <td className="num">{day(it.age_days)}</td>}
              <td>
                <span className="vx-dotmini" style={{ background: itemColor(it) }} />
                {it.vaccine}
              </td>
              <td>{label(KINDS, it.kind ?? "")}</td>
              <td>{label(ROUTES, it.route || it.default_route || "")}</td>
              <td className="vx-note">{it.note}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${y}.${Number(m)}.${Number(d)}`;
}
