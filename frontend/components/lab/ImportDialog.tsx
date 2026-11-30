"use client";

/* 성적서 엑셀 올리기: 여러 파일을 고르면 인식한 내용을 먼저 보여 주고, 농장·계사를 확인한 뒤 '작성 중'으로 반영한다. */
import { useState } from "react";
import { labApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { tr, useT } from "@/lib/i18n";
import { antigenName, formName } from "@/lib/lab";
import type { LabPreview, LabPreviewItem } from "@/lib/types";

type Choice = { action: "create" | "replace" | "skip"; farm_id: number | null; house_id: number | null; disease: string | null };

const WARN: Record<string, string> = {
  no_table: "시료 표를 찾지 못했습니다",
  xls_no_images: "옛 엑셀(.xls)이라 붙여 넣은 이미지는 가져오지 못했습니다. .xlsx로 저장해 올리거나 이미지를 따로 올려 주세요",
};

function warnText(w: string): string {
  if (w.startsWith("antigen:")) return tr("항원 '{a}'을 알 수 없어 분포는 넣지 않았습니다 (시료값은 들어갑니다)", { a: w.slice(8) });
  if (/^(issued_on|placed_on|requested_on|sampled_on):/.test(w)) return tr("날짜를 읽지 못했습니다: {v}", { v: w.split(":").slice(1).join(":") });
  return tr(WARN[w] ?? w);
}

export default function ImportDialog({ token, onDone, onClose }: { token: string; onDone: (msg: string) => void; onClose: () => void }) {
  const t = useT();
  const [pv, setPv] = useState<LabPreview | null>(null);
  const [ch, setCh] = useState<Record<number, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const read = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await labApi.importPreview(token, files);
      setPv(r);
      setCh(Object.fromEntries(r.items.map((it) => [it.index, {
        action: it.duplicate ? (it.duplicate.status === "draft" ? "replace" : "skip") : "create",
        farm_id: it.farm_id, house_id: it.house_id, disease: it.disease,
      } as Choice])));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!pv) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await labApi.importCommit(token, { token: pv.token, items: pv.items.map((it) => ({ index: it.index, ...ch[it.index] })) });
      onDone(tr("성적서 {n}장을 '작성 중'으로 넣었습니다. 확인한 뒤 하나씩 발행해 주세요.", { n: r.created.length }) +
        (r.replaced.length ? " " + tr("{n}장은 같은 접수번호의 작성 중 결과를 바꿨습니다.", { n: r.replaced.length }) : ""));
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const set = (i: number, p: Partial<Choice>) => setCh((c) => ({ ...c, [i]: { ...c[i], ...p } }));
  const go = pv?.items.filter((it) => ch[it.index]?.action !== "skip") ?? [];
  const missingFarm = go.some((it) => !ch[it.index]?.farm_id);

  return (
    <div className="lr-modal-bg" onMouseDown={onClose}>
      <div className="lr-modal" role="dialog" aria-modal="true" aria-label={t("성적서 엑셀 올리기")} onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <h2>{t("성적서 엑셀 올리기")}</h2>
          <button type="button" className="hp-close" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        {!pv ? (
          <div
            className={`lr-drop lr-drop-big${over ? " is-over" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); read(Array.from(e.dataTransfer.files)); }}
          >
            <p>
              <b>{busy ? t("읽는 중…") : t("성적서 엑셀 파일을 끌어다 놓으세요 (여러 개 가능)")}</b>
              <small>{t("ELISA 결과서, PCR(겔 사진), 실시간 PCR(Ct) 성적서를 알아서 구분합니다. 붙여 넣은 겔 사진·증폭 곡선도 같이 가져옵니다.")}</small>
            </p>
            <label className="cs-primary lb-btn lb-file">
              {t("파일 고르기")}
              <input type="file" accept=".xlsx,.xlsm,.xls" multiple disabled={busy} onChange={(e) => { read(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            </label>
          </div>
        ) : (
          <div className="lr-pv">
            {pv.errors.map((e, i) => (
              <p key={i} className="warn warn-error">{e.file}: {e.error}</p>
            ))}
            {pv.items.length === 0 && <p className="cs-muted">{t("읽은 성적서가 없습니다.")}</p>}
            <ul>
              {pv.items.map((it: LabPreviewItem) => {
                const c = ch[it.index];
                const farm = pv.farms.find((f) => f.id === c?.farm_id);
                return (
                  <li key={it.index} className={c?.action === "skip" ? "is-skip" : ""}>
                    <div className="lr-pv-imgs">
                      {it.images.length ? it.images.map((im, j) => im.thumb && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={j} src={im.thumb} alt="" />
                      )) : <span className="cs-muted">{t("이미지 없음")}</span>}
                    </div>
                    <div className="lr-pv-main">
                      <p className="lr-pv-top">
                        <span className="lr-form-tag">{formName(it.form)}</span>
                        <b>{it.title || it.target}</b>
                        <span className="cs-muted">{it.report_no ?? (it.form === "sero_table" && it.sampled_on ? t("채혈 {d}", { d: it.sampled_on }) : "")}</span>
                      </p>
                      <p className="lr-pv-sub">
                        {[it.farm_label, it.house_label, it.age_days != null ? t("{d}일령", { d: it.age_days }) : null, it.sampled_on ? t("채취 {d}", { d: it.sampled_on }) : null].filter(Boolean).join(" · ")}
                      </p>
                      <p className="lr-pv-sub">
                        {it.form === "sero_table" ? "" : it.form === "elisa" ? t("시료 {n}개 · 분포 {s}", { n: it.samples, s: it.sero ? t("있음") : t("없음") }) : t("시료 {n}줄", { n: it.samples })}
                        {it.form === "sero_table" ? (
                          <span>{(it.antigens ?? []).map(antigenName).join(" · ")}{(it.layers ?? []).length > 0 && ` · ${(it.layers ?? []).join("/")}`}{it.has_position && ` · ${t("앞·뒤 구분")}`}</span>
                        ) : it.form === "elisa" ? (it.samples > 0 && <span> · {t("양성 {p}/{n}", { p: it.positives.length, n: it.samples })}</span>)
                          : it.positives.length > 0 && <span className="lr-pv-pos"> · {t("양성")}: {it.positives.join(", ")}</span>}
                        {it.form !== "elisa" && it.positives.length === 0 && it.samples > 0 && <span> · {t("모두 음성")}</span>}
                      </p>
                      {it.opinion && <p className="lr-pv-op">“{it.opinion}”</p>}
                      {it.warnings.map((w, j) => <p key={j} className="lr-pv-warn">⚠ {warnText(w)}</p>)}
                      {it.duplicate && (
                        <p className="lr-pv-warn">
                          ⚠ {it.duplicate.status === "issued" ? t("같은 접수번호·검사의 발행된 결과가 있습니다") : t("같은 접수번호·검사의 작성 중 결과가 있습니다")}{" "}
                          <a href={`/lab/?id=${it.duplicate.id}`} target="_blank" rel="noreferrer">{t("보기")}</a>
                        </p>
                      )}
                      <div className="lr-pv-pick">
                        <label>
                          {t("농장")}
                          <select value={c?.farm_id ?? ""} className={!c?.farm_id && c?.action !== "skip" ? "is-missing" : ""} onChange={(e) => set(it.index, { farm_id: Number(e.target.value) || null, house_id: null })}>
                            <option value="">{t("농장 고르기")}</option>
                            {it.farm_candidates.length > 0 && (
                              <optgroup label={t("비슷한 이름")}>
                                {it.farm_candidates.map((f) => <option key={`c${f.id}`} value={f.id}>{f.name}</option>)}
                              </optgroup>
                            )}
                            <optgroup label={t("전체 농장")}>
                              {pv.farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </optgroup>
                          </select>
                        </label>
                        <label>
                          {t("계사")}
                          <select value={c?.house_id ?? ""} disabled={!farm} onChange={(e) => set(it.index, { house_id: Number(e.target.value) || null })}>
                            <option value="">{t("선택 안 함")}</option>
                            {farm?.houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                          </select>
                        </label>
                        <label>
                          {t("집계 질병")}
                          <select value={c?.disease ?? ""} onChange={(e) => set(it.index, { disease: e.target.value || null })}>
                            <option value="">{t("선택 안 함")}</option>
                            {DISEASES.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
                          </select>
                        </label>
                        <label>
                          {t("처리")}
                          <select value={c?.action} onChange={(e) => set(it.index, { action: e.target.value as Choice["action"] })}>
                            <option value="create">{t("새로 넣기")}</option>
                            {it.duplicate && <option value="replace" disabled={it.duplicate.status === "issued"}>{t("작성 중 결과 바꾸기")}</option>}
                            <option value="skip">{t("건너뛰기")}</option>
                          </select>
                        </label>
                      </div>
                      {!it.farm_id && it.farm_label && c?.farm_id == null && (
                        <p className="lr-pv-warn">⚠ {t("'{f}' 농장을 찾지 못했습니다. 농장을 골라 주세요.", { f: it.farm_label })}</p>
                      )}
                      {c?.disease && it.disease !== c.disease && <p className="cs-muted">{t("집계 질병: {d}", { d: label(DISEASES, c.disease) })}</p>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {err && <p className="warn warn-error">{err}</p>}
        <footer>
          {pv && (
            <button type="button" className="link-btn" onClick={() => { setPv(null); setCh({}); }}>
              {t("다른 파일 올리기")}
            </button>
          )}
          <span className="cs-spacer" />
          <button type="button" className="lb-btn" onClick={onClose}>{t("닫기")}</button>
          {pv && (
            <button type="button" className="cs-primary" disabled={busy || !go.length || missingFarm} onClick={commit} title={missingFarm ? t("농장을 고르지 않은 성적서가 있습니다") : undefined}>
              {busy ? t("넣는 중") : t("{n}장 넣기 (작성 중으로)", { n: go.length })}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
