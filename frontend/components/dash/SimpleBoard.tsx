"use client";

/* 화면의 덩어리(블록) 목록만 넘기면 편집 대시보드가 되는 얇은 틀.
   처음 구성: 블록 순서대로, 폭(w, 12칸 기준)이 남으면 옆에, 아니면 다음 줄에.
   farmId 가 있으면 '항목 추가'에 그 농장 생산일보 항목(숫자 카드·추이)도 나온다. */
import type { ReactNode } from "react";
import type { DashItem, MetricCatalog } from "@/lib/api";
import Board, { coreKpis, type Section } from "./Board";

/** ensure: 새로 추가한 주요 블록 — 이미 저장된 배치에도 없으면 처음 구성 자리에 끼워 넣는다 */
export type Block = { key: string; title: string; node: ReactNode; w?: number; h?: number; ensure?: boolean };

export default function SimpleBoard({ board, scope, token, farmId, blocks, kpisAfter, scopeLabel }: {
  board: string;
  scope: string;
  token: string;
  farmId?: number;
  blocks: (Block | null | false | undefined)[];
  /** 이 블록 다음에 이 농장 공통 항목 숫자 카드 줄을 넣는다 (farmId 가 있을 때) */
  kpisAfter?: string;
  scopeLabel?: string;
}) {
  const list = blocks.filter((b): b is Block => !!b);
  const sections: Record<string, Section> = {};
  for (const b of list) sections[b.key] = { title: b.title, w: b.w ?? 12, h: b.h ?? 10, render: () => b.node, ensure: b.ensure };
  const builtin = (cat: MetricCatalog | null): DashItem[] => {
    const out: DashItem[] = [];
    let x = 0;
    let y = 0;
    let rowH = 0;
    const place = (it: Omit<DashItem, "x" | "y">) => {
      if (x + it.w > 12) { y += rowH; x = 0; rowH = 0; }
      out.push({ ...it, x, y } as DashItem);
      x += it.w;
      rowH = Math.max(rowH, it.h);
    };
    for (const b of list) {
      place({ i: `sec-${b.key}`, type: "section", section: b.key, w: b.w ?? 12, h: b.h ?? 10 });
      if (farmId && kpisAfter === b.key) {
        y += rowH; x = 0; rowH = 0;
        const k = coreKpis(cat, y);
        out.push(...k);
        if (k.length) y = Math.max(...k.map((i) => i.y + i.h));
      }
    }
    return out;
  };
  return <Board board={board} scope={scope} token={token} farmId={farmId} sections={sections} builtin={builtin} scopeLabel={scopeLabel} />;
}
