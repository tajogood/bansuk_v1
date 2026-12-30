"use client";

/* 수의사 진료 자료: 누른 시점까지의 기록(이상 신호·성적 변화·백신·검사·부검·투약)을 A4로 모아 PDF·JPG로 준다.
   화면에 적은 걱정되는 점은 이 자료에만 들어가고 저장하지 않는다. */
import { useEffect, useRef, useState } from "react";
import ClinicSheet from "@/components/ClinicSheet";
import NeedLogin from "@/components/NeedLogin";
import { downloadReport } from "@/components/lab/download";
import { farmReportsApi, loadSession, setupApi, type Clinic } from "@/lib/api";
import { SYMPTOMS } from "@/lib/cases";
import { opsFarms, pickFarm } from "@/lib/currentFarm";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import "../shipping.css";
import "../farmreports.css";

export default function ClinicPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [farmId, setFarmId] = useState(0);
  const [houses, setHouses] = useState<{ id: number; name: string }[]>([]);
  const [picked, setPicked] = useState<number[]>([]); // 비면 전체
  const [days, setDays] = useState(28);
  const [symptoms, setSymptoms] = useState<string[]>([]);
  const [worry, setWorry] = useState("");
  const [data, setData] = useState<Clinic | null>(null);
  const [busy, setBusy] = useState<"make" | "pdf" | "jpg" | null>(null);
  const [step, setStep] = useState<[number, number] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const q = new URLSearchParams(window.location.search);
    setFarmId(pickFarm(s, Number(q.get("farm"))));
    const h = Number(q.get("house"));
    if (h) setPicked([h]);
    setReady(true);
  }, []);
  useEffect(() => {
    if (!session || !farmId) return;
    setupApi.get(session.token, farmId).then((d) => setHouses(d.houses.filter((h) => h.active)), () => setHouses([]));
  }, [session, farmId]);

  if (!ready) return null;
  if (!session) return <main className="sh"><p><NeedLogin /></p></main>;
  const farm = session.farms.find((f) => f.id === farmId);
  const flip = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  const make = async () => {
    setBusy("make");
    setErr(null);
    try {
      const d = await farmReportsApi.clinic(session.token, farmId, { house_ids: picked.length ? picked : null, days });
      setData(d);
      if (!d.houses.length) setErr(t("고른 동에 지금 들어 있는 계군이 없습니다."));
      else setTimeout(() => document.getElementById("clinic-result")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const get = async (fmt: "pdf" | "jpg") => {
    if (!ref.current || !data) return;
    setBusy(fmt);
    setErr(null);
    try {
      const which = data.houses.length === 1 ? `_${data.houses[0].house}` : "";
      await downloadReport(ref.current, `${data.farm.name}${which}_${t("진료 자료")}_${data.made_at.slice(0, 10)}`.replace(/[\\/:*?"<>|\s]+/g, "_"), fmt, (a, b) => setStep([a, b]));
    } catch (e) {
      setErr(t("파일을 만들지 못했습니다: {e}", { e: (e as Error).message }));
    } finally {
      setBusy(null);
      setStep(null);
    }
  };

  return (
    <main className="sh">
      <header className="sh-head">
        <a href={`/?farm=${farmId}`} className="sh-back" aria-label={t("대시보드로")}>‹</a>
        <div>
          <h1>{t("수의사 진료 자료")}</h1>
          <p>{t("지금까지 적힌 기록을 모아 수의사에게 바로 건넬 자료를 만듭니다.")}</p>
        </div>
        {opsFarms(session.farms).length > 1 && (
          <select value={farmId} onChange={(e) => { setFarmId(Number(e.target.value)); setData(null); setPicked([]); }} aria-label={t("농장")}>
            {opsFarms(session.farms).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
      </header>

      <section className="sh-card fr-form">
        <div className="fr-field">
          <h2>{t("어느 동인가요?")}</h2>
          <div className="fr-chips">
            <button type="button" aria-pressed={!picked.length} onClick={() => setPicked([])}>{t("전체")}</button>
            {houses.map((h) => <button key={h.id} type="button" aria-pressed={picked.includes(h.id)} onClick={() => setPicked(flip(picked, h.id))}>{h.name}</button>)}
          </div>
        </div>
        <div className="fr-field">
          <h2>{t("무엇이 걱정되나요?")} <small>{t("선택. 자료 맨 앞에 들어갑니다")}</small></h2>
          <div className="fr-chips">
            {SYMPTOMS.map((s) => <button key={s.code} type="button" aria-pressed={symptoms.includes(s.code)} onClick={() => setSymptoms(flip(symptoms, s.code))}>{t(s.label)}</button>)}
          </div>
          <textarea rows={2} maxLength={500} value={worry} onChange={(e) => setWorry(e.target.value)} placeholder={t("예: 어제부터 3동 뒤쪽에서 폐사가 늘고 물을 덜 먹습니다")} aria-label={t("걱정되는 점")} />
        </div>
        <div className="fr-row">
          <label>{t("추이 그래프 기간")}
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[14, 28, 56, 90].map((d) => <option key={d} value={d}>{t("최근 {n}일", { n: d })}</option>)}
            </select>
          </label>
          <button type="button" className="btn-primary" disabled={!!busy || !farmId} onClick={make}>{busy === "make" ? t("모으는 중") : data ? t("지금 기록으로 다시 만들기") : t("지금 기록으로 만들기")}</button>
        </div>
      </section>
      {err && <p className="warn warn-error">{err}</p>}

      {data && data.houses.length > 0 && (
        <section id="clinic-result" className="fr-result">
          <div className="fr-bar">
            <p>{t("{d} 기준으로 만들었습니다. 기록이 바뀌면 다시 만들어 주세요.", { d: data.made_at.replace("T", " ") })}</p>
            <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => get("jpg")}>{busy === "jpg" ? t("만드는 중") : t("JPG 받기")}</button>
            <button type="button" className="btn-primary" disabled={!!busy} onClick={() => get("pdf")}>{busy === "pdf" ? (step ? `${t("만드는 중")} ${step[0]}/${step[1]}` : t("만드는 중")) : t("PDF 받기")}</button>
          </div>
          <div className="fr-scroll">
            <div className="cl-doc" ref={ref}>
              <ClinicSheet data={data} farmName={farm?.name ?? data.farm.name} symptoms={symptoms} worry={worry.trim()} />
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
