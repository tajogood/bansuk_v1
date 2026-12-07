"use client";

/* '이 비교값은 뭐지?' 설명. 화면의 기준값(또는 ⓘ)을 누르면 작은 창이 떠서 알려 준다:
   - 지금 값과 기준값, 기준 범위와 색이 뜻하는 것
   - 이 기준이 어디서 온 값인지 (품종사 기준표 / 자체 데이터 / 농장 예측 모델) 와 출처
   - 이 계군에 왜 이 기준을 썼는지
   대시보드 칸(끌어 옮기기 층)에 가려지지 않게 문서 맨 위에 띄운다. 휴대폰에서는 눌러서, Esc·바깥 누르기로 닫는다. */
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { RefMeta } from "@/lib/api";
import { useT } from "@/lib/i18n";
import "../app/refinfo.css";

type N = number | null | undefined;
export type RefCompare = {
  /** 지표 이름 (예: 산란율) */
  label: string;
  value?: N;
  mid?: N;
  lo?: N;
  hi?: N;
  unit?: string;
  digits?: number;
};

const HOW: Record<string, string> = {
  "계군에 고른 기준": "계군 설정에서 이 기준을 직접 골랐습니다.",
  "농장 기본 기준": "농장 단가 설정에서 이 기준을 농장 기본으로 골랐습니다.",
  "이 농장 예측 모델": "이 농장 예측 모델이 검증을 통과해서 먼저 씁니다.",
  "품종 일치 품종사 기준표": "계군 품종과 맞는 품종사 기준표라서 씁니다.",
  "같은 품종 자체 데이터": "맞는 품종사 기준표가 없어, 같은 품종 계군들의 기록으로 만든 기준을 씁니다.",
  "자체 데이터 (품종 구분 없음)": "맞는 품종 기준이 없어, 전체 계군 기록으로 만든 기준을 씁니다.",
};

function Explain({ r }: { r: RefMeta }) {
  const t = useT();
  const d = r.detail ?? {};
  if (r.kind === "official") {
    return (
      <p>
        {t("품종사가 펴낸 품종 목표 성적표입니다. 범위는 기준표에 적힌 양끝입니다.")}
        <br />
        <span className="ri-src">
          {d.source_url ? <a href={d.source_url} target="_blank" rel="noreferrer">{d.source_title ?? r.name}</a> : (d.source_title ?? r.name)}
          {d.source_date && ` · ${t("{d} 발행", { d: d.source_date })}`}
          {d.retrieved_on && ` · ${t("{d} 받음", { d: d.retrieved_on })}`}
        </span>
      </p>
    );
  }
  if (r.kind === "data") {
    return (
      <p>
        {t("우리가 관리하는 계군 {n}개의 실제 기록을 같은 주령끼리 모아 낸 가운데 값입니다. 범위는 하위 25%~상위 25%로, 계군 절반이 이 안에 듭니다.", { n: d.sample_flocks ?? "–" })}
        {r.breed && ` ${t("품종 {b} 계군만 모았습니다.", { b: r.breed })}`}
        {d.computed_at && <><br /><span className="ri-src">{t("{d} 계산 (매일 다시 계산)", { d: d.computed_at })}</span></>}
      </p>
    );
  }
  return (
    <p>
      {t("이 농장의 출하 끝난 사이클 {n}개로 학습한 '이 농장이라면 이 주령에 이 정도' 값입니다.", { n: d.cycles ?? "–" })}
      {d.mae != null && d.mae_base != null && ` ${t("사이클을 하나씩 빼고 맞혀 본 검증에서 산란율 오차 ±{a}%p로, 전체 계군 곡선(±{b}%p)보다 잘 맞혀서 씁니다.", { a: d.mae.toFixed(1), b: d.mae_base.toFixed(1) })}`}
      {" "}{t("범위는 검증에서 나온 오차의 하위~상위 25%입니다.")}
      {d.model_version && <><br /><span className="ri-src">{d.model_version}</span></>}
    </p>
  );
}

export function RefPanel({ refs, compare, manageLink }: { refs: RefMeta[]; compare?: RefCompare; manageLink?: boolean }) {
  const t = useT();
  const f = (v: N) => (v == null ? "–" : v.toFixed(compare?.digits ?? 1));
  const u = compare?.unit ?? "";
  const diff = compare && compare.value != null && compare.mid != null ? compare.value - compare.mid : null;
  return (
    <>
      {compare && (
        <div className="ri-cmp">
          <strong>{compare.label}</strong>
          <dl>
            <dt>{t("지금")}</dt><dd>{f(compare.value)}{u}</dd>
            <dt>{t("기준")}</dt><dd>{f(compare.mid)}{u}{diff != null && <small> ({diff > 0 ? "+" : ""}{f(diff)})</small>}</dd>
            {(compare.lo != null || compare.hi != null) && <><dt>{t("기준 범위")}</dt><dd>{compare.lo != null && compare.hi != null ? `${f(compare.lo)} ~ ${f(compare.hi)}${u}`
              : compare.lo != null ? t("{v} 이상", { v: `${f(compare.lo)}${u}` }) : t("{v} 이하", { v: `${f(compare.hi)}${u}` })}</dd></>}
          </dl>
          <p className="ri-note">
            {compare.lo != null || compare.hi != null
              ? t("기준 범위를 벗어나면 빨간색으로 표시합니다. 범위 안이면 기준과 조금 달라도 정상으로 봅니다.")
              : t("이 기준에는 범위가 없어서 색으로 판정하지 않고 참고로만 보여 줍니다.")}
          </p>
        </div>
      )}
      {refs.length === 0 ? (
        <p>{t("맞는 비교 기준이 없어 기준 대비를 표시하지 않습니다. 품종사 기준표를 등록하거나 계군 기록이 쌓이면 생깁니다.")}</p>
      ) : refs.map((r) => (
        <section key={r.id} className="ri-ref">
          <h3><span className={`ref-chip k-${r.kind}`}><b>{t(r.kind_label)}</b></span> {r.name}</h3>
          <Explain r={r} />
          {r.how && HOW[r.how] && <p className="ri-how">{t(HOW[r.how])}</p>}
        </section>
      ))}
      {manageLink && <a className="ri-more" href="/references/">{t("비교 기준 전체 보기")}</a>}
    </>
  );
}

/** 누르면 설명 창이 뜨는 단추. children 이 없으면 ⓘ 표시. */
export default function RefInfo({ refs, compare, manageLink, children, className, label }: {
  refs: RefMeta[] | null | undefined;
  compare?: RefCompare;
  manageLink?: boolean;
  children?: ReactNode;
  className?: string;
  /** 화면 읽기용 이름 (children 이 없을 때) */
  label?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({});
  const id = useId();
  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const W = Math.min(340, window.innerWidth - 24);
    const left = Math.max(12, Math.min(b.left, window.innerWidth - W - 12));
    const below = window.innerHeight - b.bottom;
    setPos(below > 260 || below > b.top ? { top: b.bottom + 6, left, width: W } : { bottom: window.innerHeight - b.top + 6, left, width: W });
  }, []);
  useEffect(() => {
    if (!open) return;
    place();
    const close = (e: Event) => {
      const tg = e.target as Node;
      if (btn.current?.contains(tg) || panel.current?.contains(tg)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, place]);
  if (refs == null) return <>{children}</>;
  return (
    <>
      <button ref={btn} type="button" className={`ri-btn${children ? "" : " is-icon"}${className ? ` ${className}` : ""}`}
        aria-expanded={open} aria-controls={open ? id : undefined} aria-label={children ? undefined : (label ?? t("이 비교 기준은?"))}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
        {children ?? <span aria-hidden>ⓘ</span>}
      </button>
      {open && createPortal(
        <div ref={panel} id={id} className="ri-panel" role="dialog" aria-label={t("비교 기준 설명")} style={pos}>
          <RefPanel refs={refs} compare={compare} manageLink={manageLink} />
        </div>,
        document.body,
      )}
    </>
  );
}
