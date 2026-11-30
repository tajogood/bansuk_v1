"use client";

/* 성적서 이미지 올리기: 끌어다 놓기, 붙여넣기(⌘V/Ctrl+V — 검사 장비 화면을 캡처해서 바로), 파일 고르기.
   저장 전(새 결과)에는 '올릴 이미지'로 모아 두었다가 저장할 때 같이 올린다. */
import { useEffect, useRef, useState } from "react";
import { labApi } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { IMAGE_KINDS } from "@/lib/lab";
import type { LabDetail, LabImageItem } from "@/lib/types";

export type Pending = { file: File; url: string; kind: string };

function filesFrom(list: FileList | DataTransferItemList | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] as File | DataTransferItem;
    const f = x instanceof File ? x : x.kind === "file" ? x.getAsFile() : null;
    if (f && f.type.startsWith("image/")) out.push(f);
  }
  return out;
}

export default function ImageManager({
  token, labId, images, onSaved, pending, setPending, defaultKind,
}: {
  token: string;
  labId: number | null;
  images: LabImageItem[];
  onSaved: (d: LabDetail) => void;
  pending: Pending[];
  setPending: (p: Pending[]) => void;
  defaultKind: string;
}) {
  const t = useT();
  const [kind, setKind] = useState(defaultKind);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const zone = useRef<HTMLDivElement>(null);
  useEffect(() => setKind(defaultKind), [defaultKind]);

  const add = async (files: File[]) => {
    if (!files.length) return;
    setErr(null);
    if (!labId) {
      setPending([...pending, ...files.map((f) => ({ file: f, url: URL.createObjectURL(f), kind }))]);
      return;
    }
    setBusy(true);
    try {
      onSaved(await labApi.addImages(token, labId, files, kind));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // 화면 어디서든 붙여넣기 (글 입력 칸에 붙여넣는 글자는 건드리지 않는다)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = filesFrom(e.clipboardData?.items);
      if (!files.length) return;
      e.preventDefault();
      add(files.map((f, i) => new File([f], f.name && f.name !== "image.png" ? f.name : `paste-${Date.now()}-${i}.png`, { type: f.type })));
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  });

  const act = async (fn: () => Promise<LabDetail>) => {
    setErr(null);
    try {
      onSaved(await fn());
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="lr-imgmgr">
      <div
        ref={zone}
        className={`lr-drop${over ? " is-over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(filesFrom(e.dataTransfer.items ?? e.dataTransfer.files)); }}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          <rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.8" /><path d="M21 16l-5-5-8 8" />
        </svg>
        <p>
          <b>{busy ? t("올리는 중…") : t("이미지를 끌어다 놓거나 붙여넣기(⌘V / Ctrl+V)")}</b>
          <small>{t("겔 사진, 증폭 곡선 등 검사 장비 화면을 캡처해서 바로 붙여 넣을 수 있습니다.")}</small>
        </p>
        <div className="lr-drop-tools">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t("이미지 종류")}>
            {IMAGE_KINDS.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
          </select>
          <label className="lb-btn lb-file">
            {t("파일 고르기")}
            <input type="file" accept="image/*" multiple disabled={busy} onChange={(e) => { add(filesFrom(e.target.files)); e.target.value = ""; }} />
          </label>
        </div>
      </div>
      {err && <p className="warn warn-error">{err}</p>}
      {(images.length > 0 || pending.length > 0) && (
        <ul className="lr-thumbs">
          {images.map((im) => (
            <li key={im.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={im.thumb} alt="" />
              <select value={im.kind} onChange={(e) => labId && act(() => labApi.editImage(token, labId, im.id, { kind: e.target.value }))} aria-label={t("이미지 종류")}>
                {IMAGE_KINDS.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
              </select>
              <input
                defaultValue={im.caption ?? ""}
                placeholder={t("설명 (선택)")}
                aria-label={t("이미지 설명")}
                onBlur={(e) => labId && e.target.value !== (im.caption ?? "") && act(() => labApi.editImage(token, labId, im.id, { caption: e.target.value }))}
              />
              <button type="button" className="link-btn" onClick={() => labId && window.confirm(t("이 이미지를 지울까요?")) && act(() => labApi.removeImage(token, labId, im.id))}>
                {t("지우기")}
              </button>
            </li>
          ))}
          {pending.map((p, i) => (
            <li key={p.url} className="is-pending">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" />
              <select value={p.kind} onChange={(e) => setPending(pending.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))} aria-label={t("이미지 종류")}>
                {IMAGE_KINDS.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
              </select>
              <small className="cs-muted">{t("저장할 때 올라갑니다")}</small>
              <button type="button" className="link-btn" onClick={() => setPending(pending.filter((_, j) => j !== i))}>{t("빼기")}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
