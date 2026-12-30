"use client";

/* 한눈에 보는 표: 하루를 한 줄로 합친 백신프로그램 (일령 · 월일 · 백신 · 접종 방법 · 비고).
   같은 접종을 되풀이하는 구간은 한 줄로 묶는다. 보이는 모양 그대로 PDF(A4)·JPG로 받는다. */
import { useMemo, useRef, useState } from "react";
import { downloadReport } from "@/components/lab/download";
import { label } from "@/lib/cases";
import { orgName, tr, useT } from "@/lib/i18n";
import type { AdviceItem, DiffRow } from "@/lib/types";
import { KINDS, ROUTES } from "@/lib/vaccines";
import { itemColor } from "./ProgramTimeline";

export type SheetRow = { ages: number[]; items: AdviceItem[] };

const routeOf = (it: AdviceItem) => it.route || it.default_route || "";
/** 접종 방법 칸에 쓰는 짧은 이름: 'ILT 생독' → 'ILT'. 성분을 +로 적은 이름은 괄호만 뺀다 */
const short = (n: string) => (n.includes("+") ? n.replace(/\s*\(.*?\)/g, "") : n.split(/[\s(]/)[0]) || n;

/** 하루를 한 줄로, 똑같은 접종이 세 번 이상 이어지면 그것도 한 줄로 */
export function sheetRows(items: AdviceItem[]): SheetRow[] {
  const days = new Map<number, AdviceItem[]>();
  for (const it of [...items].sort((a, b) => a.age_days - b.age_days)) days.set(it.age_days, [...(days.get(it.age_days) ?? []), it]);
  const key = (xs: AdviceItem[]) => JSON.stringify(xs.map((x) => [x.vaccine, routeOf(x), x.dose ?? "", x.note ?? "", !!x.optional, x.condition ?? "", x.window_days ?? 0]));
  const rows: SheetRow[] = [];
  let run: SheetRow[] = [];
  const flush = () => {
    if (run.length >= 3) rows.push({ ages: run.flatMap((r) => r.ages), items: run[0].items });
    else rows.push(...run);
    run = [];
  };
  for (const [age, xs] of days) {
    if (run.length && key(run[0].items) !== key(xs)) flush();
    run.push({ ages: [age], items: xs });
  }
  flush();
  return rows;
}

/** 같이 섞어 쓰는 묶음은 +로, 따로 하는 접종은 따로 */
function groups(xs: AdviceItem[]): AdviceItem[][] {
  const out: AdviceItem[][] = [];
  for (const it of xs) {
    const g = it.mix_group ? out.find((o) => o[0].mix_group === it.mix_group) : undefined;
    if (g) g.push(it);
    else out.push([it]);
  }
  return out;
}

function methodText(xs: AdviceItem[]): string {
  const by = new Map<string, AdviceItem[]>();
  for (const it of xs) by.set(routeOf(it), [...(by.get(routeOf(it)) ?? []), it]);
  const name = (r: string) => (r && r !== "other" ? label(ROUTES, r) : "");
  if (by.size === 1) return name([...by.keys()][0]) || "–";
  return [...by].map(([r, its]) => `${its.map((i) => short(i.vaccine)).join("·")} ${name(r)}`.trim()).join(", ");
}

export default function ProgramSheet({ title, version, sub, items, diff = [], placedOn, fileName }: {
  title: string; version?: string; sub?: string | null; items: AdviceItem[]; diff?: DiffRow[]; placedOn?: string | null; fileName: string;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<"pdf" | "jpg" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rows = useMemo(() => sheetRows(items), [items]);
  const changed = (it: AdviceItem) => diff.some((d) => d.type !== "removed" && d.vaccine === it.vaccine && d.age_days === it.age_days);
  const kinds = [...new Set(items.map((i) => (i.kind === "inactivated" ? "inactivated" : i.kind === "other" ? "other" : "live")))];
  const day = (age: number) => {
    if (!placedOn) return "";
    const p = new Date(placedOn.slice(0, 10) + "T00:00:00");
    const d = new Date(p);
    d.setDate(d.getDate() + age - 1);
    const md = `${d.getMonth() + 1}/${d.getDate()}`;
    return d.getFullYear() === p.getFullYear() ? md : `${String(d.getFullYear()).slice(2)}.${md}`;
  };
  const get = async (fmt: "pdf" | "jpg") => {
    if (!ref.current) return;
    setBusy(fmt);
    setErr(null);
    try {
      await downloadReport(ref.current, fileName.replace(/[\\/:*?"<>|\s]+/g, "_"), fmt);
    } catch (e) {
      setErr(tr("파일을 만들지 못했습니다: {e}", { e: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="pt-wrap">
      <div className="pt-actions">
        {err && <span className="pw-err">{err}</span>}
        <button type="button" className="ln-ghost" disabled={!!busy || !rows.length} onClick={() => get("pdf")}>{busy === "pdf" ? t("만드는 중") : t("PDF 받기")}</button>
        <button type="button" className="ln-ghost" disabled={!!busy || !rows.length} onClick={() => get("jpg")}>{busy === "jpg" ? t("만드는 중") : t("JPG 받기")}</button>
      </div>
      <div className="pt-scroll">
        <div className="pt-sheet" ref={ref}>
          <header className="pt-head">
            <h3>{title}{version && <span>{version}</span>}</h3>
            <p>{[placedOn && t("입추 {d}", { d: placedOn.slice(0, 10).replace(/-0?/g, ".") }), sub].filter(Boolean).join(" · ")}</p>
          </header>
          <table className="pt-table">
            <thead>
              <tr>
                <th className="pt-age">{t("일령")}</th>
                {placedOn && <th className="pt-day">{t("월일")}</th>}
                <th>{t("백신")}</th>
                <th className="pt-way">{t("접종 방법")}</th>
                <th className="pt-memo">{t("비고")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const many = r.ages.length > 1;
                const [a, z] = [r.ages[0], r.ages[r.ages.length - 1]];
                const gaps = new Set(r.ages.slice(1).map((x, i) => x - r.ages[i]));
                const notes = [...new Set(r.items.map((i) => i.note?.trim()).filter((n): n is string => !!n))];
                return (
                  <tr key={a}>
                    <td className="pt-age"><b>{many ? `${a}~${z}` : a}</b>{(many || a >= 7) && <small>{many ? t("{n}회", { n: r.ages.length }) : t("{w}주", { w: Math.floor(a / 7) })}</small>}</td>
                    {placedOn && <td className="pt-day">{many ? `${day(a)} ~ ${day(z)}` : day(a)}</td>}
                    <td className="pt-vac">
                      {groups(r.items).map((g, gi) => (
                        <span key={gi} className="pt-group">
                          {g.map((it, i) => (
                            <span key={i} className={changed(it) ? "is-changed" : undefined}>
                              <i style={{ background: itemColor(it) }} />{it.vaccine}
                              {it.dose && <small> {it.dose}</small>}
                              {it.optional && <small> ({t("조건부")}{it.condition ? `: ${it.condition}` : ""})</small>}
                              {!!it.window_days && <small> ±{it.window_days}{t("일")}</small>}
                              {i < g.length - 1 && <em> +</em>}
                            </span>
                          ))}
                        </span>
                      ))}
                    </td>
                    <td className="pt-way">{methodText(r.items)}</td>
                    <td className="pt-memo">
                      {many && <span>{gaps.size === 1 ? t("{n}일 간격", { n: [...gaps][0] }) : t("간격이 일정하지 않음")}: {r.ages.join(", ")}{t("일령")}</span>}
                      {notes.length > 0 && <span>{notes.join(" · ")}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <footer className="pt-foot">
            <span>
              {kinds.length > 0 && t("종류")}{kinds.length > 0 && ": "}{kinds.map((c) => `${label(KINDS, c)} ${items.filter((i) => (c === "live" ? i.kind !== "inactivated" && i.kind !== "other" : i.kind === c)).length}`).join(" · ")}
              {diff.some((d) => d.type !== "removed") && <> · <mark>{t("이전 버전에서 바뀐 곳")}</mark></>}
            </span>
            <span>{orgName()}</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
