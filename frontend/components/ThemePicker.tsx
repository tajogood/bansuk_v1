"use client";

/* 테마 고르기: 밝기(밝게·어둡게·자동)와 색 테마를 따로 골라 조합한다.
   이 브라우저에 기억된다. 색 테마 '기본'은 역할별 색(반석 네이비·틸, 농장 포레스트 그린). */
import { useEffect, useRef } from "react";
import { useT } from "@/lib/i18n";

export type Mode = "light" | "dark" | "auto";
export type Palette = "default" | "forest" | "sea" | "earth" | "graphite" | "contrast";

// 미리보기 색: 메뉴 띠 · 강조 · 바탕 (밝게 기준)
export const PALETTES: { id: Palette; name: string; note: string; sw: [string, string, string] }[] = [
  { id: "default", name: "기본", note: "반석 네이비 · 농장 초록", sw: ["#142b36", "#087f73", "#f4f6f8"] },
  { id: "forest", name: "숲", note: "짙은 초록", sw: ["#143d2d", "#17614a", "#f2f6f3"] },
  { id: "sea", name: "바다", note: "남색과 파랑", sw: ["#12263f", "#1d5fa8", "#f3f6fa"] },
  { id: "earth", name: "황토", note: "흙빛과 호박색", sw: ["#3a2817", "#93530f", "#f7f4ef"] },
  { id: "graphite", name: "먹색", note: "무채색과 남보라", sw: ["#1c1f24", "#4553c6", "#f5f5f6"] },
  { id: "contrast", name: "고대비", note: "밝은 곳에서 잘 보이게", sw: ["#000000", "#005c34", "#ffffff"] },
];

export default function ThemePicker({ mode, palette, setMode, setPalette, onClose }: {
  mode: Mode; palette: Palette; setMode: (m: Mode) => void; setPalette: (p: Palette) => void; onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onClose = () => close.current();
    const down = (e: MouseEvent) => {
      const el = ref.current;
      if (el && !el.contains(e.target as Node) && !(e.target as HTMLElement).closest(".bs-theme")) onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    ref.current?.querySelector<HTMLButtonElement>("[aria-pressed='true']")?.focus();
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <div className="tp" ref={ref} role="dialog" aria-label={t("테마")}>
      <h4>{t("밝기")}</h4>
      <div className="seg" role="group" aria-label={t("밝기")}>
        {(["light", "dark", "auto"] as Mode[]).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
            {t({ light: "밝게", dark: "어둡게", auto: "자동" }[m])}
          </button>
        ))}
      </div>
      <h4>{t("색 테마")}</h4>
      <ul className="tp-list">
        {PALETTES.map((p) => (
          <li key={p.id}>
            <button type="button" aria-pressed={palette === p.id} onClick={() => setPalette(p.id)}>
              <span className="tp-sw" aria-hidden><i style={{ background: p.sw[0] }} /><i style={{ background: p.sw[1] }} /><i style={{ background: p.sw[2] }} /></span>
              <span>{t(p.name)}<small>{t(p.note)}</small></span>
              {palette === p.id && <span className="tp-check" aria-hidden>✓</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
