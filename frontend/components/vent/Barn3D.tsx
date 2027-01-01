"use client";

/* 3D 계사. 층마다 CFD 값(없으면 빠른 계산의 72칸)을 바람 선이나 히트맵 덩어리로 보여 준다.
   값을 나타내는 것(선, 히트맵)은 빛을 받지 않고 비치지도 않게 칠해 범례의 색과 똑같이 보인다. 구조물은 parts.ts.
   three.js 는 이 화면에서만 불러온다. 그림을 못 그리는 기기에서는 onFail 로 알린다. */
import { useEffect, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { VentStep } from "@/lib/api";
import { fixtures, type Pick } from "./fixtures";
import { parts } from "./parts";
import { cageRows, cellAt, laneOf, profile, spotsOf, type Barn, type Field } from "./barn.ts";
import { type Body, colorOf, FULL, show as text, type Metric, type Range } from "./color";
import type { Plane } from "./Slice";

export type Look = { view: "flow" | "heat"; metric: Metric; plane: Plane; pos: number; solid: "fog" | "block" | "many" | "one"; dense: number; wind: boolean; range: Range; body: Body; inside: boolean; walk: number; /** 케이지 층: null 계사 전체의 공기, -1 모든 케이지, 0부터 그 층 */ tier: number | null };
type Floor = { step: VentStep; field: Field };
/** playing: 시간을 흘려 보는 중. 이때는 바람을 풀지 않으므로 선을 그리지 않고 온도 안개만 보인다 */
/** 가리킨 것과 그 자리 (계사 안 좌표 m, f: 몇 번째 묶음), sx·sy: 화면 자리 */
export type Hover = Pick & { x: number; y: number; z: number; f: number; sx: number; sy: number; w: number; h: number };
/** 3D 위에 띄우는 이름표. y 는 묶음 안의 높이 */
export type Pin = { id: string; f: number; x: number; y: number; z: number; node: ReactNode };
/** 바깥 하늘: 시각, 일사 W/㎡, 비 mm/h, 눈 cm/h */
export type Sky = { hour: number; sun: number; rain: number; snow: number };
/** 마우스로 배치할 때. ghost: 놓거나 옮기는 중인 물건의 테두리, tool: 새로 놓는 중. 자리는 계사 안 좌표 m */
export type Edit = { ghost: { x: number; y: number; z: number; len: number; wid: number; hei: number } | null; tool: boolean; over: (x: number, z: number) => void; press: (x: number, z: number) => void; drop: () => void };
type Props = { edit?: Edit; sky?: Sky; pins?: Pin[]; sel?: string | null; onHover?: (h: Hover | null) => void; onPick?: (h: Hover) => void; playing: boolean; spec: Barn; floors: Floor[]; only: number | null; fanMm: number; look: Look; onFail: () => void; label: string };
/** 반투명 히트맵: 시선을 따라가며 칸마다의 값을 색 안개로 겹친다. 가운데 값은 맑게, 양 끝(차갑고 더운 곳)은 진하게 */
const FOG_V = "varying vec3 p; void main() { p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }";
const FOG_F = `precision highp float; precision highp sampler3D;
uniform sampler3D map; uniform sampler2D lut; uniform sampler2D deep; uniform vec2 res; uniform vec3 size, eye, fwd; uniform float dense, near, far; uniform bool stop; uniform bool up; varying vec3 p;
float rnd(vec2 s) { return fract(sin(dot(s, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 d = normalize(p - eye), a = (-0.5 * size - eye) / d, b = (0.5 * size - eye) / d, lo = min(a, b), hi = max(a, b);
  float t0 = max(0.0, max(lo.x, max(lo.y, lo.z))), t1 = min(hi.x, min(hi.y, hi.z));
  if (stop) { float z = near * far / (far - (far - near) * texture2D(deep, gl_FragCoord.xy / res).r); t1 = min(t1, z / dot(d, fwd)); } // 구조물 앞까지만
  float h = (t1 - t0) / 72.0;
  if (h <= 0.0) discard;
  vec4 sum = vec4(0.0);
  float t = t0 + h * rnd(gl_FragCoord.xy);
  for (int i = 0; i < 72 && sum.a < 0.985; i++, t += h) {
    float v = texture(map, (eye + d * t) / size + 0.5).r, w = up ? 0.03 + pow(v, 1.7) : 0.035 + pow(abs(v - 0.5) * 2.0, 2.2);
    float k = 1.0 - exp(-w * dense * h);
    sum += (1.0 - sum.a) * k * vec4(texture2D(lut, vec2(v * 0.996 + 0.002, 0.5)).rgb, 1.0);
  }
  gl_FragColor = sum;
}`;
const DARK = 0x101c22;
const DOTS = 1300, TAIL = 0.5, FAST = 5; // 층마다 선 개수, 꼬리 길이(초), 실제보다 빠르게

export default function Barn3D({ edit, sky, pins, sel, onHover, onPick, playing, spec, floors, only, fanMm, look, onFail, label }: Props) {
  const chip = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const live = useRef({ floors, look, playing, sky, pins, sel, onHover, onPick, edit });
  // 물건을 하나 옮길 때마다 화면을 새로 만들지 않도록 그리개와 보던 자리를 이어 쓴다
  const kept = useRef<{ gl: THREE.WebGLRenderer; eye: { key: string; pos: THREE.Vector3; to: THREE.Vector3 } | null } | null>(null);
  live.current = { floors, look, playing, sky, pins, sel, onHover, onPick, edit };
  const shape = [spec.length, spec.width, spec.height, spec.tiers, spec.housing, spec.fans, spec.pad_area > 0, spec.inlet, fanMm, floors.length, only, spec.levels, spec.deck, spec.void_width, spec.deck_open, spec.cage_form, spec.rows, spec.nests, spec.perch, !!sky, !!onHover, JSON.stringify(spec.items ?? null)].join("|");

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!kept.current) { try { kept.current = { gl: new THREE.WebGLRenderer({ antialias: true, alpha: true }), eye: null }; } catch { onFail(); return; } }
    const mem = kept.current, gl = mem.gl;
    const { length: L, width: W, height: H } = spec, N = floors.length, one = spec.levels > 1;
    gl.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
    if (gl.domElement.parentNode !== el) el.appendChild(gl.domElement);
    const scene = new THREE.Scene(), world = new THREE.Group();
    world.position.set(-L / 2, 0, -W / 2); // 안쪽 좌표는 앞 끝 0, 바닥 0, 왼벽 0
    scene.add(world);
    const cam = new THREE.PerspectiveCamera(42, 2, 1, 3000), ctl = new OrbitControls(cam, gl.domElement);
    // 모두 볼 때는 층을 벌려 놓고, 한 층만 볼 때는 제자리에 두고 나머지를 틀로 그린다
    const lift = only === null && N > 1 ? H * 1.9 : H, tall = lift * (N - 1) + H, rise = W * 0.14;
    const look0 = new THREE.Vector3(L * 0.06, tall * 0.45, 0);
    ctl.target.copy(look0);
    ctl.enableDamping = true; ctl.enablePan = false; ctl.maxPolarAngle = Math.PI / 2 - 0.02; ctl.minDistance = W * 0.6; ctl.maxDistance = L * 3.2;
    gl.domElement.style.touchAction = "pan-y"; // 휴대폰: 한 손가락은 스크롤, 두 손가락이 돌리기
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9a92, 2.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5), hemi = scene.children.find((x) => x instanceof THREE.HemisphereLight) as THREE.HemisphereLight;
    sun.position.set(L * 0.3, 80, 70);
    scene.add(sun);
    const own: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => { own.push(x); return x; };
    const solid = (o: THREE.MeshStandardMaterialParameters) => keep(new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide, ...o }));
    const slab = solid({ color: 0xb4beb8 }), roof = solid({ color: 0xcdd8d1, transparent: true, opacity: 0.13, depthWrite: false }), line = keep(new THREE.LineBasicMaterial({ color: 0x7c8f86 }));
    const frame = solid({ color: 0x52615a }), bladeOn = solid({ color: 0x25c486, emissive: 0x0f6b47 });
    const D = fanMm / 1000, ring = keep(new THREE.TorusGeometry(D * 0.46, D * 0.05, 8, 26)), blade = keep(new THREE.BoxGeometry(D * 0.84, D * 0.15, 0.03));
    const spots = spotsOf(spec, fanMm), g = cageRows(spec), floorG = keep(new THREE.BoxGeometry(L, 0.18, W));
    const endM = solid({ color: 0x6d7f76, transparent: true, opacity: 0.5 }), padM = solid({ color: 0x2f8fd0, transparent: true, opacity: 0.8 }), flapM = solid({ color: 0x6d7f76 });
    const storey = H / spec.levels, wallM = solid({ color: 0xcfd6d1 });
    // 구조물까지의 거리: 히트맵 안개를 그 앞에서 멈춘다
    const deep = keep(new THREE.WebGLRenderTarget(4, 4, { depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) }));

    const frontG = keep(new THREE.BoxGeometry(0.4, storey * 0.82, W * 0.96)), deckM = solid({ color: 0x5b7f9c, transparent: true, opacity: spec.deck === "walk" ? 0.4 : 0.6, depthWrite: false });
    const shutG = keep(new THREE.CircleGeometry(D * 0.44, 26)), shutM = solid({ color: 0x8d9b94 }), slatG = keep(new THREE.BoxGeometry(D * 0.8, D * 0.035, 0.04)), fogG = keep(new THREE.BoxGeometry(L, H, W)), sheetG = keep(new THREE.PlaneGeometry(1, 1)), lineM = keep(new LineMaterial({ vertexColors: true, linewidth: 2.2 }));

    // 바깥: 땅, 비와 눈
    const out = new THREE.Group(), DROPS = 700, wet = new Float32Array(DROPS * 6), rainG = keep(new THREE.BufferGeometry()), rainM = keep(new THREE.LineBasicMaterial({ color: 0x9cc7ea, transparent: true, opacity: 0.5 })), snowG = keep(new THREE.BufferGeometry()), snowM = keep(new THREE.PointsMaterial({ color: 0xffffff, size: 0.35, transparent: true, opacity: 0.85 })), flakes = new Float32Array(DROPS * 3);
    const drop = (a: Float32Array, i: number, top: boolean) => { let x = 0, z = 0; do { x = (Math.random() - 0.5) * L * 1.7; z = (Math.random() - 0.5) * (W + L * 0.7); } while (Math.abs(x) < L / 2 + 1 && Math.abs(z) < W / 2 + 1); a[i] = x; a[i + 1] = top ? 26 + Math.random() * 6 : Math.random() * 30; a[i + 2] = z; };
    if (sky) {
      const el2 = document.createElement("canvas"); el2.width = el2.height = 256;
      const c = el2.getContext("2d")!, gr = c.createRadialGradient(128, 128, 10, 128, 128, 128); gr.addColorStop(0, "rgba(86,120,104,.55)"); gr.addColorStop(0.6, "rgba(60,90,84,.25)"); gr.addColorStop(1, "rgba(40,60,60,0)"); c.fillStyle = gr; c.fillRect(0, 0, 256, 256);
      const land = new THREE.Mesh(keep(new THREE.PlaneGeometry(L * 2.4, L * 2.4)), keep(new THREE.MeshBasicMaterial({ map: keep(new THREE.CanvasTexture(el2)), transparent: true, depthWrite: false }))); land.rotation.x = -Math.PI / 2; land.position.y = -0.25; land.renderOrder = -2; out.add(land);
      const grid = new THREE.GridHelper(L * 1.8, 36, 0x4d7a70, 0x335650); (grid.material as THREE.Material).transparent = true; (grid.material as THREE.Material).opacity = 0.28; (grid.material as THREE.Material).depthWrite = false; keep(grid.geometry); keep(grid.material as THREE.Material); grid.position.y = -0.22; grid.renderOrder = -1; out.add(grid);
      for (let i = 0; i < DROPS; i++) { drop(flakes, i * 3, false); drop(wet, i * 6, false); }
      rainG.setAttribute("position", new THREE.BufferAttribute(wet, 3)); snowG.setAttribute("position", new THREE.BufferAttribute(flakes, 3));
      const a = new THREE.LineSegments(rainG, rainM), b = new THREE.Points(snowG, snowM); a.frustumCulled = b.frustumCulled = false; a.name = "rain"; b.name = "snow"; out.add(a, b);
      scene.add(out);
    }
    const mark = new THREE.LineSegments(keep(new THREE.EdgesGeometry(keep(new THREE.BoxGeometry(1, 1, 1)))), keep(new THREE.LineBasicMaterial({ color: 0xffd34d, depthTest: false, transparent: true }))); // 고른 물건의 테두리
    mark.visible = false; mark.renderOrder = 9;

    const units = floors.map((_, f) => {
      const grp = new THREE.Group(), on = only === null || only === f;
      grp.position.y = lift * f;
      world.add(grp);
      const base = new THREE.Mesh(floorG, slab);
      base.position.set(L / 2, -0.1, W / 2);
      if (on || f === 0) grp.add(base);
      const pts: number[] = [], seg = (...a: number[]) => pts.push(...a);
      for (const x of [0, L]) { for (const z of [0, W]) seg(x, 0, z, x, H, z); seg(x, H, 0, x, H, W); seg(x, 0, 0, x, 0, W); }
      for (const z of [0, W]) { seg(0, H, z, L, H, z); seg(0, 0, z, L, 0, z); }
      if (f === N - 1) { for (const x of [0, L]) seg(x, H, 0, x, H + rise, W / 2, x, H + rise, W / 2, x, H, W); seg(0, H + rise, W / 2, L, H + rise, W / 2); }
      const lg = keep(new THREE.BufferGeometry());
      lg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      grp.add(new THREE.LineSegments(lg, line));
      if (f === N - 1) for (const s of [0, 1]) { const r = new THREE.Mesh(keep(new THREE.PlaneGeometry(L, Math.hypot(W / 2, rise))), roof); r.position.set(L / 2, H + rise / 2, W * (s ? 0.75 : 0.25)); r.rotation.x = -Math.PI / 2 + (s ? 1 : -1) * Math.atan2(rise, W / 2); grp.add(r); }
      const hubs = spots.map((s) => {
        const o = new THREE.Group(), hub = new THREE.Group();
        o.position.set(s.x, s.y, s.z);
        o.rotation.y = s.wall === "end" ? Math.PI / 2 : 0;
        o.add(new THREE.Mesh(ring, frame));
        if (on) { for (let b = 0; b < 3; b++) { const m = new THREE.Mesh(blade, bladeOn); m.rotation.z = (b * Math.PI) / 3; hub.add(m); } o.add(hub); }
        // 멈춘 팬의 닫힌 셔터
        const shut = new THREE.Group();
        shut.add(new THREE.Mesh(shutG, shutM));
        for (const v of [-0.27, -0.09, 0.09, 0.27]) for (const side of [1, -1]) { const b = new THREE.Mesh(slatG, frame); b.position.set(0, v * D, side * 0.03); shut.add(b); }
        o.add(shut);
        grp.add(o);
        return { hub, shut };
      });
      if (!on) return null;
      const body = parts(spec, keep), kit = onHover || spec.items ? fixtures(spec, spots, D, keep, one ? null : f) : null;
      grp.add(body.group);
      if (kit) grp.add(kit.group);
      // 통로에서 볼 때만 보이는 벽과 천장
      const walls = new THREE.Group();
      for (const z of [-0.06, W + 0.06]) { const o = new THREE.Mesh(keep(new THREE.PlaneGeometry(L, H)), wallM); o.position.set(L / 2, H / 2, z); walls.add(o); }
      { const o = new THREE.Mesh(keep(new THREE.PlaneGeometry(W, H)), wallM); o.position.set(L + 0.3, H / 2, W / 2); o.rotation.y = Math.PI / 2; walls.add(o); }
      if (f < N - 1) { const o = new THREE.Mesh(floorG, wallM); o.position.set(L / 2, H + 0.1, W / 2); walls.add(o); }
      grp.add(walls);
      const fronts = g.bands.map((_b, q) => { const o = new THREE.Mesh(frontG, endM); o.position.set(0, storey * (q + 0.47), W / 2); if (spec.inlet !== "side") grp.add(o); return o; });
      // 층 바닥: 복도 바닥(구멍 난 판) 또는 양옆 바닥
      for (let q = 1; q < spec.levels; q++) {
        const strips = spec.deck === "side" ? [[0, g.side], [W - g.side, W]] : [0, ...g.at.flatMap((z) => [z - g.wide / 2, z + g.wide / 2]), W].reduce<number[][]>((a, v, i, l) => (i % 2 ? a : [...a, [v, l[i + 1]]]), []);
        for (const [a, b] of strips) { const o = new THREE.Mesh(keep(new THREE.BoxGeometry(L, 0.1, b - a)), deckM); o.position.set(L / 2, storey * q, (a + b) / 2); grp.add(o); }
      }
      // 케이지 층마다 앞면과 윗면: 그 자리 공기의 값으로 칠한다
      const SEG = 48, skins = spec.housing !== "cage" ? [] : Array.from({ length: g.tiers }, (_, t) => {
        const pos: number[] = [], ix: number[] = [], from: number[] = [];
        g.cages.forEach((c, i) => {
          if (Math.round((c.y0 - g.bands[c.q][0]) / g.pitch) !== t) return;
          const out = i % 2 ? 1 : -1, p = profile(g, c, out), e = p.edge + out * 0.012, back = p.edge - out * p.d, top = c.y1 - 0.01;
          for (const [a, b] of [[[p.y, e], [top, e]], [[top, e], [top, back]]]) for (let s = 0; s <= SEG; s++) {
            const x = c.x0 + (s / SEG) * (c.x1 - c.x0), k = pos.length / 3;
            pos.push(x, a[0], a[1], x, b[0], b[1]);
            from.push(x, (c.y0 + c.y1) / 2, (c.z0 + c.z1) / 2);
            if (s < SEG) ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
          }
        });
        const geo = keep(new THREE.BufferGeometry());
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(pos.length), 3)); geo.setIndex(ix);
        const m = new THREE.Mesh(geo, keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.82 }))); m.visible = false; grp.add(m);
        return { m, geo, from };
      });
      const flaps: THREE.Mesh[] = [];
      if (spec.inlet !== "end") { const n = Math.max(4, Math.round(L / 3)), fg = keep(new THREE.BoxGeometry(1.2, 0.4, 0.08)); for (let i = 0; i < n; i++) for (let q = 0; q < spec.levels; q++) for (const z of [0, W]) { const o = new THREE.Mesh(fg, flapM); o.position.set(((i + 0.5) * L) / n, storey * (q + 0.88), z); grp.add(o); flaps.push(o); } }
      const sheets = Array.from({ length: 8 }, () => { const s = new THREE.Mesh(sheetG, keep(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))); s.userData.f = f; s.visible = false; grp.add(s); return s; });
      const fogM = keep(new THREE.ShaderMaterial({ vertexShader: FOG_V, fragmentShader: FOG_F, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, uniforms: { map: { value: null }, lut: { value: null }, size: { value: new THREE.Vector3(L, H, W) }, eye: { value: new THREE.Vector3() }, dense: { value: 0.3 }, up: { value: false }, deep: { value: deep.depthTexture }, res: { value: new THREE.Vector2(1, 1) }, fwd: { value: new THREE.Vector3() }, near: { value: 1 }, far: { value: 3000 }, stop: { value: false } } }));
      const fog = new THREE.Mesh(fogG, fogM);
      fog.position.set(L / 2, H / 2, W / 2);
      fog.visible = false;
      grp.add(fog);
      const pos = new Float32Array(DOTS * 3), age = new Float32Array(DOTS), ends = new Float32Array(DOTS * 6), col = new Float32Array(DOTS * 6);
      const lgeo = keep(new LineSegmentsGeometry());
      lgeo.setPositions(ends); lgeo.setColors(col);
      const trail = new LineSegments2(lgeo, lineM);
      trail.frustumCulled = false; trail.renderOrder = 2;
      grp.add(trail);
      return { f, kit, hubs, body, walls, fronts, flaps, skins, sheets, fog, fogM, pos, age, ends, col, lgeo, trail, seen: null as Floor | null, look: null as Look | null };
    }).filter((x) => x !== null);
    type Unit = (typeof units)[number];

    const at = (F: Field, x: number, y: number, z: number) => Math.max(0, Math.min(F.nx - 1, Math.floor((x / L) * F.nx))) + F.nx * (Math.max(0, Math.min(F.ny - 1, Math.floor((y / H) * F.ny))) + F.ny * Math.max(0, Math.min(F.nz - 1, Math.floor((z / W) * F.nz))));
    const spawn = (u: Unit, F: Field, end: boolean, i: number) => {
      const p = u.pos, r = Math.random;
      u.age[i] = 2 + r() * 9;
      if (F.real && r() < 0.3) { // 입기구에서 시작하는 선
        if (end) { p[i * 3] = 0.3; p[i * 3 + 1] = storey * (Math.floor(r() * spec.levels) + 0.1 + 0.75 * r()); p[i * 3 + 2] = W * r(); } else { const n = Math.max(4, Math.round(L / 3)); p[i * 3] = ((Math.floor(r() * n) + 0.5 + (r() - 0.5) * 0.3) * L) / n; p[i * 3 + 1] = storey * (Math.floor(r() * spec.levels) + 0.88); p[i * 3 + 2] = r() < 0.5 ? 0.25 : W - 0.25; }
      } else { p[i * 3] = r() * L; p[i * 3 + 1] = H * (0.04 + 0.92 * r()); p[i * 3 + 2] = W * (0.03 + 0.94 * r()); }
    };
    for (const u of units) for (let i = 0; i < DOTS; i++) spawn(u, live.current.floors[u.f].field, live.current.floors[u.f].step.end, i);

    let moved = false, inside = false;
    // 통로에서 보기: 가운데에 가까운 통로에 서서 팬 쪽을 본다
    const mine = laneOf(spec, g), lane = (mine[0] + mine[1]) / 2;
    const stand = (walk: number) => {
      const y = (one ? 0 : lift * (only ?? 0)) + (one ? storey * Math.min(only ?? 0, spec.levels - 1) : 0) + 1.6, x = 0.6 + walk * (L - 4) - L / 2, look = ctl.target.clone().sub(cam.position).normalize();
      if (!inside) look.set(1, -0.03, 0).normalize();
      cam.position.set(x, y, lane - W / 2); ctl.target.copy(cam.position).addScaledVector(look, 0.4); cam.lookAt(ctl.target);
    };
    ctl.addEventListener("start", () => { moved = true; });
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      gl.setSize(w, h); lineM.resolution.set(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
      if (moved || inside) return;
      const dir = new THREE.Vector3(1.25, N > 1 ? 0.5 : 0.62, 1).normalize(), v = new THREE.Vector3();
      for (let d = W; d < L * 4; d *= 1.03) {
        cam.position.copy(look0).addScaledVector(dir, d); cam.lookAt(look0); cam.updateMatrixWorld();
        let ok = true;
        for (const x of [-L / 2, L / 2]) for (const y of [0, tall + rise]) for (const z of [-W / 2, W / 2]) { v.set(x, y, z).project(cam); ok &&= Math.abs(v.x) < 0.96 && Math.abs(v.y) < 0.93; }
        if (ok) break;
      }
    };
    const same = `${L}|${W}|${H}|${N}|${only}|${live.current.look.inside}|${live.current.look.walk}`;
    if (mem.eye?.key === same && !live.current.look.inside) { moved = true; cam.position.copy(mem.eye.pos); ctl.target.copy(mem.eye.to); cam.lookAt(ctl.target); }
    size();
    let stood = "";
    const place = (k: Look) => {
      const key = `${k.inside}|${k.walk}`;
      if (key === stood) return;
      stood = key;
      if (k.inside) { ctl.minDistance = 0.1; ctl.maxDistance = 1; ctl.enableZoom = false; ctl.maxPolarAngle = Math.PI - 0.3; ctl.rotateSpeed = -0.35; cam.fov = 68; cam.near = 0.1; cam.updateProjectionMatrix(); stand(k.walk); if (mem.eye?.key === same) { cam.position.copy(mem.eye.pos); ctl.target.copy(mem.eye.to); cam.lookAt(ctl.target); } inside = true; }
      else if (inside) { inside = moved = false; ctl.minDistance = W * 0.6; ctl.maxDistance = L * 3.2; ctl.enableZoom = true; ctl.maxPolarAngle = Math.PI / 2 - 0.02; ctl.rotateSpeed = 1; cam.fov = 42; cam.near = 1; ctl.target.copy(look0); size(); }
      for (const u of units) { u.walls.visible = k.inside; }
      roof.opacity = k.inside ? 0.95 : 0.13; roof.emissive.setHex(k.inside ? 0x5c6662 : 0);
    };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    let probe: { x: number; y: number } | null = null, fresh = false, down: { x: number; y: number } | null = null, held = false;
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); probe = { x: e.clientX - r.left, y: e.clientY - r.top }; fresh = true; }, leave = () => { probe = null; fresh = true; };
    // 배치: 새로 놓을 때는 바닥을 누르고, 고른 물건은 끌어서 옮긴다
    const flat = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), spot = new THREE.Vector3();
    let carry = false;
    const aim = (): [number, number] | null => { if (!probe) return null; ptr.set((probe.x / el.clientWidth) * 2 - 1, 1 - (probe.y / el.clientHeight) * 2); ray.setFromCamera(ptr, cam); return ray.ray.intersectPlane(flat, spot) ? [spot.x + L / 2, spot.z + W / 2] : null; };
    const grab = (e: PointerEvent) => {
      const ed = live.current.edit;
      if (!ed || e.button) return;
      move(e); flat.constant = 0;
      if (ed.tool) { const p = aim(); if (!p) return; ed.press(...p); carry = true; }
      else {
        const id = live.current.sel, list = id ? units.flatMap((u) => u.kit?.picks ?? []).filter((q) => q.userData.id === id) : [];
        aim(); const hit = list.length ? ray.intersectObjects(list, false)[0] : undefined, c = new THREE.Vector3();
        // 작은 물건은 조금 빗나가도 잡힌다
        if (!hit && !(list.length === 1 && probe && (list[0].getWorldPosition(c), c.project(cam), Math.hypot(((c.x + 1) / 2) * el.clientWidth - probe.x, ((1 - c.y) / 2) * el.clientHeight - probe.y) < 20))) return;
        flat.constant = -(hit ? hit.point.y : list[0].getWorldPosition(c).y); const p = aim(); if (!p) return;
        ed.press(...p); carry = true;
      }
      ctl.enabled = false; gl.domElement.setPointerCapture(e.pointerId);
    };
    const drag = () => { const ed = live.current.edit; if (!ed || (!carry && !ed.tool)) return; if (!carry) flat.constant = 0; const p = aim(); if (p) ed.over(...p); };
    const press = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; held = true; }, lift_ = (e: PointerEvent) => { held = false; if (carry) { carry = false; down = null; ctl.enabled = true; live.current.edit?.drop(); return; } if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return; const h = find(); if (h) live.current.onPick?.(h); };
    el.addEventListener("pointerdown", grab, true); el.addEventListener("pointermove", move); el.addEventListener("pointermove", drag); el.addEventListener("pointerdown", move); el.addEventListener("pointerleave", leave); gl.domElement.addEventListener("pointerdown", press); window.addEventListener("pointerup", lift_);

    /** 마우스 아래에 있는 것 */
    const find = (): Hover | null => {
      if (!probe) return null;
      ptr.set((probe.x / el.clientWidth) * 2 - 1, 1 - (probe.y / el.clientHeight) * 2); ray.setFromCamera(ptr, cam);
      const hit = ray.intersectObjects(units.flatMap((u) => u.kit?.picks ?? []), false).find((h) => h.distance > 0.3);
      if (!hit) return null;
      const f = units.find((u) => u.kit!.picks.includes(hit.object as THREE.Mesh))!.f;
      return { ...(hit.object.userData as Pick), x: hit.point.x + L / 2, y: hit.point.y - lift * f, z: hit.point.z + W / 2, f, sx: probe.x, sy: probe.y, w: el.clientWidth, h: el.clientHeight };
    };

    const c3 = new THREE.Color(), rgb = (k: Look, v: number) => { const [r, gg, b] = colorOf(k.metric, v, k.range); return c3.setRGB(r / 255, gg / 255, b / 255, THREE.SRGBColorSpace); };
    const paint = (u: Unit, F: Floor, k: Look) => {
      const fd = F.field, val = fd[k.metric], play = live.current.playing, some = fd.real || play; // 풀기 전에는 건물만 그린다
      const tier = spec.housing === "cage" ? k.tier : null, skin = some && tier !== null && (play || k.view === "heat");
      const heat = some && !skin && (play || k.view === "heat"), fog = heat && (k.solid === "fog" || k.view === "flow");
      u.body.set(heat && k.solid === "block" ? "off" : tier !== null && k.body === "solid" && tier >= 0 ? "faint" : k.body);
      u.skins.forEach((s, t) => {
        s.m.visible = skin && (tier === -1 || tier === t);
        if (!s.m.visible) return;
        const col = s.geo.attributes.color as THREE.BufferAttribute;
        for (let i = 0; i * 3 < s.from.length; i++) { const c = rgb(k, val[cellAt(fd, spec, s.from[i * 3], s.from[i * 3 + 1], s.from[i * 3 + 2])]); col.setXYZ(i * 2, c.r, c.g, c.b); col.setXYZ(i * 2 + 1, c.r, c.g, c.b); }
        col.needsUpdate = true;
      });
      u.fog.visible = fog; u.trail.visible = fd.real && !skin && (!heat || (fog && k.wind)); u.sheets.forEach((s) => { s.visible = false; });
      u.fronts.forEach((o) => { o.material = F.step.pad ? padM : endM; });
      u.flaps.forEach((o) => { o.rotation.x = F.step.end ? 0 : (o.position.z > 0 ? 1 : -1) * Math.min(1.1, 0.1 + F.step.opening / 70); });
      if (!heat) return;
      if (fog) {
        const [lo, hi] = k.range ?? FULL[k.metric], q = u.fogM.uniforms, data = new Uint8Array(val.length), lut = new Uint8Array(1024);
        for (let i = 0; i < val.length; i++) data[i] = Math.max(0, Math.min(255, ((val[i] - lo) / (hi - lo)) * 255));
        for (let i = 0; i < 256; i++) { const [r, gg, b] = colorOf(k.metric, lo + ((hi - lo) * i) / 255, k.range); lut.set([r, gg, b, 255], i * 4); }
        q.map.value?.dispose(); q.lut.value?.dispose();
        const m3 = (q.map.value = new THREE.Data3DTexture(data, fd.nx, fd.ny, fd.nz)), l2 = (q.lut.value = new THREE.DataTexture(lut, 256, 1));
        m3.format = THREE.RedFormat; m3.minFilter = m3.magFilter = THREE.LinearFilter; m3.unpackAlignment = 1; m3.needsUpdate = true;
        l2.minFilter = l2.magFilter = THREE.LinearFilter; l2.needsUpdate = true;
        q.dense.value = 0.14 * 14 ** k.dense; q.up.value = k.metric === "speed";
        return;
      }
      // 자른 면들: 축, 그 축에서의 자리 m, 그릴 범위
      type Cut = { ax: 0 | 1 | 2; m: number; x: [number, number]; y: [number, number]; z: [number, number] };
      const full = { x: [0, L] as [number, number], y: [0, H] as [number, number], z: [0, W] as [number, number] }, cuts: Cut[] = [], ax = k.plane === "cross" ? 0 : k.plane === "flat" ? 1 : 2, len = [L, H, W][ax], m = Math.max(0.02, k.pos) * len;
      if (k.solid === "one") cuts.push({ ax, m, ...full });
      else if (k.solid === "many") { const q = [8, 3, 3][ax]; for (let i = 0; i < q; i++) cuts.push({ ax, m: ((i + 0.5) / q) * len, ...full }); }
      else { // 덩어리: 고른 면에서 잘라 낸 앞쪽을 치우고, 남은 덩어리의 겉과 잘린 면을 모두 칠한다
        const r = { ...full, [["x", "y", "z"][ax]]: [0, m] as [number, number] };
        for (const a of [0, 1, 2] as const) for (const e of [0, 1]) if (!(a === 1 && e === 0)) cuts.push({ ax: a, m: [r.x, r.y, r.z][a][e], ...r });
      }
      u.sheets.forEach((s, i) => {
        const q = cuts[i];
        s.visible = !!q;
        if (!q) return;
        const [a, b] = q.ax === 0 ? [q.z, q.y] : q.ax === 1 ? [q.x, q.z] : [q.x, q.y], A = q.ax === 0 ? fd.nz : fd.nx, B = q.ax === 1 ? fd.nz : fd.ny, buf = new Uint8Array(A * B * 4).fill(255);
        for (let j = 0; j < B; j++) for (let i2 = 0; i2 < A; i2++) {
          const p = a[0] + ((i2 + 0.5) / A) * (a[1] - a[0]), r = b[0] + ((j + 0.5) / B) * (b[1] - b[0]), c = q.ax === 0 ? at(fd, q.m, r, p) : q.ax === 1 ? at(fd, p, q.m, r) : at(fd, p, r, q.m), [cr, cg, cb] = colorOf(k.metric, val[c], k.range), o = (j * A + i2) * 4;
          buf[o] = cr; buf[o + 1] = cg; buf[o + 2] = cb;
        }
        const mt = s.material as THREE.MeshBasicMaterial;
        mt.map?.dispose();
        const t = (mt.map = new THREE.DataTexture(buf, A, B));
        t.colorSpace = THREE.SRGBColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; mt.needsUpdate = true;
        s.scale.set(a[1] - a[0], b[1] - b[0], 1);
        s.rotation.set(q.ax === 1 ? Math.PI / 2 : 0, q.ax === 0 ? -Math.PI / 2 : 0, 0);
        const ca = (a[0] + a[1]) / 2, cb2 = (b[0] + b[1]) / 2;
        if (q.ax === 0) s.position.set(q.m, cb2, ca); else if (q.ax === 1) s.position.set(ca, Math.max(0.05, q.m), cb2); else s.position.set(ca, cb2, q.m);
      });
    };
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const vec = new THREE.Vector3(), px = new THREE.Vector2(), ahead = new THREE.Vector3();
    let measured = "", seen = true;
    const eyes = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); // 화면 밖이면 그리지 않는다
    eyes.observe(el);
    let raf = 0, last = performance.now(), turn = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (!seen || now - last < 24) return; // 1초에 30~40장이면 충분하다
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!calm) turn += dt * 9;
      const { floors: fl, look: k } = live.current, dark = units.some((u) => u.fog.visible);
      const sk = live.current.sky;
      gl.setClearColor(DARK, dark && !sk ? 1 : 0); line.color.setHex(dark ? 0x5d7a80 : 0x7c8f86); lineM.linewidth = dark ? 1.4 : 2.2; lineM.transparent = dark; lineM.opacity = dark ? 0.7 : 1; for (const u of units) u.lgeo.instanceCount = dark ? 380 : DOTS; slab.opacity = dark ? 0.12 : 1; slab.transparent = dark;
      place(k);
      if (sk) {
        const a = ((sk.hour - 6) / 12) * Math.PI, day = Math.max(0, Math.min(1, sk.sun / 500)), up = Math.max(0.12, Math.sin(a));
        sun.position.set(-Math.cos(a) * 120, up * 120, 60); sun.intensity = 0.5 + 1.9 * day; sun.color.setHSL(0.1, 0.7 * (1 - up), 0.85); hemi.intensity = 1.5 + 0.9 * day; hemi.color.setHSL(0.58, 0.4 * (1 - day), 0.85);
        const wetNow = !k.inside && sk.rain > 0.05, snowNow = !k.inside && sk.snow > 0.02;
        out.visible = !k.inside; out.getObjectByName("rain")!.visible = wetNow; out.getObjectByName("snow")!.visible = snowNow;
        if (wetNow) { const n = Math.min(DROPS, Math.round(120 + sk.rain * 130)); rainG.setDrawRange(0, n * 2); for (let i = 0; i < n; i++) { const q = i * 6; if (!calm) wet[q + 1] -= dt * 22; if (wet[q + 1] < 0) drop(wet, q, true); wet[q + 3] = wet[q] + 0.08; wet[q + 4] = wet[q + 1] + 0.9; wet[q + 5] = wet[q + 2]; } rainG.attributes.position.needsUpdate = true; }
        if (snowNow) { const n = Math.min(DROPS, Math.round(200 + sk.snow * 400)); snowG.setDrawRange(0, n); for (let i = 0; i < n; i++) { const q = i * 3; if (!calm) { flakes[q + 1] -= dt * 1.6; flakes[q] += Math.sin(now / 900 + i) * dt * 0.5; } if (flakes[q + 1] < 0) drop(flakes, q, true); } snowG.attributes.position.needsUpdate = true; }
      }
      if (fresh && !held) { fresh = false; live.current.onHover?.(find()); }
      { // 고른 물건의 테두리
        const id = live.current.sel, u = id ? units.find((x) => x.kit?.picks.some((q) => q.userData.id === id)) : undefined, q = u?.kit!.picks.filter((x) => x.userData.id === id);
        const ghost = live.current.edit?.ghost;
        mark.visible = !!q?.length || !!ghost;
        if (ghost) { const to = units[0].kit!.group; if (mark.parent !== to) to.add(mark); mark.position.set(ghost.x, ghost.y + ghost.hei / 2, ghost.z); mark.scale.set(Math.max(0.3, ghost.len), Math.max(0.3, ghost.hei), Math.max(0.3, ghost.wid)); }
        else if (u && q?.length) { if (mark.parent !== u.kit!.group) u.kit!.group.add(mark); const b = new THREE.Box3(); for (const x of q) b.union(new THREE.Box3().setFromCenterAndSize(x.position, x.scale)); b.getCenter(mark.position); b.getSize(mark.scale); }
      }
      for (const u of units) {
        const F = fl[u.f];
        if (!F) continue;
        if (u.seen?.field !== F.field || u.seen.step !== F.step || u.look !== k) { paint(u, F, k); u.seen = F; u.look = k; }
        const n = Math.ceil(F.step.fans), part = F.step.fans % 1;
        u.hubs.forEach(({ hub, shut }, i) => {
          hub.visible = i < n; shut.visible = i >= n;
          if (i < n && !(i === n - 1 && part > 0 && Math.floor(now / 500) % 10 >= part * 10)) hub.rotation.z = turn + i;
        });
        for (const h of u.kit?.spin ?? []) h.rotation.x = turn;
        if (!u.trail.visible) continue;
        const { pos: p, ends: e, col: c } = u, fd = F.field, val = fd[k.metric], go = calm ? 0 : dt * FAST;
        for (let i = 0; i < DOTS; i++) {
          const a = i * 3, n = at(fd, p[a], p[a + 1], p[a + 2]), vx = fd.u[n], vy = fd.v[n], vz = fd.w[n];
          p[a] += vx * go; p[a + 1] = Math.max(0.03, Math.min(H - 0.03, p[a + 1] + vy * go)); p[a + 2] = Math.max(0.03, Math.min(W - 0.03, p[a + 2] + vz * go));
          if ((u.age[i] -= calm ? 0 : dt) < 0 || p[a] > L || p[a] < 0) spawn(u, fd, F.step.end, i);
          const q = i * 6, tail = TAIL + 0.12 / (0.1 + Math.hypot(vx, vy, vz));
          e[q] = p[a]; e[q + 1] = p[a + 1]; e[q + 2] = p[a + 2]; e[q + 3] = p[a] - vx * tail; e[q + 4] = p[a + 1] - vy * tail; e[q + 5] = p[a + 2] - vz * tail;
          // 케이지 한 층만 볼 때는 그 높이를 지나는 바람만 그린다
          if (k.tier !== null && k.tier >= 0 && spec.housing === "cage" && !g.bands.some(([y]) => p[a + 1] >= y + g.pitch * k.tier! - 0.05 && p[a + 1] <= y + g.pitch * (k.tier! + 1) + 0.05)) { e[q + 3] = e[q]; e[q + 4] = e[q + 1]; e[q + 5] = e[q + 2]; }
          rgb(k, val[at(fd, p[a], p[a + 1], p[a + 2])]);
          c[q] = c3.r; c[q + 1] = c3.g; c[q + 2] = c3.b; c[q + 3] = c3.r; c[q + 4] = c3.g; c[q + 5] = c3.b;
        }
        for (const [name, from] of [["instanceStart", e], ["instanceColorStart", c]] as const) { const d = (u.lgeo.attributes[name] as THREE.InterleavedBufferAttribute).data; (d.array as Float32Array).set(from); d.needsUpdate = true; }
      }

      ctl.update();
      if (dark) {
        const stop = k.body === "solid";
        gl.getDrawingBufferSize(px);
        if (stop) {
          if (deep.width !== px.x || deep.height !== px.y) deep.setSize(px.x, px.y);
          cam.updateMatrixWorld();
          const view = `${cam.matrixWorld.elements.map((x) => x.toFixed(4))}|${cam.projectionMatrix.elements[0]}|${px.x}|${px.y}|${k.inside}`;
          if (view !== measured) {
          measured = view;
          const show = units.map((u) => [u.fog.visible, u.trail.visible]);
          for (const u of units) u.fog.visible = u.trail.visible = false;
          gl.setRenderTarget(deep); gl.clear(); gl.render(scene, cam); gl.setRenderTarget(null);
          units.forEach((u, i) => { [u.fog.visible, u.trail.visible] = show[i]; });
          }
        }
        cam.getWorldDirection(ahead);
        for (const u of units) { const q = u.fogM.uniforms; q.stop.value = stop; q.res.value.copy(px); q.fwd.value.copy(ahead); q.near.value = cam.near; q.far.value = cam.far; q.eye.value.copy(u.fog.worldToLocal(cam.position.clone())); }
      }
      gl.render(scene, cam);
      const row = tags.current?.children, ps = live.current.pins;
      if (row && ps) ps.forEach((q, i) => {
        const o = row[i] as HTMLElement | undefined;
        if (!o) return;
        vec.set(q.x - L / 2, q.y + lift * (one ? 0 : q.f), q.z - W / 2).project(cam);
        const on = vec.z < 1 && Math.abs(vec.x) < 1.05 && Math.abs(vec.y) < 1.05 && (one || only === null || only === q.f);
        o.style.visibility = on ? "visible" : "hidden";
        if (on) o.style.transform = `translate(${((vec.x + 1) / 2) * el.clientWidth}px, ${((1 - vec.y) / 2) * el.clientHeight}px) translate(-50%, -100%)`;
      });
      const tag = chip.current;
      if (!tag) return;
      let hit: THREE.Intersection | undefined;
      if (k.view === "heat" && probe && !onHover) { ptr.set((probe.x / el.clientWidth) * 2 - 1, 1 - (probe.y / el.clientHeight) * 2); ray.setFromCamera(ptr, cam); hit = ray.intersectObjects(units.flatMap((u) => u.sheets.filter((s) => s.visible)))[0]; }
      tag.hidden = !hit;
      if (hit && probe) {
        const f = hit.object.userData.f as number, q = fl[f].field;
        tag.textContent = text(k.metric, q[k.metric][at(q, hit.point.x + L / 2, hit.point.y - lift * f, hit.point.z + W / 2)]);
        tag.style.left = `${Math.min(el.clientWidth - 80, probe.x + 14)}px`; tag.style.top = `${Math.max(4, probe.y - 34)}px`;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      if (moved || inside) mem.eye = { key: same, pos: cam.position.clone(), to: ctl.target.clone() };
      el.removeEventListener("pointerdown", grab, true); el.removeEventListener("pointermove", drag); cancelAnimationFrame(raf); ro.disconnect(); eyes.disconnect();
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerdown", move); el.removeEventListener("pointerleave", leave); gl.domElement.removeEventListener("pointerdown", press); window.removeEventListener("pointerup", lift_);
      ctl.dispose(); units.forEach((u) => { u.fogM.uniforms.map.value?.dispose(); u.fogM.uniforms.lut.value?.dispose(); });
      units.forEach((u) => u.sheets.forEach((s) => (s.material as THREE.MeshBasicMaterial).map?.dispose())); own.forEach((x) => x.dispose());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);
  useEffect(() => () => { const k = kept.current; if (k) { k.gl.dispose(); k.gl.forceContextLoss(); k.gl.domElement.remove(); kept.current = null; } }, []);

  return <div className="vt-3d" ref={box} role="img" aria-label={label}><span className="vt-chip" ref={chip} hidden />{pins && <div className="b3-pins" ref={tags}>{pins.map((p) => <div key={p.id}>{p.node}</div>)}</div>}</div>;
}
