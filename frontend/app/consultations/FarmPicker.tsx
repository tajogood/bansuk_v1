"use client";
/* 방문 기록을 쓸 농장 고르기: 이름으로 찾고, 목록에 없으면 그 자리에서 새 농장으로 등록한다. */
import { useMemo, useState } from "react";
import { request } from "@/lib/api";
import css from "./office.module.css";

export type FarmItem = { id: number; name: string; test_only?: boolean; auto?: boolean };

export default function FarmPicker({ farms, token, onPick, label = "방문한 농장", allowNew = true }: {
  farms: FarmItem[]; token: string; onPick: (f: FarmItem) => void; label?: string; allowNew?: boolean;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [region, setRegion] = useState("");
  const name = q.trim();
  const hits = useMemo(() => {
    const k = name.toLowerCase();
    const list = k ? farms.filter((f) => f.name.toLowerCase().includes(k)) : farms;
    return [...list.filter((f) => !f.test_only), ...list.filter((f) => f.test_only)].slice(0, 30);
  }, [farms, name]);
  const exact = farms.some((f) => f.name.toLowerCase() === name.toLowerCase());
  async function create() {
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      onPick(await request<FarmItem>("/api/consultations/farms", {
        method: "POST", body: JSON.stringify({ name, region: region.trim() || null }),
      }, token));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={css.picker}>
      <label>
        <span>{label}</span>
        <input autoFocus type="search" value={q} placeholder="농장 이름으로 찾기" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && hits.length === 1) onPick(hits[0]); }} />
      </label>
      <ul role="listbox" aria-label="농장 목록">
        {hits.map((f) => (
          <li key={f.id}>
            <button type="button" onClick={() => onPick(f)}>
              {f.name}
              {f.auto ? <small>노트에서 등록</small> : f.test_only && <small>의뢰처</small>}
            </button>
          </li>
        ))}
        {!hits.length && <li className={css.muted}>‘{name}’ 이름의 농장이 없습니다.</li>}
      </ul>
      {allowNew && name && !exact && (
        <div className={css.newFarm}>
          <strong>목록에 없는 농장인가요?</strong>
          <p>‘{name}’을 새 농장으로 등록하고 바로 방문 기록을 씁니다. 사양 관리 계약 전이라 의뢰처로 등록되며, 계약하면 계정·농장 관리에서 바꿀 수 있습니다.</p>
          <div>
            <input value={region} placeholder="지역 (선택, 예: 충북 음성)" maxLength={100} onChange={(e) => setRegion(e.target.value)} />
            <button type="button" className={css.primary} disabled={busy} onClick={create}>
              {busy ? "등록 중" : `‘${name}’ 새 농장으로 등록`}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className={css.error}>{error}</p>}
    </div>
  );
}
