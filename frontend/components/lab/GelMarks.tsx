"use client";

/* 겔 사진 위 레인 이름(M·양성대조·음성대조·시료)과 밴드 크기(115bp→) 표시.
   - GelFigure: 성적서·크게 보기에서 사진 위에 표시를 얹어 보여 준다 (PDF·JPG 받기에도 그대로 들어간다).
   - GelMarker: 연구원이 사진을 올린 뒤 표시를 맞추는 창. 레인 이름은 결과 표의 시료에서, 밴드 크기는 검사 이름에서
     미리 채우고, 레인 위치는 사진을 읽어 자동으로 맞춘다. 선을 끌거나 '차례로 찍기'로 고친다. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import type { LabImageMarks, LabSampleRow } from "@/lib/types";

type Lane = { label: string; x: number };
type Band = { label: string; y: number };

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/* ── 미리 채우기 ─────────────────────────────────────────────────── */

/** 검사 이름의 밴드 크기: "APV(115 bp)" → ["115bp"], "MD(583bp[야외주], 763bp[백신주])" → ["583bp", "763bp"] */
export function bandLabels(target?: string | null): string[] {
  if (!target) return [];
  const m = target.match(/\(([^()]*\d[^()]*bp[^()]*)\)/i) ?? target.match(/([\d][\d~,\s]*bp)/i);
  if (!m) return [];
  return m[1]
    .replace(/\[[^\]]*\]/g, "")
    .split(",")
    .map((p) => p.replace(/bp/gi, "").replace(/\s+/g, "").trim())
    .filter((p) => /\d/.test(p))
    .map((p) => `${p}bp`);
}

/** 결과 표의 시료로 레인 이름: M, 양성대조, 음성대조, 시료들 (엑셀 성적서에서 쓰던 순서) */
export function laneLabels(rows: LabSampleRow[]): string[] {
  const named = rows.filter((r) => r.sample.trim());
  const pos = named.some((r) => r.control && /양성|pos|\+/i.test(r.sample));
  const neg = named.some((r) => r.control && /음성|neg/i.test(r.sample));
  const samples = named.filter((r) => !r.control).map((r) => r.sample.trim());
  const ctrl = !named.some((r) => r.control) ? ["양성대조", "음성대조"] : [...(pos ? ["양성대조"] : []), ...(neg ? ["음성대조"] : [])];
  // 시료 이름을 아직 안 적었으면 자리만 하나 (이름을 고치면 저장할 때 결과 표에 시료로 들어간다)
  return ["M", ...ctrl, ...(samples.length ? samples : ["시료 1"])];
}

const isLadderOrControl = (s: string) => /^(m|marker|ladder|사이즈\s*마커)$/i.test(s.trim()) || /양성|음성|pos|neg|대조|control|^\(?[+-]\)?$/i.test(s);

/** 레인 이름 중 결과 표에 아직 없는 시료 (M·대조 제외) */
export function newSamples(lanes: { label: string }[], rows: LabSampleRow[]): string[] {
  const have = new Set(rows.map((r) => r.sample.replace(/\s+/g, "")));
  return lanes.map((l) => l.label.trim()).filter((n) => n && !isLadderOrControl(n) && !have.has(n.replace(/\s+/g, "")));
}

const even = (n: number): number[] => Array.from({ length: n }, (_, i) => (i + 0.5) / n);

/* ── 사진 읽기: 레인 위치·밴드 높이 ───────────────────────────────── */

type Gray = { g: Float32Array; w: number; h: number };

function grayOf(img: HTMLImageElement): Gray | null {
  const w = Math.min(420, img.naturalWidth || 0);
  if (!w) return null;
  const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  let d: Uint8ClampedArray;
  try {
    d = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return null; // 다른 출처 그림 (읽을 수 없음)
  }
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return { g, w, h };
}

/** 각 점이 그 줄의 바탕(중앙값)과 얼마나 다른지 — 밴드·웰이 있는 곳이 크다 (밝은 밴드든 어두운 밴드든) */
function deviation({ g, w, h }: Gray): Float32Array {
  const dev = new Float32Array(w * h);
  const row = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) row[x] = g[y * w + x];
    const med = Float32Array.from(row).sort()[w >> 1];
    for (let x = 0; x < w; x++) dev[y * w + x] = Math.abs(row[x] - med);
  }
  return dev;
}

function smooth(a: Float32Array, r: number): Float32Array {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = Math.max(0, i - r); k <= Math.min(a.length - 1, i + r); k++) {
      s += a[k];
      n++;
    }
    out[i] = s / n;
  }
  return out;
}

/** n 개 레인의 가운데 (0~1).
    1) 세로줄마다 '바탕과 가장 다른 점들'의 세기 → 밴드·사다리가 있는 레인이 봉우리가 된다 (밴드가 하나뿐인 레인도 드러나게 위쪽 3%만 평균).
    2) 봉우리 가운데(반높이 폭의 무게중심)를 찾고,
    3) 빗(comb)으로 만든 레인은 간격이 고르니, 봉우리에 가장 잘 맞는 고른 간격 격자를 고른다 (빈 레인도 자리가 잡힌다). */
export function detectLanes(img: HTMLImageElement, n: number, firstIsMarker = false): number[] | null {
  const gr = grayOf(img);
  if (!gr || n < 1) return null;
  const { w, h } = gr;
  const dev = deviation(gr);
  const y0 = Math.floor(h * 0.04);
  const y1 = Math.ceil(h * 0.97);
  const k = Math.max(2, Math.floor((y1 - y0) * 0.03));
  const col = new Float32Array(w);
  const buf = new Float32Array(y1 - y0);
  for (let x = 0; x < w; x++) {
    for (let y = y0; y < y1; y++) buf[y - y0] = dev[y * w + x];
    const sorted = Float32Array.from(buf).sort();
    let s = 0;
    for (let i = sorted.length - k; i < sorted.length; i++) s += sorted[i];
    col[x] = s / k;
  }
  const prof = smooth(col, Math.max(2, Math.round(w / 60)));
  const base = Float32Array.from(prof).sort()[w >> 1];
  let max = 0;
  prof.forEach((v) => { if (v > max) max = v; });
  const amp = max - base;
  if (amp <= 0) return null;
  const win = Math.max(2, Math.floor(w / (2.6 * n)));
  const peaks: { x: number; s: number }[] = [];
  let lastI = -Infinity;
  for (let i = 0; i < w; i++) {
    let top = true;
    for (let j = Math.max(0, i - win); j <= Math.min(w - 1, i + win); j++) if (prof[j] > prof[i]) { top = false; break; }
    if (!top || prof[i] - base <= 0.08 * amp || i - lastI <= win) continue;
    lastI = i;
    const half = base + (prof[i] - base) * 0.5;
    let l = i;
    while (l > 0 && prof[l - 1] > half && i - l < win) l--;
    let r = i;
    while (r < w - 1 && prof[r + 1] > half && r - i < win) r++;
    let sw = 0;
    let sx = 0;
    for (let j = l; j <= r; j++) { sw += prof[j] - half; sx += j * (prof[j] - half); }
    peaks.push({ x: sw > 0 ? sx / sw : i, s: prof[i] - base });
  }
  if (!peaks.length) return null;
  if (n === 1) return [peaks.reduce((a, b) => (b.s > a.s ? b : a)).x / w];
  // 첫 레인이 사이즈 마커(M)면 격자는 맨 왼쪽 봉우리에서 시작한다 (레인 이름이 사진의 레인보다 적어도 M은 맞게)
  // 맨 왼쪽 신호 덩어리의 가운데 (큰 봉우리 옆이라 봉우리로 안 잡힌 사다리도 찾는다)
  let first = peaks[0].x;
  {
    let i = 0;
    while (i < w && prof[i] - base <= 0.15 * amp) i++;
    while (i < w - 1 && prof[i + 1] >= prof[i]) i++;
    if (i < w && i < first) {
      const half = base + (prof[i] - base) * 0.5;
      let l = i;
      while (l > 0 && prof[l - 1] > half) l--;
      let r = i;
      while (r < w - 1 && prof[r + 1] > half && prof[r + 1] <= prof[r]) r++;
      let sw = 0;
      let sx = 0;
      for (let j = l; j <= r; j++) { sw += prof[j] - half; sx += j * (prof[j] - half); }
      if (sw > 0) first = sx / sw;
    }
  }
  if (firstIsMarker && first < peaks[0].x - 1) peaks.unshift({ x: first, s: peaks[0].s });
  let best = -1;
  let bestO = 0;
  let bestP = w / n;
  for (let p = (0.5 * w) / n; p <= (1.05 * w) / (n - 0.8); p += 0.5) {
    for (let o = 0.03 * w; o + (n - 1) * p <= 0.97 * w; o += 1) {
      if (firstIsMarker && Math.abs(o - first) > 0.25 * p) continue;
      let s = 0;
      for (const pk of peaks) {
        const j = Math.round((pk.x - o) / p);
        if (j < 0 || j >= n) continue;
        const d = Math.abs(pk.x - (o + j * p)) / (0.22 * p);
        if (d < 1) s += pk.s * (1 - d);
      }
      s *= 1 + (0.03 * (n - 1) * p) / w;
      if (s > best) { best = s; bestO = o; bestP = p; }
    }
  }
  if (best <= 0) return null;
  return Array.from({ length: n }, (_, i) => clamp((bestO + i * bestP) / w));
}

/** 한 레인(x)에서 가장 뚜렷한 밴드의 높이 (0~1). 위쪽 웰은 뺀다. */
export function detectBand(img: HTMLImageElement, x: number, halfWidth: number): number | null {
  const gr = grayOf(img);
  if (!gr) return null;
  const { w, h } = gr;
  const dev = deviation(gr);
  const cx = Math.round(x * w);
  const r = Math.max(2, Math.round(halfWidth * w));
  const prof = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let k = Math.max(0, cx - r); k <= Math.min(w - 1, cx + r); k++) s += dev[y * w + k];
    prof[y] = s;
  }
  const sm = smooth(prof, Math.max(1, Math.round(h / 120)));
  let bi = -1;
  for (let y = Math.floor(h * 0.14); y < Math.floor(h * 0.96); y++) if (bi < 0 || sm[y] > sm[bi]) bi = y;
  return bi < 0 ? null : bi / h;
}

/* ── 보여 주기 ─────────────────────────────────────────────────────── */

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width));
    ro.observe(el);
    setW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** 글자 폭 대강 (em): 한글 1, 그 밖 0.6 */
const textEm = (s: string) => [...s].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0);

function layout(marks: LabImageMarks, width: number) {
  const fs = clamp(width * 0.034, 11, 22);
  const lanes = [...marks.lanes].sort((a, b) => a.x - b.x);
  // 레인 간격보다 이름이 길면 두 줄로 엇갈려 놓는다
  let minGap = Infinity;
  lanes.forEach((l, i) => { if (i) minGap = Math.min(minGap, (l.x - lanes[i - 1].x) * width); });
  const widest = Math.max(0, ...lanes.map((l) => textEm(l.label) * fs));
  const stagger = lanes.length > 1 && widest > minGap * 0.98;
  const bandEm = Math.max(0, ...marks.bands.map((b) => textEm(b.label) + 1.3));
  return { fs, lanes, stagger, top: lanes.length ? fs * (stagger ? 2.6 : 1.5) : 0, left: marks.bands.length ? bandEm * fs + fs * 0.4 : 0 };
}

/** 사진 + 레인 이름·밴드 표시 */
export function GelFigure({ src, marks, alt, maxHeight }: { src: string; marks: LabImageMarks; alt?: string; maxHeight?: number }) {
  const [ref, w] = useWidth<HTMLImageElement>();
  const L = layout(marks, w || 400);
  return (
    <span className="gelfig" style={{ fontSize: L.fs, paddingTop: L.top, paddingLeft: L.left }}>
      <span className="gelfig-in">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={ref} src={src} alt={alt ?? ""} style={maxHeight ? { maxHeight } : undefined} />
        {L.lanes.map((l, i) => (
          <span key={i} className={`gelfig-lane${L.stagger && i % 2 ? " up" : ""}`} style={{ left: `${l.x * 100}%` }}>{l.label}</span>
        ))}
        {marks.bands.map((b, i) => (
          <span key={i} className="gelfig-band" style={{ top: `${b.y * 100}%` }}>{b.label}→</span>
        ))}
      </span>
    </span>
  );
}

/* ── 맞추기 창 ─────────────────────────────────────────────────────── */

export function GelMarker({
  src, marks, rows, target, onSave, onClose, onAddSamples,
}: {
  src: string;
  marks: LabImageMarks | null;
  rows: LabSampleRow[];
  target: string | null;
  onSave: (m: LabImageMarks | null) => Promise<void> | void;
  onClose: () => void;
  /** 결과 표에 없는 레인 이름을 시료로 넣는다 */
  onAddSamples?: (names: string[]) => void;
}) {
  const t = useT();
  const img = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [lanes, setLanes] = useState<Lane[]>(marks?.lanes ?? []);
  const [bands, setBands] = useState<Band[]>(marks?.bands ?? []);
  const [drag, setDrag] = useState<{ t: "lane" | "band"; i: number } | null>(null);
  const [pick, setPick] = useState<number | null>(null); // 차례로 찍기: 다음에 찍을 레인
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [cors, setCors] = useState(true); // 사진을 읽을 수 없는 곳이면 자동 맞춤 없이 (고르게 나누기)

  const auto = (names = lanes.map((l) => l.label), bandNames = bands.map((b) => b.label)) => {
    const im = img.current;
    const xs = (im && (detectLanes(im, names.length, /^m$/i.test(names[0]?.trim() ?? "")) ?? detectLanes(im, names.length))) ?? even(names.length);
    const nl = names.map((label, i) => ({ label, x: xs[i] }));
    setLanes(nl);
    const posIdx = Math.max(0, names.findIndex((n) => /양성|pos/i.test(n)));
    const pitch = xs.length > 1 ? (xs[xs.length - 1] - xs[0]) / (xs.length - 1) : 0.1;
    const y = (im && nl[posIdx] && detectBand(im, nl[posIdx].x, pitch * 0.25)) ?? 0.6;
    setBands(bandNames.map((label, i) => ({ label, y: clamp(y - i * 0.08, 0.05, 0.97) })));
  };

  // 처음 열 때: 표시가 없으면 결과 표·검사 이름으로 채우고 위치는 사진을 읽어 맞춘다
  const onLoad = () => {
    setReady(true);
    if (!marks || (!marks.lanes.length && !marks.bands.length)) auto(laneLabels(rows), bandLabels(target));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (sel == null || (e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const d = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.02 : 0.004);
        setLanes((ls) => ls.map((l, i) => (i === sel ? { ...l, x: clamp(l.x + d) } : l)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel, onClose]);

  const frac = (e: React.PointerEvent | React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = frac(e);
    if (drag.t === "lane") setLanes((ls) => ls.map((l, i) => (i === drag.i ? { ...l, x: p.x } : l)));
    else setBands((bs) => bs.map((b, i) => (i === drag.i ? { ...b, y: p.y } : b)));
  };
  const onClickImage = (e: React.MouseEvent) => {
    if (pick == null || drag) return;
    const p = frac(e);
    setLanes((ls) => ls.map((l, i) => (i === pick ? { ...l, x: p.x } : l)));
    setSel(pick);
    setPick(pick + 1 < lanes.length ? pick + 1 : null);
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const m = { lanes: lanes.filter((l) => l.label.trim()), bands: bands.filter((b) => b.label.trim()) };
      await onSave(m.lanes.length || m.bands.length ? m : null);
      const add = newSamples(m.lanes, rows);
      if (add.length && onAddSamples) onAddSamples(add);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const move = (i: number, d: number) => setLanes((ls) => {
    const j = i + d;
    if (j < 0 || j >= ls.length) return ls;
    // 이름만 자리를 바꾼다 (선 위치는 그대로)
    const n = ls.map((l) => ({ ...l }));
    [n[i].label, n[j].label] = [n[j].label, n[i].label];
    return n;
  });

  return (
    <div className="gm-back" role="dialog" aria-modal="true" aria-label={t("레인 이름 맞추기")} onPointerUp={() => setDrag(null)}>
      <div className="gm">
        <header className="gm-head">
          <div>
            <h2>{t("레인 이름 맞추기")}</h2>
            <p>{pick != null
              ? t("사진에서 '{a}' 레인 가운데를 누르세요 ({b}/{c})", { a: lanes[pick]?.label ?? "", b: pick + 1, c: lanes.length })
              : t("이름 아래 선을 끌어 각 레인 가운데에 맞추세요. 밴드 크기 선은 위아래로 끕니다.")}</p>
          </div>
          <button type="button" className="gm-x" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="gm-body">
          <div className="gm-stage">
            <div className="gm-pad" style={{ paddingTop: lanes.length ? 34 : 8, paddingLeft: bands.length ? 86 : 8 }}>
              <div
                ref={box}
                className={`gm-box${pick != null ? " is-pick" : ""}`}
                onPointerMove={onMove}
                onClick={onClickImage}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img ref={img} src={src} alt="" onLoad={onLoad} onError={() => cors && setCors(false)} draggable={false} crossOrigin={cors ? "anonymous" : undefined} />
                {ready && lanes.map((l, i) => (
                  <div
                    key={`l${i}`}
                    className={`gm-lane${sel === i ? " is-sel" : ""}${pick === i ? " is-next" : ""}`}
                    style={{ left: `${l.x * 100}%` }}
                    onPointerDown={(e) => { e.stopPropagation(); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); setDrag({ t: "lane", i }); setSel(i); }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>{l.label || "—"}</span>
                  </div>
                ))}
                {ready && bands.map((b, i) => (
                  <div
                    key={`b${i}`}
                    className="gm-band"
                    style={{ top: `${b.y * 100}%` }}
                    onPointerDown={(e) => { e.stopPropagation(); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); setDrag({ t: "band", i }); }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>{b.label}→</span>
                  </div>
                ))}
              </div>
            </div>
            <p className="gm-hint">{t("선을 고른 뒤 ←·→ 키로 조금씩 옮길 수 있습니다 (Shift 를 누르면 크게).")}</p>
          </div>
          <aside className="gm-side">
            <div className="gm-tools">
              <button type="button" onClick={() => auto()} disabled={!ready || !lanes.length}>{t("자동 맞춤")}</button>
              <button type="button" onClick={() => { setLanes((ls) => { const xs = even(ls.length); return ls.map((l, i) => ({ ...l, x: xs[i] })); }); }} disabled={!lanes.length}>
                {t("고르게 나누기")}
              </button>
              <button type="button" className={pick != null ? "is-on" : ""} onClick={() => setPick(pick != null ? null : 0)} disabled={!lanes.length}>
                {pick != null ? t("찍기 그만") : t("차례로 찍기")}
              </button>
            </div>
            <h3>{t("레인 (왼쪽부터)")}</h3>
            <ol className="gm-list">
              {lanes.map((l, i) => (
                <li key={i} className={sel === i ? "is-sel" : ""} onFocus={() => setSel(i)}>
                  <input value={l.label} onChange={(e) => setLanes((ls) => ls.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label={t("레인 {n} 이름", { n: i + 1 })} />
                  <button type="button" onClick={() => move(i, -1)} disabled={!i} aria-label={t("위로")}>↑</button>
                  <button type="button" onClick={() => move(i, 1)} disabled={i === lanes.length - 1} aria-label={t("아래로")}>↓</button>
                  <button type="button" onClick={() => { setLanes((ls) => ls.filter((_, j) => j !== i)); setSel(null); }} aria-label={t("빼기")}>×</button>
                </li>
              ))}
            </ol>
            <button type="button" className="link-btn" onClick={() => setLanes((ls) => [...ls, { label: `시료 ${ls.filter((l) => !isLadderOrControl(l.label)).length + 1}`, x: clamp((ls[ls.length - 1]?.x ?? 0) + 0.08) }])}>
              + {t("레인 추가")}
            </button>
            {onAddSamples && newSamples(lanes, rows).length > 0 && (
              <p className="gm-note">{t("결과 표에 없는 레인({a})은 저장할 때 시료로 추가됩니다.", { a: newSamples(lanes, rows).join(", ") })}</p>
            )}
            <h3>{t("밴드 크기")}</h3>
            <ul className="gm-list">
              {bands.map((b, i) => (
                <li key={i}>
                  <input value={b.label} onChange={(e) => setBands((bs) => bs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label={t("밴드 크기")} placeholder="115bp" />
                  <button type="button" onClick={() => setBands((bs) => bs.filter((_, j) => j !== i))} aria-label={t("빼기")}>×</button>
                </li>
              ))}
            </ul>
            <button type="button" className="link-btn" onClick={() => setBands((bs) => [...bs, { label: "", y: 0.5 }])}>+ {t("밴드 표시 추가")}</button>
          </aside>
        </div>
        {err && <p className="warn warn-error">{err}</p>}
        <footer className="gm-foot">
          <button type="button" className="link-btn" onClick={() => { setLanes([]); setBands([]); }}>{t("표시 모두 지우기")}</button>
          <span />
          <button type="button" onClick={onClose}>{t("취소")}</button>
          <button type="button" className="lb-btn cs-primary" onClick={save} disabled={busy}>{busy ? t("저장하는 중…") : t("표시 저장")}</button>
        </footer>
      </div>
    </div>
  );
}
