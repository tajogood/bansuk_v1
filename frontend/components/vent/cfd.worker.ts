/* 한 층의 CFD 를 화면과 따로 도는 일꾼에서 푼다. 성긴 격자에서 자리를 잡은 뒤 촘촘한 격자로 옮겨 잇는다. 새 조건이 오면 앞선 결과에서 이어 푼다. */
import type { VentSpec, VentStep } from "@/lib/api";
import { fieldOf, GRIDS, house, type House, type Report } from "./barn.ts";
import type { Model } from "./cfd.ts";

export type Setup = { model: Model; level: number };
export type Job = { key: string; spec: VentSpec; step: VentStep; roof: boolean; fanMm: number; setup: Setup } | null;
const me = self as unknown as { onmessage: (e: MessageEvent<Job>) => void; postMessage: (m: Report | { key: string; error: string }, t?: Transferable[]) => void };
let run = 0, last: { h: House; shape: string } | null = null;

me.onmessage = ({ data: job }) => {
  const id = ++run;
  if (!job) return;
  const { spec: s, step, roof, fanMm, setup: { model, level } } = job, shape = [s.length, s.width, s.height, s.housing, s.floors, s.floor_kind, s.tiers, s.cage_form, s.rows, s.nests, s.perch].join();
  const fail = (e: unknown) => { last = null; me.postMessage({ key: job.key, error: String(e) }); };
  try {
    // 0단계(성긴 격자)부터 고른 단계까지. 일의 양은 칸 수 × 걸음 수
    const plan = level ? [0, level] : [0], work = (l: number) => GRIDS[l].fine ** 4;
    const start = performance.now();
    let stage = 0, h: House, spent = 0, sent = start, n = 0;
    const open = () => {
      const l = plan[stage], prev = last?.shape === shape ? last.h.flow : undefined;
      h = house(s, step, roof, fanMm, l, model, prev, stage > 0);
      if (stage) h.until *= model === "les" ? 1 : 0.6;
      last = { h, shape };
    };
    open();
    const total = plan.reduce((a, l, q) => a + work(l) * (q ? (model === "les" ? 1 : 0.6) : 1), 0);
    const go = () => {
      if (id !== run) return;
      try {
        const f = h.flow, t0 = performance.now(), final = stage === plan.length - 1;
        while (performance.now() - t0 < 80) {
          if (n++ % 10 === 0) h.feed();
          const dt = f.step(0.5);
          if (f.time > h.until * 0.45) f.average(dt, 50);
          if (f.time > 3 * h.until) break;
        }
        // 든 열과 나간 열이 맞을 때까지 (너무 오래는 돌리지 않는다)
        const gap = f.time < h.until ? 1 : h.gap(), settled = f.time >= h.until && (!final || gap < 0.03 || f.time > 3 * h.until), done = settled && final;
        if (settled && !final) { spent += work(plan[stage]); stage++; open(); }
        else if (done || performance.now() - sent > (level > 1 ? 2000 : 900)) {
          sent = performance.now();
          const r = fieldOf(h);
          if (!Number.isFinite(r.avg)) throw new Error("diverged");
          const part = stage && model !== "les" ? 0.6 : 1, p = Math.min(0.97, (spent + work(plan[stage]) * part * Math.min(1, f.time / h.until)) / total);
          me.postMessage({ key: job.key, ...r, progress: done ? 1 : p, done, cells: f.n, gap, left: done ? 0 : ((sent - start) / 1000) * (1 / p - 1) }, [r.field.temp, r.field.rh, r.field.speed, r.field.co2, r.field.u, r.field.v, r.field.w].map((x) => x.buffer));
        }
        if (!done) setTimeout(go, 0);
      } catch (e) { fail(e); }
    };
    go();
  } catch (e) { fail(e); }
};
