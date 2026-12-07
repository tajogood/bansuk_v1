"use client";

/* 비교 기준의 출처 한 줄. 화면의 '기준'이 어디서 온 값인지 늘 보인다:
   품종사 기준표(문서·발행월) / 자체 데이터(계군 수·방법) / 예측 모델(버전). 기준이 없으면 비교하지 않았다고 알린다. */
import type { RefMeta } from "@/lib/api";
import { useT } from "@/lib/i18n";

export default function RefSource({ refs, detail = false, manageLink = false }: {
  refs: RefMeta[] | null | undefined;
  /** 출처 문장까지 보인다 (좁은 곳에서는 끄고 마우스를 올리면 보이게) */
  detail?: boolean;
  /** 기준 관리 화면 링크 (컨설팅사 직원) */
  manageLink?: boolean;
}) {
  const t = useT();
  if (refs == null) return null;
  if (!refs.length) {
    return (
      <span className="ref-src is-none">
        {t("비교 기준 없음, 기준 대비는 표시하지 않습니다")}
        {manageLink && <> · <a href="/references/">{t("기준 등록")}</a></>}
      </span>
    );
  }
  return (
    <span className="ref-src">
      <span className="ref-src-k">{t("비교 기준")}</span>
      {refs.map((r) => (
        <span key={r.id} className={`ref-chip k-${r.kind}`} title={`${t(r.kind_label)} · ${r.name}\n${r.source}`}>
          <b>{t(r.kind_label)}</b>
          <span>{r.name.startsWith(`${r.kind_label} · `) ? r.name.slice(r.kind_label.length + 3) : r.name}</span>
          {detail && r.source && <small>{r.source}</small>}
        </span>
      ))}
      {manageLink && <a className="ref-src-more" href="/references/">{t("기준 보기")}</a>}
    </span>
  );
}
