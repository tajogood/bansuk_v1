"use client";

import { useEffect, useState } from "react";

export type ProgramView = "timeline" | "sheet" | "table";
const KEY = "bansuk_program_view";

/** 백신프로그램 보기 방식. 마지막에 고른 것을 이 브라우저에 기억한다. */
export function useProgramView(): [ProgramView, (v: ProgramView) => void] {
  const [view, setView] = useState<ProgramView>("timeline");
  useEffect(() => {
    try {
      const v = localStorage.getItem(KEY);
      if (v === "sheet" || v === "table" || v === "timeline") setView(v);
    } catch {
      /* 저장소 없음 */
    }
  }, []);
  return [view, (v) => {
    setView(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* 저장소 없음 */
    }
  }];
}
