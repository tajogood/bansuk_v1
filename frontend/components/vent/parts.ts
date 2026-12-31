/* 계사 안 구조물의 3D 모양: 케이지(직립식·계단식), 급이통, 집란벨트, 분뇨벨트, 산란상, 횃대, 급이·급수 라인, 닭.
   자리와 치수는 CFD 와 같은 barn.ts 의 cageRows 에서 온다. 닭은 일부만 그린다. */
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

function hen() {
  const tint = (g: THREE.BufferGeometry, hex: number) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute("color", new THREE.BufferAttribute(a, 3)); return g; };
  const list = [
    tint(new THREE.SphereGeometry(1, 8, 6).scale(0.165, 0.105, 0.085), 0x9a5229), tint(new THREE.ConeGeometry(0.06, 0.15, 5).rotateZ(0.9).translate(-0.16, 0.08, 0), 0x6e3517),
    tint(new THREE.CylinderGeometry(0.028, 0.055, 0.13, 6).rotateZ(-0.5).translate(0.155, 0.1, 0), 0xa65f33), tint(new THREE.SphereGeometry(1, 7, 5).scale(0.038, 0.034, 0.028).translate(0.19, 0.165, 0), 0xb06a3a), tint(new THREE.ConeGeometry(0.012, 0.035, 4).rotateZ(-1.57).translate(0.24, 0.16, 0), 0xd9b36a), tint(new THREE.BoxGeometry(0.05, 0.035, 0.008).translate(0.19, 0.208, 0), 0xd8281e), tint(new THREE.BoxGeometry(0.014, 0.035, 0.03).translate(0.212, 0.128, 0), 0xd8281e),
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
  /** 케이지 한 줄(단·면마다)의 닭: 보는 자리 둘레는 촘촘히, 나머지는 성기게 */
  const lines: { z: number; put: (x: number, r: number, r2: number) => void }[] = [];
  const cap = Math.round(many / s.levels), most = Math.max(1, ...s.hens);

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
  if (s.housing === "cage") {
    const mesh = (size: number, w: number, bars: boolean) => pattern(keep, 64, 64, (c) => { c.fillStyle = "#e3eae7"; for (const i of [0, 1]) { c.fillRect(i * 32, 0, w, 64); if (!bars || !i) c.fillRect(0, i * 32, 64, w); } }, 1 / size, 1 / size), thin = { transparent: true, depthWrite: false, alphaTest: 0.03 };
    const barM = mat("#ffffff", { map: mesh(0.14, 6, true), ...thin }), netM = mat("#cfd8d4", { map: mesh(0.1, 5, false), ...thin }), feedM = mat(PART.feed, { metalness: 0.25, roughness: 0.5 }), trayM = mat("#aab5b0"), eggM = mat(PART.egg), beltM = mat(PART.manure), postM = mat(PART.cage, { metalness: 0.2 }), pipeM = mat(PART.water), boardM = mat("#d9ddd6");
    const walls: [number, number, number][] = [], eggs: [number, number, number][] = [], cell = g.stair ? 0.4 : 0.6, gapE = Math.max(1.5, (g.cages.length * long) / 2600), top = g.pitch * g.tiers;
    for (const [i, c] of g.cages.entries()) {
      const out = i % 2 ? 1 : -1, f = profile(g, c, out);
      strip(barM, f.front);
      for (const line of [f.lid, f.back, f.floor]) strip(netM, line);
      strip(trayM, f.tray); strip(eggM, f.eggs); strip(feedM, f.trough);
      if (f.board) strip(boardM, f.board);
      for (const k of every(Math.floor(long / cell / 2) + 1)) walls.push([g.x0 + k * cell * 2, (f.y + c.y1) / 2, f.edge - (out * f.d) / 2]); // 칸막이는 두 칸에 하나만 그린다
      if (s.hens[c.q] <= 0) continue;
      for (const k of every(Math.floor(long / gapE))) eggs.push([g.x0 + (k + rnd()) * gapE, f.y + 0.022, f.edge + out * (0.04 + 0.05 * rnd())]);
      lines.push({ z: f.edge, put: (x, r, r2) => { const deep = 0.17 + Math.max(0, f.d - 0.36) * r; birds.push([x, f.y + 0.14 + deep * 0.12, f.edge - out * deep]); yaw.push((out > 0 ? -1 : 1) * Math.PI / 2 + (r2 - 0.5) * 0.9); } });
    }
    const high = g.cages[0].y1 - profile(g, g.cages[0], -1).y, net = copies(new THREE.PlaneGeometry(g.cages[0].z1 - g.cages[0].z0, high), netM, walls, () => [0, Math.PI / 2, 0]);
    net.renderOrder = 1;
    copies(new THREE.SphereGeometry(1, 7, 5).scale(0.028, 0.021, 0.021), mat("#c98d5e"), eggs);
    const posts: [number, number, number][] = [], arms: [number, number, number][] = [], drums: [number, number, number][] = [];
    if (!g.stair) {
      for (const b of g.belts) { for (const e of [-0.012, 0.012]) strip(beltM, [[b.y + e, b.z0 + 0.03], [b.y + e, b.z1 - 0.03]]); const z = (b.z0 + b.z1) / 2, y = b.y + g.pitch - 0.07; strip(pipeM, [[y, z - 0.012], [y + 0.025, z], [y, z + 0.012]]); for (const x of [g.x0 - 0.05, g.x1 + 0.05]) drums.push([x, b.y, z]); }
      // 곧은 기둥 (1.2m 마다), 양 끝의 벨트 롤러, 급이통을 채우며 다니는 호퍼
      for (const [y0] of g.bands) for (const z of g.at) for (const i of every(Math.floor(long / 1.206) + 1)) for (const e of [-1, 1]) posts.push([g.x0 + i * 1.206, y0 - 0.09 + top / 2, z + e * (g.wide / 2 + 0.005)]);
      copies(new THREE.BoxGeometry(0.035, top + 0.18, 0.03), postM, posts);
      copies(new THREE.CylinderGeometry(0.05, 0.05, g.wide - 0.04, 10).rotateX(Math.PI / 2), beltM, drums);
      const hopM = mat("#7d8f9c", { metalness: 0.2 }), hop: [number, number, number][] = [], x = g.x0 + long * 0.35;
      for (const [y0] of g.bands) for (const z of g.at) { for (const e of [-1, 1]) { const zz = z + e * (g.wide / 2 + 0.2); for (const t of every(g.tiers)) hop.push([x, y0 + g.pitch * (t + 0.8), zz]); beam(y0 + top / 2, zz + e * 0.08, top + 0.12, 0.03, postM, 0.04, x); } beam(y0 + top + 0.06, z, 0.05, g.wide + 0.56, postM, 0.06, x); }
      copies(new THREE.BoxGeometry(0.5, g.pitch * 0.32, 0.13), hopM, hop);
      if (g.walks.length) { const m = mat(PART.deck, { map: mesh(0.12, 9, false), ...thin }), edge = [0, ...g.at.flatMap((z) => [z - g.wide / 2 - 0.02, z + g.wide / 2 + 0.02]), s.width]; for (const y of g.walks) for (let k = 0; k < edge.length; k += 2) strip(m, [[y, edge[k]], [y, edge[k + 1]]]); }
    } else {
      // A 자 다리 (1.95m 마다)와 단마다 케이지를 받치는 팔
      const b0 = g.bands[0][0], foot = g.wide / 2 - 0.12, lean = Math.atan2(foot - 0.03, b0 + top), tilt: number[] = [], arm: number[] = [];
      for (const [y0, y1] of g.bands) for (const z of g.at) for (const i of every(Math.floor(long / 1.95) + 1)) for (const e of [-1, 1]) {
        const x = g.x0 + i * 1.95, low = y0 - b0;
        posts.push([x, (low + y1) / 2, z + (e * (foot + 0.03)) / 2]); tilt.push(-e * lean);
        for (const t of every(g.tiers)) { const o = g.wide / 2 - g.step * t, a = foot * (1 - (b0 + g.pitch * t) / (b0 + top)); arms.push([x, y0 + g.pitch * t + 0.012, z + (e * (o + a)) / 2]); arm.push(Math.max(0.05, o - a)); }
      }
      copies(new THREE.BoxGeometry(0.045, (b0 + top) / Math.cos(lean), 0.04), postM, posts, (i) => [tilt[i], 0, 0]);
      const bar = copies(new THREE.BoxGeometry(0.035, 0.03, 1), postM, arms), m4 = new THREE.Matrix4();
      arms.forEach((p, i) => bar.setMatrixAt(i, m4.makeScale(1, 1, arm[i]).setPosition(...p)));
      for (const [y0] of g.bands) for (const z of g.at) { strip(beltM, [[y0 - b0 + 0.015, z - g.wide / 2 + 0.15], [y0 - b0 + 0.015, z + g.wide / 2 - 0.15]]); for (const e of [-1, 1]) for (const t of every(g.tiers)) { const y = y0 + g.pitch * (t + 0.75), zz = z + e * (g.wide / 2 - g.step * t - 0.3); strip(pipeM, [[y, zz - 0.008], [y + 0.014, zz], [y, zz + 0.008]]); } }
    }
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
  for (const [m, list] of strips) { const o = keep(mergeGeometries(list)!); list.forEach((x) => x.dispose()); grp.add(new THREE.Mesh(o, m)); }
  const henM = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })), hotM = keep(new THREE.MeshBasicMaterial());
  mats.push({ m: henM, o: 1, t: false }, { m: hotM, o: 1, t: false });
  const hash = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); }; // 같은 자리에는 늘 같은 닭
  /** 케이지 닭의 자리. at: 서 있는 곳 [x, z] (밖에서 볼 때는 null) */
  const fill = (at: [number, number] | null) => {
    if (!lines.length) return;
    birds.length = yaw.length = 0;
    const near = lines.map((l) => !!at && Math.abs(l.z - at[1]) < 2.2), some = near.filter(Boolean).length, span = 26, dense = Math.max(0.2, (some * span) / (many * 0.7)), rest = (at ? 0.3 : 1) * many, wide = Math.max(0.3, ((lines.length - (at ? some * (span / long) : 0)) * long) / rest);
    lines.forEach((l, i) => {
      const from = at ? at[0] - 5 : 0, to = from + span;
      if (near[i]) for (let k = Math.ceil((Math.max(g.x0, from) - g.x0) / dense); g.x0 + (k + 1) * dense < Math.min(g.x1, to); k++) l.put(g.x0 + (k + 0.25 + 0.5 * hash(i, k)) * dense, hash(k, i + 9), hash(k + 5, i));
      for (let k = 0; g.x0 + (k + 1) * wide < g.x1; k++) { const x = g.x0 + (k + 0.2 + 0.6 * hash(i, k)) * wide; if (!near[i] || x < from || x > to) l.put(x, hash(k, i + 9), hash(k + 5, i)); }
    });
    birds.length = yaw.length = Math.min(birds.length, room);
  };
  const room = lines.length ? Math.round(many * 1.15) + lines.length : birds.length;
  fill(null);
  const pad = Array.from({ length: room }, (_, i) => birds[i] ?? [0, -99, 0] as [number, number, number]);
  const flock = copies(hen(), henM, pad, (i) => [0, yaw[i] ?? 0, 0]), white = new THREE.Color(1, 1, 1);
  pad.forEach((_, i) => flock.setColorAt(i, white));
  flock.count = birds.length; flock.frustumCulled = false;
  return {
    group: grp,
    set(body: Body) { grp.visible = body !== "off"; for (const { m, o, t } of mats) { const f = body === "faint"; m.opacity = f ? o * 0.16 : o; m.transparent = f || t; m.depthWrite = !f && !t; m.needsUpdate = true; } },
    /** 통로에 서면 그 둘레를 촘촘히 채운다 */
    stand(at: [number, number] | null) { if (!lines.length) return; fill(at); birds.forEach((p, i) => { dummy.position.set(...p); dummy.rotation.set(0, yaw[i], 0); dummy.updateMatrix(); flock.setMatrixAt(i, dummy.matrix); }); flock.count = birds.length; flock.instanceMatrix.needsUpdate = true; },
    /** 닭을 그 자리의 값으로 칠한다. of 가 없으면 원래 색 */
    tone(of: ((x: number, y: number, z: number) => THREE.Color) | null) { flock.material = of ? hotM : henM; birds.forEach((p, i) => flock.setColorAt(i, of ? of(...p) : white)); if (flock.instanceColor) flock.instanceColor.needsUpdate = true; },
  };
}
