"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DISEASES, LESIONS, ORGANS, label } from "@/lib/cases";
import { tr, useT } from "@/lib/i18n";
import type { LabelSaveBody, LabelText } from "@/lib/api";
import type { LabelPhoto, PhotoRegionItem, Pt } from "@/lib/types";

/** 장기마다 다른 색 (이름 표시를 같이 하므로 색만으로 구분하지 않는다) */
const PALETTE = ["#e4572e", "#1b998b", "#f3a712", "#6a4c93", "#2e86ab", "#c5283d", "#3bb273", "#ff7f11", "#7768ae", "#00a6a6", "#b5838d", "#4f772d"];
export function organColor(code: string) {
  const i = ORGANS.findIndex((o) => o.code === code);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}

const TAP_MOVE = 0.012; // 이보다 덜 움직이면 '찍기'
const MIN_STEP = 0.006; // 손으로 그릴 때 점 간격

function area(p: Pt[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i];
    const [x2, y2] = p[(i + 1) % p.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function inside(pt: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** 손으로 그린 선을 줄인다 (Douglas–Peucker) */
function simplify(pts: Pt[], tol = 0.004): Pt[] {
  if (pts.length < 4) return pts;
  const dp = (a: number, b: number): number[] => {
    const [x1, y1] = pts[a];
    const [x2, y2] = pts[b];
    const dx = x2 - x1, dy = y2 - y1;
    const n = Math.hypot(dx, dy);
    let best = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      // 시작과 끝이 같은 점이면(닫힌 선) 시작점에서의 거리로 본다
      const d = n < 1e-6 ? Math.hypot(pts[i][0] - x1, pts[i][1] - y1) : Math.abs(dy * (pts[i][0] - x1) - dx * (pts[i][1] - y1)) / n;
      if (d > best) {
        best = d;
        idx = i;
      }
    }
    if (best <= tol || idx < 0) return [a, b];
    return [...dp(a, idx).slice(0, -1), ...dp(idx, b)];
  };
  return dp(0, pts.length - 1).map((i) => pts[i]);
}

function centroid(p: Pt[]): Pt {
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

let seq = 0;
const newKey = () => `n${++seq}`;
const FINDING = "#ffd166"; // 소견 부위 (장기 위의 색·형태). 이름표를 같이 보이므로 색만으로 구분하지 않는다
const isFinding = (r: PhotoRegionItem) => r.kind === "finding";
const nameOf = (r: PhotoRegionItem) => r.label || label(ORGANS, r.organ);
const colorOf = (r: PhotoRegionItem) => (isFinding(r) ? FINDING : organColor(r.organ));

type Meta = { group: string; scene: string; split: string; hints: string };
const metaOf = (d: LabelPhoto["dataset"]): Meta =>
  ({ group: d?.source_group ?? "", scene: d?.scene_link ?? "", split: d?.split ?? "", hints: (d?.filename_hints ?? []).join(", ") });

/** 글 길이만큼 늘어나는 입력칸 (긴 설명도 스크롤 없이 보고 고친다) */
function GrowText({ value, onChange, min, placeholder }: { value: string; onChange: (v: string) => void; min: number; placeholder: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 4}px`;
  }, [value]);
  return <textarea ref={ref} rows={min} value={value} maxLength={3000} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

type Props = {
  photo: LabelPhoto;
  busy: boolean;
  modelEnabled: boolean;
  onSave: (b: LabelSaveBody) => void;
  onSaveText: (b: LabelText) => Promise<Pick<LabelPhoto, "observation" | "limitations" | "dataset">>;
  onAuto: () => void;
};

export default function PhotoLabeler({ photo, busy, modelEnabled, onSave, onSaveText, onAuto }: Props) {
  const t = useT();
  const [regions, setRegions] = useState<PhotoRegionItem[]>([]);
  const [diseases, setDiseases] = useState<string[]>([]);
  const [normal, setNormal] = useState(false);
  const [note, setNote] = useState("");
  const [obs, setObs] = useState("");
  const [lim, setLim] = useState("");
  const [meta, setMeta] = useState<Meta>(() => metaOf(photo.dataset));
  const [textBusy, setTextBusy] = useState(false);
  const [textMsg, setTextMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showOrgans, setShowOrgans] = useState(true);
  const [showFindings, setShowFindings] = useState(true);
  const [pendKind, setPendKind] = useState<"organ" | "finding">("organ");
  const [pendLabel, setPendLabel] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Pt[]>([]); // 점을 찍어 그리는 중
  const [stroke, setStroke] = useState<Pt[]>([]); // 손으로 둘러 그리는 중
  const [pending, setPending] = useState<Pt[] | null>(null); // 다 그렸고 장기를 고르는 중
  const [hide, setHide] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ start: Pt; moved: boolean; pts: Pt[]; vertex?: { key: string; i: number } } | null>(null);
  const [lastOrgan, setLastOrgan] = useState<string | null>(null);
  const [pendCond, setPendCond] = useState<"normal" | "abnormal" | null>(null); // 새 장기 영역의 정상·비정상
  // 윤곽 수정: 고른 영역의 점을 끌기·추가·지우기, 다시 그리기. 적용하거나 취소(수정 전 모양으로)한다
  const [editKey, setEditKey] = useState<string | null>(null);
  const editBackup = useRef<Pt[] | null>(null);
  const [redraw, setRedraw] = useState(false); // 수정 중인 영역을 새로 그려 바꾸는 중
  const lastTap = useRef<{ i: number; at: number } | null>(null);
  // 저장한 상태 (변경 여부·모두 되돌리기)
  const base = useRef("");
  const snap = (rs: PhotoRegionItem[], ds: string[], nm: boolean, nt: string) =>
    JSON.stringify({ r: rs.map(({ key: _k, ...r }) => r), ds, nm, nt });

  const load = useCallback(() => {
    const rs = photo.regions.map((r) => ({ ...r, key: r.id ? `r${r.id}` : newKey() }));
    setRegions(rs);
    setDiseases(photo.diseases);
    setNormal(photo.normal);
    setNote(photo.note ?? "");
    setObs(photo.observation ?? "");
    setLim(photo.limitations ?? "");
    setMeta(metaOf(photo.dataset));
    setTextMsg(null);
    setSel(null);
    setDraft([]);
    setPending(null);
    setEditKey(null);
    setRedraw(false);
    editBackup.current = null;
    setDrawing(photo.regions.length === 0);
    base.current = snap(rs, photo.diseases, photo.normal, photo.note ?? "");
  }, [photo]);
  useEffect(load, [load]);

  const aspect = photo.width && photo.height ? photo.width / photo.height : 4 / 3;
  const selected = regions.find((r) => r.key === sel) ?? null;
  const suggested = regions.filter((r) => r.status === "suggested").length;

  const toPt = (e: { clientX: number; clientY: number }): Pt => {
    const b = svgRef.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (e.clientY - b.top) / b.height))];
  };

  const closeDraft = useCallback((pts: Pt[]) => {
    if (pts.length < 3 || area(pts) < 0.0004) {
      setDraft([]);
      return;
    }
    setDraft([]);
    if (redraw && editKey) {
      // 수정 중인 영역을 새로 그린 모양으로 바꾼다 (적용 전까지는 취소로 되돌릴 수 있음)
      setRegions((rs) => rs.map((r) => (r.key === editKey ? { ...r, points: pts, status: "confirmed" } : r)));
      setRedraw(false);
      setDrawing(false);
      setSel(editKey);
      return;
    }
    setPending(pts);
    setSel(null);
  }, [redraw, editKey]);
  const startEdit = () => {
    if (!selected) return;
    editBackup.current = selected.points.map((p) => [...p] as Pt);
    setEditKey(selected.key!);
    setDrawing(false);
    setDraft([]);
  };
  const applyEdit = () => { setEditKey(null); setRedraw(false); editBackup.current = null; };
  const cancelEdit = () => {
    const bk = editBackup.current;
    if (editKey && bk) setRegions((rs) => rs.map((r) => (r.key === editKey ? { ...r, points: bk } : r)));
    setEditKey(null);
    setRedraw(false);
    setDrawing(false);
    setDraft([]);
    editBackup.current = null;
  };
  const insertPoint = (key: string, i: number) => setRegions((rs) => rs.map((r) => {
    if (r.key !== key) return r;
    const a = r.points[i], b = r.points[(i + 1) % r.points.length];
    const pts = [...r.points];
    pts.splice(i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    return { ...r, points: pts, status: "confirmed" };
  }));
  const deletePoint = (key: string, i: number) => setRegions((rs) => rs.map((r) =>
    r.key === key && r.points.length > 3 ? { ...r, points: r.points.filter((_, j) => j !== i), status: "confirmed" } : r));

  const finishPending = (organ: string) => {
    if (!pending) return;
    const key = newKey();
    setRegions((rs) => [...rs, { key, organ, lesions: [], points: pending, source: "manual", status: "confirmed", kind: "organ", label: null, condition: pendCond }]);
    setPending(null);
    setSel(key);
    setLastOrgan(organ);
    setNormal(false);
  };
  // 소견 부위: 그린 영역 가운데가 들어 있는 가장 작은 장기 영역에 잇는다
  const organAt = (pts: Pt[]) => {
    const c = centroid(pts);
    return regions.filter((r) => !isFinding(r) && inside(c, r.points)).sort((a, b) => area(a.points) - area(b.points))[0];
  };
  const finishFinding = () => {
    if (!pending || !pendLabel.trim()) return;
    const key = newKey();
    const par = organAt(pending);
    setRegions((rs) => [...rs, { key, organ: par?.organ ?? "other", lesions: [], points: pending, source: "manual", status: "confirmed",
      kind: "finding", label: pendLabel.trim(), parent_key: par?.key ?? null }]);
    setPending(null);
    setPendLabel("");
    setSel(key);
  };
  const removeRegion = (key: string) => {
    if (editKey === key) { setEditKey(null); editBackup.current = null; }
    setRegions((rs) => rs.filter((r) => r.key !== key).map((r) => (r.parent_key === key ? { ...r, parent_key: null } : r)));
    setSel(null);
  };

  const onDown = (e: React.PointerEvent) => {
    if (pending) return;
    const p = toPt(e);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const vtx = (e.target as Element).getAttribute?.("data-vertex");
    const mid = (e.target as Element).getAttribute?.("data-mid");
    if (editKey && !redraw && mid != null) {
      // 변 가운데 손잡이: 점을 넣고 바로 끌 수 있게
      const i = Number(mid);
      insertPoint(editKey, i);
      drag.current = { start: p, moved: false, pts: [], vertex: { key: editKey, i: i + 1 } };
      return;
    }
    if (editKey && !redraw && vtx != null) {
      // 같은 점을 빠르게 두 번 누르면 점 지우기 (포인터 이벤트는 누른 횟수를 주지 않아 직접 잰다)
      const now = Date.now(), lt = lastTap.current;
      lastTap.current = { i: Number(vtx), at: now };
      if (lt && lt.i === Number(vtx) && now - lt.at < 400) { lastTap.current = null; deletePoint(editKey, Number(vtx)); return; }
      drag.current = { start: p, moved: false, pts: [], vertex: { key: editKey, i: Number(vtx) } };
      return;
    }
    drag.current = { start: p, moved: false, pts: [p] };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toPt(e);
    if (Math.hypot(p[0] - d.start[0], p[1] - d.start[1]) > TAP_MOVE) d.moved = true;
    if (d.vertex) {
      const { key, i } = d.vertex;
      setRegions((rs) => rs.map((r) => (r.key === key ? { ...r, points: r.points.map((q, j) => (j === i ? p : q)), status: "confirmed" } : r)));
      return;
    }
    if (!drawing) return;
    const last = d.pts[d.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= MIN_STEP) {
      d.pts.push(p);
      if (d.moved) setStroke([...d.pts]);
    }
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.vertex) return;
    const p = toPt(e);
    setStroke([]);
    if (drawing) {
      if (d.moved && d.pts.length > 6) {
        // 손으로 둘러 그림 → 바로 닫기
        closeDraft(simplify([...d.pts, p]));
        return;
      }
      if (d.moved) return; // 짧게 끈 것은 무시
      // 찍기: 점 추가. 첫 점 가까이 찍으면 닫기
      if (draft.length >= 3 && Math.hypot(p[0] - draft[0][0], p[1] - draft[0][1]) < 0.025) {
        closeDraft(draft);
        return;
      }
      setDraft((x) => [...x, p]);
      return;
    }
    if (!d.moved && !editKey) {
      // 영역 고르기: 보이는 것 중 들어 있는 가장 작은 것
      const hits = regions.filter((r) => shown(r) && inside(p, r.points)).sort((a, b) => area(a.points) - area(b.points));
      setSel(hits[0]?.key ?? null);
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        if (editKey) { cancelEdit(); return; }
        setDraft([]);
        setPending(null);
        setSel(null);
      } else if (e.key === "Enter" && draft.length >= 3) {
        e.preventDefault();
        closeDraft(draft);
      } else if ((e.key === "Delete" || e.key === "Backspace") && sel && !editKey) {
        removeRegion(sel);
      } else if (e.key === "d" && !editKey) {
        setDrawing((v) => !v);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [draft, sel, closeDraft, editKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchSel = (p: Partial<PhotoRegionItem>) => setRegions((rs) => rs.map((r) => (r.key === sel ? { ...r, ...p } : r)));
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const confirmAll = () => setRegions((rs) => rs.map((r) => ({ ...r, status: "confirmed" })));

  const caseHint = useMemo(() => {
    const c = photo.case;
    if (!c) return null;
    return [
      c.suspected.length ? `${tr("의심 질병")}: ${c.suspected.map((x) => label(DISEASES, x)).join(", ")}` : "",
      c.final_diagnosis ? `${tr("최종 진단")}: ${c.final_diagnosis}` : "",
    ].filter(Boolean);
  }, [photo.case]);

  const metaDirty = JSON.stringify(meta) !== JSON.stringify(metaOf(photo.dataset));
  const textDirty = obs !== (photo.observation ?? "") || lim !== (photo.limitations ?? "") || metaDirty;
  const dirty = snap(regions, diseases, normal, note) !== base.current || textDirty;
  const textBody = (): LabelText => ({
    observation: obs.trim() || null, limitations: lim.trim() || null,
    ...(metaDirty ? { meta: { source_group: meta.group.trim() || null, scene_link: meta.scene.trim() || null, split: meta.split || null,
      filename_hints: meta.hints.split(",").map((x) => x.trim()).filter(Boolean) } } : {}),
  });
  const saveText = async () => {
    setTextBusy(true);
    setTextMsg(null);
    try {
      const r = await onSaveText(textBody());
      // 저장된 글을 기준으로 삼는다. 사진을 다시 열지 않으므로 그리던 영역은 그대로 남는다
      Object.assign(photo, r);
      setObs(r.observation ?? "");
      setLim(r.limitations ?? "");
      setMeta(metaOf(r.dataset));
      setTextMsg({ ok: true, text: t("설명을 저장했습니다.") });
    } catch (e) {
      setTextMsg({ ok: false, text: (e as Error).message });
    } finally {
      setTextBusy(false);
    }
  };
  const editing = !!editKey;
  const save = (status: "done" | "todo" | "skip") =>
    onSave({ regions, diseases, normal, note: note.trim() || null, status, ...textBody() });
  const shown = (r: PhotoRegionItem) => (isFinding(r) ? showFindings : showOrgans);
  const organRegions = regions.filter((r) => !isFinding(r));
  const sugg = photo.label_suggestions ?? { organ: [], finding: [] };
  const ds = photo.dataset;
  const SPLIT: Record<string, string> = { train: t("학습"), val: t("검증"), test: t("시험") };

  return (
    <div className="pl-wrap">
      <div className="pl-stage-col">
        <div className="pl-toolbar" role="toolbar" aria-label={t("그리기 도구")}>
          <button type="button" aria-pressed={drawing} disabled={editing && !redraw} onClick={() => { setDrawing((v) => !v); setDraft([]); }}>
            {redraw ? t("새 윤곽 그리는 중") : drawing ? t("그리는 중") : t("윤곽 그리기")}
          </button>
          {draft.length >= 3 && (
            <button type="button" className="is-primary" onClick={() => closeDraft(draft)}>{t("윤곽 닫기")}</button>
          )}
          {draft.length > 0 && <button type="button" onClick={() => setDraft((x) => x.slice(0, -1))}>{t("점 하나 취소")}</button>}
          <button type="button" aria-pressed={hide} onClick={() => setHide((v) => !v)}>{hide ? t("영역 보이기") : t("영역 숨기기")}</button>
          {regions.some(isFinding) && <>
            <button type="button" aria-pressed={!showOrgans} onClick={() => setShowOrgans((v) => !v)}>{showOrgans ? t("장기 끄기") : t("장기 켜기")}</button>
            <button type="button" aria-pressed={!showFindings} onClick={() => setShowFindings((v) => !v)}>{showFindings ? t("소견 부위 끄기") : t("소견 부위 켜기")}</button>
          </>}
          {modelEnabled && <button type="button" disabled={busy} onClick={onAuto}>{t("자동 표시 다시")}</button>}
        </div>
        <p className="pl-help">
          {editing && !redraw
            ? t("윤곽 수정 중: 흰 점을 끌어 옮기고, 변 가운데 작은 점을 끌면 점이 생깁니다. 흰 점을 두 번 누르면 지웁니다. 끝나면 '적용', 되돌리려면 '취소'.")
            : redraw ? t("이 영역의 새 윤곽을 둘러 그리세요. 다 그리면 원래 윤곽 대신 들어갑니다.")
            : drawing
            ? t("장기 둘레를 손가락이나 마우스로 한 번에 둘러 그리거나, 점을 차례로 찍고 첫 점을 다시 누르세요.")
            : t("영역을 누르면 고를 수 있고, '윤곽 수정'을 누르면 점을 끌어 모양을 고칠 수 있습니다.")}
        </p>
        <div className="pl-stage" style={{ aspectRatio: `${aspect}`, ["--ar" as string]: aspect } as React.CSSProperties}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.url} alt={t("부검 사진")} draggable={false} />
          <svg
            ref={svgRef}
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            className={drawing ? "is-drawing" : ""}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
          >
            {!hide &&
              regions.filter(shown).map((r) => {
                const c = colorOf(r);
                const on = r.key === sel;
                return (
                  <g key={r.key}>
                    <polygon
                      points={r.points.map((p) => p.join(",")).join(" ")}
                      fill={c}
                      fillOpacity={on ? 0.35 : isFinding(r) ? 0.1 : 0.18}
                      stroke={c}
                      strokeWidth={on ? 3 : isFinding(r) ? 1.5 : 2}
                      strokeDasharray={r.status === "suggested" ? "6 4" : undefined}
                      vectorEffect="non-scaling-stroke"
                    />
                    {r.key === editKey && !redraw && <>
                      {r.points.map((p, i) => {
                        const q = r.points[(i + 1) % r.points.length];
                        return <ellipse key={`m${i}`} data-mid={i} cx={(p[0] + q[0]) / 2} cy={(p[1] + q[1]) / 2} rx={0.006} ry={0.006 * aspect}
                          fill={c} fillOpacity={0.55} stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" className="pl-mid" />;
                      })}
                      {r.points.map((p, i) => (
                        <ellipse key={i} data-vertex={i} cx={p[0]} cy={p[1]} rx={0.011} ry={0.011 * aspect} fill="#fff" stroke={c} strokeWidth={2} vectorEffect="non-scaling-stroke" className="pl-vertex" />
                      ))}
                    </>}
                  </g>
                );
              })}
            {stroke.length > 1 && (
              <polyline points={stroke.map((p) => p.join(",")).join(" ")} fill="none" stroke="#fff" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
            )}
            {(draft.length > 0 || pending) && (
              <polyline
                points={(pending ?? draft).map((p) => p.join(",")).join(" ") + (pending ? ` ${pending[0].join(",")}` : "")}
                fill={pending ? "rgba(255,255,255,0.25)" : "none"}
                stroke="#fff"
                strokeWidth={2.5}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {draft.map((p, i) => (
              <ellipse key={i} cx={p[0]} cy={p[1]} rx={i === 0 ? 0.012 : 0.006} ry={(i === 0 ? 0.012 : 0.006) * aspect} fill={i === 0 ? "#ffd166" : "#fff"} stroke="#222" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          {!hide &&
            regions.filter(shown).filter((r) => !isFinding(r) || r.key === sel || !showOrgans).map((r) => {
              const [x, y] = centroid(r.points);
              return (
                <span key={r.key} className={`pl-tag${r.status === "suggested" ? " is-suggested" : ""}${isFinding(r) ? " is-finding" : ""}`} style={{ left: `${x * 100}%`, top: `${y * 100}%`, background: colorOf(r) }}>
                  {nameOf(r)}
                  {!isFinding(r) && r.condition ? ` · ${t(r.condition === "normal" ? "정상" : "비정상")}` : ""}
                  {r.status === "suggested" && r.score ? ` ${Math.round(r.score * 100)}%` : ""}
                </span>
              );
            })}
        </div>
      </div>

      <aside className="pl-panel">
        {pending ? (
          <section className="pl-box is-focus">
            <div className="pl-seg" role="group" aria-label={t("영역 종류")}>
              <button type="button" aria-pressed={pendKind === "organ"} onClick={() => setPendKind("organ")}>{t("장기·구조")}</button>
              <button type="button" aria-pressed={pendKind === "finding"} onClick={() => setPendKind("finding")}>{t("소견 부위")}</button>
            </div>
            {pendKind === "finding" ? <>
              <h3>{t("눈에 띄는 부위의 이름")}</h3>
              <input className="pl-input" list="pl-finding-names" value={pendLabel} autoFocus onChange={(e) => setPendLabel(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") finishFinding(); }} placeholder={t("예: 적색점군, 황색과립군")} maxLength={60} />
              <p className="cs-muted">{organAt(pending) ? t("놓인 장기: {name}", { name: nameOf(organAt(pending)!) }) : t("이 부위를 덮는 장기 영역이 없습니다. 저장 뒤 고를 수 있습니다.")}</p>
              <button type="button" className="cs-primary" disabled={!pendLabel.trim()} onClick={finishFinding}>{t("소견 부위 추가")}</button>
            </> : <>
            <h3>{t("이 영역은 어떤 장기인가요?")}</h3>
            <div className="pl-seg is-cond" role="group" aria-label={t("정상·비정상")}>
              <button type="button" aria-pressed={pendCond === "normal"} onClick={() => setPendCond("normal")}>{t("정상")}</button>
              <button type="button" aria-pressed={pendCond === "abnormal"} onClick={() => setPendCond("abnormal")}>{t("비정상")}</button>
              <button type="button" aria-pressed={pendCond === null} onClick={() => setPendCond(null)}>{t("판단 전")}</button>
            </div>
            <div className="pl-chips">
              {lastOrgan && (
                <button type="button" className="is-last" onClick={() => finishPending(lastOrgan)}>
                  {label(ORGANS, lastOrgan)} ({t("방금 고른 것")})
                </button>
              )}
              {ORGANS.map((o) => (
                <button key={o.code} type="button" onClick={() => finishPending(o.code)}>
                  <i style={{ background: organColor(o.code) }} />
                  {t(o.label)}
                </button>
              ))}
            </div>
            </>}
            <button type="button" className="link-btn" onClick={() => setPending(null)}>{t("그린 것 취소")}</button>
          </section>
        ) : selected ? (
          <section className="pl-box is-focus">
            <div className="pl-box-head">
              <h3>
                <i style={{ background: colorOf(selected) }} />
                {nameOf(selected)}
              </h3>
              {selected.status === "suggested" && <span className="pl-badge">{selected.source === "import" ? t("가져온 주석") : t("자동 표시")}</span>}
            </div>
            {selected.status === "suggested" && (
              <div className="pl-confirm">
                <button type="button" className="is-primary" onClick={() => patchSel({ status: "confirmed" })}>{t("맞음")}</button>
                <button type="button" onClick={() => removeRegion(sel!)}>{t("틀림 (지우기)")}</button>
              </div>
            )}
            <div className="pl-edit">
              {editKey === selected.key ? <>
                <button type="button" className="is-primary" onClick={applyEdit}>{t("적용")}</button>
                <button type="button" onClick={cancelEdit}>{t("취소")}</button>
                <button type="button" aria-pressed={redraw} onClick={() => { setRedraw(true); setDrawing(true); setDraft([]); }}>{t("다시 그리기")}</button>
              </> : (
                <button type="button" onClick={startEdit}>{t("윤곽 수정")}</button>
              )}
            </div>
            <div className="pl-seg" role="group" aria-label={t("영역 종류")}>
              <button type="button" aria-pressed={!isFinding(selected)} onClick={() => patchSel({ kind: "organ", parent_key: null, status: "confirmed" })}>{t("장기·구조")}</button>
              <button type="button" aria-pressed={isFinding(selected)} onClick={() => patchSel({ kind: "finding", status: "confirmed" })}>{t("소견 부위")}</button>
            </div>
            <h4>{t("이름")}</h4>
            <input className="pl-input" list={isFinding(selected) ? "pl-finding-names" : "pl-organ-names"} value={selected.label ?? ""} maxLength={60}
              placeholder={isFinding(selected) ? t("예: 적색점군") : label(ORGANS, selected.organ)}
              onChange={(e) => patchSel({ label: e.target.value, status: "confirmed" })} />
            {isFinding(selected) ? <>
              <h4>{t("놓인 장기")}</h4>
              <select value={selected.parent_key ?? ""} aria-label={t("놓인 장기")}
                onChange={(e) => { const par = organRegions.find((r) => r.key === e.target.value); patchSel({ parent_key: par?.key ?? null, organ: par?.organ ?? "other", status: "confirmed" }); }}>
                <option value="">{t("없음")}</option>
                {organRegions.map((r) => <option key={r.key} value={r.key}>{nameOf(r)}</option>)}
              </select>
            </> : <>
            <h4>{t("장기 분류 (학습용)")}</h4>
            <select value={selected.organ} onChange={(e) => patchSel({ organ: e.target.value, status: "confirmed" })} aria-label={t("장기 분류 (학습용)")}>
              {ORGANS.map((o) => (
                <option key={o.code} value={o.code}>{t(o.label)}</option>
              ))}
            </select>
            <h4>{t("상태 (학습용)")}</h4>
            <div className="pl-seg is-cond" role="group" aria-label={t("정상·비정상")}>
              <button type="button" aria-pressed={selected.condition === "normal"} disabled={selected.lesions.some((x) => x !== "normal")} onClick={() => patchSel({ condition: "normal", status: "confirmed" })}>{t("정상")}</button>
              <button type="button" aria-pressed={selected.condition === "abnormal" || selected.lesions.some((x) => x !== "normal")} onClick={() => patchSel({ condition: "abnormal", lesions: selected.lesions.filter((x) => x !== "normal"), status: "confirmed" })}>{t("비정상")}</button>
              <button type="button" aria-pressed={!selected.condition && !selected.lesions.some((x) => x !== "normal")} disabled={selected.lesions.some((x) => x !== "normal")} onClick={() => patchSel({ condition: null, lesions: [], status: "confirmed" })}>{t("판단 전")}</button>
            </div>
            <h4>{t("이 장기의 소견")} <small className="cs-muted">{t("소견을 고르면 비정상, '이상 없음'은 정상으로 저장")}</small></h4>
            <div className="pl-chips is-small">
              {LESIONS.map((l) => (
                <button key={l.code} type="button" aria-pressed={selected.lesions.includes(l.code)} onClick={() => {
                  // '이상 없음'은 다른 소견과 같이 고를 수 없고 정상으로, 다른 소견은 비정상으로
                  const ls = l.code === "normal" ? (selected.lesions.includes("normal") ? [] : ["normal"]) : toggle(selected.lesions.filter((x) => x !== "normal"), l.code);
                  patchSel({ lesions: ls, condition: ls.some((x) => x !== "normal") ? "abnormal" : ls.includes("normal") ? "normal" : selected.condition });
                }}>
                  {t(l.label)}
                </button>
              ))}
            </div>
            </>}
            <div className="pl-row">
              <button type="button" className="link-btn" disabled={editing} onClick={() => setSel(null)}>{t("고르기 끝")}</button>
              <button type="button" className="link-btn is-danger" onClick={() => removeRegion(sel!)}>
                {t("영역 지우기")}
              </button>
            </div>
          </section>
        ) : (
          <section className="pl-box">
            <div className="pl-box-head">
              <h3>{t("표시한 장기")}</h3>
              {suggested > 0 && (
                <button type="button" className="link-btn" onClick={confirmAll}>{t("확인 전 표시 모두 맞음")}</button>
              )}
            </div>
            {regions.length === 0 ? (
              <p className="cs-muted">{t("아직 없습니다. '윤곽 그리기'로 장기를 둘러 주세요.")}</p>
            ) : (
              <ul className="pl-list">
                {[...organRegions, ...regions.filter((r) => isFinding(r) && !organRegions.some((o) => o.key === r.parent_key))].map((r) => (
                  <li key={r.key}>
                    <button type="button" onClick={() => { setSel(r.key!); setDrawing(false); }}>
                      <i style={{ background: colorOf(r) }} />
                      <strong>{nameOf(r)}</strong>
                      <small>
                        {r.status === "suggested" ? (r.source === "import" ? t("가져온 주석 · 확인 필요") : t("자동 표시 · 확인 필요"))
                          : [isFinding(r) ? "" : t(r.condition === "abnormal" || r.lesions.some((x) => x !== "normal") ? "비정상" : r.condition === "normal" ? "정상" : "판단 전"), r.lesions.map((l) => label(LESIONS, l)).join(", ")].filter(Boolean).join(" · ")}
                      </small>
                    </button>
                    {regions.filter((f) => isFinding(f) && f.parent_key === r.key).length > 0 && (
                      <ul className="pl-sub">
                        {regions.filter((f) => isFinding(f) && f.parent_key === r.key).map((f) => (
                          <li key={f.key}>
                            <button type="button" onClick={() => { setSel(f.key!); setDrawing(false); if (!showFindings) setShowFindings(true); }}>
                              <i style={{ background: FINDING }} />
                              <span>{nameOf(f)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section className="pl-box">
          <h3>{t("학습용 설명")} <small className="cs-muted">{t("눌러서 바로 고칠 수 있습니다")}</small></h3>
          {(photo.ext_id || ds) && (
            <p className="cs-muted pl-meta">
              {[photo.ext_id, ds?.source_group && t("묶음 {g}", { g: ds.source_group }), ds?.split && SPLIT[ds.split], ds?.scene_link && t("비슷한 장면 {s}", { s: ds.scene_link })].filter(Boolean).join(" · ")}
            </p>
          )}
          {!!ds?.filename_hints?.length && (
            <p className="cs-muted pl-meta">{t("파일명 단서 (미검증)")}: {ds.filename_hints.join(", ")}{ds.files?.length ? ` · ${ds.files[0]}` : ""}</p>
          )}
          <details className="pl-more">
            <summary>{t("자료 정보 고치기")}{metaDirty && <em className="pl-changed"> · {t("고침")}</em>}</summary>
            <label className="pl-note">{t("묶음 이름")}<input value={meta.group} maxLength={60} onChange={(e) => setMeta({ ...meta, group: e.target.value })} /></label>
            <label className="pl-note">{t("비슷한 장면")}<input value={meta.scene} maxLength={60} onChange={(e) => setMeta({ ...meta, scene: e.target.value })} /></label>
            <label className="pl-note">{t("학습 구분")}
              <select value={meta.split} onChange={(e) => setMeta({ ...meta, split: e.target.value })}>
                <option value="">{t("정하지 않음")}</option>
                {Object.entries(SPLIT).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
              </select>
            </label>
            <label className="pl-note">{t("파일명 단서 (쉼표로 나눔)")}<input value={meta.hints} onChange={(e) => setMeta({ ...meta, hints: e.target.value })} /></label>
            <p className="cs-muted pl-meta">{t("같은 묶음의 사진은 학습 구분도 같아야 시험 결과가 부풀려지지 않습니다.")}</p>
          </details>
          <label className="pl-note">
            {t("관찰")}{obs !== (photo.observation ?? "") && <em className="pl-changed"> · {t("고침")}</em>}
            <GrowText min={4} value={obs} onChange={setObs} placeholder={t("사진에 보이는 것을 위치·색·모양으로 적습니다")} />
          </label>
          <label className="pl-note">
            {t("해석 한계")}{lim !== (photo.limitations ?? "") && <em className="pl-changed"> · {t("고침")}</em>}
            <GrowText min={3} value={lim} onChange={setLim} placeholder={t("반사광·절개 흔적처럼 판단을 흐리는 것, 확정하지 못한 것")} />
          </label>
          <div className="pl-textsave">
            <button type="button" disabled={!textDirty || textBusy || busy} onClick={saveText}>{textBusy ? t("저장 중") : t("설명만 저장")}</button>
            {textMsg && !(textMsg.ok && textDirty) && <span role="status" className={textMsg.ok ? "cs-muted" : "pl-changed"}>{textMsg.text}</span>}
          </div>
        </section>

        <section className="pl-box">
          <h3>{t("이 사진의 질병 (수의사 판단)")}</h3>
          {caseHint && caseHint.length > 0 && (
            <p className="cs-muted pl-hint">
              {t("부검 건")}: {caseHint.join(" · ")}
            </p>
          )}
          <div className="pl-chips is-small">
            <button type="button" aria-pressed={normal} onClick={() => { setNormal((v) => !v); if (!normal) setDiseases([]); }}>
              {t("이상 없음")}
            </button>
            {DISEASES.map((d) => (
              <button key={d.code} type="button" aria-pressed={diseases.includes(d.code)} onClick={() => { setDiseases((x) => toggle(x, d.code)); setNormal(false); }}>
                {t(d.label)}
              </button>
            ))}
          </div>
          <label className="pl-note">
            {t("메모 (선택)")}
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
          </label>
        </section>

        <datalist id="pl-organ-names">{sugg.organ.map((x) => <option key={x} value={x} />)}</datalist>
        <datalist id="pl-finding-names">{sugg.finding.map((x) => <option key={x} value={x} />)}</datalist>
        <div className="pl-actions">
          {dirty && <p className="pl-dirty">{t("저장하지 않은 변경이 있습니다")}</p>}
          {editing && <p className="cs-muted">{t("윤곽 수정을 '적용'하거나 '취소'한 뒤 저장할 수 있습니다.")}</p>}
          <button type="button" className="cs-primary" disabled={busy || !!pending || draft.length > 0 || editing} onClick={() => save("done")}>
            {busy ? t("저장 중") : t("완료하고 다음 사진")}
          </button>
          <div className="pl-row">
            <button type="button" disabled={busy || editing || !!pending} onClick={() => save("todo")}>{t("저장 (계속 작업)")}</button>
            <button type="button" disabled={busy || !dirty} onClick={() => { if (window.confirm(t("이 사진에서 고친 것을 모두 저장 전 상태로 되돌릴까요?"))) load(); }}>{t("변경 모두 취소")}</button>
            <button type="button" disabled={busy} onClick={() => save("skip")} title={t("흐리거나 장기가 안 보이는 사진은 학습에서 뺍니다")}>
              {t("건너뛰기 (학습 제외)")}
            </button>
          </div>
          {suggested > 0 && <p className="cs-muted">{t("확인 전 표시 {n}개를 확인하거나 지워야 완료할 수 있습니다.", { n: suggested })}</p>}
          <p className="cs-muted pl-keys">{t("단축키: D 그리기 켜기·끄기, Enter 윤곽 닫기, Esc 취소(윤곽 수정 중이면 수정 취소), Delete 영역 지우기")}</p>
        </div>
      </aside>
    </div>
  );
}
