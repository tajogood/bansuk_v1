import { getLang, locale, tr } from "./i18n";

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
const WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function todayISO(): string {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
}

export function shiftISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** "12/13~12/19": end 날짜를 포함해 앞 days일 구간 (7일 평균·합계가 어느 날짜들인지 보이려고) */
export function spanLabel(end: string, days = 7): string {
  const md = (iso: string) => iso.slice(5).replace("-", "/");
  return days <= 1 ? md(end) : `${md(shiftISO(end, -(days - 1)))}~${md(end)}`;
}

export function dateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (getLang() === "en") return `${MONTH_EN[m - 1]} ${d} (${WEEKDAY_EN[w]})`;
  return `${m}월 ${d}일 (${WEEKDAY[w]})`;
}

export function relDay(iso: string): string | null {
  const t = todayISO();
  if (iso === t) return tr("오늘");
  if (iso === shiftISO(t, -1)) return tr("어제");
  return null;
}

/** "33주령(231일령)". 1주가 안 된 병아리는 일령만. 일령을 모르면 주령만 */
export function ageText(weeks: number | null | undefined, days?: number | null): string {
  if (days === null || days === undefined) return weeks === null || weeks === undefined ? "–" : tr("{n}주령", { n: weeks });
  if (days < 7) return tr("{d}일령", { d: days });
  return tr("{w}주령({d}일령)", { w: weeks ?? Math.floor(days / 7), d: days });
}
/** 일령만 있을 때 */
export const ageOf = (days: number | null | undefined) => (days === null || days === undefined ? "–" : ageText(null, days));
/** 표처럼 좁은 곳: "33주(231일)" */
export function ageShort(weeks: number | null | undefined, days?: number | null): string {
  if (weeks === null || weeks === undefined) return "–";
  return days === null || days === undefined ? tr("{n}주", { n: weeks }) : tr("{w}주({d}일)", { w: weeks, d: days });
}

export function num(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "–";
  return n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
