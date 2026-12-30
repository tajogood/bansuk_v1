"use client";

/* 3D 계사: 케이지 줄은 72칸(길이 12 × 높이 3 × 벽/가운데)의 온도 색, 끝 벽의 팬은 켜진 대수만큼 돌고, 알갱이는 공기가 흐르는 길과 빠르기를 보인다.
   three.js 는 이 화면에서만 불러온다. 그림을 못 그리는 기기에서는 onFail 로 알려 평면도만 쓴다. */
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { VentSpec, VentStep } from "@/lib/api";
import { cellsOf, colorOf, type Metric } from "./color";

const DOTS = 1400;
export type Look = { view: "flow" | "heat"; metric: Metric; layer: 0 | 1 | 2; range: [number, number] | null };
type Props = { floor: "top" | "low"; spec: VentSpec; step: VentStep; fanMm: number; look: Look; onFail: () => void; label: string };

export default function Barn3D({ floor, spec, step, fanMm, look, onFail, label }: Props) {
  const chip = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const live = useRef({ step, spec, look });
  live.current = { step, spec, look };
  const shape = [spec.length, spec.width, spec.height, spec.tiers, spec.housing, spec.fans, spec.pad_area > 0, spec.inlet, fanMm, spec.floors, floor].join("|");

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let gl: THREE.WebGLRenderer;
    try {
      gl = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      onFail();
      return;
    }
    const sp = live.current.spec;
    const { length: L, width: W, height: H } = sp;
    // 보는 층을 바닥(0)에 두고 다른 층은 위아래로 틀만 그린다
    const below = floor === "top" ? sp.floors - 1 : 0, above = sp.floors - 1 - below, low = -below * H, top = H * (1 + above);
    gl.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(gl.domElement);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(50, 2, 1, 2000);
    const ctl = new OrbitControls(cam, gl.domElement);
    // 팬이 있는 끝 벽을 비스듬히 마주 보고, 계사 전체가 들어올 때까지 물러난다
    const look = new THREE.Vector3(L * 0.2, sp.floors > 1 ? (low + top) / 2 : H * 0.35, 0);
    ctl.target.copy(look);
    ctl.enableDamping = true;
    ctl.enablePan = false;
    ctl.maxPolarAngle = Math.PI / 2 - 0.04; // 바닥 밑으로는 못 내려간다
    ctl.minDistance = W;
    ctl.maxDistance = L * 3.2;
    // 휴대폰에서 화면을 내리다 그림에 걸리지 않게: 한 손가락은 스크롤, 두 손가락이 돌리기·확대
    gl.domElement.style.touchAction = "pan-y";
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9a92, 2.3));
    const sunL = new THREE.DirectionalLight(0xffffff, 1.7);
    sunL.position.set(L * 0.3, 80, 70);
    scene.add(sunL);

    const own: { dispose(): void }[] = [];
    const keep = <T extends { dispose(): void }>(x: T) => { own.push(x); return x; };
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(keep(g), m); o.position.set(x, y, z); scene.add(o); return o; };

    // 바닥·벽 틀·지붕선 (앞쪽 벽과 지붕은 비쳐 보이게)
    const slab = keep(new THREE.MeshStandardMaterial({ color: 0xb9c2bc, roughness: 1 }));
    mesh(new THREE.BoxGeometry(L + 3, 0.3, W + 3), slab, 0, low - 0.16, 0);
    const wall = keep(new THREE.MeshStandardMaterial({ color: 0xdfe6e1, roughness: 0.9, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
    mesh(new THREE.BoxGeometry(L, H, 0.15), wall, 0, H / 2, -W / 2);
    const rise = W * 0.14;
    const line = keep(new THREE.LineBasicMaterial({ color: 0x7c8f86 }));
    const pts: number[] = [];
    const seg = (a: number[], b: number[]) => pts.push(...a, ...b);
    for (const x of [-L / 2, L / 2]) {
      seg([x, low, -W / 2], [x, top, -W / 2]); seg([x, low, W / 2], [x, top, W / 2]); seg([x, top, -W / 2], [x, top + rise, 0]); seg([x, top + rise, 0], [x, top, W / 2]);
      for (let y = low; y < top + 0.1; y += H) if (y < top - 0.1 || above) seg([x, y, -W / 2], [x, y, W / 2]);
    }
    const eaves: number[][] = [[top + rise, 0]];
    for (let y = low; y < top + 0.1; y += H) eaves.push([y, W / 2], [y, -W / 2]);
    for (const [y, z] of eaves) seg([-L / 2, y, z], [L / 2, y, z]);
    const lg = keep(new THREE.BufferGeometry());
    lg.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.LineSegments(lg, line));
    const roof = keep(new THREE.MeshStandardMaterial({ color: 0xcdd8d1, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
    for (const s of [-1, 1]) { const r = mesh(new THREE.PlaneGeometry(L, Math.hypot(W / 2, rise)), roof, 0, top + rise / 2, (s * W) / 4); r.rotation.x = -Math.PI / 2 + s * Math.atan2(rise, W / 2); }

    if (sp.floors > 1) for (let f = -below; f <= above; f++) {
      if (f === 0) { if (below) { const d = mesh(new THREE.PlaneGeometry(L, W), slab, 0, -0.02, 0); d.rotation.x = -Math.PI / 2; } continue; }
      mesh(new THREE.BoxGeometry(L, H * 0.98, W), roof, 0, H * (f + 0.5), 0);
    }

    // 케이지 줄 (또는 바닥의 닭 무리): 길이로 온도 칸 수만큼 나눠 색을 준다
    const nz = live.current.step.zones.length;
    const cage = sp.housing === "cage";
    const rows = cage ? Math.max(1, Math.round((W - 1.2) / 2.9)) : 1;
    const tiers = cage ? sp.tiers : 1;
    const th = cage ? (H * 0.86) / tiers : 0.35;
    const cw = cage ? Math.min(1.7, (W - 1.2) / rows - 1) : W - 1;
    const per = 2; // 온도 칸 하나를 두 토막으로 (사이를 이어 색이 부드럽게)
    const len = (L * 0.86) / (nz * per);
    const count = nz * per * rows * tiers;
    const cageMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.75 }));
    const cages = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(len * 0.93, th * 0.72, cw)), cageMat, count);
    const m4 = new THREE.Matrix4();
    const zoneAt: [number, number][] = []; // [길이 자리, 층×2+가운데]
    let k = 0;
    for (let i = 0; i < nz * per; i++) for (let r = 0; r < rows; r++) for (let j = 0; j < tiers; j++) {
      m4.makeTranslation(-L * 0.43 + (i + 0.5) * len, 0.25 + th * (j + 0.42), rows === 1 ? 0 : -W / 2 + ((r + 0.5) * W) / rows);
      cages.setMatrixAt(k, m4);
      const lay = cage ? Math.min(2, Math.floor((((j + 0.5) / tiers) * 0.86) * 3)) : 0;
      zoneAt[k++] = [(i + 0.5) / per - 0.5, lay * 2 + (rows > 2 && r > 0 && r < rows - 1 ? 1 : 0)];
    }
    scene.add(cages);
    own.push(cages);

    // 히트맵: 고른 높이에서 수평으로 자른 면. 칸 가운데 값을 이어 부드럽게 칠한다
    const TX = 120, TZ = 36, buf = new Uint8Array(TX * TZ * 4).fill(255);
    const tex = keep(new THREE.DataTexture(buf, TX, TZ));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    const sheet = new THREE.Mesh(keep(new THREE.PlaneGeometry(L, W)), keep(new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: true, opacity: 0.94 })));
    sheet.rotation.x = -Math.PI / 2;
    scene.add(sheet);
    /** 그 자리의 값: u 길이 0~1, w 벽에서 가운데까지 0~1 */
    const valueAt = (cells: number[], layer: number, u: number, w: number) => {
      const a = Math.max(0, Math.min(nz - 1, u * nz - 0.5)), i0 = Math.floor(a), i1 = Math.min(nz - 1, i0 + 1), f = a - i0;
      const g = Math.max(0, Math.min(1, w * 2 - 0.5)), at = (i: number) => cells[i * 6 + layer * 2] * (1 - g) + cells[i * 6 + layer * 2 + 1] * g;
      return at(i0) * (1 - f) + at(i1) * f;
    };
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    let probe: { x: number; y: number } | null = null;
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); probe = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const leave = () => { probe = null; };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", move);
    el.addEventListener("pointerleave", leave);

    // 팬: 끝 벽을 채우고 남으면 뒤쪽 옆벽으로
    const D = fanMm / 1000, gap = D * 1.12;
    const cols = Math.max(1, Math.floor((W - 0.6) / gap)), levels = Math.max(1, Math.floor((above ? H : H + rise * 0.3) / gap));
    const spots: { x: number; y: number; z: number; ry: number }[] = [];
    for (let y = 0; y < levels; y++) for (let c = 0; c < cols; c++) spots.push({ x: L / 2, y: gap * (y + 0.55), z: (c - (cols - 1) / 2) * gap, ry: Math.PI / 2 });
    const mid = (s: { z: number; y: number }) => Math.abs(s.z) + s.y * 0.9;
    spots.sort((a, b) => a.y - b.y || mid(a) - mid(b));
    for (let i = 0; spots.length < sp.fans && i < 200; i++) for (const s of [-1, 1]) spots.push({ x: L / 2 - gap * (Math.floor(i / levels) + 0.7), y: gap * ((i % levels) + 0.55), z: (s * W) / 2, ry: s > 0 ? 0 : Math.PI });
    const frame = keep(new THREE.MeshStandardMaterial({ color: 0x52615a, roughness: 0.6 }));
    const bladeOn = keep(new THREE.MeshStandardMaterial({ color: 0x25c486, emissive: 0x0f6b47, roughness: 0.4, side: THREE.DoubleSide }));
    const bladeOff = keep(new THREE.MeshStandardMaterial({ color: 0xa3aea8, roughness: 0.8, side: THREE.DoubleSide }));
    const ring = keep(new THREE.TorusGeometry(D * 0.46, D * 0.045, 8, 28));
    const blade = keep(new THREE.BoxGeometry(D * 0.84, D * 0.15, 0.03));
    const fans = spots.slice(0, sp.fans).map((s) => {
      const g = new THREE.Group();
      g.position.set(s.x, s.y, s.z);
      g.rotation.y = s.ry;
      g.add(new THREE.Mesh(ring, frame));
      const hub = new THREE.Group();
      for (let b = 0; b < 3; b++) { const o = new THREE.Mesh(blade, bladeOff); o.rotation.z = (b * Math.PI) / 3; hub.add(o); }
      g.add(hub);
      scene.add(g);
      return hub;
    });

    for (let f = -below; f <= above; f++) if (f) for (const s of spots.slice(0, sp.fans)) { const o = new THREE.Mesh(ring, frame); o.position.set(s.x, s.y + f * H, s.z); o.rotation.y = s.ry; scene.add(o); }

    // 앞쪽 입기구(쿨링패드)와 측벽 입기창
    const endIn = keep(new THREE.MeshStandardMaterial({ color: sp.pad_area > 0 ? 0x4b86b4 : 0x6d7f76, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
    if (sp.inlet !== "side") mesh(new THREE.BoxGeometry(0.4, H * 0.8, W * 0.92), endIn, -L / 2, H * 0.45, 0);
    const sideIn = keep(new THREE.MeshStandardMaterial({ color: 0x6d7f76 }));
    const flaps: THREE.Mesh[] = [];
    if (sp.inlet !== "end") {
      const fg = keep(new THREE.BoxGeometry((L * 0.86) / 16, 0.45, 0.08));
      for (let i = 0; i < 16; i++) for (const s of [-1, 1]) { const o = new THREE.Mesh(fg, sideIn); o.position.set(-L * 0.43 + ((i + 0.5) * L * 0.86) / 16, H * 0.88, (s * W) / 2); scene.add(o); flaps.push(o); }
    }

    // 공기 알갱이
    const pos = new Float32Array(DOTS * 3), col = new Float32Array(DOTS * 3), aim = new Float32Array(DOTS * 2);
    const lane = () => (cage && rows > 1 ? -W / 2 + (Math.floor(Math.random() * (rows + 1)) * W) / rows + (Math.random() - 0.5) * 0.7 : (Math.random() - 0.5) * W * 0.95);
    const spawn = (i: number, end: boolean, any: boolean) => {
      const falls = !end && live.current.step.arc > 75; // 힘없이 든 찬 공기는 벽 쪽 바닥으로
      aim[i * 2] = falls && Math.random() < 0.7 ? 0.2 + Math.random() * H * 0.25 : 0.3 + Math.random() * H * 0.9;
      aim[i * 2 + 1] = Math.max(-W / 2 + 0.3, Math.min(W / 2 - 0.3, lane()));
      pos[i * 3] = any ? (Math.random() - 0.5) * L : end ? -L / 2 : -L * 0.45 + Math.random() * L * 0.9;
      pos[i * 3 + 1] = end || any ? aim[i * 2] : H * 0.88;
      pos[i * 3 + 2] = end || any ? aim[i * 2 + 1] : (Math.random() < 0.5 ? -1 : 1) * (W / 2 - 0.1);
    };
    for (let i = 0; i < DOTS; i++) spawn(i, true, true);
    const pg = keep(new THREE.BufferGeometry());
    pg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    pg.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const dots = new THREE.Points(pg, keep(new THREE.PointsMaterial({ size: 3.2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.9 })));
    scene.add(dots);

    let moved = false; // 사람이 돌려 본 뒤에는 자리를 다시 잡지 않는다
    ctl.addEventListener("start", () => { moved = true; });
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      gl.setSize(w, h);
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
      if (moved) return;
      const dir = new THREE.Vector3(1, 0.42, 0.5).normalize(), v = new THREE.Vector3();
      for (let d = L * 0.4; d < L * 4; d *= 1.04) {
        cam.position.copy(look).addScaledVector(dir, d);
        cam.lookAt(look);
        cam.updateMatrixWorld();
        let ok = true;
        for (const x of [-L / 2, L / 2]) for (const y of [low, top + H * 0.35]) for (const z of [-W / 2, W / 2]) { v.set(x, y, z).project(cam); ok &&= Math.abs(v.x) < 0.94 && Math.abs(v.y) < 0.86; }
        if (ok) break;
      }
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);

    const c3 = new THREE.Color();
    const rgb = (v: number) => { const k = live.current.look, [r, g, b] = colorOf(k.metric, v, k.range); return c3.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace); };
    const tempAt = (z: number[], i: number, at = (n: number) => z[n]) => { const a = Math.max(0, Math.min(nz - 1, i)), f = Math.floor(a), g = Math.min(nz - 1, f + 1); return at(f) + (at(g) - at(f)) * (a - f); };
    let seen: VentStep | null = null, seenLook: Look | null = null, avg: number[] = [], outer = 0, raf = 0, last = performance.now(), turn = 0;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const st = live.current.step, lk = live.current.look, heat = lk.view === "heat";
      if (st !== seen || lk !== seenLook) {
        seen = st;
        seenLook = lk;
        const cells = cellsOf(st, lk.metric);
        avg = Array.from({ length: nz }, (_, n) => cells.slice(n * 6, n * 6 + 6).reduce((a, b) => a + b, 0) / 6);
        outer = lk.metric === "temp" ? st.out : st.out_rh;
        sheet.visible = heat;
        dots.visible = !heat;
        cageMat.transparent = heat;
        cageMat.opacity = heat ? 0.1 : 1;
        cageMat.depthWrite = !heat;
        cageMat.needsUpdate = true;
        if (heat) {
          sheet.position.y = (H * (lk.layer + 0.5)) / 3;
          for (let y = 0; y < TZ; y++) for (let x = 0; x < TX; x++) {
            const [r, g, b] = colorOf(lk.metric, valueAt(cells, lk.layer, (x + 0.5) / TX, 1 - Math.abs(((y + 0.5) / TZ) * 2 - 1)), lk.range), o = (y * TX + x) * 4;
            buf[o] = r; buf[o + 1] = g; buf[o + 2] = b;
          }
          tex.needsUpdate = true;
        }
        for (let i = 0; i < count; i++) cages.setColorAt(i, rgb(tempAt(avg, zoneAt[i][0], (n) => cells[n * 6 + zoneAt[i][1]])));
        if (cages.instanceColor) cages.instanceColor.needsUpdate = true;
        flaps.forEach((o) => { o.rotation.x = st.end ? 0 : (o.position.z > 0 ? 1 : -1) * Math.min(1.1, 0.1 + st.opening / 70); });
        endIn.opacity = st.end ? 0.85 : 0.25;
        endIn.color.set(st.pad ? 0x2f8fd0 : sp.pad_area > 0 ? 0x7aa3bf : 0x6d7f76);
      }
      if (!calm) turn += dt * 9;
      const on = Math.ceil(st.fans), part = st.fans % 1;
      fans.forEach((hub, i) => {
        const run = i < on && !(i === on - 1 && part > 0 && Math.floor(now / 500) % 10 >= part * 10); // 타이머 팬은 가동 비율만큼 돈다
        if (run) hub.rotation.z = turn + i;
        hub.children.forEach((b) => { (b as THREE.Mesh).material = i < on ? bladeOn : bladeOff; });
      });
      const v = calm ? 0 : (0.6 + st.v * 3.4) * Math.max(1, L / 100);
      if (!heat) for (let i = 0; i < DOTS; i++) {
        const x = pos[i * 3];
        // 측벽 입기는 뒤로 갈수록 모여 빨라진다
        pos[i * 3] = x + v * dt * (st.end ? 1 : 0.25 + (x / L + 0.5) * 1.5);
        pos[i * 3 + 1] += (aim[i * 2] - pos[i * 3 + 1]) * dt * 0.8;
        pos[i * 3 + 2] += (aim[i * 2 + 1] - pos[i * 3 + 2]) * dt * 0.8;
        if (pos[i * 3] > L / 2 + 5 || (st.fans <= 0 && Math.random() < 0.002)) spawn(i, st.end, false);
        const z = (pos[i * 3] / L + 0.43) / 0.86;
        const fresh = st.end ? 0 : Math.min(1, Math.abs(pos[i * 3 + 2] - aim[i * 2 + 1]) / (W * 0.4));
        const tv = z < 0 ? outer : tempAt(avg, z * nz - 0.5);
        rgb(tv + (outer - tv) * fresh);
        col[i * 3] = c3.r; col[i * 3 + 1] = c3.g; col[i * 3 + 2] = c3.b;
      }
      pg.attributes.position.needsUpdate = true;
      pg.attributes.color.needsUpdate = true;
      ctl.update();
      gl.render(scene, cam);
      const tag = chip.current;
      if (tag) {
        let hit: THREE.Intersection | undefined;
        if (heat && probe) { ptr.set((probe.x / el.clientWidth) * 2 - 1, 1 - (probe.y / el.clientHeight) * 2); ray.setFromCamera(ptr, cam); hit = ray.intersectObject(sheet)[0]; }
        tag.hidden = !hit;
        if (hit && probe) {
          const v = valueAt(cellsOf(st, lk.metric), lk.layer, hit.point.x / L + 0.5, 1 - Math.abs(hit.point.z) / (W / 2));
          tag.textContent = lk.metric === "temp" ? `${v.toFixed(1)}℃` : `${v.toFixed(0)}%`;
          tag.style.left = `${Math.min(el.clientWidth - 70, probe.x + 14)}px`;
          tag.style.top = `${Math.max(4, probe.y - 34)}px`;
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", move);
      el.removeEventListener("pointerleave", leave);
      ctl.dispose();
      own.forEach((x) => x.dispose());
      gl.dispose();
      gl.domElement.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  return <div className="vt-3d" ref={box} role="img" aria-label={label}><span className="vt-chip" ref={chip} hidden /></div>;
}
