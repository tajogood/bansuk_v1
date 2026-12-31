/* 한 층의 CFD 를 화면과 따로 도는 일꾼에서 푼다. 새 조건이 오면 앞선 결과에서 이어 푼다. */
import type { VentSpec, VentStep } from "@/lib/api";
import { fieldOf, house, type House, type Report } from "./barn.ts";

export type Job = { key: string; spec: VentSpec; step: VentStep; roof: boolean; fanMm: number; fine: number } | null;
const me = self as unknown as { onmessage: (e: MessageEvent<Job>) => void; postMessage: (m: Report | { key: string; error: string }, t?: Transferable[]) => void };
let run = 0, last: { h: House; grid: string } | null = null;

me.onmessage = ({ data: job }) => {
  const id = ++run;
  if (!job) return;
  try {
    const s = job.spec, grid = [s.length, s.width, s.height, s.housing, job.fine].join();
    const h = house(s, job.step, job.roof, job.fanMm, job.fine, last?.grid === grid ? last.h.flow : undefined);
    last = { h, grid };
    let n = 0, sent = performance.now();
    const go = () => {
      if (id !== run) return;
      try {
        const f = h.flow, t0 = performance.now();
        while (performance.now() - t0 < 60) {
          if (n++ % 10 === 0) h.feed();
          const dt = f.step(0.5);
          if (f.time > h.until * 0.45) f.average(dt, 50);
        }
        // 든 열과 나간 열이 맞을 때까지 (너무 오래는 돌리지 않는다)
        const gap = f.time < h.until ? 1 : Math.abs(h.heatOut() / h.heatIn() - 1), done = f.time >= h.until && (gap < 0.03 || f.time > 3 * h.until);
        if (done || performance.now() - sent > 700) {
          sent = performance.now();
          const r = fieldOf(h);
          if (!Number.isFinite(r.avg)) throw new Error("diverged");
          me.postMessage({ key: job.key, ...r, progress: done ? 1 : Math.min(0.97, f.time / h.until), done, cells: f.n, gap }, [r.field.temp, r.field.rh, r.field.speed, r.field.co2, r.field.u, r.field.v, r.field.w, r.field.bird].map((x) => x.buffer));
        }
        if (!done) setTimeout(go, 0);
      } catch (e) { last = null; me.postMessage({ key: job.key, error: String(e) }); }
    };
    go();
  } catch (e) { last = null; me.postMessage({ key: job.key, error: String(e) }); }
};
