"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";

/**
 * 오래 걸리는 일의 진행 표시. 서버가 실제 진행을 알려 주지 않는 구간은
 * 예상 시간(est 초)에 맞춰 천천히 차오르다 끝 직전에서 기다린다 (정확한 값이 아니라 "움직이고 있음"을 보이는 용도).
 */
type Phase = { label: string; from: number; to: number; est: number; t0: number };

export function useWorkProgress() {
  const [phase, setPhase] = useState<Phase | null>(null);
  const [pct, setPct] = useState(0);
  const [secs, setSecs] = useState(0);
  const start0 = useRef(0);
  const ref = useRef<Phase | null>(null);

  useEffect(() => {
    ref.current = phase;
    if (!phase) return;
    const tick = () => {
      const p = ref.current;
      if (!p) return;
      const now = Date.now();
      const f = 1 - Math.exp((-1.6 * (now - p.t0)) / 1000 / Math.max(1, p.est));
      const v = p.from + (p.to - p.from) * Math.min(1, f);
      setPct((old) => Math.max(old, v));
      setSecs(Math.floor((now - start0.current) / 1000));
    };
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [phase]);

  /** 새 구간. first면 처음부터 다시 */
  const step = useCallback((label: string, from: number, to: number, est: number, first = false) => {
    if (first) {
      start0.current = Date.now();
      setPct(from);
      setSecs(0);
    }
    setPhase({ label, from, to, est, t0: Date.now() });
  }, []);
  /** 실제로 안 만큼은 바로 채운다 (시간으로 짐작한 값보다 앞서면) */
  const floor = useCallback((v: number) => setPct((old) => Math.max(old, Math.min(99, v))), []);
  /** 진행은 그대로 두고 지금 하는 일 이름만 바꾸기 */
  const relabel = useCallback((label: string) => setPhase((p) => (p ? { ...p, label } : p)), []);
  const stop = useCallback(() => setPhase(null), []);

  return { active: !!phase, label: phase?.label ?? "", pct, secs, step, floor, relabel, stop };
}

export default function WorkProgress({ label, pct, secs, note }: { label: string; pct: number; secs: number; note?: string }) {
  const t = useT();
  const n = Math.round(pct);
  return (
    <div className="wp" role="status" aria-live="polite">
      <div className="wp-top">
        <strong>{label}</strong>
        <span className="wp-pct">{n}%</span>
      </div>
      <div className="wp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={n}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="wp-foot">
        <span>{secs >= 60 ? t("{m}분 {s}초 지남", { m: Math.floor(secs / 60), s: secs % 60 }) : t("{s}초 지남", { s: secs })}</span>
        {note && <span>{note}</span>}
      </div>
    </div>
  );
}
