"use client";
import { useEffect, useRef, useState } from "react";
import { API_URL, request } from "@/lib/api";
import { shrink } from "@/lib/shrinkPhoto";
import styles from "./ConsultationPanel.module.css";

export type Shot = { id: number; thumb: string; full: string; w: number; h: number; taken_at: string | null; internal: boolean };

const BATCH = 4; // 전파가 약한 농장에서도 끊기지 않게 몇 장씩 나눠 보낸다

/** 방문 기록에 사진을 올린다. 다 올리면 그 기록의 사진 목록을 돌려준다. */
export async function uploadVisitPhotos(path: string, visitId: number, files: File[], internal: boolean, token: string,
  onProgress?: (done: number) => void): Promise<{ photos: Shot[]; failed: number }> {
  let photos: Shot[] = [];
  let failed = 0;
  for (let i = 0; i < files.length; i += BATCH) {
    const fd = new FormData();
    const part = files.slice(i, i + BATCH);
    for (const [j, f] of part.entries()) fd.append("files", await shrink(f), `photo-${i + j}.jpg`);
    const res = await fetch(`${API_URL}${path}/${visitId}/photos?internal=${internal}`, {
      method: "POST", body: fd, headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      let msg = `사진을 올리지 못했습니다 (${res.status})`;
      try { const b = await res.json(); if (typeof b.detail === "string") msg = b.detail; } catch { /* 본문 없음 */ }
      throw new Error(msg);
    }
    const body = await res.json() as { photos: Shot[]; failed: unknown[] };
    photos = body.photos;
    failed += body.failed.length;
    onProgress?.(Math.min(files.length, i + BATCH));
  }
  return { photos, failed };
}

/** 쓰는 중인 방문 기록에 붙일 사진 고르기 (저장할 때 함께 올라감) */
export function PhotoPicker({ files, onChange, staff, internal, onInternal }: {
  files: File[]; onChange: (f: File[]) => void; staff: boolean; internal: boolean; onInternal: (v: boolean) => void;
}) {
  const urls = useRef(new Map<File, string>());
  const url = (f: File) => { let u = urls.current.get(f); if (!u) { u = URL.createObjectURL(f); urls.current.set(f, u); } return u; };
  useEffect(() => () => { for (const u of urls.current.values()) URL.revokeObjectURL(u); }, []);
  return <div className={styles.picker}>
    <div className={styles.pickerBar}>
      <label className={styles.addPhoto}>
        <input type="file" accept="image/*" multiple onChange={(e) => { onChange([...files, ...Array.from(e.target.files || [])]); e.target.value = ""; }} />
        현장 사진 붙이기
      </label>
      <span className={styles.hint}>{files.length ? `${files.length}장 · 저장할 때 함께 올라갑니다` : "휴대폰에서는 바로 찍어 붙일 수 있습니다"}</span>
      {staff && files.length > 0 && <label className={styles.check}><input type="checkbox" checked={internal} onChange={(e) => onInternal(e.target.checked)} /> 내부용 (농장 비공개)</label>}
    </div>
    {files.length > 0 && <div className={styles.thumbs}>
      {files.map((f, i) => <figure key={i}>
        <img src={url(f)} alt={`붙일 사진 ${i + 1}`} />
        <button type="button" aria-label="이 사진 빼기" onClick={() => onChange(files.filter((x) => x !== f))}>×</button>
      </figure>)}
    </div>}
  </div>;
}

/** 저장된 방문 기록의 현장 사진: 작은 사진 목록, 눌러서 크게 보기, 추가·내부용 전환·지우기 */
export function VisitShots({ shots, path, visitId, token, staff, canEdit, onChange }: {
  shots: Shot[]; path: string; visitId: number; token: string; staff: boolean; canEdit: boolean; onChange: (s: Shot[]) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open != null) dialog.current?.showModal(); }, [open]);
  useEffect(() => {
    if (open == null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") setOpen((i) => (i == null ? i : Math.max(0, i - 1)));
      if (e.key === "ArrowRight") setOpen((i) => (i == null ? i : Math.min(shots.length - 1, i + 1)));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, shots.length]);
  if (!shots.length && !canEdit) return null;

  async function add(files: File[]) {
    if (!files.length) return;
    setError(""); setBusy(`0 / ${files.length}장 올리는 중`);
    try {
      const r = await uploadVisitPhotos(path, visitId, files, false, token, (d) => setBusy(`${d} / ${files.length}장 올리는 중`));
      onChange(r.photos);
      if (r.failed) setError(`${r.failed}장은 사진으로 읽지 못해 빠졌습니다`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }
  async function act(s: Shot, how: "internal" | "delete") {
    if (how === "delete" && !window.confirm("이 사진을 지울까요? 되돌릴 수 없습니다.")) return;
    setError("");
    try {
      const r = await request<{ photos: Shot[] }>(`${path}/${visitId}/photos/${s.id}`,
        how === "delete" ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify({ internal: !s.internal }) }, token);
      onChange(r.photos);
      if (how === "delete") { dialog.current?.close(); }
    } catch (e) { setError((e as Error).message); }
  }
  const cur = open != null ? shots[open] : undefined;
  return <div className={styles.shots}>
    <div className={styles.pickerBar}>
      <span className={styles.shotsTitle}>현장 사진{shots.length ? ` ${shots.length}장` : ""}</span>
      {canEdit && <label className={styles.addPhoto} aria-disabled={!!busy}>
        <input type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
        {busy || "사진 추가"}
      </label>}
    </div>
    {shots.length > 0 && <div className={styles.thumbs}>
      {shots.map((s, i) => <figure key={s.id}>
        <button type="button" className={styles.thumbBtn} onClick={() => setOpen(i)} aria-label={`사진 ${i + 1} 크게 보기`}>
          <img src={s.thumb} alt="" loading="lazy" />
        </button>
        {staff && s.internal && <figcaption>내부용</figcaption>}
      </figure>)}
    </div>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {cur && <dialog ref={dialog} className={styles.lightbox} onClose={() => setOpen(null)} onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <div className={styles.lightBar}>
        <span>{open! + 1} / {shots.length}{cur.taken_at ? ` · ${cur.taken_at.slice(0, 16).replace("T", " ")} 촬영` : ""}{staff && cur.internal ? " · 내부용" : ""}</span>
        <span>
          {staff && canEdit && <button type="button" onClick={() => act(cur, "internal")}>{cur.internal ? "농장에 보이기" : "내부용으로"}</button>}
          {canEdit && <button type="button" onClick={() => act(cur, "delete")}>지우기</button>}
          <a href={cur.full} target="_blank" rel="noreferrer">원본 열기</a>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="닫기">닫기</button>
        </span>
      </div>
      <div className={styles.lightBody}>
        <button type="button" disabled={open === 0} onClick={() => setOpen(open! - 1)} aria-label="이전 사진">‹</button>
        <img src={cur.full} alt={`현장 사진 ${open! + 1}`} />
        <button type="button" disabled={open === shots.length - 1} onClick={() => setOpen(open! + 1)} aria-label="다음 사진">›</button>
      </div>
    </dialog>}
  </div>;
}
