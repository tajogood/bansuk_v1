import { useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import css from "./office.module.css";

// 작게 본 사진은 한 번 받으면 이 화면을 떠날 때까지 다시 받지 않는다 (앞뒤 사진 미리 받기에도 씀)
const previews = new Map<string, Promise<string>>();

function fetchPhoto(id: string, token: string, full: boolean, signal?: AbortSignal) {
  return fetch(API_URL + "/api/consultations/photos/" + encodeURIComponent(id) + (full ? "" : "?preview=true"), {
    headers: { Authorization: "Bearer " + token }, cache: "no-store", signal,
  }).then((r) => { if (!r.ok) throw Error(); return r.blob(); }).then((b) => URL.createObjectURL(b));
}

export function prefetchPhoto(id: string, token: string) {
  if (!previews.has(id)) previews.set(id, fetchPhoto(id, token, false).catch((e) => { previews.delete(id); throw e; }));
}

function Photo({ id, token, full = false }: { id: string; token: string; full?: boolean }) {
  const [src, set] = useState("");
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    let own = "";
    const job = full ? fetchPhoto(id, token, true, controller.signal) : (prefetchPhoto(id, token), previews.get(id)!);
    job.then((url) => { if (full) own = url; if (alive) set(url); }).catch(() => { if (alive) set("failed"); });
    return () => { alive = false; controller.abort(); if (own) URL.revokeObjectURL(own); };
  }, [id, token, full]);
  return src === "failed" ? <span role="alert">사진을 불러올 수 없습니다.</span>
    : src ? <img src={src} alt={"상담 원본 " + id} /> : <span className={css.loading}>사진 불러오는 중…</span>;
}

export default function Viewer({ id, token }: { id: string; token: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const [zoom, scale] = useState(1);
  const [turn, rotate] = useState(0);
  return <>
    <button className={css.preview} onClick={() => { show(true); dialog.current?.showModal(); }} aria-label="원본 사진 크게 보기">
      <Photo id={id} token={token} /><strong>크게 보기</strong>
    </button>
    <dialog className={css.modal} aria-label="원본 사진" ref={dialog} onClose={() => { show(false); rotate(0); scale(1); }}>
      <div className={css.controls}>
        <button disabled={zoom <= 1} onClick={() => scale(zoom - .5)} aria-label="축소">－</button>
        <span>{zoom * 100}%</span>
        <button disabled={zoom >= 4} onClick={() => scale(zoom + .5)} aria-label="확대">＋</button>
        <button onClick={() => rotate((turn + 1) % 4)}>돌리기</button>
        <button onClick={() => dialog.current?.close()}>닫기</button>
      </div>
      <div className={css.scroll}>
        <div style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}>
          <div style={{ transform: "rotate(" + turn * 90 + "deg)", width: turn % 2 ? zoom * 72 + "dvh" : "100%", height: turn % 2 ? zoom * 90 + "vw" : "100%" }}>
            {open && <Photo id={id} token={token} full />}
          </div>
        </div>
      </div>
    </dialog>
  </>;
}
