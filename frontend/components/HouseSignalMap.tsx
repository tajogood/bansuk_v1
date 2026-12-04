"use client";

/* 계사 상태 히트맵: 계사 × 최근 14일. 칸마다 그날 가장 나쁜 판정(정상·관찰·주의·긴급), 기록 없는 날은 '미입력'.
   판정은 계사별 평소 범위 기준(services.stats)이라 경보·생산 통계 화면과 같다.
   농장 화면은 동 순서, 반석은 상태가 나쁜 동부터. 오른쪽에 오늘 입력 여부와 바로가기. */
import { useEffect, useState } from "react";
import { signalsApi, type FarmSignals, type SignalLevel } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { LEVEL_LABEL } from "@/lib/status";

const RANK: Record<SignalLevel, number> = { danger: 4, warn: 3, missing: 2, observe: 1, ok: 0 };
const md = (d: string) => d.slice(5).replace("-", "/");

export default function HouseSignalMap({ token, farmId, who, canInput }: { token: string; farmId: number; who: "farm" | "bansuk"; canInput: boolean }) {
  const t = useT();
  const [d, setD] = useState<FarmSignals | null>(null);
  const [err, setErr] = useState(false);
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
                  <small>{h.kind === "rearing" ? t("육성") : ""} {h.age_weeks}{t("주")}</small>
                </th>
                {h.cells.map((c) => {
                  const label = t(c.level === "missing" ? "미입력" : LEVEL_LABEL[c.level]);
                  const tip = `${h.house} ${c.date} · ${label}${c.why?.length ? "\n" + c.why.join("\n") : ""}`;
                  return (
                    <td key={c.date} className={c.date === today ? "is-today" : ""}>
                      <span className={`hsm-c is-${c.level}`} title={tip} aria-label={tip} role="img">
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
    </section>
  );
}
