"use client";

/* 의뢰처·과제·검사 소요일: 농장이 아닌 의뢰처(연구기관·회사·부화장·개인)와 정부과제 등은 언제든 새로 만든다.
   검사 소요일은 완료 예정일 계산에 쓴다 (정하지 않은 검사는 예정일이 없고 '검사 대기'로 보인다). */
import { useCallback, useEffect, useState } from "react";
import { labDeskApi, loadSession } from "@/lib/api";
import { k, useLang, useT } from "@/lib/i18n";
import { LAB_KINDS } from "@/lib/lab";
import { CLIENT_KINDS, SIDO } from "@/lib/labdesk";
import { ReportFooter } from "@/components/lab/ReportSheet";
import type { LabClientRow, LabKind, LabLetterhead, LabNumbering, LabProjectRow, LabTurnaroundRow, Session } from "@/lib/types";
import "../desk.css";
import "../lab.css";
import NeedLogin from "@/components/NeedLogin";

type Tab = "clients" | "projects" | "turnaround" | "letterhead";

const blankClient = (): Partial<LabClientRow> => ({ name: "", kind: "institute", contact: "", phone: "", email: "", sido: "", sigungu: "", address: "", note: "", active: true, aliases: [] });
const blankProject = (): Partial<LabProjectRow> => ({ name: "", code: "", client_id: null, starts_on: null, ends_on: null, manager: "", note: "", active: true });

function Clients({ token }: { token: string }) {
  const t = useT();
  const lang = useLang();
  const [rows, setRows] = useState<LabClientRow[] | null>(null);
  const [can, setCan] = useState(false);
  const [edit, setEdit] = useState<{ id: number | null; v: Partial<LabClientRow> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => labDeskApi.clients(token).then((r) => { setRows(r.items); setCan(r.can_edit); }).catch((e) => setErr(e.message)), [token]);
  useEffect(() => { load(); }, [load, lang]);
  const save = async () => {
    if (!edit) return;
    setErr(null);
    try {
      const v = edit.v;
      await labDeskApi.saveClient(token, edit.id, { ...v, aliases: (v.aliases ?? []).filter(Boolean) });
      setEdit(null);
      load();
    } catch (e) { setErr((e as Error).message); }
  };
  const set = (p: Partial<LabClientRow>) => setEdit((e) => (e ? { ...e, v: { ...e.v, ...p } } : e));
  return (
    <section className="panel">
      <div className="panel-head">
        <div><h2>{t("의뢰처")}</h2><p className="muted-s">{t("농장이 아닌 의뢰처입니다. 농장은 처음 의뢰할 때 접수 화면에서 '검사만 농장'으로 등록됩니다.")}</p></div>
        {can && !edit && <button type="button" className="btn-primary" onClick={() => setEdit({ id: null, v: blankClient() })}>+ {t("새 의뢰처")}</button>}
      </div>
      {edit && (
        <div className="ct-form">
          <label>{t("이름")}<input autoFocus value={edit.v.name ?? ""} onChange={(e) => set({ name: e.target.value })} /></label>
          <label>{t("구분")}
            <select value={edit.v.kind} onChange={(e) => set({ kind: e.target.value as LabClientRow["kind"] })}>
              {CLIENT_KINDS.map((c) => <option key={c.code} value={c.code}>{t(c.label)}</option>)}
            </select>
          </label>
          <label>{t("담당자")}<input value={edit.v.contact ?? ""} onChange={(e) => set({ contact: e.target.value })} /></label>
          <label>{t("연락처")}<input value={edit.v.phone ?? ""} onChange={(e) => set({ phone: e.target.value })} /></label>
          <label>{t("이메일 (성적서 보낼 곳)")}<input type="email" value={edit.v.email ?? ""} onChange={(e) => set({ email: e.target.value })} /></label>
          <label>{t("시도")}
            <select value={edit.v.sido ?? ""} onChange={(e) => set({ sido: e.target.value })}>
              <option value="">{t("모름")}</option>
              {SIDO.map((s) => <option key={s} value={s}>{t(s)}</option>)}
            </select>
          </label>
          <label>{t("시군구")}<input value={edit.v.sigungu ?? ""} onChange={(e) => set({ sigungu: e.target.value })} /></label>
          <label className="ct-span3">{t("다르게 적힌 이름 (쉼표로 구분)")}
            <input value={(edit.v.aliases ?? []).join(", ")} placeholder={t("예전 성적서에 다르게 적힌 이름")} onChange={(e) => set({ aliases: e.target.value.split(/[,，]/).map((x) => x.trim()) })} />
          </label>
          <label className="ct-span3">{t("메모")}<input value={edit.v.note ?? ""} onChange={(e) => set({ note: e.target.value })} /></label>
          <div className="ct-actions">
            {err && <span className="bh-err">{err}</span>}
            {edit.id && (
              <label className="dk-inline"><input type="checkbox" checked={edit.v.active !== false} onChange={(e) => set({ active: e.target.checked })} />{t("사용 중")}</label>
            )}
            <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>{t("취소")}</button>
            <button type="button" className="btn-primary" onClick={save}>{t("저장")}</button>
          </div>
        </div>
      )}
      {rows === null ? <div className="bh-skeleton" style={{ height: 160 }} /> : rows.length === 0 ? (
        <p className="muted-s">{t("등록된 의뢰처가 없습니다. 연구기관·회사·부화장처럼 농장이 아닌 곳에서 검사를 맡기면 등록하세요.")}</p>
      ) : (
        <table className="ct-table">
          <thead><tr><th>{t("이름")}</th><th>{t("구분")}</th><th>{t("담당·연락처")}</th><th>{t("지역")}</th><th>{t("성적서")}</th><th /></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className={c.active === false ? "is-off" : ""}>
                <td><b>{c.name}</b>{c.aliases && c.aliases.length > 0 && <small>{c.aliases.join(", ")}</small>}</td>
                <td>{t(CLIENT_KINDS.find((k) => k.code === c.kind)?.label ?? c.kind)}</td>
                <td>{[c.contact, c.phone].filter(Boolean).join(" · ")}{c.email && <small>{c.email}</small>}</td>
                <td>{[c.sido, c.sigungu].filter(Boolean).join(" ")}</td>
                <td><a href={`/lab/?client=${c.id}`}>{t("{n}건", { n: c.reports ?? 0 })}</a></td>
                <td>{can && <button type="button" className="link-btn" onClick={() => setEdit({ id: c.id, v: { ...c } })}>{t("고치기")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {err && !edit && <p className="bh-err">{err}</p>}
    </section>
  );
}

function Projects({ token }: { token: string }) {
  const t = useT();
  const lang = useLang();
  const [rows, setRows] = useState<LabProjectRow[] | null>(null);
  const [clients, setClients] = useState<LabClientRow[]>([]);
  const [can, setCan] = useState(false);
  const [edit, setEdit] = useState<{ id: number | null; v: Partial<LabProjectRow> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => labDeskApi.projects(token).then((r) => { setRows(r.items); setCan(r.can_edit); }).catch((e) => setErr(e.message)), [token]);
  useEffect(() => { load(); labDeskApi.clients(token).then((r) => setClients(r.items)).catch(() => {}); }, [load, token, lang]);
  const set = (p: Partial<LabProjectRow>) => setEdit((e) => (e ? { ...e, v: { ...e.v, ...p } } : e));
  const save = async () => {
    if (!edit) return;
    setErr(null);
    try { await labDeskApi.saveProject(token, edit.id, edit.v); setEdit(null); load(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <section className="panel">
      <div className="panel-head">
        <div><h2>{t("과제")}</h2><p className="muted-s">{t("정부과제·연구 용역처럼 묶어 볼 검사입니다. 접수할 때 과제를 고르면 성적서가 과제별로 모입니다.")}</p></div>
        {can && !edit && <button type="button" className="btn-primary" onClick={() => setEdit({ id: null, v: blankProject() })}>+ {t("새 과제")}</button>}
      </div>
      {edit && (
        <div className="ct-form">
          <label className="ct-span3">{t("과제 이름")}<input autoFocus value={edit.v.name ?? ""} onChange={(e) => set({ name: e.target.value })} /></label>
          <label>{t("과제번호")}<input value={edit.v.code ?? ""} onChange={(e) => set({ code: e.target.value })} /></label>
          <label>{t("발주·주관 기관")}
            <select value={edit.v.client_id ?? ""} onChange={(e) => set({ client_id: Number(e.target.value) || null })}>
              <option value="">{t("없음")}</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>{t("책임자")}<input value={edit.v.manager ?? ""} onChange={(e) => set({ manager: e.target.value })} /></label>
          <label>{t("시작")}<input type="date" value={edit.v.starts_on ?? ""} onChange={(e) => set({ starts_on: e.target.value || null })} /></label>
          <label>{t("끝")}<input type="date" value={edit.v.ends_on ?? ""} onChange={(e) => set({ ends_on: e.target.value || null })} /></label>
          <label>{t("메모")}<input value={edit.v.note ?? ""} onChange={(e) => set({ note: e.target.value })} /></label>
          <div className="ct-actions">
            {err && <span className="bh-err">{err}</span>}
            {edit.id && <label className="dk-inline"><input type="checkbox" checked={edit.v.active !== false} onChange={(e) => set({ active: e.target.checked })} />{t("진행 중")}</label>}
            <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>{t("취소")}</button>
            <button type="button" className="btn-primary" onClick={save}>{t("저장")}</button>
          </div>
        </div>
      )}
      {rows === null ? <div className="bh-skeleton" style={{ height: 160 }} /> : rows.length === 0 ? (
        <p className="muted-s">{t("등록된 과제가 없습니다.")}</p>
      ) : (
        <table className="ct-table">
          <thead><tr><th>{t("과제")}</th><th>{t("기관")}</th><th>{t("기간")}</th><th>{t("책임자")}</th><th>{t("성적서")}</th><th /></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className={p.active ? "" : "is-off"}>
                <td><b>{p.name}</b>{p.code && <small>{p.code}</small>}</td>
                <td>{p.client ?? ""}</td>
                <td>{[p.starts_on, p.ends_on].filter(Boolean).join(" ~ ")}</td>
                <td>{p.manager ?? ""}</td>
                <td><a href={`/lab/?project=${p.id}`}>{t("{n}건", { n: p.reports })}</a></td>
                <td>{can && <button type="button" className="link-btn" onClick={() => setEdit({ id: p.id, v: { ...p } })}>{t("고치기")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {err && !edit && <p className="bh-err">{err}</p>}
    </section>
  );
}

function Turnaround({ token }: { token: string }) {
  const t = useT();
  const [rows, setRows] = useState<LabTurnaroundRow[] | null>(null);
  const [can, setCan] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { labDeskApi.turnaround(token).then((r) => { setRows(r.items); setCan(r.can_edit); }).catch((e) => setErr(e.message)); }, [token]);
  const set = (i: number, p: Partial<LabTurnaroundRow>) => setRows((r) => (r ? r.map((x, j) => (j === i ? { ...x, ...p } : x)) : r));
  const save = async () => {
    if (!rows) return;
    setErr(null);
    setMsg(null);
    try {
      const r = await labDeskApi.saveTurnaround(token, rows.filter((x) => x.days >= 0));
      setRows(r.items);
      setMsg(t("저장했습니다. 끝나지 않은 접수의 예정일도 다시 계산했습니다 (직접 정한 날짜는 그대로)."));
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{t("검사 소요일")}</h2>
          <p className="muted-s">{t("접수일에 이 일수를 더해 완료 예정일을 정합니다. 검사 항목을 적으면 그 이름이 들어간 검사에만, 비우면 그 분야 전체에 씁니다. 정하지 않은 검사는 예정일 없이 '검사 대기'로 보입니다.")}</p>
        </div>
      </div>
      {rows === null ? <div className="bh-skeleton" style={{ height: 120 }} /> : (
        <div className="ct-ta" role="table" aria-label={t("검사 소요일")}>
          <span className="ct-ta-head">{t("분야")}</span><span className="ct-ta-head">{t("검사 항목 (비우면 분야 전체)")}</span><span className="ct-ta-head">{t("소요일")}</span><span />
          {rows.map((r, i) => (
            <div key={i} style={{ display: "contents" }}>
              <select value={r.kind} disabled={!can} onChange={(e) => set(i, { kind: e.target.value as LabKind })} aria-label={t("분야")}>
                {LAB_KINDS.map((l) => <option key={l.code} value={l.code}>{t(l.label)}</option>)}
              </select>
              <input value={r.target ?? ""} disabled={!can} placeholder={t("분야 전체")} onChange={(e) => set(i, { target: e.target.value || null })} aria-label={t("검사 항목")} />
              <span className="dk-inline"><input type="number" min={0} max={365} value={r.days} disabled={!can} onChange={(e) => set(i, { days: Math.max(0, Number(e.target.value) || 0) })} aria-label={t("소요일")} />{t("일")}</span>
              {can ? <button type="button" className="dk-x" aria-label={t("빼기")} onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button> : <span />}
            </div>
          ))}
        </div>
      )}
      {can && rows && (
        <div className="cs-actions" style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" className="btn-ghost" onClick={() => setRows([...rows, { kind: "pcr", target: null, days: 2 }])}>+ {t("줄 추가")}</button>
          <span className="cs-spacer" style={{ flex: 1 }} />
          {msg && <span className="muted-s">{msg}</span>}
          <button type="button" className="btn-primary" onClick={save}>{t("저장")}</button>
        </div>
      )}
      {!can && <p className="muted-s">{t("소요일은 대표·운영팀장이 정합니다. 개별 접수의 예정일은 접수함에서 바꿀 수 있습니다.")}</p>}
      {err && <p className="bh-err">{err}</p>}
    </section>
  );
}

const NO_FIELDS: { k: keyof LabNumbering; label: string }[] = [
  { k: "prefix", label: k("기관 약자") }, { k: "pcr", label: k("PCR·실시간 PCR") }, { k: "serology", label: k("ELISA·혈청 분포") }, { k: "culture", label: k("세균") }, { k: "other", label: k("기타") },
];

/** 접수번호 규칙: 기관 약자 + 연도 + 분야 + 네 자리. 분야별로 해마다 1번부터 */
function Numbering({ token }: { token: string }) {
  const t = useT();
  const [v, setV] = useState<LabNumbering | null>(null);
  const [next, setNext] = useState<Record<LabKind, string> | null>(null);
  const [can, setCan] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const take = (r: LabNumbering & { next: Record<LabKind, string>; can_edit: boolean }) => {
    setV({ prefix: r.prefix, pcr: r.pcr, serology: r.serology, culture: r.culture, other: r.other }); setNext(r.next); setCan(r.can_edit);
  };
  useEffect(() => { labDeskApi.numbering(token).then(take).catch((e) => setErr(e.message)); }, [token]);
  return (
    <section className="panel" style={{ marginBottom: 14 }}>
      <div className="panel-head"><div>
        <h2>{t("접수번호")}</h2>
        <p className="muted-s">{t("접수할 때 자동으로 붙습니다. 분야별로 해마다 1번부터 세고, 한 번에 접수한 같은 분야 검사는 번호 하나를 같이 씁니다.")}</p>
      </div></div>
      {v && next && (
        <>
          <div className="nb-grid">
            {NO_FIELDS.map((f) => (
              <label key={f.k}>{t(f.label)}
                <input value={v[f.k]} disabled={!can} maxLength={f.k === "prefix" ? 6 : 8} onChange={(e) => setV({ ...v, [f.k]: e.target.value.trim() })} />
                {f.k !== "prefix" && <small className="muted-s fk-no">{t("다음 번호 {n}", { n: next[f.k as LabKind] })}</small>}
              </label>
            ))}
          </div>
          {can && (
            <div className="cs-actions" style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
              <span className="cs-spacer" style={{ flex: 1 }} />
              {msg && <span className="muted-s">{msg}</span>}
              <button type="button" className="btn-primary" onClick={() => { setErr(null); labDeskApi.saveNumbering(token, v).then((r) => { take(r); setMsg(t("저장했습니다. 다음 접수부터 이 번호로 붙습니다.")); }).catch((e) => setErr(e.message)); }}>{t("저장")}</button>
            </div>
          )}
        </>
      )}
      {err && <p className="bh-err">{err}</p>}
    </section>
  );
}

type LhText = Pick<LabLetterhead, "name" | "name_en" | "address" | "contact" | "note">;
const LH_FIELDS: { k: keyof LhText; label: string; wide?: boolean; ph: string }[] = [
  { k: "name", label: "상호", ph: "㈜○○/○○연구소" },
  { k: "name_en", label: "영문 이름", ph: "ABC LAB" },
  { k: "address", label: "주소", ph: "○○도 ○○시 …" },
  { k: "contact", label: "연락처", ph: "TEL : 000-000-0000 / FAX : 000-000-0000" },
  { k: "note", label: "안내 문구", wide: true, ph: "* 이 결과서는 의뢰된 시료에 대한 것으로 검사목적 이외에는 사용할 수 없음" },
];

/** 성적서 아래쪽 발행 기관 정보: 로고·직인 그림과 상호·주소·연락처·안내 문구. 예전 엑셀 성적서에서 꺼내 넣어 두었고, 여기서 바꾼다. */
function Letterhead({ token }: { token: string }) {
  const t = useT();
  const [lh, setLh] = useState<(LabLetterhead & { can_edit: boolean }) | null>(null);
  const [text, setText] = useState<LhText | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const take = (r: LabLetterhead & { can_edit: boolean }) => {
    setLh(r);
    setText({ name: r.name, name_en: r.name_en, address: r.address, contact: r.contact, note: r.note });
  };
  useEffect(() => { labDeskApi.letterhead(token).then(take).catch((e) => setErr(e.message)); }, [token]);
  const can = !!lh?.can_edit;
  const run = async (what: string, fn: () => Promise<LabLetterhead & { can_edit: boolean }>, done: string) => {
    setErr(null);
    setMsg(null);
    setBusy(what);
    try {
      take(await fn());
      setMsg(done);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const dirty = !!lh && !!text && LH_FIELDS.some((f) => (text[f.k] ?? "") !== (lh[f.k] ?? ""));
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{t("성적서 발행 기관")}</h2>
          <p className="muted-s">{t("모든 성적서 아래쪽에 들어갑니다: 로고, 상호·주소·연락처, 직인, 안내 문구. 직인은 발행한 성적서에만 찍힙니다.")}</p>
        </div>
      </div>
      {!lh || !text ? <div className="bh-skeleton" style={{ height: 160 }} /> : (
        <>
          <div className="lh-grid">
            {LH_FIELDS.map((f) => (
              <label key={f.k} className={f.wide ? "lh-wide" : undefined}>
                {t(f.label)}
                <input value={text[f.k] ?? ""} placeholder={f.ph} disabled={!can} onChange={(e) => setText({ ...text, [f.k]: e.target.value || null })} />
              </label>
            ))}
          </div>
          <div className="lh-imgs">
            {(["logo", "stamp"] as const).map((w) => (
              <div key={w} className="lh-img">
                <span className="lh-pic">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {lh[w] ? <img src={lh[w]!} alt="" /> : <small className="muted-s">{t("없음")}</small>}
                </span>
                <div>
                  <b>{w === "logo" ? t("로고") : t("직인")}</b>
                  {can && (
                    <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <label className="lb-btn lb-file" style={{ minHeight: 34, fontSize: 13 }}>
                        {busy === w ? t("올리는 중…") : lh[w] ? t("바꾸기") : t("그림 올리기")}
                        <input type="file" accept="image/*" disabled={!!busy} onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (f) run(w, () => labDeskApi.letterheadImage(token, w, f), t("그림을 바꿨습니다."));
                        }} />
                      </label>
                      {lh[w] && (
                        <button type="button" className="link-btn" disabled={!!busy} onClick={() => window.confirm(t("이 그림을 뺄까요? 성적서에서도 빠집니다.")) && run(w, () => labDeskApi.removeLetterheadImage(token, w), t("그림을 뺐습니다."))}>
                          {t("빼기")}
                        </button>
                      )}
                    </span>
                  )}
                  {w === "stamp" && <small className="muted-s">{t("바탕이 투명한 PNG가 가장 깔끔합니다.")}</small>}
                </div>
              </div>
            ))}
          </div>
          <div className="lh-preview">
            <p>{t("성적서에 이렇게 들어갑니다 (발행한 성적서)")}</p>
            <ReportFooter lh={{ ...lh, ...text }} issued preview />
          </div>
          {can && (
            <div className="cs-actions" style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
              <span className="cs-spacer" style={{ flex: 1 }} />
              {msg && <span className="muted-s">{msg}</span>}
              <button type="button" className="btn-primary" disabled={!dirty || !!busy} onClick={() => run("text", () => labDeskApi.saveLetterhead(token, text), t("저장했습니다. 모든 성적서에 바로 반영됩니다."))}>
                {t("저장")}
              </button>
            </div>
          )}
          {!can && <p className="muted-s">{t("발행 기관 정보는 대표·운영팀장이 바꿉니다.")}</p>}
        </>
      )}
      {err && <p className="bh-err">{err}</p>}
    </section>
  );
}

export default function ClientsPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  const [tab, setTab] = useState<Tab>("clients");
  useEffect(() => {
    setSession(loadSession());
    const p = new URLSearchParams(window.location.search).get("tab");
    if (p === "projects" || p === "turnaround" || p === "letterhead") setTab(p);
  }, []);
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  const go = (x: Tab) => { setTab(x); window.history.replaceState(null, "", x === "clients" ? "/clients/" : `/clients/?tab=${x}`); };
  return (
    <div className="bh dk">
      <header className="bh-head">
        <div>
          <h1>{t("의뢰처·과제")}</h1>
          <div className="ph-meta"><span>{t("관리 농장이 아닌 의뢰와 과제성 검사를 묶어 봅니다.")}</span></div>
        </div>
        <div className="seg" role="tablist" aria-label={t("보기")}>
          <button type="button" role="tab" aria-pressed={tab === "clients"} aria-selected={tab === "clients"} onClick={() => go("clients")}>{t("의뢰처")}</button>
          <button type="button" role="tab" aria-pressed={tab === "projects"} aria-selected={tab === "projects"} onClick={() => go("projects")}>{t("과제")}</button>
          <button type="button" role="tab" aria-pressed={tab === "turnaround"} aria-selected={tab === "turnaround"} onClick={() => go("turnaround")}>{t("검사 소요일")}</button>
          <button type="button" role="tab" aria-pressed={tab === "letterhead"} aria-selected={tab === "letterhead"} onClick={() => go("letterhead")}>{t("접수번호·발행 기관")}</button>
        </div>
      </header>
      {tab === "clients" && <Clients token={session.token} />}
      {tab === "projects" && <Projects token={session.token} />}
      {tab === "turnaround" && <Turnaround token={session.token} />}
      {tab === "letterhead" && <><Numbering token={session.token} /><Letterhead token={session.token} /></>}
    </div>
  );
}
