"use client";

/* 추이 그래프 '7일 평균 / 일별' 전환. 기본은 7일 평균 (현장에서 가장 많이 보는 기준).
   고른 방식은 이 브라우저에 기억되어 다른 추이 그래프에도 쓰인다. */
import { useT } from "@/lib/i18n";
import { usePref } from "@/lib/usePref";

export function useSmooth() {
  return usePref<boolean>("chart_smooth7", true);
}

export default function SmoothToggle({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  const t = useT();
  return (
    <div className="seg" role="group" aria-label={t("값 보기")}>
      <button type="button" aria-pressed={on} onClick={() => set(true)} title={t("그날을 포함한 앞 7일 평균")}>{t("7일 평균")}</button>
      <button type="button" aria-pressed={!on} onClick={() => set(false)}>{t("일별")}</button>
    </div>
  );
}
