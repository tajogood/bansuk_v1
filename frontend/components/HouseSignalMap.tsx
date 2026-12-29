"use client";

/* 계사 상태 히트맵: 계사 × 최근 14일. 칸마다 그날 가장 나쁜 판정(정상·관찰·주의·긴급), 기록 없는 날은 '미입력'.
   판정은 계사별 평소 범위 기준(services.stats)이라 경보·생산 통계 화면과 같다.
   농장 화면은 동 순서, 반석은 상태가 나쁜 동부터. 오른쪽에 오늘 입력 여부와 바로가기. */
import { useEffect, useRef, useState } from "react";
import { ageShort } from "@/lib/format";
import { createPortal } from "react-dom";
import { signalsApi, type FarmSignals, type SignalCell, type SignalLevel, type SignalReason } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { LEVEL_LABEL } from "@/lib/status";

const RANK: Record<SignalLevel, number> = { danger: 4, warn: 3, missing: 2, observe: 1, ok: 0 };
const md = (d: string) => d.slice(5).replace("-", "/");
const M_LABEL: Record<SignalReason["m"], string> = { lay: "산란율", water: "수당 음수", feed: "수당 사료", mort: "폐사" };
const M_UNIT: Record<SignalReason["m"], string> = { lay: "%", water: "mL", feed: "g", mort: "수" };
const num = (v: number | null | undefined, d = 0) => (v == null ? "–" : v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));

type Tip = { house: string; age: number; cell: SignalCell; x: number; y: number; above: boolean };

/** 칸에 마우스를 올리면 뜨는 카드: 그날 판정과 지표별 이유, 확인할 것 */
function CellTip({ tip }: { tip: Tip }) {
  const t = useT();
  const c = tip.cell;
  const line = (r: SignalReason) => {
    const L = t(M_LABEL[r.m]);
    const u = r.m === "lay" ? "%" : t(M_UNIT[r.m]);
    const dg = r.m === "lay" ? 1 : 0;
    if (r.kind === "spike") {
      return {
        head: `${L} ${num(r.v)}${u}`,
        body: t("평소 {e}{u}, 보통 {hi}{u}까지 → 평소보다 많음", { e: num(r.exp, 1), hi: num(r.hi), u }),
      };
    }
    if (r.kind === "drift") {
      return {
        head: `${L} ${num(r.v, 1)}%`,
        body: t("2~6주 전 수준보다 {g}%p 낮은 상태가 {s}부터 이어짐. 하루하루는 평소 범위 안이라도 서서히 떨어지는 중", {
          g: num(Math.abs(r.drift_gap ?? 0), 1), s: r.since ? md(r.since) : "–",
        }),
      };
    }
    const diff = r.v != null && r.exp ? (r.m === "lay" ? `${r.v - r.exp > 0 ? "+" : ""}${num(r.v - r.exp, 1)}%p` : `${r.v / r.exp - 1 > 0 ? "+" : ""}${num((r.v / r.exp - 1) * 100)}%`) : "";
    const why = r.kind === "observe" ? t("평소보다 낮지만 경보 수준은 아님 (지켜보기)")
      : r.learning ? t("기록이 14일 미만이라 최근 평균 대비 고정 기준으로 판정") : t("평소 흔들림 폭보다 크게 낮음");
    return {
      head: `${L} ${num(r.v, dg)}${u}`,
      body: `${t("평소 {e}{u} (보통 {lo}~{hi}) → {d}", { e: num(r.exp, dg), lo: num(r.lo, dg), hi: num(r.hi, dg), u, d: diff })}. ${why}`,
    };
  };
  const actions = [...new Set((c.reasons ?? []).map((r) => r.action))];
  return (
    <div className={`hsm-tip${tip.above ? " is-above" : ""}`} style={{ left: tip.x, top: tip.y }} role="tooltip">
      <div className="hsm-tip-h">
        <b>{tip.house}</b> <span className="muted-c">{md(c.date)} · {tip.age}{t("주")}</span>
        <span className={`st-pill is-${c.level}`}>{t(c.level === "missing" ? "미입력" : LEVEL_LABEL[c.level])}</span>
      </div>
      {c.level === "missing" ? <p className="hsm-tip-p">{t("이날 기록이 없습니다")}</p>
        : !c.reasons?.length ? <p className="hsm-tip-p">{t("산란율·폐사·음수·사료 모두 평소 범위 안입니다")}</p>
        : (
          <>
            <ul className="hsm-tip-l">
              {c.reasons.map((r, i) => {
                const x = line(r);
                return (
                  <li key={i}>
                    <i className={`hsm-dot is-${r.level}`} aria-hidden />
                    <div><b>{x.head}</b><span>{x.body}</span></div>
                  </li>
                );
              })}
            </ul>
            <p className="hsm-tip-a"><b>{t("확인할 것")}</b> {actions.map((a) => t(a)).join(" · ")}</p>
          </>
        )}
    </div>
  );
}

export default function HouseSignalMap({ token, farmId, who, canInput }: { token: string; farmId: number; who: "farm" | "bansuk"; canInput: boolean }) {
  const t = useT();
  const [d, setD] = useState<FarmSignals | null>(null);
  const [err, setErr] = useState(false);
  const [tip, setTipState] = useState<Tip | null>(null);
  // 휴대폰: 짧게 눌러도 한 번에 열리고, 다시 누르면 닫힌다 (마우스 올리기·초점과 겹쳐 바로 닫히던 문제)
  const tipRef = useRef<Tip | null>(null);
  const pressed = useRef(0);
  const setTip = (v: Tip | null) => {
    tipRef.current = v;
    setTipState(v);
  };
  useEffect(() => {
    if (!tip) return;
    const off = () => setTip(null);
    window.addEventListener("scroll", off, true);
    return () => window.removeEventListener("scroll", off, true);
  }, [tip]);
  const show = (el: HTMLElement, house: string, age: number, cell: SignalCell) => {
    const r = el.getBoundingClientRect();
    const W = 340;
    const x = Math.min(window.innerWidth - W / 2 - 8, Math.max(W / 2 + 8, r.left + r.width / 2));
    const above = r.bottom + 260 > window.innerHeight && r.top > 260;
    setTip({ house, age, cell, x, y: above ? r.top - 8 : r.bottom + 8, above });
  };
  useEffect(() => {
    setD(null);
    signalsApi.get(token, farmId, 14).then(setD, () => setErr(true));
  }, [token, farmId]);
  if (err) return null;
  if (!d) return <section className="panel"><div className="bh-skeleton" style={{ height: 180 }} /></section>;
  if (!d.houses.length) return null;
  const houses = who === "bansuk" ? [...d.houses].sort((a, b) => RANK[b.level] - RANK[a.level]) : d.houses;
  const today = d.dates[d.dates.length - 1];
  const hasToday = d.houses.some((h) => h.entered_today);
  return (
    <section className="panel hsm">
      <div className="panel-head">
        <div>
          <h2>{t("계사별 상태")} <small className="muted-c">{t("최근 {n}일", { n: d.dates.length })}</small></h2>
          <p className="muted-s">{t("칸은 그날 산란율·폐사·음수·사료 중 가장 나쁜 판정입니다. 동마다 평소 흔들림 폭을 기준으로 봅니다.")}</p>
        </div>
        <ul className="hsm-legend" aria-label={t("범례")}>
          {(["ok", "observe", "warn", "danger", "missing"] as SignalLevel[]).map((lv) => (
            <li key={lv}><i className={`hsm-c is-${lv}`} />{t(lv === "missing" ? "미입력" : LEVEL_LABEL[lv])}</li>
          ))}
        </ul>
      </div>
      <div className="hsm-wrap">
        <table className="hsm-t">
          <thead>
            <tr>
              <th scope="col">{t("계사")}</th>
              {d.dates.map((x) => <th key={x} scope="col" className={x === today ? "is-today" : ""}>{md(x)}</th>)}
              <th scope="col">{t("지금")}</th>
              <th scope="col" className="hsm-in">{t("입력")}</th>
            </tr>
          </thead>
          <tbody>
            {houses.map((h) => (
              <tr key={h.house_id}>
                <th scope="row">
                  <b>{h.house}</b>
                  <small>{h.kind === "rearing" ? t("육성") : ""} {ageShort(h.age_weeks, h.age_days)}</small>
                </th>
                {h.cells.map((c) => {
                  const label = t(c.level === "missing" ? "미입력" : LEVEL_LABEL[c.level]);
                  const aria = `${h.house} ${c.date} · ${label}${c.why?.length ? " · " + c.why.join(", ") : ""}`;
                  return (
                    <td key={c.date} className={c.date === today ? "is-today" : ""}>
                      <span className={`hsm-c is-${c.level}`} aria-label={aria} role="img" tabIndex={0}
                        onPointerEnter={(e) => e.pointerType === "mouse" && show(e.currentTarget, h.house, h.age_weeks, c)}
                        onPointerLeave={(e) => e.pointerType === "mouse" && setTip(null)}
                        onPointerDown={() => { pressed.current = Date.now(); }}
                        onFocus={(e) => Date.now() - pressed.current > 600 && show(e.currentTarget, h.house, h.age_weeks, c)}
                        onBlur={() => setTip(null)}
                        onClick={(e) => (tipRef.current?.cell === c ? setTip(null) : show(e.currentTarget, h.house, h.age_weeks, c))}>
                        {c.level === "danger" ? "!" : c.level === "missing" ? "" : ""}
                      </span>
                    </td>
                  );
                })}
                <td><span className={`st-pill is-${h.level}`}>{t(LEVEL_LABEL[h.level])}</span></td>
                <td className="hsm-in">
                  {h.entered_today ? <span className="hsm-done">{t("완료")}</span>
                    : canInput ? <a className="hsm-go" href={`/?farm=${farmId}&mode=input&house=${h.house_id}`}>{t("지금 입력")}</a>
                    : <span className="muted-c">{t("미입력")}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!hasToday && d.stale_days != null && d.stale_days >= 2 && (
        <p className="muted-s hsm-note">{t("마지막 기록이 {n}일 전이라 오늘 상태는 판정 보류입니다. 기록이 들어오면 바로 다시 판정합니다.", { n: d.stale_days })}</p>
      )}
      {/* 대시보드 칸은 위치 이동(transform) 안에 있어 화면 기준 위치가 어긋나므로 문서 맨 위에 띄운다 */}
      {tip && typeof document !== "undefined" && createPortal(<CellTip tip={tip} />, document.body)}
    </section>
  );
}
