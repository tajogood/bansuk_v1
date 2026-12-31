import { useEffect, useRef, useState } from "react";
import type { VentSpec, VentStep } from "@/lib/api";
import type { Report } from "./barn.ts";
import type { Job, Setup } from "./cfd.worker.ts";

/** 층마다 일꾼 하나. steps 가 null 이면 (재생 중) 쉰다. 조건이 바뀌고 잠깐 뒤에 시작한다. */
export function useCfd(spec: VentSpec | null, steps: VentStep[] | null, fanMm: number, setup: Setup): { reports: (Report | null)[]; failed: boolean } {
  const [got, setGot] = useState<Record<number, Report>>({});
  const [failed, setFailed] = useState(false);
  const pool = useRef<Worker[]>([]);
  const n = steps?.length ?? 0;
  const keys = (steps ?? []).map((s) => JSON.stringify([s.bc, s.fans, s.opening, s.end, spec, fanMm, setup]));
  const all = keys.join("|");
  useEffect(() => () => { pool.current.forEach((w) => w.terminate()); pool.current = []; }, []);
  useEffect(() => {
    if (!spec || !steps) { pool.current.forEach((w) => w.postMessage(null)); return; }
    const id = setTimeout(() => {
      try {
        while (pool.current.length < n) {
          const f = pool.current.length, w = new Worker(new URL("./cfd.worker.ts", import.meta.url), { type: "module" });
          w.onmessage = (e: MessageEvent<Report | { key: string; error: string }>) => { const m = e.data; if ("error" in m) { console.error(m.error); setFailed(true); } else { setFailed(false); setGot((g) => ({ ...g, [f]: m })); } };
          w.onerror = () => setFailed(true);
          pool.current.push(w);
        }
        while (pool.current.length > n) pool.current.pop()!.terminate();
        steps.forEach((step, f) => pool.current[f].postMessage({ key: keys[f], spec, step, roof: f === n - 1, fanMm, setup } satisfies Job));
      } catch { setFailed(true); }
    }, 450);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, !steps]);
  return { reports: keys.map((k, f) => (got[f]?.key === k ? got[f] : null)), failed };
}
