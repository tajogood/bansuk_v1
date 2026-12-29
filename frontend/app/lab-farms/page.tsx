"use client";

/* 농장 목록 (연구원·컨설팅사): 계사별 현재 일령·입추일·품종·최근 접종, 특이사항, 최근 검사.
   생산 자료(산란율·사료 등)는 없다. 특이사항은 대표·운영팀장이 적는다. */
import { useEffect, useMemo, useState } from "react";
import { ageOf } from "@/lib/format";
import { labDeskApi, loadSession } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import type { LabFarmInfo, Session } from "@/lib/types";
import "../desk.css";
import NeedLogin from "@/components/NeedLogin";

function NoteEdit({ token, f, onSaved }: { token: string; f: LabFarmInfo; onSaved: (f: LabFarmInfo) => void }) {
  const t = useT();
  const [v, setV] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (v === null)
    return <button type="button" className="link-btn" onClick={() => setV(f.note ?? "")}>{f.note ? t("특이사항 고치기") : t("특이사항 적기")}</button>;
  return (
    <div className="dk-new">
      <textarea rows={2} autoFocus value={v} onChange={(e) => setV(e.target.value)} aria-label={t("특이사항")} />
      <span className="dk-inline">
        <button type="button" className="btn-primary" onClick={() => labDeskApi.farmNote(token, f.id, v.trim() || null).then((x) => { onSaved({ ...f, note: x.note }); setV(null); }).catch((e) => setErr(e.message))}>{t("저장")}</button>
        <button type="button" className="link-btn" onClick={() => setV(null)}>{t("취소")}</button>
        {err && <span className="bh-err">{err}</span>}
      </span>
    </div>
  );
}

export default function LabFarmsPage() {
  const t = useT();
  const lang = useLang();
  const [session, setSession] = useState<Session | null>(null);
  const [rows, setRows] = useState<LabFarmInfo[] | null>(null);
  const [can, setCan] = useState(false);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"" | "program" | "test_only">("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setSession(loadSession()), []);
  useEffect(() => {
    if (session) labDeskApi.farms(session.token).then((r) => { setRows(r.items); setCan(r.can_edit); }).catch((e) => setErr(e.message));
  }, [session, lang]);
  const shown = useMemo(() => (rows ?? []).filter((f) => {
    if (kind === "test_only" && f.contract_type !== "test_only") return false;
    if (kind === "program" && f.contract_type === "test_only") return false;
    const k = q.trim().toLowerCase();
    return !k || f.name.toLowerCase().includes(k) || (f.region ?? "").toLowerCase().includes(k) || (f.note ?? "").toLowerCase().includes(k);
  }), [rows, q, kind]);
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  return (
    <div className="bh dk">
      <header className="bh-head">
        <div>
          <h1>{t("농장 목록")}</h1>
          <div className="ph-meta"><span>{t("계사별 지금 일령과 특이사항을 봅니다. 시료의 일령이 궁금할 때 여기서 확인하세요.")}</span></div>
        </div>
      </header>
      <div className="dk-toolbar">
        <div className="seg" role="radiogroup" aria-label={t("농장 구분")}>
          <button type="button" aria-pressed={kind === ""} onClick={() => setKind("")}>{t("전체")}</button>
          <button type="button" aria-pressed={kind === "program"} onClick={() => setKind("program")}>{t("관리 농장")}</button>
          <button type="button" aria-pressed={kind === "test_only"} onClick={() => setKind("test_only")}>{t("검사만 농장")}</button>
        </div>
        <input type="search" className="dk-search" value={q} placeholder={t("농장·지역·특이사항 찾기")} onChange={(e) => setQ(e.target.value)} aria-label={t("찾기")} />
      </div>
      {err && <p className="bh-err">{err}</p>}
      {rows === null ? <div className="bh-skeleton" style={{ height: 400 }} /> : shown.length === 0 ? (
        <p className="muted-s">{t("맞는 농장이 없습니다.")}</p>
      ) : (
        <div className="lf-grid">
          {shown.map((f) => (
            <section key={f.id} className="panel lf-card">
              <header>
                <h2>{f.name}</h2>
                <span className="muted-s">{[f.region, f.contract_type === "test_only" ? t("검사만") : t("관리")].filter(Boolean).join(" · ")}</span>
              </header>
              {f.note && <p className="dk-note"><b>{t("특이사항")}</b> {f.note}</p>}
              <table className="dk-houses">
                <thead><tr><th>{t("계사")}</th><th>{t("계군번호")}</th><th>{t("현재 일령")}</th><th>{t("입추일")}</th><th>{t("품종")}</th><th>{t("최근 접종")}</th></tr></thead>
                <tbody>
                  {f.houses.map((h) => (
                    <tr key={h.id}>
                      <td>{h.name}</td>
<td className="fk-no">{h.flock?.code ?? ""}</td>
                      <td>{h.flock ? ageOf(h.flock.age_days) : <span className="muted-c">{t("비어 있음")}</span>}</td>
                      <td>{h.flock?.placed_on ?? ""}</td>
                      <td>{h.flock?.breed ?? ""}</td>
                      <td>{h.flock?.last_vaccination ? `${h.flock.last_vaccination.name} · ${h.flock.last_vaccination.date.slice(5)}` : ""}</td>
                    </tr>
                  ))}
                  {f.houses.length === 0 && <tr><td colSpan={6} className="muted-c">{t("등록된 계사가 없습니다")}</td></tr>}
                </tbody>
              </table>
              <p className="muted-s">
                {[f.last_tested ? t("최근 검사 {d}", { d: f.last_tested }) : t("검사 기록 없음"), f.open_tests ? t("진행 중 검사 {n}건", { n: f.open_tests }) : ""].filter(Boolean).join(" · ")}
                {" · "}<a href={`/lab/?farm=${f.id}`}>{t("성적서")}</a>
              </p>
              {can && <NoteEdit token={session.token} f={f} onSaved={(x) => setRows((r) => (r ? r.map((y) => (y.id === x.id ? x : y)) : r))} />}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
