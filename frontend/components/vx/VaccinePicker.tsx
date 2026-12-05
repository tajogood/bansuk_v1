"use client";

/* 편집기 줄의 백신 고르기: 그 일령·지금 일정에 맞는지 엔진이 매긴 결과를 색으로 보여 준다.
   초록 = 추천(보통 접종 시기 안 / 빠진 기본 질병을 채움, 새 경고 없음), 회색 = 가능(시기 정보 없음), 빨강 = 맞지 않음(점검 경고·시기 밖). */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { vaccinesApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { useT } from "@/lib/i18n";
import type { ProgramItemRow, VaccineFit, VaccineItem } from "@/lib/types";
import { KINDS } from "@/lib/vaccines";

type Props = {
  token: string;
  vaccines: VaccineItem[];
  value: number;
  age: number;
  items: Partial<ProgramItemRow>[];
  index: number;
  onPick: (id: number, dose: string | null) => void;
};

export default function VaccinePicker({ token, vaccines, value, age, items, index, onPick }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState<VaccineFit[] | null>(null);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const vmap = useMemo(() => new Map(vaccines.map((v) => [v.id, v])), [vaccines]);
  const cur = vmap.get(value);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFit(null);
    vaccinesApi
      .vaccineFit(token, { items, index, age_days: age })
      .then((r) => alive && setFit(r.vaccines))
      .catch(() => alive && setFit([]));
    return () => {
      alive = false;
    };
    // 열 때, 그리고 열려 있는 동안 일령이 바뀌면 다시 매긴다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, age]);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => {
      const r = btn.current!.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      setPos({ left: Math.min(r.left, window.innerWidth - 400), top: below > 360 ? r.bottom + 4 : r.top - 4, width: Math.max(r.width, 380), up: below <= 360 });
    };
    place();
    const close = (e: Event) => {
      if (pop.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("mousedown", close);
    };
  }, [open]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const rows = (fit ?? vaccines.map((v) => ({ vaccine_id: v.id, status: "ok", reasons: [], level: null, dose: v.dose_default, dose_note: null }) as VaccineFit))
      .map((f) => ({ f, v: vmap.get(f.vaccine_id)! }))
      .filter(({ v }) => v && (!s || `${v.name} ${v.components.map((c) => label(DISEASES, c.disease)).join(" ")}`.toLowerCase().includes(s)));
    return rows;
  }, [fit, q, vaccines, vmap]);

  useEffect(() => setHi(0), [q, fit]);

  const pick = (f: VaccineFit) => {
    onPick(f.vaccine_id, f.dose);
    setOpen(false);
    setQ("");
    btn.current?.focus();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi((h) => Math.min(list.length - 1, h + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === "Enter" && list[hi]) {
      e.preventDefault();
      pick(list[hi].f);
    }
  };
  useEffect(() => {
    pop.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hi]);

  const curFit = fit?.find((f) => f.vaccine_id === value);
  const groups: [VaccineFit["status"], string][] = [
    ["good", t("추천")],
    ["ok", t("가능")],
    ["off", t("이 일령에는 맞지 않음")],
  ];

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`vp-btn${!value ? " is-missing" : ""}${curFit ? ` st-${curFit.status}` : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{cur ? cur.name : t("백신 고르기")}</span>
        <span className="vp-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && pos && (
          <div
            ref={pop}
            className="vp-pop"
            style={{ left: pos.left, width: pos.width, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}
            onKeyDown={onKey}
          >
            <div className="vp-head">
              <input autoFocus placeholder={t("백신·질병 찾기")} value={q} onChange={(e) => setQ(e.target.value)} />
              <span className="cs-muted">{t("{n}일령 기준", { n: age })}</span>
            </div>
            <div className="vp-legend">
              <span className="st-good">{t("추천")}</span>
              <span className="st-ok">{t("가능")}</span>
              <span className="st-off">{t("맞지 않음")}</span>
              {!fit && <span className="cs-muted">{t("점검 중…")}</span>}
            </div>
            <ul role="listbox" className="vp-list">
              {(() => {
                return groups.map(([st, name]) => {
                  const rows = list.filter((x) => x.f.status === st);
                  if (!rows.length) return null;
                  return (
                    <li key={st} className="vp-group">
                      <div className={`vp-gname st-${st}`}>
                        {name} <span>{rows.length}</span>
                      </div>
                      <ul>
                        {rows.map(({ f, v }) => {
                          const idx = list.findIndex((x) => x.f === f);
                          return (
                            <li
                              key={f.vaccine_id}
                              role="option"
                              aria-selected={f.vaccine_id === value}
                              data-i={idx}
                              className={`vp-opt st-${f.status}${idx === hi ? " is-hi" : ""}`}
                              onMouseEnter={() => setHi(idx)}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                pick(f);
                              }}
                            >
                              <span className="vp-dot" aria-hidden />
                              <span className="vp-main">
                                <b>{v.name}</b>
                                <small>
                                  {label(KINDS, v.kind)} · {v.components.map((c) => label(DISEASES, c.disease)).join("·")}
                                  {f.dose && <> · {t("용량 {d}", { d: f.dose })}</>}
                                </small>
                                {f.reasons.length > 0 && <em>{f.reasons.join(" · ")}</em>}
                              </span>
                              {f.vaccine_id === value && <span className="vp-cur">✓</span>}
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  );
                });
              })()}
              {!list.length && <li className="cs-muted vp-empty">{t("찾는 백신이 없습니다")}</li>}
            </ul>
          </div>
      )}
    </>
  );
}

/** 백신의 추천 용량 (메모의 기본 용량 → 종류·경로별 보통 용량). 서버 vaccine_knowledge.typical_dose와 같은 기준. */
export function recDose(v: VaccineItem | undefined, route: string | null | undefined): string | null {
  if (!v) return null;
  if (v.dose_default) return v.dose_default;
  const r = route || v.route || "";
  if (v.kind === "inactivated") return "0.5 mL";
  if (v.kind === "live" || v.kind === "vector") {
    if (v.components.some((c) => c.disease === "marek") && r.startsWith("injection")) return "0.2 mL";
    return "1수분";
  }
  return null;
}
