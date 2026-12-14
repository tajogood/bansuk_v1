/* 검사 접수함 공통: 예정일 표시, 의뢰처 구분, 상태 이름 */
import { k, tr } from "./i18n";
import type { DueState, LabClientKind, LabOrigin, LabStatus } from "./types";

export const md = (iso: string | null | undefined) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : "");

export function todayLocal(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** 완료 예정 표시: 예정일이 먼저, 예정일이 없을 때만 '검사 대기' */
export function dueText(due: { state: DueState; days: number | null }, dueOn: string | null): { main: string; sub: string; tone: string } {
  switch (due.state) {
    case "late":
      return { main: tr("{n}일 지연", { n: -(due.days ?? 0) }), sub: tr("{d} 예정", { d: md(dueOn) }), tone: "late" };
    case "today":
      return { main: tr("오늘 완료 예정"), sub: md(dueOn), tone: "today" };
    case "upcoming":
      return { main: tr("{d} 완료 예정", { d: md(dueOn) }), sub: `D-${due.days}`, tone: "soon" };
    case "ready":
      return { main: tr("발행 결정 대기"), sub: dueOn ? tr("{d} 예정", { d: md(dueOn) }) : "", tone: "ready" };
    case "done":
      return { main: tr("발행 완료"), sub: "", tone: "done" };
    default:
      return { main: tr("검사 대기"), sub: tr("예정일 없음"), tone: "none" };
  }
}

export const ORIGIN: Record<LabOrigin, string> = { managed: k("관리 농장"), test_only: k("검사만 농장"), client: k("기관") };
export const ORIGIN_SHORT: Record<LabOrigin, string> = { managed: k("관리"), test_only: k("검사만"), client: k("기관") };

export const STATUS: Record<LabStatus, string> = { requested: k("접수됨"), draft: k("입력 중"), ready: k("입력 완료"), issued: k("발행") };

export const CLIENT_KINDS: { code: LabClientKind; label: string }[] = [
  { code: "institute", label: k("연구기관") },
  { code: "company", label: k("회사") },
  { code: "hatchery", label: k("부화장") },
  { code: "person", label: k("개인") },
  { code: "other", label: k("기타") },
];

export const SIDO = ["서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"];

/** 시료 종류 예 (자주 쓰는 것) */
export const SAMPLE_KINDS = [k("혈청"), k("기관 스왑"), k("총배설강 스왑"), k("장기"), k("맹장편도"), k("분변"), k("환경 스왑"), k("사료"), k("물")];
