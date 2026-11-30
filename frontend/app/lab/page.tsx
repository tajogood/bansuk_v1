"use client";

import { Tip } from "@/components/help/Help";
import { useCallback, useEffect, useMemo, useState } from "react";
import LangToggle from "@/components/LangToggle";
import NotificationBell from "@/components/NotificationBell";
import TiterChart from "@/components/TiterChart";
import { ElisaEditor, PcrEditor } from "@/components/lab/Editors";
import ImageManager, { type Pending } from "@/components/lab/ImageManager";
import ImportDialog from "@/components/lab/ImportDialog";
import ReportSheet from "@/components/lab/ReportSheet";
import SpreadPanel from "@/components/lab/SpreadPanel";
import { casesApi, flocksApi, labApi, loadSession } from "@/lib/api";
import { DISEASES, label } from "@/lib/cases";
import { k, tr, useLang, useT } from "@/lib/i18n";
import { ANTIGENS, DEFAULT_ELISA, FORMS, LAB_KINDS, MAX_GROUP, antigenName, countsOf, formName, kindName, meanOf, opinionFor } from "@/lib/lab";
import type { LabBrief, LabDetail, LabForm, LabImageItem, LabIn, LabSampleRow, SeroRow, Session, TiterSeries } from "@/lib/types";
import "../cases.css";
import "../lab.css";

const BANSUK = new Set(["bansuk_vet", "bansuk_staff", "admin"]);
const GROUPS = Array.from({ length: MAX_GROUP + 1 }, (_, i) => i);

function todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

type Mode = { kind: "list" } | { kind: "view"; id: number } | { kind: "edit"; id: number | null; caseId: number | null; farmId: number | null };

function readMode(): Mode {
  const q = new URLSearchParams(window.location.search);
  if (q.get("id")) return { kind: "view", id: Number(q.get("id")) };
  if (q.get("edit")) return { kind: "edit", id: Number(q.get("edit")), caseId: null, farmId: null };
  if (q.get("new")) return { kind: "edit", id: null, caseId: Number(q.get("case")) || null, farmId: Number(q.get("farm")) || null };
  return { kind: "list" };
}

function Badge({ r }: { r: LabBrief }) {
  const t = useT();
  if (r.status === "draft") return <span className="lb-badge is-draft">{t("작성 중")}</span>;
  if (r.positive === true) return <span className="lb-badge is-pos">{t("양성")}</span>;
  if (r.positive === false) return <span className="lb-badge is-neg">{t("음성")}</span>;
  return null;
}

function whatOf(r: LabBrief): string {
  if (r.title) return r.title;
  if (r.kind === "serology") return r.antigens.map(antigenName).join(", ") || kindName(r.kind);
  return r.target || (r.disease ? label(DISEASES, r.disease) : kindName(r.kind));
}

// ---------------------------------------------------------------- 목록

function LabList({ session, isBansuk }: { session: Session; isBansuk: boolean }) {
  const t = useT();
  const lang = useLang();
  const [farmId, setFarmId] = useState<number | "">(session.farms.length === 1 ? session.farms[0].id : "");
  const [kind, setKind] = useState<string>("");
  const [items, setItems] = useState<LabBrief[] | null>(null);
  const [houses, setHouses] = useState<{ id: number; name: string }[]>([]);
  const [houseId, setHouseId] = useState<number | "">("");
  const [titers, setTiters] = useState<TiterSeries[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(() => {
    labApi
      .list(session.token, { farm_id: farmId || undefined, kind: kind || undefined })
      .then((r) => setItems(r.items))
      .catch((e) => setError(e.message));
  }, [session, farmId, kind]);
  useEffect(() => load(), [load, lang]);

  useEffect(() => {
    setHouses([]);
    setHouseId("");
    setTiters(null);
    if (!farmId) return;
    flocksApi
      .board(session.token, farmId)
      .then((b) => {
        setHouses(b.houses.map((h) => ({ id: h.id, name: h.name })));
      })
      .catch(() => {});
  }, [session, farmId]);
  useEffect(() => {
    if (!farmId || !houseId) return setTiters(null);
    labApi.titers(session.token, farmId, houseId).then((r) => setTiters(r.series)).catch((e) => setError(e.message));
  }, [session, farmId, houseId, lang]);

  const drafts = items?.filter((i) => i.status === "draft").length ?? 0;

  return (
    <div className="cs-body lb-body">
      {isBansuk && (
        <div className="lb-tools">
          <a className="cs-primary lb-btn" href={`/lab/?new=1${farmId ? `&farm=${farmId}` : ""}`}>
            {t("결과 입력")}
          </a>
          <button type="button" className="lb-btn" onClick={() => setImporting(true)}>
            {t("성적서 엑셀 올리기")}
          </button>
          <button type="button" className="link-btn" onClick={() => labApi.template(session.token).catch((e) => setError(e.message))}>
            {t("여러 건 한꺼번에 입력 양식 받기")}
          </button>
        </div>
      )}
      {isBansuk && (
        <p className="cs-muted lb-note">
          {t("ELISA 결과서, PCR(겔 사진), 실시간 PCR(Ct) 성적서 엑셀을 그대로 올리면 종류를 알아서 구분하고, 붙여 넣은 이미지까지 가져옵니다.")}
        </p>
      )}
      {importing && (
        <ImportDialog
          token={session.token}
          onClose={() => setImporting(false)}
          onDone={(m) => { setImporting(false); setMsg(m); load(); }}
        />
      )}
      {msg && <p className="warn">{msg}</p>}
      {error && <p className="warn warn-error">{error}</p>}

      <div className="lb-filters">
        {session.farms.length > 1 && (
          <select value={farmId} onChange={(e) => setFarmId(Number(e.target.value) || "")} aria-label={t("농장")}>
            <option value="">{t("전체 농장")}</option>
            {session.farms.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        )}
        <div className="lb-chips" role="radiogroup" aria-label={t("검사 종류")}>
          <button type="button" aria-pressed={kind === ""} onClick={() => setKind("")}>{t("전체")}</button>
          {LAB_KINDS.map((k) => (
            <button key={k.code} type="button" aria-pressed={kind === k.code} onClick={() => setKind(k.code)}>{t(k.label)}</button>
          ))}
        </div>
      </div>

      {farmId !== "" && houses.length > 0 && (
        <section className="cs-sec lb-trend">
          <div className="cs-sec-head">
            <h2>{t("항체가 추이")}<Tip term="titre_group" /></h2>
            <select value={houseId} onChange={(e) => setHouseId(Number(e.target.value) || "")} aria-label={t("계사")}>
              <option value="">{t("계사 고르기")}</option>
              {houses.map((h) => (
                <option key={h.id} value={h.id}>{h.name}</option>
              ))}
            </select>
          </div>
          {houseId === "" ? (
            <p className="cs-muted">{t("계사를 고르면 항원별 평균 역가군 변화를 보여 줍니다.")}</p>
          ) : titers === null ? (
            <p className="cs-muted">{t("불러오는 중")}</p>
          ) : (
            <>
              <TiterChart series={titers} />
              {farmId && houseId ? <SpreadPanel token={session.token} farmId={farmId} houseId={houseId} /> : null}
            </>
          )}
        </section>
      )}

      <section className="cs-sec">
        <div className="cs-sec-head">
          <h2>{t("검사 결과")}</h2>
          {isBansuk && drafts > 0 && <span className="cs-muted">{t("작성 중 {n}건", { n: drafts })}</span>}
        </div>
        {items === null ? (
          <p className="cs-muted">{t("불러오는 중")}</p>
        ) : items.length === 0 ? (
          <p className="cs-muted">{isBansuk ? t("검사 결과가 없습니다. '결과 입력'으로 시작하세요.") : t("아직 받은 검사 결과가 없습니다.")}</p>
        ) : (
          <ul className="lb-list">
            {items.map((r) => (
              <li key={r.id}>
                <a href={`/lab/?id=${r.id}`}>
                  <span className="lb-date">{r.sampled_on ?? "—"}</span>
                  <span className="lb-main">
                    <strong>{whatOf(r)}</strong>
                    <small>
                      {[session.farms.length > 1 ? r.farm : "", r.house_label || r.house, r.age_days !== null ? t("{d}일령", { d: r.age_days }) : "", r.form ? formName(r.form) : kindName(r.kind), r.report_no].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                  <Badge r={r} />
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- 결과 보기

function LabView({ session, id }: { session: Session; id: number }) {
  const t = useT();
  const lang = useLang();
  const [d, setD] = useState<LabDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    labApi.get(session.token, id).then(setD).catch((e) => setError(e.message));
  }, [session, id, lang]);
  const act = async (fn: () => Promise<LabDetail>) => {
    setBusy(true);
    setError(null);
    try {
      setD(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (error && !d) return <div className="cs-body"><p className="warn warn-error">{error}</p></div>;
  if (!d) return <div className="cs-body"><p className="cs-muted">{t("불러오는 중")}</p></div>;
  return (
    <div className="cs-body lb-body lr-body">
      <div className="lr-topbar">
        <Badge r={d} />
        {d.source === "import" && d.file_name && <span className="cs-muted">{t("엑셀에서 가져옴: {f}", { f: d.file_name })}{d.sheet ? ` · ${d.sheet}` : ""}</span>}
        <span className="cs-spacer" />
        {d.has_file && (
          <button type="button" className="link-btn" onClick={() => labApi.file(session.token, d.id, d.file_name ?? "report.xlsx").catch((e) => setError(e.message))}>
            {t("원본 엑셀 받기")}
          </button>
        )}
        <button type="button" className="lb-btn" onClick={() => window.print()}>{t("인쇄 · PDF")}</button>
      </div>

      <ReportSheet d={d} />

      {d.kind === "serology" && d.house_id && (
        <section className="cs-sec lr-spread">
          <h2>{t("이 계사의 항체가 흐름 (앞·뒤)")}</h2>
          <SpreadPanel token={session.token} farmId={d.farm_id} houseId={d.house_id} highlight={d.sampled_on} />
          <p className="cs-muted lb-note">{t("같은 계사의 다른 채혈 결과와 이어서 봅니다. 앞·뒤를 나눠 채혈한 결과가 있어야 앞·뒤 선이 나옵니다.")}</p>
        </section>
      )}

      {d.case && (
        <section className="cs-sec lr-noprint">
          <h2>{t("부검 건")}</h2>
          <p>
            <a href={`/cases/?id=${d.case.id}`}>{t("이 검사를 의뢰한 부검 건 보기")}</a>
          </p>
          {d.case.suspected.length > 0 && (
            <p className="cs-muted">{t("의심 질병")}: {d.case.suspected.map((c) => label(DISEASES, c)).join(", ")}</p>
          )}
          <p>
            <strong>{t("최종 진단")}</strong>: {d.case.final_diagnosis || t("아직 적지 않았습니다 (부검 결과 화면에서 적습니다)")}
          </p>
        </section>
      )}

      {error && <p className="warn warn-error">{error}</p>}
      {d.can_edit && (
        <div className="cs-actions lb-actions lr-noprint">
          {d.status === "draft" ? (
            <>
              <button type="button" className="cs-danger" disabled={busy} onClick={async () => {
                if (!window.confirm(tr("이 검사 결과를 지울까요?"))) return;
                await labApi.remove(session.token, d.id).then(() => (window.location.href = "/lab/")).catch((e) => setError(e.message));
              }}>
                {t("지우기")}
              </button>
              <a className="lb-btn" href={`/lab/?edit=${d.id}`}>{t("고치기")}</a>
              <button type="button" className="cs-primary" disabled={busy} onClick={() => act(() => labApi.issue(session.token, d.id))}>
                {t("발행하고 농장에 알리기")}
              </button>
            </>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={() => act(() => labApi.unissue(session.token, d.id))}>
                {t("발행 취소")}
              </button>
              <a className="lb-btn" href={`/lab/?edit=${d.id}`}>{t("고치기")}</a>
            </>
          )}
        </div>
      )}
      {d.can_edit && d.status === "issued" && <p className="cs-muted lb-note lr-noprint">{t("발행한 결과를 고치면 농장에 '수정됨' 알림이 갑니다.")}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- 입력·고치기

const PCR_DEFAULT: LabSampleRow[] = [
  { sample: k("양성 대조"), result: "positive", control: true },
  { sample: k("음성 대조"), result: "negative", control: true },
  { sample: "", result: "negative", control: false },
];

const FORM_DEFAULTS: Record<LabForm, Partial<LabIn>> = {
  gel: { kind: "pcr", method: "PCR" },
  qpcr: { kind: "pcr", method: "Real time PCR" },
  elisa: { kind: "serology", method: "ELISA" },
  sero_table: { kind: "serology", method: "HI" },
  other: { kind: "other", method: null },
};

function emptyIn(farmId: number, caseId: number | null): LabIn {
  return {
    kind: "pcr", form: "gel", farm_id: farmId, house_id: null, case_id: caseId, report_no: null, requester: null, requested_on: todayLocal(),
    sampled_on: todayLocal(), age_days: null, method: "PCR", target: null, disease: null, opinion: null, title: null,
    issued_on: null, placed_on: null, head_count: null, status_note: null, farm_label: null, house_label: null, elisa: null,
    samples: PCR_DEFAULT.map((s) => ({ ...s, sample: tr(s.sample) })), sero: [],
  };
}

function SeroEditor({ rows, onChange }: { rows: SeroRow[]; onChange: (r: SeroRow[]) => void }) {
  const t = useT();
  const set = (i: number, p: Partial<SeroRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="lb-sero-edit">
      {rows.map((r, i) => {
        const n = r.counts.reduce((a, b) => a + (b || 0), 0);
        return (
          <fieldset key={i} className="cs-finding">
            <div className="lb-row">
              <select value={r.antigen} onChange={(e) => set(i, { antigen: e.target.value })} aria-label={t("항원")}>
                {ANTIGENS.map((a) => (
                  <option key={a.code} value={a.code}>{t(a.label)}</option>
                ))}
              </select>
              <input value={r.layer ?? r.group_label ?? ""} placeholder={t("층·구획 (예: 1층, 1호차)")} onChange={(e) => set(i, { layer: e.target.value || null, group_label: null })} aria-label={t("층·구획")} />
              <div className="lb-seg lr-posseg" role="radiogroup" aria-label={t("위치")}>
                {([[null, t("전체")], ["front", t("앞")], ["back", t("뒤")]] as const).map(([v, lab]) => (
                  <button key={String(v)} type="button" aria-pressed={(r.position ?? null) === v} className={v === "back" ? "is-back" : ""} onClick={() => set(i, { position: v, group_label: null })}>{lab}</button>
                ))}
              </div>
              <button type="button" className="link-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))}>{t("빼기")}</button>
            </div>
            <div className="lb-scroll">
              <div className="lb-counts" role="group" aria-label={t("역가군별 마리 수")}>
                {GROUPS.map((g) => (
                  <label key={g}>
                    <span>{g}</span>
                    <input
                      inputMode="numeric"
                      value={r.counts[g] || ""}
                      onChange={(e) => {
                        const c = [...r.counts];
                        while (c.length <= g) c.push(0);
                        c[g] = Number(e.target.value.replace(/\D/g, "")) || 0;
                        set(i, { counts: c });
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
            <p className="cs-muted">{t("시료 {n}수, 평균 {m}", { n, m: meanOf(r.counts) ?? "—" })}</p>
          </fieldset>
        );
      })}
      <div className="lr-edit-actions">
        <button type="button" onClick={() => onChange([...rows, { antigen: rows[rows.length - 1]?.antigen ?? "nd_hi", group_label: null, counts: [] }])}>
          + {t("항원 줄 추가")}
        </button>
        <button type="button" onClick={() => {
          const a = rows[rows.length - 1]?.antigen ?? "nd_hi";
          const add = (["1층", "2층"] as const).flatMap((l) => (["front", "back"] as const).map((p) => ({ antigen: a, group_label: null, layer: l, position: p, counts: [] as number[] })));
          onChange([...rows.filter((r) => r.counts.some((c) => c)), ...add]);
        }}>
          + {t("1층·2층 × 앞·뒤 4줄")}
        </button>
        <span className="cs-muted">{t("분홍 줄(계사 뒤쪽)은 '뒤', 흰 줄(앞쪽)은 '앞'으로 고르세요.")}</span>
      </div>
    </div>
  );
}

function LabEdit({ session, id, caseId, farmId }: { session: Session; id: number | null; caseId: number | null; farmId: number | null }) {
  const t = useT();
  const [b, setB] = useState<LabIn | null>(null);
  const [images, setImages] = useState<LabImageItem[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [antigen, setAntigen] = useState("ms_elisa");
  const [houses, setHouses] = useState<{ id: number; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (id) {
      labApi
        .get(session.token, id)
        .then((d) => {
          setImages(d.images);
          if (d.sero[0]) setAntigen(d.sero[0].antigen);
          setB({
            kind: d.kind, form: d.form ?? (d.kind === "serology" ? "sero_table" : "gel"), farm_id: d.farm_id, house_id: d.house_id, case_id: d.case_id,
            report_no: d.report_no, requester: d.requester, requested_on: d.requested_on, sampled_on: d.sampled_on, age_days: d.age_days,
            method: d.method, target: d.target, disease: d.disease, opinion: d.opinion, title: d.title, issued_on: d.issued_on,
            placed_on: d.placed_on, head_count: d.head_count, status_note: d.status_note, farm_label: d.farm_label, house_label: d.house_label,
            elisa: d.elisa, samples: d.samples, sero: d.sero,
          });
        })
        .catch((e) => setError(e.message));
    } else {
      const f = farmId ?? session.farms[0]?.id;
      if (f) setB(emptyIn(f, caseId));
      if (caseId) {
        // 부검 건에서 왔으면 농장·계사를 맞춘다
        casesApi.get(session.token, caseId).then((c) => setB((p) => (p ? { ...p, farm_id: c.farm?.id ?? p.farm_id, house_id: c.house?.id ?? null } : p))).catch(() => {});
      }
    }
  }, [session, id, caseId, farmId]);

  useEffect(() => {
    if (!b?.farm_id) return;
    flocksApi.board(session.token, b.farm_id).then((r) => setHouses(r.houses.map((h) => ({ id: h.id, name: h.name })))).catch(() => setHouses([]));
  }, [session, b?.farm_id]);

  const set = (p: Partial<LabIn>) => setB((x) => (x ? { ...x, ...p } : x));
  const setForm = (f: LabForm) => {
    if (!b) return;
    const base = FORM_DEFAULTS[f];
    const p: Partial<LabIn> = { form: f, kind: base.kind, method: b.method && b.form && FORM_DEFAULTS[b.form].method !== b.method ? b.method : base.method ?? null };
    if (f === "elisa") {
      p.elisa = b.elisa ?? { ...DEFAULT_ELISA, ranges: DEFAULT_ELISA.ranges.map((r) => [...r]) };
      p.samples = b.form === "elisa" && b.samples.length ? b.samples : Array.from({ length: 8 }, (_, i) => ({ sample: String(i + 1), result: "na" as const, control: false }));
    } else if (f === "sero_table") {
      p.sero = b.sero.length ? b.sero : [{ antigen: "nd_hi", group_label: null, counts: [] }];
    } else if (b.form === "elisa" || b.form === "sero_table" || !b.samples.length) {
      p.samples = PCR_DEFAULT.map((x) => ({ ...x, sample: tr(x.sample) }));
    }
    set(p);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      const form = b.form ?? "gel";
      const samples = form === "sero_table" ? [] : b.samples.filter((s) => s.sample.trim() || s.od != null || s.titer != null);
      const sero = form === "elisa" ? [{ antigen, group_label: null, counts: countsOf(samples) }] : form === "sero_table" ? b.sero : [];
      const body: LabIn = { ...b, samples, sero, elisa: form === "elisa" ? b.elisa : null };
      const saved = id ? await labApi.update(session.token, id, body) : await labApi.create(session.token, body);
      // 저장 전에 모아 둔 이미지를 종류별로 올린다
      const byKind = new Map<string, File[]>();
      pending.forEach((p) => byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p.file]));
      for (const [kind, files] of byKind) await labApi.addImages(session.token, saved.id, files, kind);
      window.location.href = `/lab/?id=${saved.id}`;
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (!b) return <div className="cs-body">{error ? <p className="warn warn-error">{error}</p> : <p className="cs-muted">{t("불러오는 중")}</p>}</div>;
  const form = b.form ?? "gel";
  const imgKind = form === "qpcr" ? "amp" : form === "gel" ? "gel" : form === "elisa" ? "chart" : "photo";
  return (
    <form className="cs-body lb-body lb-form" onSubmit={submit}>
      <section className="cs-sec">
        <h2>{t("성적서 종류")}</h2>
        <div className="lr-forms" role="radiogroup" aria-label={t("성적서 종류")}>
          {FORMS.map((f) => (
            <button key={f.code} type="button" role="radio" aria-checked={form === f.code} onClick={() => setForm(f.code)}>
              <b>{t(f.label)}</b>
              <small>{t(f.hint)}</small>
            </button>
          ))}
        </div>
        {b.case_id && <p className="cs-muted">{t("부검 건 #{id}에서 의뢰한 검사로 연결됩니다.", { id: b.case_id })}</p>}
      </section>

      <section className="cs-sec">
        <h2>{t("성적서 정보")}</h2>
        <div className="lb-grid">
          <label className="lr-span2">
            {t("성적서 제목")}
            <input value={b.title ?? ""} placeholder={form === "elisa" ? "MS ELISA 검사 결과서" : form === "qpcr" ? "AIV qPCR" : "APV PCR"} onChange={(e) => set({ title: e.target.value || null })} />
          </label>
          <label>
            {t("접수번호")}
            <input value={b.report_no ?? ""} placeholder="BS26-PCR-0045" onChange={(e) => set({ report_no: e.target.value || null })} />
          </label>
          <label>
            {t("발행일자 (비우면 발행할 때)")}
            <input type="date" value={b.issued_on ?? ""} onChange={(e) => set({ issued_on: e.target.value || null })} />
          </label>
          <label>
            {t("의뢰자")}
            <input value={b.requester ?? ""} onChange={(e) => set({ requester: e.target.value || null })} />
          </label>
          <label>
            {t("농장")}
            <select value={b.farm_id} disabled={!!b.case_id} onChange={(e) => set({ farm_id: Number(e.target.value), house_id: null })}>
              {session.farms.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </label>
          <label>
            {t("계사")}
            <select value={b.house_id ?? ""} onChange={(e) => set({ house_id: Number(e.target.value) || null })}>
              <option value="">{t("선택 안 함")}</option>
              {houses.map((h) => (
                <option key={h.id} value={h.id}>{h.name}</option>
              ))}
            </select>
          </label>
          <label>
            {t("계사명 (성적서 표기, 선택)")}<Tip text={t("등록된 계사 이름과 다르게 적을 때 (예: 3동-1호차(봉산부화장)). 성적서에는 이 이름이 나옵니다.")} />
            <input value={b.house_label ?? ""} placeholder={houses.find((h) => h.id === b.house_id)?.name ?? ""} onChange={(e) => set({ house_label: e.target.value || null })} />
          </label>
          <label>
            {t("입추일")}
            <input type="date" value={b.placed_on ?? ""} onChange={(e) => set({ placed_on: e.target.value || null })} />
          </label>
          <label>
            {t("일령 (비우면 계군에서 계산)")}
            <input inputMode="numeric" value={b.age_days ?? ""} onChange={(e) => set({ age_days: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) })} />
          </label>
          <label>
            {t("의뢰일")}
            <input type="date" value={b.requested_on ?? ""} onChange={(e) => set({ requested_on: e.target.value || null })} />
          </label>
          <label>
            {t("시료채취일")}
            <input type="date" value={b.sampled_on ?? ""} onChange={(e) => set({ sampled_on: e.target.value || null })} />
          </label>
          {(form === "elisa" || form === "sero_table") && (
            <label>
              {t("사육두수")}
              <input inputMode="numeric" value={b.head_count ?? ""} onChange={(e) => set({ head_count: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) })} />
            </label>
          )}
          <label>
            {t("검사방법")}
            <input value={b.method ?? ""} placeholder="PCR, RT-PCR, ELISA" onChange={(e) => set({ method: e.target.value || null })} />
          </label>
          <label>
            {form === "elisa" ? t("검사내역") : t("검사질병")}
            <input value={b.target ?? ""} placeholder={form === "elisa" ? "MS (마이코플라즈마 시노비애 감염증)" : "APV (115 bp)"} onChange={(e) => set({ target: e.target.value || null })} />
          </label>
          <label>
            {t("질병 (유행 질병 집계용)")}
            <select value={b.disease ?? ""} onChange={(e) => set({ disease: e.target.value || null })}>
              <option value="">{t("선택 안 함")}</option>
              {DISEASES.map((x) => (
                <option key={x.code} value={x.code}>{t(x.label)}</option>
              ))}
            </select>
          </label>
          {(form === "elisa" || form === "sero_table") && (
            <label className="lr-span2">
              {t("현황 (선택)")}
              <input value={b.status_note ?? ""} onChange={(e) => set({ status_note: e.target.value || null })} />
            </label>
          )}
        </div>
      </section>

      <section className="cs-sec">
        <h2>{t("검사 이미지")}</h2>
        <ImageManager
          token={session.token}
          labId={id}
          images={images}
          onSaved={(d) => setImages(d.images)}
          pending={pending}
          setPending={setPending}
          defaultKind={imgKind}
        />
      </section>

      <section className="cs-sec">
        <h2>
          {form === "elisa" ? t("시료별 ELISA 결과") : form === "sero_table" ? t("항원별 역가군 분포") : t("시료별 결과")}
          {(form === "elisa" || form === "sero_table") && <Tip term="titre_group" />}
        </h2>
        {form === "elisa" ? (
          <ElisaEditor
            rows={b.samples}
            spec={b.elisa ?? DEFAULT_ELISA}
            antigen={antigen}
            onRows={(samples) => set({ samples })}
            onSpec={(elisa) => set({ elisa })}
            onAntigen={setAntigen}
          />
        ) : form === "sero_table" ? (
          <SeroEditor rows={b.sero} onChange={(sero) => set({ sero })} />
        ) : (
          <PcrEditor rows={b.samples} ct={form === "qpcr"} onChange={(samples) => set({ samples })} />
        )}
      </section>

      <section className="cs-sec">
        <label className="lb-block">
          <span className="lr-op-head">
            {t("검사소견 (농장에 보임)")}
            {form !== "elisa" && form !== "sero_table" && (
              <button type="button" className="link-btn" onClick={() => set({ opinion: opinionFor(b.target, b.samples) })}>
                {t("결과로 문구 만들기")}
              </button>
            )}
          </span>
          <textarea rows={3} value={b.opinion ?? ""} onChange={(e) => set({ opinion: e.target.value || null })} />
        </label>
      </section>

      {error && <p className="warn warn-error">{error}</p>}
      <div className="cs-actions lb-actions">
        <a className="lb-btn" href={id ? `/lab/?id=${id}` : "/lab/"}>{t("취소")}</a>
        <button type="submit" className="cs-primary" disabled={busy}>
          {busy ? t("저장 중") : t("저장 (작성 중으로)")}
        </button>
      </div>
      <p className="cs-muted lb-note">{t("저장해도 농장에는 아직 안 보입니다. 결과 화면에서 '발행'하면 농장에 알림이 갑니다.")}</p>
    </form>
  );
}

// ---------------------------------------------------------------- 페이지

export default function LabPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  useEffect(() => {
    setSession(loadSession());
    setMode(readMode());
  }, []);
  const isBansuk = useMemo(() => !!session && BANSUK.has(session.user.role), [session]);
  if (!session || !mode)
    return session === null && mode ? (
      <main className="cs-wrap"><p className="cs-pad">{t("로그인이 필요합니다.")} <a href="/">{t("로그인하기")}</a></p></main>
    ) : null;
  const back = mode.kind === "list" ? { href: "/", label: t("처음 화면") } : { href: "/lab/", label: t("검사 결과") };
  const title = mode.kind === "edit" ? (mode.id ? t("검사 결과 고치기") : t("검사 결과 입력")) : t("질병 검사 결과");
  return (
    <main className="cs-wrap">
      <header className="cs-head">
        <a href={back.href} className="cs-back">‹ {back.label}</a>
        <h1>{title}</h1>
        <span className="cs-spacer" />
        <a href="/epidemic/" className="lb-head-link">{t("최근 유행 질병")}</a>
        <LangToggle />
        <NotificationBell token={session.token} />
      </header>
      {mode.kind === "list" && <LabList session={session} isBansuk={isBansuk} />}
      {mode.kind === "view" && <LabView session={session} id={mode.id} />}
      {mode.kind === "edit" &&
        (isBansuk ? (
          <LabEdit session={session} id={mode.id} caseId={mode.caseId} farmId={mode.farmId} />
        ) : (
          <div className="cs-body"><p className="cs-muted">{t("검사 결과 입력은 반석 계정에서 할 수 있습니다.")}</p></div>
        ))}
    </main>
  );
}
