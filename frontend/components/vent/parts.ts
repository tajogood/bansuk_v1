/* 계사 안 구조물의 3D 모양: 케이지(직립식·계단식), 급이통, 집란벨트, 분뇨벨트, 산란상, 횃대, 급이·급수 라인.
   자리와 치수는 CFD 와 같은 barn.ts 의 cageRows 에서 온다. 닭은 느려져서 그리지 않는다. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { cageRows, profile, type Barn } from "./barn.ts";
import { PART, type Body } from "./color";

type Keep = <T extends { dispose(): void }>(x: T) => T;

/** 되풀이되는 무늬 */
function pattern(keep: Keep, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, rx: number, ry: number) {
  const el = document.createElement("canvas");
  el.width = w; el.height = h;
  draw(el.getContext("2d")!);
  const t = keep(new THREE.CanvasTexture(el));
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function parts(s: Barn, keep: Keep) {
  const g = cageRows(s), grp = new THREE.Group(), long = g.x1 - g.x0, mid = (g.x0 + g.x1) / 2, h = s.height / s.levels, mats: { m: THREE.Material; o: number; t: boolean }[] = [];
  const mat = (color: string, o: THREE.MeshStandardMaterialParameters = {}) => { const m = keep(new THREE.MeshStandardMaterial({ color, roughness: 0.75, side: THREE.DoubleSide, ...o })); mats.push({ m, o: m.opacity, t: m.transparent }); return m; };
  const beam = (y: number, z: number, hy: number, hz: number, m: THREE.Material, len = long, x = mid) => { const o = new THREE.Mesh(keep(new THREE.BoxGeometry(len, hy, hz)), m); o.position.set(x, y, z); grp.add(o); return o; };
  const dummy = new THREE.Object3D(), copies = (geo: THREE.BufferGeometry, m: THREE.Material, at: [number, number, number][], turn?: (i: number) => [number, number, number]) => {
    const o = new THREE.InstancedMesh(keep(geo), m, Math.max(1, at.length)); keep(o); o.count = at.length;
    at.forEach((p, i) => { dummy.position.set(...p); dummy.rotation.set(...(turn?.(i) ?? [0, 0, 0])); dummy.updateMatrix(); o.setMatrixAt(i, dummy.matrix); });
    grp.add(o); return o;
  };
  const every = (n: number) => Array.from({ length: Math.max(1, n) }, (_, i) => i);

  // 옆모습을 길이 방향으로 뽑은 띠. 같은 재질끼리 모아 한 번에 그린다. 무늬 좌표는 m 단위
  const strips = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const strip = (m: THREE.Material, line: [number, number][], x0 = g.x0, x1 = g.x1) => {
    const p: number[] = [], uv: number[] = [], ix: number[] = [];
    let v = 0;
    for (let i = 0; i + 1 < line.length; i++) { // 꺾이는 곳은 각지게
      const [a, b] = [line[i], line[i + 1]], w = Math.hypot(b[0] - a[0], b[1] - a[1]), k = p.length / 3;
      p.push(x0, ...a, x1, ...a, x0, ...b, x1, ...b); uv.push(0, v, x1 - x0, v, 0, v + w, x1 - x0, v + w); ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); v += w;
    }
    const o = new THREE.BufferGeometry();
    o.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); o.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); o.setIndex(ix); o.computeVertexNormals();
    if (!strips.has(m)) strips.set(m, []);
    strips.get(m)!.push(o);
  };
  if (s.housing === "cage" && g.rows.length) {
    const mesh = (size: number, w: number, bars: boolean) => pattern(keep, 64, 64, (c) => { c.fillStyle = "#e3eae7"; for (const i of [0, 1]) { c.fillRect(i * 32, 0, w, 64); if (!bars || !i) c.fillRect(0, i * 32, 64, w); } }, 1 / size, 1 / size), thin = { transparent: true, depthWrite: false, alphaTest: 0.03 };
    const barM = mat("#ffffff", { map: mesh(0.14, 6, true), ...thin }), netM = mat("#cfd8d4", { map: mesh(0.1, 5, false), ...thin }), feedM = mat(PART.feed, { metalness: 0.25, roughness: 0.5 }), trayM = mat("#aab5b0"), eggM = mat(PART.egg), beltM = mat(PART.manure), postM = mat(PART.cage, { metalness: 0.2 }), pipeM = mat(PART.water), boardM = mat("#d9ddd6");
    const walls: [number, number, number][] = [], cell = g.stair ? 0.4 : 0.6, top = g.pitch * g.tiers;
    for (const [i, c] of g.cages.entries()) {
      const out = i % 2 ? 1 : -1, f = profile(g, c, out);
      strip(barM, f.front, c.x0, c.x1);
      for (const line of [f.lid, f.back, f.floor]) strip(netM, line, c.x0, c.x1);
      strip(trayM, f.tray, c.x0, c.x1); strip(eggM, f.eggs, c.x0, c.x1); strip(feedM, f.trough, c.x0, c.x1);
      if (f.board) strip(boardM, f.board, c.x0, c.x1);
      for (const k of every(Math.floor((c.x1 - c.x0) / cell / 4) + 1)) walls.push([c.x0 + k * cell * 4, (f.y + c.y1) / 2, f.edge - (out * f.d) / 2]); // 칸막이는 네 칸에 하나만 그린다
    }
    const high = g.cages[0].y1 - profile(g, g.cages[0], -1).y, net = copies(new THREE.PlaneGeometry(g.cages[0].z1 - g.cages[0].z0, high), netM, walls, () => [0, Math.PI / 2, 0]);
    net.renderOrder = 1;
    const posts: [number, number, number][] = [], arms: [number, number, number][] = [], drums: [number, number, number][] = [];
    if (!g.stair) {
      for (const b of g.belts) { for (const e of [-0.012, 0.012]) strip(beltM, [[b.y + e, b.z0 + 0.03], [b.y + e, b.z1 - 0.03]], b.x0, b.x1); const z = (b.z0 + b.z1) / 2, y = b.y + g.pitch - 0.07; strip(pipeM, [[y, z - 0.012], [y + 0.025, z], [y, z + 0.012]], b.x0, b.x1); for (const x of [b.x0 - 0.05, b.x1 + 0.05]) drums.push([x, b.y, z]); }
      // 곧은 기둥 (1.2m 마다), 양 끝의 벨트 롤러, 급이통을 채우며 다니는 호퍼
      for (const [y0] of g.bands) for (const { z, x0, x1 } of g.rows) for (const i of every(Math.floor((x1 - x0) / 1.206) + 1)) for (const e of [-1, 1]) posts.push([x0 + i * 1.206, y0 - 0.09 + top / 2, z + e * (g.wide / 2 + 0.005)]);
      copies(new THREE.BoxGeometry(0.035, top + 0.18, 0.03), postM, posts);
      copies(new THREE.CylinderGeometry(0.05, 0.05, g.wide - 0.04, 10).rotateX(Math.PI / 2), beltM, drums);
      const hopM = mat("#7d8f9c", { metalness: 0.2 }), hop: [number, number, number][] = [];
      for (const [y0] of g.bands) for (const { z, x0, x1 } of g.rows) { const x = x0 + (x1 - x0) * 0.35; for (const e of [-1, 1]) { const zz = z + e * (g.wide / 2 + 0.2); for (const t of every(g.tiers)) hop.push([x, y0 + g.pitch * (t + 0.8), zz]); beam(y0 + top / 2, zz + e * 0.08, top + 0.12, 0.03, postM, 0.04, x); } beam(y0 + top + 0.06, z, 0.05, g.wide + 0.56, postM, 0.06, x); }
      copies(new THREE.BoxGeometry(0.5, g.pitch * 0.32, 0.13), hopM, hop);
      if (g.walks.length) { const m = mat(PART.deck, { map: mesh(0.12, 9, false), ...thin }), edge = [0, ...g.at.flatMap((z) => [z - g.wide / 2 - 0.02, z + g.wide / 2 + 0.02]), s.width]; for (const y of g.walks) for (let k = 0; k < edge.length; k += 2) strip(m, [[y, edge[k]], [y, edge[k + 1]]]); }
    } else {
      // A 자 다리 (1.95m 마다)와 단마다 케이지를 받치는 팔
      const b0 = g.bands[0][0], foot = g.wide / 2 - 0.12, lean = Math.atan2(foot - 0.03, b0 + top), tilt: number[] = [], arm: number[] = [];
      for (const [y0, y1] of g.bands) for (const { z, x0, x1 } of g.rows) for (const i of every(Math.floor((x1 - x0) / 1.95) + 1)) for (const e of [-1, 1]) {
        const x = x0 + i * 1.95, low = y0 - b0;
        posts.push([x, (low + y1) / 2, z + (e * (foot + 0.03)) / 2]); tilt.push(-e * lean);
        for (const t of every(g.tiers)) { const o = g.wide / 2 - g.step * t, a = foot * (1 - (b0 + g.pitch * t) / (b0 + top)); arms.push([x, y0 + g.pitch * t + 0.012, z + (e * (o + a)) / 2]); arm.push(Math.max(0.05, o - a)); }
      }
      copies(new THREE.BoxGeometry(0.045, (b0 + top) / Math.cos(lean), 0.04), postM, posts, (i) => [tilt[i], 0, 0]);
      const bar = copies(new THREE.BoxGeometry(0.035, 0.03, 1), postM, arms), m4 = new THREE.Matrix4();
      arms.forEach((p, i) => bar.setMatrixAt(i, m4.makeScale(1, 1, arm[i]).setPosition(...p)));
      for (const [y0] of g.bands) for (const { z, x0, x1 } of g.rows) { strip(beltM, [[y0 - b0 + 0.015, z - g.wide / 2 + 0.15], [y0 - b0 + 0.015, z + g.wide / 2 - 0.15]], x0, x1); for (const e of [-1, 1]) for (const t of every(g.tiers)) { const y = y0 + g.pitch * (t + 0.75), zz = z + e * (g.wide / 2 - g.step * t - 0.3); strip(pipeM, [[y, zz - 0.008], [y + 0.014, zz], [y, zz + 0.008]], x0, x1); } }
    }
  }
  if (s.housing !== "cage") {
    const straw = mat("#b89f78"); // 깔짚
    for (const b of g.litter) beam(b.q * h + 0.012, (b.z0 + b.z1) / 2, 0.02, b.z1 - b.z0, straw, b.x1 - b.x0, (b.x0 + b.x1) / 2);
    const wood = mat(PART.nest), door = mat("#ffffff", { map: pattern(keep, 64, 64, (c) => { c.fillStyle = PART.nest; c.fillRect(0, 0, 64, 64); c.fillStyle = "#3a2417"; c.fillRect(6, 14, 52, 46); }, 1 / 0.6, 1 / 0.5) });
    const slat = mat("#ffffff", { map: pattern(keep, 32, 32, (c) => { c.fillStyle = PART.perch; c.fillRect(0, 0, 32, 20); }, 1, 1 / 0.17), alphaTest: 0.4 }), leg = mat("#6d5a45"), legs: [number, number, number][] = [];
    for (const n of g.nests) {
      const wall = n.z0 < s.width / 2, z = (n.z0 + n.z1) / 2, w = n.z1 - n.z0, len = n.x1 - n.x0, x = (n.x0 + n.x1) / 2;
      beam((n.y0 + n.y1) / 2, z, n.y1 - n.y0 - 0.02, w - 0.04, wood, len, x);
      strip(door, [[n.y1, wall ? n.z1 : n.z0], [n.y0, wall ? n.z1 : n.z0]], n.x0, n.x1);
      beam(n.y0, wall ? n.z1 + 0.18 : n.z0 - 0.18, 0.04, 0.35, wood, len, x); // 오르는 발판
      const lid = beam(n.y1 + 0.16, z, 0.05, w * 1.08, wood, len, x); lid.rotation.x = (wall ? 1 : -1) * 0.3;
      if (n.y0 - n.q * h > 0.2) for (const i of every(Math.floor(len / 3) + 1)) legs.push([n.x0 + i * 3, n.y0 - 0.35, z]);
    }
    for (const p of g.perches) {
      const w = p.z1 - p.z0;
      strip(slat, [[p.y0, p.z0], [p.y0, p.z1]], p.x0, p.x1);
      for (const a of [0.2, 0.5, 0.8]) beam(p.y0 + 0.12, p.z0 + a * w, 0.05, 0.05, leg, p.x1 - p.x0, (p.x0 + p.x1) / 2);
      for (const i of every(Math.floor((p.x1 - p.x0) / 3) + 1)) legs.push([p.x0 + i * 3, p.y0 - 0.35, (p.z0 + p.z1) / 2]);
    }
    if (legs.length) copies(new THREE.BoxGeometry(0.07, 0.7, 0.07), leg, legs);
  }
  if (g.feeders.length || g.waters.length) {
    const red = mat(PART.pan), pipe = mat("#aab6b0"), water = mat(PART.water), nip = mat("#e8eef2"), pans: [number, number, number][] = [], nips: [number, number, number][] = [];
    for (let q = 0; q < s.levels; q++) {
      for (const f of g.feeders) { beam(q * h + 0.6, f.z, 0.06, 0.06, pipe, f.x1 - f.x0, (f.x0 + f.x1) / 2); for (const k of every(Math.floor((f.x1 - f.x0) / 1.1))) pans.push([f.x0 + (k + 0.5) * 1.1, q * h + 0.2, f.z]); }
      for (const f of g.waters) { beam(q * h + 0.45, f.z, 0.05, 0.05, water, f.x1 - f.x0, (f.x0 + f.x1) / 2); for (const k of every(Math.floor((f.x1 - f.x0) / 0.6))) nips.push([f.x0 + (k + 0.5) * 0.6, q * h + 0.38, f.z]); }
    }
    if (pans.length) copies(mergeGeometries([new THREE.CylinderGeometry(0.2, 0.16, 0.1, 10), new THREE.ConeGeometry(0.1, 0.32, 8).translate(0, 0.2, 0)])!, red, pans);
    if (nips.length) copies(new THREE.CylinderGeometry(0.018, 0.018, 0.09, 5), nip, nips);
  }
  for (const [m, list] of strips) { const o = keep(mergeGeometries(list)!); list.forEach((x) => x.dispose()); grp.add(new THREE.Mesh(o, m)); }
  return {
    group: grp,
    set(body: Body) { grp.visible = body !== "off"; for (const { m, o, t } of mats) { const f = body === "faint"; m.opacity = f ? o * 0.16 : o; m.transparent = f || t; m.depthWrite = !f && !t; m.needsUpdate = true; } },
  };
}
