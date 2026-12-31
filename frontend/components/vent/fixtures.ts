/* 3D 계사에 하나씩 놓는 물건(조명, 열풍기, 순환팬, 센서, 칸막이 …)의 모양과, 마우스를 올렸을 때 무엇인지 알아내는 보이지 않는 상자. */
import * as THREE from "three";
import type { BarnItem } from "@/lib/api";
import { cageRows, type Barn, type Spot } from "./barn.ts";

type Keep = <T extends { dispose(): void }>(x: T) => T;
/** 무엇을 가리키는지. r 줄, t 단, i 몇 번째 팬, q 층 */
export type Pick = { kind: BarnItem["kind"] | "inlet" | "air"; id?: string; r?: number; t?: number; i?: number; q: number; hens?: boolean };

/** q0: 이 묶음이 나타내는 층 (층마다 따로 풀 때). 한 공간이면 null 로 모든 층 */
export function fixtures(s: Barn, spots: Spot[], fanD: number, keep: Keep, q0: number | null) {
  const grp = new THREE.Group(), spin: THREE.Object3D[] = [], picks: THREE.Mesh[] = [], lamps: THREE.Mesh[] = [], h = s.height / s.levels, g = cageRows(s);
  const mat = (color: string, o: THREE.MeshStandardMaterialParameters = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide, ...o }));
  const ghost = keep(new THREE.MeshBasicMaterial({ visible: false })), unit = keep(new THREE.BoxGeometry(1, 1, 1));
  const steel = mat("#93a2a8", { metalness: 0.4 }), white = mat("#eef3f1"), dark = mat("#2d3a40"), amber = mat("#e8873a", { emissive: "#c2410c", emissiveIntensity: 0.6 }), bulb = keep(new THREE.MeshBasicMaterial({ color: "#ffe9a8" })), blue = mat("#3b82c4"), brick = mat("#a9b3ad", { transparent: true, opacity: 0.75 }), egg = mat("#e8c97a"), tank = mat("#d7dfe2", { metalness: 0.3 }), eye = mat("#35d39a", { emissive: "#17a673", emissiveIntensity: 1.2 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, to: THREE.Object3D = grp) => { const o = new THREE.Mesh(keep(geo), m); o.position.set(x, y, z); to.add(o); return o; };
  const pick = (p: Pick, x: number, y: number, z: number, a: number, b: number, c: number) => { const o = new THREE.Mesh(unit, ghost); o.position.set(x, y, z); o.scale.set(Math.max(a, 0.05), Math.max(b, 0.05), Math.max(c, 0.05)); o.userData = p; grp.add(o); picks.push(o); };

  // 구조물의 상자
  for (let n = 0; n < g.cages.length; n += 2) { const a = g.cages[n], b = g.cages[n + 1]; pick({ kind: "cage", id: g.rows[a.r!].id, r: a.r, t: (n / 2) % g.tiers, q: q0 ?? a.q, hens: s.hens[a.q] > 0 }, (a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, (a.z0 + b.z1) / 2, a.x1 - a.x0, a.y1 - a.y0 - 0.02, b.z1 - a.z0 + 0.26); }
  for (const [kind, list] of [["nest", g.nests], ["perch", g.perches], ["wall", g.solids]] as const) for (const b of list) if (kind !== "wall" || q0 === null || b.q === q0) pick({ kind, id: b.id, q: q0 ?? b.q }, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2, b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0);
  for (let q = 0; q < s.levels; q++) for (const [kind, list, y] of [["feed", g.feeders, 0.35], ["water", g.waters, 0.45]] as const) for (const r of list) pick({ kind, id: r.id, q: q0 ?? q }, (r.x0 + r.x1) / 2, q * h + y, r.z, r.x1 - r.x0, 0.35, 0.3);
  const fans = (s.items ?? []).filter((i) => i.kind === "fan"), per = Math.max(1, s.levels);
  spots.forEach((p, i) => pick({ kind: "fan", id: fans[Math.floor(i / per)]?.id, i, q: q0 ?? Math.min(s.levels - 1, Math.floor(p.y / h)) }, p.x, p.y, p.z, p.wall === "end" ? 0.3 : fanD, fanD, p.wall === "end" ? fanD : 0.3));
  if (s.inlet !== "end") { const n = Math.max(4, Math.round(s.length / 3)); for (let q = 0; q < s.levels; q++) for (const z of [0, s.width]) pick({ kind: "inlet", q: q0 ?? q }, s.length / 2, h * (q + 0.88), z, (s.length * (n - 0.6)) / n, 0.4, 0.2); }
  if (s.inlet !== "side") for (let q = 0; q < s.levels; q++) pick({ kind: "inlet", i: 1, q: q0 ?? q }, 0, h * (q + 0.47), s.width / 2, 0.5, h * 0.82, s.width * 0.96);

  for (const i of s.items ?? []) {
    if (["cage", "nest", "perch", "feed", "water", "fan"].includes(i.kind) || (q0 !== null && i.q !== q0)) continue;
    const y = (q0 === null ? i.q * h : 0) + i.y, my = y + i.hei / 2, o = new THREE.Group();
    o.position.set(i.x, 0, i.z); grp.add(o);
    const box = (m: THREE.Material, a = i.len, b = i.hei, c = i.wid, at = my) => add(new THREE.BoxGeometry(a, b, c), m, 0, at, 0, o);
    if (i.kind === "wall") box(brick);
    else if (i.kind === "box") box(steel);
    else if (i.kind === "egg") { box(egg, i.len, 0.05, i.wid, y + i.hei); for (const e of [-1, 1]) add(new THREE.BoxGeometry(i.len, 0.12, 0.03), steel, 0, y + i.hei, (e * i.wid) / 2, o); for (const e of [-1, 1]) for (const f of [-1, 1]) add(new THREE.BoxGeometry(0.05, y + i.hei, 0.05), steel, (e * i.len) / 2.2, (y + i.hei) / 2, (f * i.wid) / 2.2, o); }
    else if (i.kind === "light") { // 길이 방향으로 늘어선 전구
      const n = Math.max(1, Math.round(i.len / 4)); add(new THREE.BoxGeometry(i.len, 0.02, 0.02), dark, 0, y + 0.28, 0, o);
      for (let k = 0; k < n; k++) { const x = ((k + 0.5) / n - 0.5) * i.len; add(new THREE.CylinderGeometry(0.02, 0.14, 0.12, 10), dark, x, y + 0.2, 0, o); lamps.push(add(new THREE.SphereGeometry(0.09, 10, 8), bulb, x, y + 0.1, 0, o)); }
    } else if (i.kind === "heater") { box(steel); add(new THREE.CylinderGeometry(i.hei * 0.32, i.hei * 0.32, 0.06, 20).rotateZ(Math.PI / 2), amber, i.len / 2 + 0.03, my, 0, o); }
    else if (i.kind === "stir") {
      const D = Math.max(i.wid, i.hei), hub = new THREE.Group(); add(new THREE.TorusGeometry(D * 0.46, D * 0.05, 8, 24).rotateY(Math.PI / 2), steel, 0, my, 0, o);
      for (let k = 0; k < 3; k++) { const b = new THREE.Mesh(keep(new THREE.BoxGeometry(0.03, D * 0.84, D * 0.13)), blue); b.rotation.x = (k * Math.PI) / 3; hub.add(b); }
      hub.position.y = my; o.add(hub); spin.push(hub); add(new THREE.BoxGeometry(0.03, Math.max(0.1, h - i.y - i.hei), 0.03), dark, 0, (q0 === null ? i.q * h : 0) + (h + i.y + i.hei) / 2, 0, o);
    } else if (i.kind === "sensor") { add(new THREE.BoxGeometry(0.16, 0.22, 0.1), white, 0, y + 0.11, 0, o); add(new THREE.SphereGeometry(0.07, 12, 10), eye, 0, y + 0.29, 0, o); add(new THREE.BoxGeometry(0.012, Math.max(0.1, h - i.y - 0.3), 0.012), dark, 0, (q0 === null ? i.q * h : 0) + (h + i.y + 0.3) / 2, 0, o); }
    else if (i.kind === "panel") { box(white); add(new THREE.PlaneGeometry(i.len * 0.6, i.hei * 0.35), eye, 0, my + i.hei * 0.15, i.wid / 2 + 0.01, o); }
    else if (i.kind === "door") box(blue);
    else if (i.kind === "camera") { add(new THREE.BoxGeometry(0.26, 0.13, 0.13), white, 0, y + 0.1, 0, o); add(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 12).rotateZ(Math.PI / 2), dark, 0.16, y + 0.1, 0, o); }
    else if (i.kind === "silo") { const R = i.wid / 2, cone = i.hei * 0.25; add(new THREE.CylinderGeometry(R, R, i.hei * 0.55, 20), tank, 0, i.hei * 0.6, 0, o); add(new THREE.CylinderGeometry(R, R * 0.12, cone, 20), tank, 0, i.hei * 0.325 - cone / 2, 0, o); add(new THREE.ConeGeometry(R * 1.04, i.hei * 0.13, 20), steel, 0, i.hei * 0.94, 0, o); for (const a of [0.8, 2.4, 3.9, 5.5]) add(new THREE.BoxGeometry(0.1, i.hei * 0.36, 0.1), steel, Math.cos(a) * R * 0.92, i.hei * 0.18, Math.sin(a) * R * 0.92, o); }
    if (i.kind !== "wall" && i.kind !== "box") { const [a, b, c] = i.kind === "sensor" || i.kind === "camera" ? [0.5, 0.6, 0.5] : [i.len, i.kind === "light" ? 0.4 : i.hei, Math.max(0.3, i.wid)]; pick({ kind: i.kind, id: i.id, q: i.q }, i.x, i.kind === "light" ? y + 0.15 : i.kind === "sensor" ? y + 0.2 : my, i.z, a, b, c); }
    else if (i.kind === "box") picks.filter((p) => p.userData.id === i.id).forEach((p) => { p.userData.kind = "box"; });
  }
  // 아무것도 없는 곳: 바닥. 그 자리 공기 값을 보여 준다
  for (let q = 0; q < s.levels; q++) pick({ kind: "air", q: q0 ?? q }, s.length / 2, q * h + 0.02, s.width / 2, s.length, 0.04, s.width);
  return { group: grp, spin, picks };
}
