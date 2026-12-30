"use client";

/* 농장 하나 고르기: 누르면 열리고, 이름으로 찾아 고른다. 숫자는 지금 보는 항원의 검사 수 */
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";

export type FarmOpt = { key: string; name: string; n: number };

export default function FarmFilter({ options, value, name, onChange }: {
  options: FarmOpt[]; value: string; name: string; onChange: (key: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const w = q.trim().toLowerCase();
  const hits = options.filter((o) => !w || o.name.toLowerCase().includes(w));
  const cur = Math.min(at, Math.max(hits.length - 1, 0));
  useEffect(() => {
    if (open) document.getElementById(`ff-${cur}`)?.scrollIntoView({ block: "nearest" });
  }, [open, cur]);
  const pick = (k: string) => { onChange(k); setOpen(false); setQ(""); setAt(0); btn.current?.focus(); };
  return (
    <div className="ff" ref={box}>
      <button ref={btn} type="button" className={`ff-btn${value ? " is-on" : ""}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        {value ? name : t("모든 농장")}<span aria-hidden>▾</span>
      </button>
      {value && <button type="button" className="ff-x" onClick={() => pick("")}>{t("모든 농장 보기")}</button>}
      {open && (
        <div className="ff-pop">
          <input
            autoFocus type="search" value={q} placeholder={t("농장 이름으로 찾기")} aria-label={t("농장 이름으로 찾기")}
            role="combobox" aria-expanded aria-controls="ff-list" aria-activedescendant={hits.length ? `ff-${cur}` : undefined}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") { setOpen(false); btn.current?.focus(); }
              else if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(cur + 1, hits.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(cur - 1, 0)); }
              else if (e.key === "Enter" && !e.nativeEvent.isComposing && hits[cur]) { e.preventDefault(); pick(hits[cur].key); }
            }}
          />
          <ul id="ff-list" role="listbox" aria-label={t("농장")}>
            {hits.map((o, i) => (
              <li key={o.key} id={`ff-${i}`} role="option" aria-selected={o.key === value} className={i === cur ? "is-at" : undefined} onClick={() => pick(o.key)}>
                <span>{o.name}</span><small>{o.n ? t("{n}건", { n: o.n }) : t("다른 항원만")}</small>
              </li>
            ))}
            {!hits.length && <li className="is-none">{t("찾는 농장이 없습니다.")}</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
