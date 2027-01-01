/* 3D 계사에 놓을 수 있는 것: 이름, 처음 크기, 평면도 색, 공기 계산에 들어가는지 */
import type { BarnItem, BarnKind, VentSpec } from "@/lib/api";
import { k } from "@/lib/i18n";

export type KindInfo = { name: string; group: "struct" | "line" | "device" | "etc"; len: number | "long"; wid: number; hei: number; y: number; color: string; air: boolean; note: string; only?: "cage" | "floor" };
export const KIND: Record<BarnKind, KindInfo> = {
  cage: { name: k("케이지 줄"), group: "struct", len: "long", wid: 1.26, hei: 2, y: 0.18, color: "#8fa39a", air: true, note: k("폭과 높이는 케이지 방식과 층수로 정해집니다"), only: "cage" },
  nest: { name: k("산란상"), group: "struct", len: "long", wid: 1.3, hei: 1, y: 0.5, color: "#b98652", air: true, note: k("바람을 거의 막는 상자로 계산합니다"), only: "floor" },
  perch: { name: k("횃대"), group: "struct", len: "long", wid: 1.6, hei: 0.35, y: 0.7, color: "#9a7448", air: true, note: k("닭이 올라앉는 자리로 계산합니다"), only: "floor" },
  wall: { name: k("칸막이"), group: "struct", len: 0.12, wid: 6, hei: 2.4, y: 0, color: "#7d8b94", air: true, note: k("바람을 막는 벽으로 계산합니다") },
  box: { name: k("그 밖의 구조물"), group: "struct", len: 3, wid: 2, hei: 2, y: 0, color: "#66757e", air: true, note: k("바람을 막는 상자로 계산합니다") },
  feed: { name: k("급이라인"), group: "line", len: "long", wid: 0.4, hei: 0.5, y: 0.15, color: "#d2453a", air: false, note: k("그림에만 나옵니다") },
  water: { name: k("급수라인"), group: "line", len: "long", wid: 0.1, hei: 0.1, y: 0.4, color: "#3f8fd0", air: false, note: k("그림에만 나옵니다") },
  egg: { name: k("집란 컨베이어"), group: "line", len: 0.6, wid: 8, hei: 0.8, y: 0, color: "#e8c97a", air: false, note: k("그림에만 나옵니다") },
  light: { name: k("조명 줄"), group: "line", len: "long", wid: 0.1, hei: 0.1, y: 2.4, color: "#f0c33c", air: false, note: k("그림에만 나옵니다") },
  fan: { name: k("환기팬"), group: "device", len: 0.3, wid: 1.4, hei: 1.4, y: 0.6, color: "#25a878", air: true, note: k("가까운 벽에 붙습니다. 하나라도 놓으면 놓은 자리와 대수로 계산합니다") },
  stir: { name: k("순환팬"), group: "device", len: 0.3, wid: 0.8, hei: 0.8, y: 2, color: "#3b82c4", air: false, note: k("그림에만 나옵니다") },
  heater: { name: k("열풍기"), group: "device", len: 1.2, wid: 0.7, hei: 0.7, y: 1.2, color: "#e8873a", air: false, note: k("그림에만 나옵니다") },
  sensor: { name: k("센서"), group: "device", len: 0.2, wid: 0.2, hei: 0.3, y: 1.4, color: "#17a673", air: false, note: k("잰 값을 넣으면 계사 전체를 그 값에 맞춰 계산합니다") },
  panel: { name: k("환기 조절기"), group: "device", len: 0.7, wid: 0.2, hei: 0.9, y: 1.1, color: "#5b7f9c", air: false, note: k("그림에만 나옵니다") },
  camera: { name: k("카메라"), group: "device", len: 0.3, wid: 0.2, hei: 0.2, y: 2.4, color: "#455a64", air: false, note: k("그림에만 나옵니다") },
  door: { name: k("출입문"), group: "etc", len: 0.1, wid: 1.2, hei: 2, y: 0, color: "#4d7fb0", air: false, note: k("그림에만 나옵니다") },
  silo: { name: k("사료 사일로"), group: "etc", len: 2.8, wid: 2.8, hei: 7, y: 0, color: "#b9c4c8", air: false, note: k("계사 바깥에 둡니다. 그림에만 나옵니다") },
};
export const GROUPS = [["struct", k("구조물")], ["line", k("라인")], ["device", k("설비와 센서")], ["etc", k("그 밖")]] as const;

let n = 0;
export function make(kind: BarnKind, s: VentSpec, q: number): BarnItem {
  const i = KIND[kind], long = i.len === "long" ? Math.round(s.length * 0.9) : i.len;
  const at: Partial<Record<BarnKind, [number, number]>> = { silo: [3, -3.5], door: [0.1, s.width * 0.2], panel: [1, 0.15], fan: [s.length, s.width / 2], egg: [1, s.width / 2], wall: [s.length * 0.5, s.width / 2], camera: [1, s.width / 2] };
  const [x, z] = at[kind] ?? [s.length / 2, s.width / 2];
  return { id: `${kind}-${Date.now().toString(36)}${(n++).toString(36)}`, kind, name: "", x, z, y: Math.min(i.y, Math.max(0, s.height - 0.6)), len: long, wid: kind === "egg" ? Math.min(i.wid, s.width - 2) : i.wid, hei: i.hei, q, auto: false };
}
