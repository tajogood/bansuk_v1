"use client";

/* 백신 정보 카드: 알려진 용법·특성·주의·보통 접종 시기·접종 방법·취급, 반석 메모, 쓰이는 프로그램, 판매처 */
import { useEffect, useState } from "react";
import { vaccinesApi } from "@/lib/api";
import { label } from "@/lib/cases";
import { useLang, useT } from "@/lib/i18n";
import type { VaccineInfo } from "@/lib/types";
import { KINDS, ROUTES } from "@/lib/vaccines";
import { itemColor } from "./ProgramTimeline";

const cache = new Map<string, VaccineInfo>();

export function useVaccineInfo(token: string, id: number | null | undefined, route?: string | null, age?: number | null) {
  const lang = useLang();
  const [data, setData] = useState<VaccineInfo | null>(null);
  useEffect(() => {
    if (!id) {
      setData(null);
      return;
    }
    const key = `${lang}:${id}:${route ?? ""}:${age ?? ""}`;
    if (cache.has(key)) {
      setData(cache.get(key)!);
      return;
    }
    const h = window.setTimeout(() => {
      vaccinesApi
        .vaccineInfo(token, id, { route, age })
        .then((d) => {
          cache.set(key, d);
          setData(d);
        })
        .catch(() => setData(null));
    }, 120);
    return () => window.clearTimeout(h);
  }, [token, id, route, age, lang]);
  return data;
}

export function clearVaccineInfoCache() {
  cache.clear();
}

export default function VaccineInfoCard({ info, compact = false }: { info: VaccineInfo | null; compact?: boolean }) {
  const t = useT();
  if (!info) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const b = info.bansuk;
  const hasBansuk = b.dose || b.usage || b.traits || b.note;
  const best = info.offers.filter((o) => o.price != null).sort((x, y) => (x.price ?? 0) - (y.price ?? 0))[0];
  return (
    <div className={`vi-card${compact ? " is-compact" : ""}`}>
      <div className="vi-head">
        <span className="vi-dot" style={{ background: itemColor({ kind: info.kind, diseases: info.components.map((c) => c.disease) }) }} />
        <div>
          <strong>{info.name}</strong>
          <span className="cs-muted">
            {label(KINDS, info.kind)} · {t("기본 {r}", { r: label(ROUTES, info.route) })}
            {info.maker ? ` · ${info.maker}` : ""}
          </span>
        </div>
      </div>
      <div className="vi-comps">
        {info.sections.length
          ? info.sections.map((s) => (
              <span key={s.disease}>
                {s.label}
                {s.strain ? ` · ${s.strain}` : ""}
              </span>
            ))
          : info.components.map((c) => <span key={c.disease}>{c.disease}</span>)}
      </div>

      {info.timing && (
        <p className={`vi-timing ${info.timing.ok ? "is-ok" : "is-off"}`}>
          {info.timing.ok ? t("{d}일령: 보통 접종하는 시기입니다", { d: info.timing.age }) : `${t("{d}일령: 보통 시기와 다릅니다", { d: info.timing.age })} — ${info.timing.notes.join(" / ")}`}
        </p>
      )}

      {hasBansuk && (
        <section className="vi-sec vi-bansuk">
          <h4>{t("반석 메모")}</h4>
          {b.dose && (
            <p>
              <b>{t("기본 용량")}</b> {b.dose}
            </p>
          )}
          {b.usage && (
            <p>
              <b>{t("용법")}</b> {b.usage}
            </p>
          )}
          {b.traits && (
            <p>
              <b>{t("특성")}</b> {b.traits}
            </p>
          )}
          {b.note && <p className="cs-muted">{b.note}</p>}
        </section>
      )}

      {info.sections.map((s) => (
        <section key={s.disease} className="vi-sec">
          <h4>
            {s.label}
            {s.typical && <em>{t("보통 {x}", { x: s.typical.text })}</em>}
          </h4>
          {s.traits.length > 0 && (
            <>
              <h5>{t("특성")}</h5>
              <ul>
                {s.traits.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {s.usage.length > 0 && (
            <>
              <h5>{t("용법")}</h5>
              <ul>
                {s.usage.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {s.cautions.length > 0 && (
            <>
              <h5 className="is-warn">{t("주의")}</h5>
              <ul className="is-warn">
                {s.cautions.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
      {!info.known && <p className="cs-empty">{t("이 제품의 성분에 대한 일반 정보가 아직 없습니다. 백신·판매처에서 반석 메모로 용법·특성을 적어 두세요.")}</p>}

      {info.route_guide.steps.length > 0 && (
        <section className="vi-sec">
          <h4>{t("접종 방법 · {r}", { r: label(ROUTES, info.route_guide.route ?? "") })}</h4>
          <ul>
            {info.route_guide.steps.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </section>
      )}
      {info.handling.length > 0 && (
        <section className="vi-sec">
          <h4>{t("취급·보관")}</h4>
          <ul>
            {info.handling.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </section>
      )}
      {!compact && info.programs.length > 0 && (
        <section className="vi-sec">
          <h4>{t("쓰는 프로그램")}</h4>
          <ul className="vi-progs">
            {info.programs.map((p) => (
              <li key={p.label}>
                <span>{p.label}</span>
                <span className="cs-muted">{p.ages.map((a) => t("{d}일령", { d: a })).join(", ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {info.offers.length > 0 && (
        <section className="vi-sec">
          <h4>{t("판매처")}</h4>
          <p className="vi-offer">
            {t("{n}곳", { n: info.offers.length })}
            {best && ` · ${t("최저 {s} {p}원", { s: best.supplier ?? "", p: (best.price ?? 0).toLocaleString() })}${best.unit ? ` / ${best.unit}` : ""}`}
          </p>
        </section>
      )}
      <p className="vi-disc">{info.disclaimer}</p>
    </div>
  );
}
