"use client";

/* 3D 계사. 층마다 CFD 값(없으면 빠른 계산의 72칸)으로 케이지와 자른 면을 칠하고, 짧은 꼬리를 단 선이 그 속도장을 따라 흐른다.
   three.js 는 이 화면에서만 불러온다. 그림을 못 그리는 기기에서는 onFail 로 알린다. */
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { VentSpec, VentStep } from "@/lib/api";
import { cageRows, fanSpots, type Field } from "./barn.ts";
import { colorOf, show as text, type Metric, type Range } from "./color";
import type { Plane } from "./Slice";

export type Look = { view: "flow" | "heat"; metric: Metric; plane: Plane; pos: number; range: Range };
type Floor = { step: VentStep; field: Field };
type Props = { spec: VentSpec; floors: Floor[]; only: number | null; fanMm: number; look: Look; onFail: () => void; label: string };
const DOTS = 1500, TAIL = 0.5, FAST = 5; // 층마다 선 개수, 꼬리 길이(초), 실제보다 빠르게

export default function Barn3D({ spec, floors, only, fanMm, look, onFail, label }: Props) {
  const chip = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const live = useRef({ floors, look });
  live.current = { floors, look };
  const shape = [spec.length, spec.width, spec.height, spec.tiers, spec.housing, spec.fans, spec.pad_area > 0, spec.inlet, fanMm, floors.length, only].join("|");

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let gl: THREE.WebGLRenderer;
    try { gl = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { onFail(); return; }
    const { length: L, width: W, height: H } = spec, N = floors.length;
    gl.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(gl.domElement);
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
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(L * 0.3, 80, 70);
    scene.add(sun);
    const own: { dispose(): void }[] = [], keep = <T extends { dispose(): void }>(x: T) => { own.push(x); return x; };
    const solid = (o: THREE.MeshStandardMaterialParameters) => keep(new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide, ...o }));
    const slab = solid({ color: 0xb4beb8 }), roof = solid({ color: 0xcdd8d1, transparent: true, opacity: 0.13, depthWrite: false }), line = keep(new THREE.LineBasicMaterial({ color: 0x7c8f86 }));
    const frame = solid({ color: 0x52615a }), bladeOn = solid({ color: 0x25c486, emissive: 0x0f6b47 }), bladeOff = solid({ color: 0xa3aea8 });
    const D = fanMm / 1000, ring = keep(new THREE.TorusGeometry(D * 0.46, D * 0.05, 8, 26)), blade = keep(new THREE.BoxGeometry(D * 0.84, D * 0.15, 0.03));
    const spots = fanSpots(spec, fanMm), g = cageRows(spec), floorG = keep(new THREE.BoxGeometry(L, 0.18, W)), cage = spec.housing === "cage";
    const endM = solid({ color: 0x6d7f76, transparent: true, opacity: 0.5 }), padM = solid({ color: 0x2f8fd0, transparent: true, opacity: 0.8 }), flapM = solid({ color: 0x6d7f76 });
    const zone = 30, tiers = g.tiers, th = (g.y1 - g.y0) / tiers, len = (g.x1 - g.x0) / zone, count = zone * g.rows * tiers;
    const cageG = keep(new THREE.BoxGeometry(len * 0.96, th * 0.76, g.wide)), m4 = new THREE.Matrix4();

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
        if (on) { for (let b = 0; b < 3; b++) { const m = new THREE.Mesh(blade, bladeOff); m.rotation.z = (b * Math.PI) / 3; hub.add(m); } o.add(hub); }
        grp.add(o);
        return hub;
      });
      if (!on) return null;
      const cages = new THREE.InstancedMesh(cageG, solid({}), count), mid: [number, number, number][] = [];
      own.push(cages);
      for (let i = 0, k = 0; i < zone; i++) for (const z of g.at) for (let j = 0; j < tiers; j++, k++) { mid[k] = [g.x0 + (i + 0.5) * len, g.y0 + th * (j + 0.45), z]; m4.makeTranslation(...mid[k]); cages.setMatrixAt(k, m4); }
      grp.add(cages);
      const front = new THREE.Mesh(keep(new THREE.BoxGeometry(0.4, H * 0.82, W * 0.96)), endM);
      front.position.set(0, H * 0.47, W / 2);
      if (spec.inlet !== "side") grp.add(front);
      const flaps: THREE.Mesh[] = [];
      if (spec.inlet !== "end") { const n = Math.max(4, Math.round(L / 3)), fg = keep(new THREE.BoxGeometry(1.2, 0.4, 0.08)); for (let i = 0; i < n; i++) for (const z of [0, W]) { const o = new THREE.Mesh(fg, flapM); o.position.set(((i + 0.5) * L) / n, H * 0.88, z); grp.add(o); flaps.push(o); } }
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), keep(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.96 })));
      sheet.userData.f = f;
      grp.add(sheet);
      const pos = new Float32Array(DOTS * 3), age = new Float32Array(DOTS), ends = new Float32Array(DOTS * 6), col = new Float32Array(DOTS * 6);
      const lgeo = keep(new THREE.BufferGeometry());
      lgeo.setAttribute("position", new THREE.BufferAttribute(ends, 3)); lgeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
      const trail = new THREE.LineSegments(lgeo, keep(new THREE.LineBasicMaterial({ vertexColors: true })));
      trail.frustumCulled = false;
      grp.add(trail);
      return { f, hubs, cages, mid, front, flaps, sheet, pos, age, ends, col, lgeo, trail, tex: null as THREE.DataTexture | null, seen: null as Floor | null, look: null as Look | null };
    }).filter((x) => x !== null);
    type Unit = (typeof units)[number];

    const at = (F: Field, x: number, y: number, z: number) => Math.max(0, Math.min(F.nx - 1, Math.floor((x / L) * F.nx))) + F.nx * (Math.max(0, Math.min(F.ny - 1, Math.floor((y / H) * F.ny))) + F.ny * Math.max(0, Math.min(F.nz - 1, Math.floor((z / W) * F.nz))));
    const spawn = (u: Unit, F: Field, end: boolean, i: number) => {
      const p = u.pos, r = Math.random;
      u.age[i] = 2 + r() * 9;
      if (F.real && r() < 0.3) { // 입기구에서 시작하는 선
        if (end) { p[i * 3] = 0.3; p[i * 3 + 1] = H * (0.1 + 0.75 * r()); p[i * 3 + 2] = W * r(); } else { const n = Math.max(4, Math.round(L / 3)); p[i * 3] = ((Math.floor(r() * n) + 0.5 + (r() - 0.5) * 0.3) * L) / n; p[i * 3 + 1] = H * 0.88; p[i * 3 + 2] = r() < 0.5 ? 0.25 : W - 0.25; }
      } else { p[i * 3] = r() * L; p[i * 3 + 1] = H * (0.04 + 0.92 * r()); p[i * 3 + 2] = W * (0.03 + 0.94 * r()); }
    };
    for (const u of units) for (let i = 0; i < DOTS; i++) spawn(u, live.current.floors[u.f].field, live.current.floors[u.f].step.end, i);

    let moved = false;
    ctl.addEventListener("start", () => { moved = true; });
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
      if (moved) return;
      const dir = new THREE.Vector3(1.25, N > 1 ? 0.5 : 0.62, 1).normalize(), v = new THREE.Vector3();
      for (let d = W; d < L * 4; d *= 1.03) {
        cam.position.copy(look0).addScaledVector(dir, d); cam.lookAt(look0); cam.updateMatrixWorld();
        let ok = true;
        for (const x of [-L / 2, L / 2]) for (const y of [0, tall + rise]) for (const z of [-W / 2, W / 2]) { v.set(x, y, z).project(cam); ok &&= Math.abs(v.x) < 0.96 && Math.abs(v.y) < 0.93; }
        if (ok) break;
      }
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    let probe: { x: number; y: number } | null = null;
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); probe = { x: e.clientX - r.left, y: e.clientY - r.top }; }, leave = () => { probe = null; };
    el.addEventListener("pointermove", move); el.addEventListener("pointerdown", move); el.addEventListener("pointerleave", leave);

    const c3 = new THREE.Color(), rgb = (k: Look, v: number) => { const [r, gg, b] = colorOf(k.metric, v, k.range); return c3.setRGB(r / 255, gg / 255, b / 255, THREE.SRGBColorSpace); };
    const paint = (u: Unit, F: Floor, k: Look) => {
      const fd = F.field, val = fd[k.metric], heat = k.view === "heat";
      const mat = u.cages.material as THREE.MeshStandardMaterial;
      mat.transparent = true; mat.opacity = heat ? 0.08 : 0.32; mat.depthWrite = false; mat.needsUpdate = true; // 케이지 사이의 바람이 비쳐 보이게
      u.mid.forEach((p, i) => u.cages.setColorAt(i, rgb(k, val[at(fd, ...p)])));
      if (u.cages.instanceColor) u.cages.instanceColor.needsUpdate = true;
      u.trail.visible = !heat; u.sheet.visible = heat;
      u.front.material = F.step.pad ? padM : endM;
      u.flaps.forEach((o) => { o.rotation.x = F.step.end ? 0 : (o.position.z > 0 ? 1 : -1) * Math.min(1.1, 0.1 + F.step.opening / 70); });
      if (!heat) return;
      const { nx, ny, nz } = fd, flat = k.plane === "flat", cross = k.plane === "cross", A = cross ? nz : nx, B = flat ? nz : ny, cut = (n: number) => Math.min(n - 1, Math.floor(k.pos * n));
      const buf = new Uint8Array(A * B * 4).fill(255), a = cut(flat ? ny : cross ? nx : nz);
      for (let j = 0; j < B; j++) for (let i = 0; i < A; i++) { const c = flat ? i + nx * (a + ny * j) : cross ? a + nx * (j + ny * i) : i + nx * (j + ny * a), [r, gg, b] = colorOf(k.metric, val[c], k.range), o = (j * A + i) * 4; buf[o] = r; buf[o + 1] = gg; buf[o + 2] = b; }
      u.tex?.dispose();
      const t = (u.tex = new THREE.DataTexture(buf, A, B));
      t.colorSpace = THREE.SRGBColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
      const sm = u.sheet.material as THREE.MeshBasicMaterial;
      sm.map = t; sm.needsUpdate = true;
      u.sheet.scale.set(cross ? W : L, flat ? W : H, 1);
      u.sheet.rotation.set(flat ? Math.PI / 2 : 0, cross ? -Math.PI / 2 : 0, 0);
      u.sheet.position.set(cross ? k.pos * L : L / 2, flat ? Math.max(0.05, k.pos * H) : H / 2, flat || cross ? W / 2 : k.pos * W);
    };
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, last = performance.now(), turn = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!calm) turn += dt * 9;
      const { floors: fl, look: k } = live.current;
      for (const u of units) {
        const F = fl[u.f];
        if (!F) continue;
        if (u.seen?.field !== F.field || u.seen.step !== F.step || u.look !== k) { paint(u, F, k); u.seen = F; u.look = k; }
        const n = Math.ceil(F.step.fans), part = F.step.fans % 1;
        u.hubs.forEach((hub, i) => {
          if (i < n && !(i === n - 1 && part > 0 && Math.floor(now / 500) % 10 >= part * 10)) hub.rotation.z = turn + i;
          hub.children.forEach((b) => { (b as THREE.Mesh).material = i < n ? bladeOn : bladeOff; });
        });
        if (k.view === "heat") continue;
        const { pos: p, ends: e, col: c } = u, fd = F.field, val = fd[k.metric], go = calm ? 0 : dt * FAST;
        for (let i = 0; i < DOTS; i++) {
          const a = i * 3, n = at(fd, p[a], p[a + 1], p[a + 2]), vx = fd.u[n], vy = fd.v[n], vz = fd.w[n];
          p[a] += vx * go; p[a + 1] = Math.max(0.03, Math.min(H - 0.03, p[a + 1] + vy * go)); p[a + 2] = Math.max(0.03, Math.min(W - 0.03, p[a + 2] + vz * go));
          if ((u.age[i] -= calm ? 0 : dt) < 0 || p[a] > L || p[a] < 0) spawn(u, fd, F.step.end, i);
          const q = i * 6, tail = TAIL + 0.12 / (0.1 + Math.hypot(vx, vy, vz));
          e[q] = p[a]; e[q + 1] = p[a + 1]; e[q + 2] = p[a + 2]; e[q + 3] = p[a] - vx * tail; e[q + 4] = p[a + 1] - vy * tail; e[q + 5] = p[a + 2] - vz * tail;
          rgb(k, val[at(fd, p[a], p[a + 1], p[a + 2])]);
          c[q] = c3.r; c[q + 1] = c3.g; c[q + 2] = c3.b; c[q + 3] = c3.r * 0.5; c[q + 4] = c3.g * 0.5; c[q + 5] = c3.b * 0.5;
        }
        u.lgeo.attributes.position.needsUpdate = true; u.lgeo.attributes.color.needsUpdate = true;
      }
      ctl.update();
      gl.render(scene, cam);
      const tag = chip.current;
      if (!tag) return;
      let hit: THREE.Intersection | undefined;
      if (k.view === "heat" && probe) { ptr.set((probe.x / el.clientWidth) * 2 - 1, 1 - (probe.y / el.clientHeight) * 2); ray.setFromCamera(ptr, cam); hit = ray.intersectObjects(units.map((u) => u.sheet))[0]; }
      tag.hidden = !hit;
      if (hit && probe) {
        const f = hit.object.userData.f as number, q = fl[f].field;
        tag.textContent = text(k.metric, q[k.metric][at(q, hit.point.x + L / 2, hit.point.y - lift * f, hit.point.z + W / 2)]);
        tag.style.left = `${Math.min(el.clientWidth - 80, probe.x + 14)}px`; tag.style.top = `${Math.max(4, probe.y - 34)}px`;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerdown", move); el.removeEventListener("pointerleave", leave);
      ctl.dispose(); units.forEach((u) => { u.tex?.dispose(); u.sheet.geometry.dispose(); }); own.forEach((x) => x.dispose()); gl.dispose(); gl.domElement.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  return <div className="vt-3d" ref={box} role="img" aria-label={label}><span className="vt-chip" ref={chip} hidden /></div>;
}
