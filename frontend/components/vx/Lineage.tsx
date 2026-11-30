"use client";

/* 프로그램 변경 이력 (운영 실적): 버전마다 바뀐 것과 사유, 점검 결과, 적용 계군과 산란 성적. */
import { useEffect, useState } from "react";
import { vaccinesApi } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import type { LineageVersion } from "@/lib/types";
import ProgramTimeline from "./ProgramTimeline";
import { DiffChips, RuleTag, ScheduleTable, ValidationList, fmtDate } from "./parts";

export default function Lineage({
  token,
  programId,
  onBack,
  onEdit,
  onAdvise,
}: {
  token: string;
  programId: number;
  onBack: () => void;
  onEdit: (id: number) => void;
  onAdvise: (id: number) => void;
}) {
  const t = useT();
  const lang = useLang();
  const [data, setData] = useState<{ name: string; versions: LineageVersion[] } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [view, setView] = useState<"timeline" | "table">("timeline");
  useEffect(() => {
    vaccinesApi.lineage(token, programId).then((d) => {
      setData(d);
      setSel((s) => s ?? (d.versions.find((v) => v.id === programId)?.id ?? d.versions[d.versions.length - 1]?.id ?? null));
    });
  }, [token, programId, lang]);
  if (!data) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const v = data.versions.find((x) => x.id === sel) ?? data.versions[data.versions.length - 1];
  const withLay = data.versions.map((x) => {
    const lays = x.flocks.map((f) => f.lay).filter(Boolean) as NonNullable<LineageVersion["flocks"][number]["lay"]>[];
    return {
      v: x,
      avg: lays.length ? lays.reduce((a, b) => a + b.avg_lay, 0) / lays.length : null,
      peak: lays.length ? Math.max(...lays.map((l) => l.peak7_lay ?? 0)) : null,
      n: lays.length,
    };
  });
  const anyLay = withLay.some((x) => x.avg != null);
  const maxPeak = Math.max(100, ...withLay.map((x) => x.peak ?? 0));

  return (
    <div className="ln-wrap">
      <div className="ln-head">
        <button type="button" className="link-btn" onClick={onBack}>
          ‹ {t("프로그램 목록")}
        </button>
        <h2>{data.name}</h2>
        <span className="cs-spacer" />
        <button type="button" className="ln-ghost" onClick={() => onAdvise(v.id)}>
          {t("이 버전으로 추천 받기")}
        </button>
        <button type="button" className="btn-primary" onClick={() => onEdit(v.id)}>
          {t("일정 보기·고치기")}
        </button>
      </div>

      <ol className="ln-rail" aria-label={t("버전")}>
        {data.versions.map((x, i) => (
          <li key={x.id} className={`${x.id === v.id ? "is-sel" : ""}${x.active ? " is-active" : ""}`}>
            <button type="button" onClick={() => setSel(x.id)}>
              <span className="ln-ver">v{x.version}</span>
              <span className="ln-date">{x.ref_date ? t("입추 {d}", { d: fmtDate(x.ref_date) }) : fmtDate(x.created_at)}</span>
              <span className="ln-meta">
                {x.diff.length ? t("변경 {n}", { n: x.diff.length }) : i === 0 ? t("처음") : t("변경 없음")}
                {x.validation.filter((w) => w.level !== "info").length > 0 && <i className="ln-warn">!</i>}
                {x.flocks.length > 0 && ` · ${t("계군 {n}", { n: x.flocks.length })}`}
              </span>
            </button>
          </li>
        ))}
      </ol>

      <div className="ln-grid">
        <section className="panel ln-main">
          <div className="panel-head">
            <div>
              <h2>
                {v.label} {v.active && <span className="ln-badge">{t("사용 중")}</span>} {v.farm && <span className="ln-badge is-farm">{v.farm}</span>}
              </h2>
              <span className="cs-muted">{v.description}</span>
            </div>
            <div className="seg" role="group" aria-label={t("보기")}>
              <button type="button" aria-pressed={view === "timeline"} onClick={() => setView("timeline")}>
                {t("타임라인")}
              </button>
              <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>
                {t("일정표")}
              </button>
            </div>
          </div>
          {view === "timeline" ? (
            <ProgramTimeline items={v.items} diff={v.diff} validation={v.validation} />
          ) : (
            <ScheduleTable items={v.items} diff={v.diff} placedOn={v.ref_date} />
          )}
          {v.diff.length > 0 && (
            <>
              <h3 className="ad-h3">{t("이전 버전과 달라진 곳")}</h3>
              <DiffChips diff={v.diff} />
            </>
          )}
        </section>

        <aside className="ln-side">
          <section className="panel">
            <h3 className="ad-h3 is-first">{t("변경 사유")}</h3>
            {v.change_log.length === 0 ? (
              <p className="cs-empty">{t("기록된 사유가 없습니다")}</p>
            ) : (
              <ul className="ln-log">
                {v.change_log.map((c, i) => (
                  <li key={i}>
                    <RuleTag rule={c.rule} />
                    <div>
                      <strong>{c.text}</strong>
                      {c.reason && <span>{c.reason}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="ln-by cs-muted">
              {[v.created_by, fmtDate(v.created_at)].filter(Boolean).join(" · ")}
            </p>
          </section>
          <section className="panel">
            <h3 className="ad-h3 is-first">{t("프로그램 점검")}</h3>
            <ValidationList list={v.validation} empty={t("매뉴얼 원칙에 어긋나는 곳이 없습니다")} />
          </section>
          <section className="panel">
            <h3 className="ad-h3 is-first">{t("적용 계군과 산란 성적")}</h3>
            {v.flocks.length === 0 ? (
              <p className="cs-empty">{t("이 버전을 적용한 계군이 아직 없습니다")}</p>
            ) : (
              <ul className="ln-flocks">
                {v.flocks.map((f) => (
                  <li key={f.id}>
                    <a href={`/vaccination/?flock=${f.id}`}>
                      <strong>
                        {f.farm} · {f.house} {f.name ? `· ${f.name}` : ""}
                      </strong>
                      <span className="cs-muted">
                        {t("입추 {d}", { d: fmtDate(f.placed_on) })} · {t("{d}일령", { d: f.age_days })} · {f.house_kind === "rearing" ? t("육성동") : t("산란동")}
                      </span>
                    </a>
                    {f.lay ? (
                      <span className="ln-lay">
                        <b>{f.lay.avg_lay}%</b> {t("평균")} · <b>{f.lay.peak7_lay ?? "-"}%</b> {t("최고(7일)")}
                      </span>
                    ) : (
                      <span className="ln-lay cs-muted">{t("산란 기록 전")}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {anyLay && (
        <section className="panel ln-compare">
          <div className="panel-head">
            <h2>{t("버전별 산란 성적")}</h2>
            <span className="cs-muted">{t("적용 계군의 산란 기록 평균 · 7일 평균 최고 (농장 자체 과거 성적과 비교)")}</span>
          </div>
          <div className="ln-bars">
            {withLay.map((x) => (
              <div key={x.v.id} className={`ln-bar${x.v.id === v.id ? " is-sel" : ""}`} onClick={() => setSel(x.v.id)}>
                <div className="ln-bar-track">
                  {x.peak != null && <span className="ln-bar-peak" style={{ height: `${(x.peak / maxPeak) * 100}%` }} title={`${x.peak.toFixed(1)}%`} />}
                  {x.avg != null && <span className="ln-bar-avg" style={{ height: `${(x.avg / maxPeak) * 100}%` }} title={`${x.avg.toFixed(1)}%`} />}
                </div>
                <span className="ln-bar-val">{x.avg != null ? `${x.avg.toFixed(1)}%` : "–"}</span>
                <span className="ln-bar-label">v{x.v.version}</span>
                <span className="cs-muted ln-bar-n">{x.n ? t("계군 {n}", { n: x.n }) : ""}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
