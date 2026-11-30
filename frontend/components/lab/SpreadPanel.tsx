"use client";

/* 앞·뒤 비교와 전파 흐름: 계사 앞쪽(흰 줄)·뒤쪽(분홍 줄) 시료의 평균 역가군을 채혈일마다 나란히.
   앞이 먼저 오르고 뒤가 따라 오르면 앞에서 뒤로 퍼진 흔적. 접종은 앞·뒤가 같이 오르므로 '차이가 벌어지는 것'이 신호다. */
import { useEffect, useState } from "react";
import { Tip } from "@/components/help/Help";
import { labApi } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import { antigenName } from "@/lib/lab";
import type { SpreadAntigen } from "@/lib/types";

const f1 = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(1));
const md = (d: string) => d.slice(5).replace("-", "/");

function Chart({ a, highlight }: { a: SpreadAntigen; highlight?: string | null }) {
  const t = useT();
  const pts = a.dates;
  const vals = pts.flatMap((d) => [d.front, d.back, ...d.layers.map((l) => l.all)]).filter((v): v is number => v != null);
  const top = Math.max(4, Math.ceil(Math.max(...vals, 0) + 1));
  const W = 340, H = 170, L = 30, R = 12, T = 12, B = 34;
  const X = (i: number) => (pts.length === 1 ? (L + W - R) / 2 : L + (i / (pts.length - 1)) * (W - L - R));
  const Y = (v: number) => T + (1 - v / top) * (H - T - B);
  const line = (key: "front" | "back") => {
    const p = pts.map((d, i) => (d[key] == null ? null : `${X(i)},${Y(d[key]!)}`)).filter(Boolean);
    return p.length > 1 ? `M${p.join(" L")}` : null;
  };
  const hasFB = pts.some((d) => d.front != null || d.back != null);
  const layerNames = Array.from(new Set(pts.flatMap((d) => d.layers.map((l) => l.layer))));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="sp-chart" role="img" aria-label={t("{a} 앞·뒤 평균 역가군", { a: antigenName(a.antigen) })}>
      {Array.from({ length: Math.floor(top / 2) + 1 }, (_, i) => i * 2).map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className="sp-grid" />
          <text x={L - 6} y={Y(v) + 3} textAnchor="end" className="sp-axis">{v}</text>
        </g>
      ))}
      {pts.map((d, i) => (
        <g key={d.sampled_on}>
          {highlight === d.sampled_on && <rect x={X(i) - 14} y={T - 4} width={28} height={H - T - B + 8} rx={6} className="sp-hl" />}
          <text x={X(i)} y={H - 18} textAnchor="middle" className="sp-axis">{md(d.sampled_on)}</text>
          {d.age_days != null && <text x={X(i)} y={H - 6} textAnchor="middle" className="sp-axis sp-age">{t("{d}일령", { d: d.age_days })}</text>}
        </g>
      ))}
      {hasFB ? (
        <>
          {line("front") && <path d={line("front")!} className="sp-front" />}
          {line("back") && <path d={line("back")!} className="sp-back" />}
          {pts.map((d, i) => (
            <g key={d.sampled_on}>
              {d.front != null && <circle cx={X(i)} cy={Y(d.front)} r={4} className="sp-dot-front" />}
              {d.back != null && <circle cx={X(i)} cy={Y(d.back)} r={4} className="sp-dot-back" />}
              {d.front == null && d.back == null && d.all != null && (
                <g>
                  <rect x={X(i) - 4} y={Y(d.all) - 4} width={8} height={8} transform={`rotate(45 ${X(i)} ${Y(d.all)})`} className="sp-dot-all" />
                  <title>{t("전체 {v}", { v: f1(d.all) })}</title>
                </g>
              )}
            </g>
          ))}
        </>
      ) : (
        layerNames.map((ln, k) => {
          const p = pts.map((d, i) => {
            const l = d.layers.find((x) => x.layer === ln);
            return l?.all == null ? null : `${X(i)},${Y(l.all)}`;
          }).filter(Boolean);
          return (
            <g key={ln} className={`sp-layer l${k % 4}`}>
              {p.length > 1 && <path d={`M${p.join(" L")}`} />}
              {p.map((xy) => {
                const [cx, cy] = (xy as string).split(",").map(Number);
                return <circle key={xy} cx={cx} cy={cy} r={3.5} />;
              })}
            </g>
          );
        })
      )}
    </svg>
  );
}

export function SpreadView({ data, highlight }: { data: SpreadAntigen[]; highlight?: string | null }) {
  const t = useT();
  if (!data.length) return null;
  const anyFB = data.some((a) => a.dates.some((d) => d.front != null || d.back != null));
  return (
    <div className="sp">
      <div className="sp-legend">
        {anyFB ? (
          <>
            <span className="sp-k-front">{t("앞쪽 (흰 줄)")}</span>
            <span className="sp-k-back">{t("뒤쪽 (분홍 줄)")}</span>
            {data.some((a) => a.dates.some((d) => d.front == null && d.back == null && d.all != null)) && <span className="sp-k-all">{t("◆ 앞·뒤 합친 채혈")}</span>}
          </>
        ) : (
          <span>{t("층·구획별 평균")}</span>
        )}
        <Tip text={t("계사 앞쪽과 뒤쪽 시료를 따로 보면 질병이 앞에서 들어와 뒤로 퍼지는지 알 수 있습니다. 접종은 앞·뒤가 같이 오르므로, 차이가 벌어지는 것이 고르지 않은 감염(또는 접종)의 신호입니다. 차이 기준 1역가군.")} />
      </div>
      <div className="sp-grid-wrap">
        {data.map((a) => (
          <section key={a.antigen} className="sp-card">
            <h4>{antigenName(a.antigen)}</h4>
            <Chart a={a} highlight={highlight} />
            <table className="sp-table">
              <thead>
                <tr>
                  <th>{t("채혈")}</th>
                  {anyFB && <><th className="num">{t("앞")}</th><th className="num">{t("뒤")}</th><th className="num">{t("뒤−앞")}</th></>}
                  {a.dates.some((d) => d.layers.length > 0) && <th>{t("층별")}</th>}
                </tr>
              </thead>
              <tbody>
                {a.dates.map((d) => (
                  <tr key={d.sampled_on} className={highlight === d.sampled_on ? "is-hl" : ""}>
                    <td>{md(d.sampled_on)}{d.age_days != null && <small> {t("{d}일령", { d: d.age_days })}</small>}</td>
                    {anyFB && (
                      <>
                        <td className="num">{d.front == null && d.back == null ? <span className="cs-muted">{t("전체 {v}", { v: f1(d.all) })}</span> : f1(d.front)}</td>
                        <td className="num sp-bk">{f1(d.back)}</td>
                        <td className={`num ${d.gap != null && Math.abs(d.gap) >= 1 ? (d.gap < 0 ? "sp-neg" : "sp-pos") : ""}`}>{d.gap == null ? "—" : (d.gap > 0 ? "+" : "") + d.gap.toFixed(1)}</td>
                      </>
                    )}
                    {a.dates.some((x) => x.layers.length > 0) && (
                      <td className="sp-layers">
                        {d.layers.map((l) => (
                          <span key={l.layer}>
                            {l.layer} {l.front != null || l.back != null ? <>{f1(l.front)}<b>·</b><i>{f1(l.back)}</i></> : f1(l.all)}
                          </span>
                        ))}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {a.notes.length > 0 && (
              <ul className="sp-notes">
                {a.notes.map((n, i) => (
                  <li key={i} className={`is-${n.level}`}>{n.text}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      <p className="cs-muted sp-foot">{t("흐름 신호는 참고용입니다. 접종 시기·시료 수(줄당 4수 등)를 함께 보고 판단하세요.")}</p>
    </div>
  );
}

/** 계사 하나의 앞·뒤 흐름을 불러와 보여 준다 */
export default function SpreadPanel({ token, farmId, houseId, highlight }: { token: string; farmId: number; houseId: number; highlight?: string | null }) {
  const lang = useLang();
  const [data, setData] = useState<SpreadAntigen[] | null>(null);
  useEffect(() => {
    labApi.titers(token, farmId, houseId).then((r) => setData(r.spread ?? [])).catch(() => setData([]));
  }, [token, farmId, houseId, lang]);
  if (!data || !data.length) return null;
  return <SpreadView data={data} highlight={highlight} />;
}
