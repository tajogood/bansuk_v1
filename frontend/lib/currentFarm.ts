/* 여러 농장을 가진 계정(그룹 농장주 등)이 지금 보고 있는 농장.
   주소의 ?farm= 이 있으면 그것을 쓰고 기억한다. 없으면 기억해 둔 농장, 그것도 없으면 첫 농장. */
import type { Session } from "./types";

const KEY = "bansuk_farm";
const BANSUK = new Set(["admin", "bansuk_vet", "bansuk_staff"]);

export function isBansukRole(role: string | undefined): boolean {
  return !!role && BANSUK.has(role);
}

export function rememberFarm(id: number): void {
  try {
    localStorage.setItem(KEY, String(id));
  } catch {
    /* 저장 못 하는 환경이면 그냥 넘어간다 */
  }
}

/** 운영 화면(계군·입력·출하·통계·보고서)에서 고를 농장: 검사만 의뢰한 농장은 뺀다. */
export function opsFarms<T extends { test_only?: boolean }>(farms: T[]): T[] {
  return farms.filter((f) => !f.test_only);
}

export function pickFarm(s: Session | null, fromUrl?: number | null): number {
  if (!s) return 0;
  const ids = opsFarms(s.farms).map((f) => f.id);
  const bansuk = isBansukRole(s.user.role);
  if (fromUrl && (bansuk || ids.includes(fromUrl))) {
    if (!bansuk) rememberFarm(fromUrl);
    return fromUrl;
  }
  if (!bansuk) {
    try {
      const v = Number(localStorage.getItem(KEY));
      if (v && ids.includes(v)) return v;
    } catch {
      /* 무시 */
    }
  }
  return ids[0] ?? 0;
}
