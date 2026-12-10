"use client";

/**
 * 관리 농장 주변 발생: 나라 공식 발생(농림축산검역본부) + 다른 컨설팅사 발생.
 * 가까운 정도는 행정구역(같은 시·군 / 같은 도)으로 본다. 다른 컨설팅사 발생은 지역·질병·날짜만 보인다.
 */
import { useEffect, useState } from "react";
import { epidemicApi } from "@/lib/api";
import { locale, useT } from "@/lib/i18n";
import type { Near, OfficialOutbreakRow, OutbreaksAround as Data, SharedOutbreakRow } from "@/lib/types";
import "../app/outbreaks.css";

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

function NearBadge({ near, farms }: { near: Near; farms?: string[] }) {
  const t = useT();
  if (!near) return null;
  const names = farms && farms.length ? farms.slice(0, 3).join(", ") + (farms.length > 3 ? t(" 외 {n}곳", { n: farms.length - 3 }) : "") : "";
  return (
    <span className={`ob-near is-${near}`}>
      {near === "sigungu" ? t("같은 시·군") : t("같은 도")}
      {names && <span className="ob-near-farms">{names}</span>}
    </span>
  );
}

function OfficialRow({ o }: { o: OfficialOutbreakRow }) {
  const t = useT();
  return (
    <li className={`ob-row${o.near === "sigungu" ? " is-close" : ""}`}>
      <time>{md(o.date)}</time>
      <div className="ob-main">
        <strong className={o.notifiable ? "ob-bad" : ""}>{o.disease_name}</strong>
        <span className="ob-sub">
          {[o.place, o.species, o.heads ? t("{n}마리", { n: o.heads.toLocaleString(locale()) }) : null].filter(Boolean).join(" · ")}
        </span>
      </div>
      <NearBadge near={o.near} farms={o.farms} />
      <span className={`ob-state ${o.ceased_on ? "is-done" : ""}`}>{o.ceased_on ? t("종식 {d}", { d: md(o.ceased_on) }) : t("종식 전")}</span>
    </li>
  );
}

function SharedRow({ s }: { s: SharedOutbreakRow }) {
  const t = useT();
  return (
    <li className={`ob-row${s.near === "sigungu" ? " is-close" : ""}`}>
      <time>{md(s.date)}</time>
      <div className="ob-main">
        <strong className={s.notifiable ? "ob-bad" : ""}>{t(s.disease_name)}</strong>
        <span className="ob-sub">{[s.sido, s.sigungu].filter(Boolean).join(" ") || t("지역 모름")}</span>
      </div>
      <NearBadge near={s.near} farms={s.farms} />
      <span className={`ob-state ${s.confirmed ? "is-conf" : ""}`}>{s.confirmed ? t("확진") : t("의심")}</span>
    </li>
  );
}

export default function OutbreaksAround({ token, days = 60, compact = false }: { token: string; days?: number; compact?: boolean }) {
  const t = useT();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"official" | "shared">("official");
  const [all, setAll] = useState(false);
  useEffect(() => {
    epidemicApi.around(token, days).then(setD, (e) => setErr((e as Error).message));
  }, [token, days]);

  if (err) return <p className="ob-err">{err}</p>;
  if (!d) return <div className="ob-skel" />;
  const S = d.summary;
  const rows = tab === "official" ? d.official : d.shared;
  const near = rows.filter((r) => r.near);
  const shown = compact && !all ? (near.length ? near.slice(0, 6) : rows.slice(0, 4)) : all ? rows : rows.slice(0, 20);

  return (
    <div className={`ob${compact ? " is-compact" : ""}`}>
      <div className="ob-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "official"} onClick={() => { setTab("official"); setAll(false); }}>
          {t("나라 공식 발생")}
          <b className={S.official_near ? "is-hot" : ""}>{S.official}</b>
        </button>
        <button type="button" role="tab" aria-selected={tab === "shared"} onClick={() => { setTab("shared"); setAll(false); }}>
          {t("다른 컨설팅사 발생")}
          <b className={S.shared_near ? "is-hot" : ""}>{S.shared}</b>
        </button>
      </div>

      <p className="ob-sum">
        {tab === "official"
          ? t("가금 · 최근 {d}일 · 관리 농장과 같은 시·군 {a}건, 같은 도 {b}건", { d: d.days, a: S.official_sigungu, b: S.official_near - S.official_sigungu })
          : t("최근 {d}일 · 관리 농장과 같은 시·군 {a}건, 같은 도 {b}건", { d: d.days, a: S.shared_sigungu, b: S.shared_near - S.shared_sigungu })}
      </p>

      {tab === "official" && !d.official_configured && d.official.length === 0 ? (
        <p className="ob-empty">{t("나라 공식 발생은 아직 연결되지 않았습니다. 플랫폼 관리자가 서버에 검역본부 API 키를 넣으면 3시간마다 받아 옵니다.")}</p>
      ) : rows.length === 0 ? (
        <p className="ob-empty">{tab === "official" ? t("이 기간에 공식 발표된 가금 발생이 없습니다.") : t("이 기간에 다른 컨설팅사에서 기록한 발생이 없습니다.")}</p>
      ) : (
        <>
          {compact && !all && near.length === 0 && <p className="ob-calm">{t("관리 농장과 같은 도에서 난 발생은 없습니다. 최근 전국 발생입니다.")}</p>}
          <ul className="ob-list">
            {shown.map((r, i) => (tab === "official"
              ? <OfficialRow key={(r as OfficialOutbreakRow).id} o={r as OfficialOutbreakRow} />
              : <SharedRow key={i} s={r as SharedOutbreakRow} />))}
          </ul>
          {shown.length < rows.length && (
            <button type="button" className="link-btn ob-more" onClick={() => setAll(true)}>{t("전국 {n}건 모두 보기", { n: rows.length })}</button>
          )}
        </>
      )}

      <p className="ob-src">
        {tab === "official"
          ? <>
              {t("출처: 농림축산검역본부 가축질병발생정보 (농림축산식품 공공데이터포털)")}
              {d.official_synced_at && " · " + t("받은 시각 {t}", { t: new Date(d.official_synced_at + "Z").toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) })}
              {d.official_error && <span className="ob-bad"> · {t("마지막으로 받기에 실패했습니다")}</span>}
            </>
          : t("모든 컨설팅사가 부검 진단·검사 양성을 공유합니다. 다른 컨설팅사 발생은 농장·컨설팅사 이름 없이 지역·질병·날짜만 보입니다.")}
      </p>
    </div>
  );
}
