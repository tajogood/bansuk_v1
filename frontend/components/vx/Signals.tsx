"use client";

/* 상황 신호: 반석 데이터에서 자동으로 잡힌 유행, 수의사가 등록한 국내·지역·농장 상황, 농장 특성 */
import { useCallback, useEffect, useState } from "react";
import { vaccinesApi } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { k, tr, useLang, useT } from "@/lib/i18n";
import type { SignalRow, SignalsData } from "@/lib/types";
import { fmtDate } from "./parts";

const SCOPE: Record<string, string> = { national: k("국내"), region: k("지역"), farm: k("농장") };
const KIND: Record<string, string> = { outbreak: k("유행·발생"), damage: k("피해 확인"), risk: k("위험 요인") };
type Draft = Omit<SignalRow, "id" | "farm" | "created_by" | "active">;

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function SignalSheet({ token, init, id, farms, onClose, onSaved }: { token: string; init: Draft; id?: number; farms: SignalsData["farms"]; onClose: () => void; onSaved: (m: string) => void }) {
  const t = useT();
  const [d, setD] = useState<Draft>(init);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });
  const save = async () => {
    setErr(null);
    try {
      await vaccinesApi.saveSignal(token, { ...d, to_date: d.to_date || null, note: d.note || null }, id);
      onSaved(t("상황 신호를 저장했습니다"));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="fl-sheet-bg" onClick={onClose}>
      <div className="fl-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{id ? t("상황 신호 고치기") : t("상황 신호 등록")}</h2>
        <p className="cs-muted">{t("부검·검사 데이터에 없는 정보(국내 발생 보도, 부화장 병력, 인근 농장 상황 등)를 적으면 추천에 반영됩니다.")}</p>
        <fieldset>
          <legend>{t("범위")}</legend>
          <div className="cs-chips">
            {(["national", "region", "farm"] as const).map((s) => (
              <button key={s} type="button" aria-pressed={d.scope === s} onClick={() => set({ scope: s })}>
                {t(SCOPE[s])}
              </button>
            ))}
          </div>
        </fieldset>
        {d.scope === "region" && (
          <label>
            {t("지역 (도 이름, 예: 충북)")}
            <input value={d.region ?? ""} onChange={(e) => set({ region: e.target.value })} />
          </label>
        )}
        {d.scope === "farm" && (
          <label>
            {t("농장")}
            <select value={d.farm_id ?? ""} onChange={(e) => set({ farm_id: Number(e.target.value) || null })}>
              <option value="">{t("고르세요")}</option>
              {farms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t("질병")}
          <select value={d.disease} onChange={(e) => set({ disease: e.target.value })}>
            {DISEASES.filter((x) => x.code !== "undetermined").map((x) => (
              <option key={x.code} value={x.code}>
                {tr(x.label)}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>{t("종류")}</legend>
          <div className="cs-chips">
            {(["outbreak", "damage", "risk"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={d.kind === k} onClick={() => set({ kind: k })}>
                {t(KIND[k])}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="sg-dates">
          <label>
            {t("시작일")}
            <input type="date" value={d.from_date} onChange={(e) => set({ from_date: e.target.value })} />
          </label>
          <label>
            {t("끝나는 날 (비우면 계속)")}
            <input type="date" value={d.to_date ?? ""} onChange={(e) => set({ to_date: e.target.value || null })} />
          </label>
        </div>
        <label>
          {t("메모 (출처·내용)")}
          <input value={d.note ?? ""} onChange={(e) => set({ note: e.target.value })} />
        </label>
        {err && <p className="warn warn-error">{err}</p>}
        <div className="cs-actions">
          {id && (
            <button
              type="button"
              className="cs-danger"
              onClick={async () => {
                await vaccinesApi.removeSignal(token, id);
                onSaved(t("상황 신호를 지웠습니다"));
              }}
            >
              {t("지우기")}
            </button>
          )}
          <span className="cs-spacer" />
          <button type="button" onClick={onClose}>
            {t("취소")}
          </button>
          <button type="button" className="cs-primary" onClick={save}>
            {t("저장")}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function Signals({ token, flash }: { token: string; flash: (m: string) => void }) {
  const t = useT();
  const lang = useLang();
  const [data, setData] = useState<SignalsData | null>(null);
  const [sheet, setSheet] = useState<{ init: Draft; id?: number } | null>(null);
  const [profiles, setProfiles] = useState<Record<number, string[]>>({});
  const reload = useCallback(() => {
    vaccinesApi.signals(token).then((d) => {
      setData(d);
      setProfiles(Object.fromEntries(d.farms.map((f) => [f.id, f.flags])));
    });
  }, [token]);
  useEffect(() => reload(), [reload, lang]);
  if (!data) return <p className="cs-muted">{t("불러오는 중")}</p>;
  const maxCount = Math.max(1, ...data.auto.map((a) => a.count));

  const toggleFlag = async (farmId: number, flag: string) => {
    const cur = profiles[farmId] ?? [];
    const next = cur.includes(flag) ? cur.filter((x) => x !== flag) : [...cur, flag];
    setProfiles({ ...profiles, [farmId]: next });
    try {
      await vaccinesApi.saveProfile(token, farmId, { flags: next, note: data.farms.find((f) => f.id === farmId)?.note ?? null });
    } catch {
      setProfiles({ ...profiles, [farmId]: cur });
    }
  };

  return (
    <div className="sg-wrap">
      <div className="sg-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>{t("반석 데이터에서 잡힌 발생")}</h2>
              <span className="cs-muted">{t("최근 {n}일 부검·검사 (자동, 추천에 바로 반영)", { n: data.lookback_days })}</span>
            </div>
            <a className="link-btn" href="/epidemic/">
              {t("최근 유행 질병 보기")}
            </a>
          </div>
          {data.auto.length === 0 ? (
            <p className="cs-empty">{t("최근 발생이 없습니다")}</p>
          ) : (
            <ul className="sg-auto">
              {data.auto.map((a) => (
                <li key={a.disease}>
                  <div className="sg-auto-top">
                    <strong>{label(DISEASES, a.disease)}</strong>
                    {a.trending && <span className="sg-trend">{t("유행")}</span>}
                    <span className="cs-spacer" />
                    <span className="sg-count">{t("{n}건", { n: a.count })}</span>
                  </div>
                  <div className="sg-bar">
                    <span style={{ width: `${(a.count / maxCount) * 100}%` }} />
                  </div>
                  <span className="cs-muted sg-sub">
                    {t("농장 {f}곳 · 확진 {c}건 · 마지막 {d}", { f: a.farms, c: a.confirmed, d: fmtDate(a.last) })}
                    {a.regions.length > 0 && ` · ${a.regions.map(([r, n]) => `${r} ${n}`).join(", ")}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>{t("수의사가 등록한 상황")}</h2>
              <span className="cs-muted">{t("국내 발생 보도, 부화장 병력, 인근 농장 상황 등")}</span>
            </div>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setSheet({ init: { scope: "national", region: null, farm_id: null, disease: "ib", kind: "outbreak", from_date: todayIso(), to_date: null, note: "" } })}
            >
              + {t("상황 등록")}
            </button>
          </div>
          {data.manual.length === 0 ? (
            <p className="cs-empty">{t("등록한 상황이 없습니다")}</p>
          ) : (
            <ul className="sg-manual">
              {data.manual.map((s) => (
                <li key={s.id} className={s.active ? "" : "is-off"}>
                  <button type="button" onClick={() => setSheet({ init: { ...s }, id: s.id })}>
                    <span className={`sg-scope sc-${s.scope}`}>{s.scope === "region" ? s.region : s.scope === "farm" ? s.farm : t("국내")}</span>
                    <strong>
                      {label(DISEASES, s.disease)} · {t(KIND[s.kind])}
                    </strong>
                    <span className="cs-muted">
                      {fmtDate(s.from_date)} ~ {s.to_date ? fmtDate(s.to_date) : t("계속")}
                      {s.active ? "" : ` · ${t("끝남")}`}
                    </span>
                    {s.note && <span className="sg-note">{s.note}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel sg-profiles">
        <div className="panel-head">
          <div>
            <h2>{t("농장 특성")}</h2>
            <span className="cs-muted">{t("누르면 바로 저장됩니다. 평사 육성 → 콕시듐, 인근 육계농장 → APV 강화처럼 추천 규칙에 쓰입니다.")}</span>
          </div>
        </div>
        <div className="sg-table-wrap">
          <table className="sg-table">
            <thead>
              <tr>
                <th>{t("농장")}</th>
                {data.flags.map((f) => (
                  <th key={f.code}>{f.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.farms.map((f) => (
                <tr key={f.id}>
                  <td>
                    <strong>{f.name}</strong>
                    <small>{f.region}</small>
                  </td>
                  {data.flags.map((fl) => {
                    const on = (profiles[f.id] ?? []).includes(fl.code);
                    return (
                      <td key={fl.code}>
                        <button type="button" className={`sg-flag${on ? " is-on" : ""}`} aria-pressed={on} aria-label={`${f.name} ${fl.label}`} onClick={() => toggleFlag(f.id, fl.code)}>
                          {on ? "✓" : ""}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {sheet && (
        <SignalSheet
          token={token}
          init={sheet.init}
          id={sheet.id}
          farms={data.farms}
          onClose={() => setSheet(null)}
          onSaved={(m) => {
            setSheet(null);
            flash(m);
            reload();
          }}
        />
      )}
    </div>
  );
}
