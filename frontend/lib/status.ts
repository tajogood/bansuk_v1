/* 이상 신호 단계의 이름. 화면마다 같은 말을 쓴다 (색만으로 구분하지 않도록 항상 글자와 같이). */
import type { SignalLevel } from "./api";

export const LEVEL_LABEL: Record<SignalLevel, string> = {
  ok: "정상",
  observe: "관찰",
  warn: "주의",
  danger: "긴급",
  missing: "판정 보류",
};
