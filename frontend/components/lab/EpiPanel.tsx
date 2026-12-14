"use client";

/* 기관 의뢰처(연구기관 등) 결과를 방역 현황·발생 공유에 넣을지 정한다.
   연구기관이 자체로 키우는 동물일 수 있어 자동으로 넣지 않고, 대표·운영팀장이 지역을 적어 정한다. */
import { useState } from "react";
import { labApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { useT } from "@/lib/i18n";
import { SIDO } from "@/lib/labdesk";
import type { LabDetail } from "@/lib/types";

export default function EpiPanel({ token, d, onSaved }: { token: string; d: LabDetail; onSaved: (d: LabDetail) => void }) {
  const t = useT();
  const e = d.epi!;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    sido: e.sido ?? d.client_info?.sido ?? "",
    sigungu: e.sigungu ?? d.client_info?.sigungu ?? "",
    place: e.place ?? "",
    species: e.species ?? d.order?.species ?? "",
    note: e.note ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const can = !!d.can_issue;
  const go = async (share: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      onSaved(await labApi.epi(token, d.id, { share, ...f }));
      setOpen(false);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const state = e.share === true ? "on" : e.share === false ? "off" : "none";
  return (
    <section className="cs-sec lr-noprint lb-epi">
      <h2>{t("방역 현황 반영")}</h2>
      <p className={`lb-epi-state is-${state}`}>
        {state === "on"
          ? t("방역 현황·발생 공유에 넣었습니다: {where}", { where: [e.sido, e.sigungu, e.place].filter(Boolean).join(" ") })
          : state === "off"
            ? t("방역 현황에 넣지 않기로 했습니다")
            : t("아직 정하지 않았습니다. 정하기 전에는 방역 현황에 들어가지 않습니다.")}
        {e.by && <small> · {e.by}{e.at ? ` ${e.at.slice(0, 10)}` : ""}</small>}
      </p>
      <p className="cs-muted lb-note">
        {t("기관 시료는 농장이 아니라 연구용으로 키우는 동물일 수 있습니다. 실제 현장 발생일 때만 지역을 적어 넣으세요.")}
        {d.disease ? ` ${t("집계 질병")}: ${t(label(DISEASES, d.disease))}` : ` ${t("집계할 질병을 먼저 성적서에 정해야 넣을 수 있습니다.")}`}
      </p>
      {can && !open && (
        <div className="cs-actions">
          {state !== "on" && <button type="button" className="cs-primary" onClick={() => setOpen(true)}>{t("방역 현황에 넣기")}</button>}
          {state === "on" && <button type="button" onClick={() => setOpen(true)}>{t("지역 고치기")}</button>}
          {state !== "off" && <button type="button" disabled={busy} onClick={() => go(false)}>{t("넣지 않기")}</button>}
        </div>
      )}
      {can && open && (
        <div className="lb-grid">
          <label>{t("시도")}
            <select value={f.sido} onChange={(x) => setF({ ...f, sido: x.target.value })}>
              <option value="">{t("고르기")}</option>
              {SIDO.map((s) => <option key={s} value={s}>{t(s)}</option>)}
            </select>
          </label>
          <label>{t("시군구")}<input value={f.sigungu} onChange={(x) => setF({ ...f, sigungu: x.target.value })} /></label>
          <label>{t("읍면동 (선택)")}<input value={f.place} onChange={(x) => setF({ ...f, place: x.target.value })} /></label>
          <label>{t("축종")}<input value={f.species} onChange={(x) => setF({ ...f, species: x.target.value })} /></label>
          <label className="lr-span2">{t("메모 (선택)")}<input value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} /></label>
          <div className="cs-actions lr-span2">
            <button type="button" onClick={() => setOpen(false)}>{t("취소")}</button>
            <button type="button" className="cs-primary" disabled={busy || !f.sido} onClick={() => go(true)}>{t("이 지역으로 넣기")}</button>
          </div>
        </div>
      )}
      {err && <p className="warn warn-error">{err}</p>}
    </section>
  );
}
