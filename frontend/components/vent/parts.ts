/* 계사 안 구조물의 3D 모양: 케이지(직립식·계단식), 급이통, 집란벨트, 분뇨벨트, 산란상, 횃대, 급이·급수 라인, 닭.
   자리와 치수는 CFD 와 같은 barn.ts 의 cageRows 에서 온다. 닭은 일부만 그린다. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { cageRows, type Barn } from "./barn.ts";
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

function hen() {
  const tint = (g: THREE.BufferGeometry, hex: number) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute("color", new THREE.BufferAttribute(a, 3)); return g; };
  const list = [
    tint(new THREE.SphereGeometry(1, 7, 5).scale(0.17, 0.12, 0.11), 0x9a5229), tint(new THREE.ConeGeometry(0.06, 0.15, 5).rotateZ(0.9).translate(-0.16, 0.08, 0), 0x6e3517),
    tint(new THREE.SphereGeometry(1, 6, 4).scale(0.055, 0.07, 0.05).translate(0.17, 0.15, 0), 0xb06a3a), tint(new THREE.BoxGeometry(0.07, 0.05, 0.02).translate(0.18, 0.225, 0), 0xd8281e),
  ];
  const g = mergeGeometries(list)!;
  list.forEach((x) => x.dispose());
  return g;
}

export function parts(s: Barn, keep: Keep, many: number) {
  const g = cageRows(s), grp = new THREE.Group(), long = g.x1 - g.x0, mid = (g.x0 + g.x1) / 2, h = s.height / s.levels, mats: { m: THREE.Material; o: number; t: boolean }[] = [];
  const mat = (color: string, o: THREE.MeshStandardMaterialParameters = {}) => { const m = keep(new THREE.MeshStandardMaterial({ color, roughness: 0.75, side: THREE.DoubleSide, ...o })); mats.push({ m, o: m.opacity, t: m.transparent }); return m; };
  const beam = (y: number, z: number, hy: number, hz: number, m: THREE.Material, len = long, x = mid) => { const o = new THREE.Mesh(keep(new THREE.BoxGeometry(len, hy, hz)), m); o.position.set(x, y, z); grp.add(o); return o; };
  const dummy = new THREE.Object3D(), copies = (geo: THREE.BufferGeometry, m: THREE.Material, at: [number, number, number][], turn?: (i: number) => [number, number, number]) => {
    const o = new THREE.InstancedMesh(keep(geo), m, Math.max(1, at.length)); keep(o); o.count = at.length;
    at.forEach((p, i) => { dummy.position.set(...p); dummy.rotation.set(...(turn?.(i) ?? [0, 0, 0])); dummy.updateMatrix(); o.setMatrixAt(i, dummy.matrix); });
    grp.add(o); return o;
  };
  const birds: [number, number, number][] = [], yaw: number[] = [], every = (n: number) => Array.from({ length: Math.max(1, n) }, (_, i) => i);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // 다시 그려도 같은 자리
  const cap = Math.round(many / s.levels), most = Math.max(1, ...s.hens);

  if (s.housing === "cage") {
    const wire = pattern(keep, 32, 32, (c) => { c.strokeStyle = "#d5e0da"; c.lineWidth = 5; c.strokeRect(0, 0, 32, 32); }, long / 0.12, Math.max(2, Math.round(g.pitch / 0.15)));
    const wireM = mat("#ffffff", { map: wire, transparent: true, alphaTest: 0.04, depthWrite: false }), feedM = mat(PART.feed, { metalness: 0.2 }), eggM = mat(PART.egg), beltM = mat(PART.manure), postM = mat(PART.cage), front = keep(new THREE.PlaneGeometry(long, g.pitch * 0.82));
    const per = Math.max(1, Math.floor(cap / Math.max(1, g.cages.length / s.levels)));
    for (const [i, c] of g.cages.entries()) {
      const out = i % 2 ? 1 : -1, z = out > 0 ? c.z1 : c.z0, o = new THREE.Mesh(front, wireM);
      o.position.set(mid, c.y0 + g.pitch * 0.5, z); grp.add(o);
      beam(c.y0 + g.pitch * 0.42, z + out * 0.07, 0.1, 0.12, feedM); beam(c.y0 + 0.05, z + out * 0.09, 0.03, 0.15, eggM);
      if (g.stair) beam(c.y0 + 0.02, (c.z0 + c.z1) / 2, 0.02, c.z1 - c.z0, postM); // 케이지 바닥 (그물)
      const n = Math.round((per * s.hens[c.q]) / most);
      if (s.hens[c.q] > 0) for (const k of every(n)) { birds.push([g.x0 + ((k + 0.2 + 0.6 * rnd()) * long) / n, c.y0 + 0.17, z - out * (0.14 + 0.14 * rnd())]); yaw.push(-out * Math.PI / 2 + (rnd() - 0.5)); }
    }
    for (const b of g.belts) beam(b.y - 0.02, (b.z0 + b.z1) / 2, 0.035, b.z1 - b.z0 - 0.06, beltM);
    // 기둥: 직립식은 곧게, 계단식은 A 자로 기울여
    const top = g.pitch * g.tiers, lean = g.stair && g.tiers > 1 ? (g.cages[1].z1 - g.cages[g.tiers * 2 - 1].z1) : 0, posts: [number, number, number][] = [], tilt: number[] = [];
    for (const [y0, y1] of g.bands) for (const z of g.at) for (const i of every(Math.floor(long / 3) + 1)) for (const d of [-1, 1]) { const low = y0 - (y0 % h); posts.push([g.x0 + i * 3, (low + y1) / 2, z + d * (g.wide / 2 - lean / 2)]); tilt.push(-d * Math.atan2(lean, top)); }
    copies(new THREE.BoxGeometry(0.06, (g.bands[0][1] + 0.05) / Math.cos(Math.atan2(lean, top)), 0.05), postM, posts, (i) => [tilt[i], 0, 0]);
  } else {
    const straw = mat("#b89f78"); // 깔짚
    for (let q = 0; q < s.levels; q++) for (const b of g.litter.filter((x) => x.q === q)) beam(q * h + 0.012, (b.z0 + b.z1) / 2, 0.02, b.z1 - b.z0, straw);
    const red = mat(PART.pan), pipe = mat("#aab6b0"), water = mat(PART.water), wood = mat(PART.nest), door = mat("#ffffff", { map: pattern(keep, 64, 64, (c) => { c.fillStyle = PART.nest; c.fillRect(0, 0, 64, 64); c.fillStyle = "#3a2417"; c.fillRect(6, 14, 52, 46); }, Math.round(long / 0.6), 2) });
    const slat = mat("#ffffff", { map: pattern(keep, 32, 32, (c) => { c.fillStyle = PART.perch; c.fillRect(0, 0, 32, 20); }, 1, 9), alphaTest: 0.4 }), leg = mat("#6d5a45"), pans: [number, number, number][] = [], legs: [number, number, number][] = [];
    for (let q = 0; q < s.levels; q++) {
      for (const [i, z] of g.feeders.entries()) { beam(q * h + 0.6, z, 0.06, 0.06, pipe); for (const k of every(Math.floor(long / 1.1))) pans.push([g.x0 + (k + 0.5) * 1.1, q * h + 0.2, z]); if (i) beam(q * h + 0.45, (z + g.feeders[i - 1]) / 2, 0.04, 0.04, water); }
    }
    const pan = mergeGeometries([new THREE.CylinderGeometry(0.2, 0.16, 0.1, 10), new THREE.ConeGeometry(0.1, 0.32, 8).translate(0, 0.2, 0)])!;
    copies(pan, red, pans);
    for (const n of g.nests) {
      const wall = n.z0 < s.width / 2, z = (n.z0 + n.z1) / 2, w = n.z1 - n.z0;
      beam((n.y0 + n.y1) / 2, z, n.y1 - n.y0 - 0.02, w - 0.04, wood);
      const f = new THREE.Mesh(keep(new THREE.PlaneGeometry(long, n.y1 - n.y0)), door); f.position.set(mid, (n.y0 + n.y1) / 2, wall ? n.z1 : n.z0); grp.add(f);
      beam(n.y0, wall ? n.z1 + 0.18 : n.z0 - 0.18, 0.04, 0.35, wood); // 오르는 발판
      const lid = beam(n.y1 + 0.16, z, 0.05, w * 1.08, wood); lid.rotation.x = (wall ? 1 : -1) * 0.3;
      for (const i of every(Math.floor(long / 3) + 1)) legs.push([g.x0 + i * 3, n.y0 / 2 + (n.q * h) / 2, z]);
    }
    for (const p of g.perches) {
      const z = (p.z0 + p.z1) / 2, w = p.z1 - p.z0, o = new THREE.Mesh(keep(new THREE.PlaneGeometry(long, w)), slat);
      o.rotation.x = -Math.PI / 2; o.position.set(mid, p.y0, z); grp.add(o);
      for (const a of [0.2, 0.5, 0.8]) beam(p.y0 + 0.12, p.z0 + a * w, 0.05, 0.05, leg);
      for (const i of every(Math.floor(long / 3) + 1)) legs.push([g.x0 + i * 3, p.q * h + 0.35, z]);
      const n = Math.round((cap * 0.18 * s.hens[p.q]) / most);
      for (let i = 0; i < n; i++) { birds.push([g.x0 + rnd() * long, p.y0 + 0.27, p.z0 + [0.2, 0.5, 0.8][i % 3] * w]); yaw.push(rnd() < 0.5 ? Math.PI / 2 : -Math.PI / 2); }
    }
    copies(new THREE.BoxGeometry(0.07, 0.7, 0.07), leg, legs);
    for (const b of g.litter) { const n = Math.round((cap * 0.8 * s.hens[b.q]) / most / (g.litter.length / s.levels)); for (let i = 0; i < n; i++) { birds.push([g.x0 + rnd() * long, b.y0 + 0.15, b.z0 + 0.2 + rnd() * (b.z1 - b.z0 - 0.4)]); yaw.push(rnd() * 6.28); } }
  }
  const henM = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })), hotM = keep(new THREE.MeshBasicMaterial());
  mats.push({ m: henM, o: 1, t: false }, { m: hotM, o: 1, t: false });
  const flock = copies(hen(), henM, birds, (i) => [0, yaw[i], 0]), white = new THREE.Color(1, 1, 1);
  birds.forEach((_, i) => flock.setColorAt(i, white));
  return {
    group: grp,
    set(body: Body) { grp.visible = body !== "off"; for (const { m, o, t } of mats) { const f = body === "faint"; m.opacity = f ? o * 0.16 : o; m.transparent = f || t; m.depthWrite = !f && !t; m.needsUpdate = true; } },
    /** 닭을 그 자리의 값으로 칠한다. of 가 없으면 원래 색 */
    tone(of: ((x: number, y: number, z: number) => THREE.Color) | null) { flock.material = of ? hotM : henM; birds.forEach((p, i) => flock.setColorAt(i, of ? of(...p) : white)); if (flock.instanceColor) flock.instanceColor.needsUpdate = true; },
  };
}
