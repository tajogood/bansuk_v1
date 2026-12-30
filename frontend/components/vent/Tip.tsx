"use client";

/* 낱말 옆 ? : 누르거나 올리면 뜻·보통 값·어디서 보는지. 화면 밖으로 나가지 않게 자리를 잡는다. */
import { useEffect, useId, useRef, useState } from "react";
import { TIPS } from "./tips";
import { useT } from "@/lib/i18n";

export default function Tip({ k }: { k: string }) {
  const t = useT();
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; up: boolean } | null>(null);
  const tip = TIPS[k];
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && off();
    window.addEventListener("scroll", off, true);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", off);
    return () => { window.removeEventListener("scroll", off, true); window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", off); };
  }, [at]);
  if (!tip) return null;
  const show = () => {
    const r = btn.current!.getBoundingClientRect(), w = Math.min(300, window.innerWidth - 24);
    const up = r.bottom > window.innerHeight - 190;
    setAt({ x: Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2)), y: up ? r.top - 8 : r.bottom + 8, up });
  };
  return (
    <span className="tip">
      <button ref={btn} type="button" aria-label={t("{w} 설명", { w: t(tip.name) })} aria-describedby={at ? id : undefined} onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (at) setAt(null); else show(); }} onPointerEnter={(e) => e.pointerType === "mouse" && show()} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)} onFocus={(e) => e.currentTarget.matches(":focus-visible") && show()} onBlur={() => setAt(null)}>?</button>
      {at && <span role="tooltip" id={id} style={{ left: at.x, top: at.y, transform: at.up ? "translateY(-100%)" : undefined }}><b>{t(tip.name)}</b>{t(tip.text)}{tip.how && <em>{t(tip.how)}</em>}</span>}
    </span>
  );
}
