"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadSession, request } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import NeedLogin from "@/components/NeedLogin";
import ConsultationPanel from "@/components/ConsultationPanel";
import Reading, { structuredText } from "@/components/Reading";
import Viewer, { prefetchPhoto } from "./Viewer";
import FarmPicker, { type FarmItem } from "./FarmPicker";
import css from "./office.module.css";

type Visit = { id: number; farm_id: number; visited: string; advisor: string; issue: string; house: string | null;
  observation: string; action: string; outcome: string | null; followed: string | null; shared: boolean; source: boolean };
type Page = { document_id: string; transcription: string; summary: string | null };
type Note = { note_id: string; title: string; date_hint: string | null; farm_id: number | null; body: string;
  pages: Page[]; saved: boolean; reason: string | null; issue: string | null };
type Source = { note_id: string; title: string; date_hint: string | null; transcription: string; advisor?: string; issue?: string };
type Farm = FarmItem & { auto?: boolean };
type Office = { farms: Farm[]; visits: Visit[]; notes: Note[] };
type Tab = "visits" | "waiting" | "unshared" | "notes";
type Selection = { farm?: number; visit?: number; source?: Source; compose?: boolean };

const TABS: [Tab, string][] = [["visits", "방문 기록"], ["waiting", "결과 대기"], ["unshared", "미공유"], ["notes", "원본 노트"]];

/** 노트 글: 메모 본문 + 사진 판독을 한데 */
function noteText(n: Note) {
  return [n.body.trim(), ...n.pages.map((p) => [p.summary ? `[${p.summary}]` : "", p.transcription].filter(Boolean).join("\n"))]
    .filter(Boolean).join("\n\n");
}

/** 방문일로부터 지난 날 수 (서울 날짜 기준) */
function daysSince(day: string) {
  const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Seoul" }));
  const d = new Date(day + "T00:00:00");
  return Math.max(0, Math.floor((today.getTime() - d.getTime()) / 86400000));
}

export default function Consultations() {
  const [s, setSession] = useState<Session | null>(null);
  useEffect(() => setSession(loadSession()), []);
  if (!s) return <NeedLogin />;
  if (!["admin", "bansuk_staff", "bansuk_vet"].includes(s.user.role) || s.token.startsWith("demo_"))
    return <div className="bh"><p className={css.muted}>컨설팅사 업무 계정으로 로그인해 주세요.</p></div>;
  return <OfficePage session={s} />;
}

function OfficePage({ session }: { session: Session }) {
  const t = useT();
  const [data, setData] = useState<Office>();
  const [error, setError] = useState("");
  const [farm, setFarm] = useState(0);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("visits");
  const [noteId, setNoteId] = useState("");
  const [merging, setMerging] = useState(false);
  const [sel, setSel] = useState<Selection>();
  const load = useCallback(async () => {
    try {
      setData(await request<Office>("/api/consultations", { cache: "no-store" }, session.token));
      setError("");
    } catch (e) { setError((e as Error).message); }
  }, [session.token]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const n = new URLSearchParams(location.search).get("note");
    if (n) { setNoteId(n); setTab("notes"); }
  }, []);

  const farms = useMemo(() => data?.farms ?? [], [data]);
  const farmName = useCallback((id: number | null) => farms.find((f) => f.id === id)?.name || "", [farms]);
  const match = (id: number | null, fields: (string | null)[]) =>
    (!farm || farm === id) && [farmName(id), ...fields].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const all = (data?.visits || []).filter((v) => match(v.farm_id, [v.advisor, v.visited, v.issue, v.house, v.observation, v.action, v.outcome]));
  const waiting = all.filter((v) => !v.outcome && !v.source);  // 지난 노트에서 옮긴 기록은 이미 지난 일이라 대기로 세지 않는다
  const unshared = all.filter((v) => !v.shared);
  const rows = tab === "waiting" ? waiting : tab === "unshared" ? unshared : all;
  const notes = (data?.notes || []).filter((n) => match(n.farm_id, [n.title, n.date_hint, n.reason, n.body, ...n.pages.map((p) => p.transcription)]));
  const unmoved = (data?.notes || []).filter((n) => !n.saved).length;
  const pending = (data?.visits || []).filter((v) => !v.outcome && !v.source);
  const oldest = Math.max(0, ...pending.map((v) => daysSince(v.visited)));
  const advisor = useMemo(() => {  // 지난 노트에서 옮긴 기록에 가장 많이 적힌 담당자 (노트를 옮길 때 기본값)
    const c = new Map<string, number>();
    for (const v of data?.visits || []) if (v.source) c.set(v.advisor, (c.get(v.advisor) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [data]);
  const current = farms.find((f) => f.id === farm) as Farm | undefined;
  const owned = farms.filter((f) => !f.test_only);
  const clients = farms.filter((f) => f.test_only);
  const open = (s: Selection) => { setSel(s); if (window.innerWidth < 900) window.scrollTo({ top: 0 }); };
  const saved = () => { load(); setSel(undefined); setTab("visits"); };

  return (
    <div className={"bh " + css.office}>
      <header className="bh-head">
        <div>
          <h1>{t("컨설팅 관리")}</h1>
          <span className={css.sub}>관리 농장 {owned.length}곳 · 검사 의뢰처 {clients.length}곳</span>
        </div>
        <button className={css.primary} disabled={!data} onClick={() => { setTab(tab === "notes" ? "visits" : tab); open({ compose: true, farm: farm || undefined }); }}>
          ＋ 새 방문 기록
        </button>
      </header>
      {error && <p role="alert" className={css.error}>{error} <button onClick={load}>다시 불러오기</button></p>}
      {data && <>
        <div className={css.todo}>
          <button onClick={() => { setTab("waiting"); setSel(undefined); }} data-on={!!waiting.length || undefined}>
            <b>{pending.length}</b>
            <span>후속 결과 대기{oldest ? ` · 가장 오래된 것 ${oldest}일째` : ""}</span>
          </button>
          <button onClick={() => { setTab("unshared"); setSel(undefined); }}>
            <b>{(data.visits || []).filter((v) => !v.shared).length}</b>
            <span>농장에 아직 공유 안 함</span>
          </button>
          <button onClick={() => { setTab("notes"); setSel(undefined); }} data-on={!!unmoved || undefined}>
            <b>{unmoved}</b>
            <span>방문 기록으로 옮기지 않은 노트 (날짜·농장 확인 필요)</span>
          </button>
        </div>
        <div className={css.tools}>
          <select aria-label="농장" value={farm} onChange={(e) => setFarm(Number(e.target.value))}>
            <option value="0">전체 농장</option>
            <optgroup label="관리 농장">{owned.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>
            {!!clients.length && <optgroup label="검사 의뢰처">{clients.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>}
          </select>
          <input type="search" value={q} placeholder="농장, 계사, 수의사, 날짜, 상담 내용 검색" onChange={(e) => setQ(e.target.value)} />
          {current?.auto && <button onClick={() => setMerging(true)} title="노트를 옮기며 새로 만든 농장입니다">기존 농장으로 합치기…</button>}
        </div>
        {current?.auto && <p className={css.autoNote}>‘{current.name}’은(는) 지난 노트를 옮기면서 새로 만든 농장입니다. 이미 있는 농장과 같은 곳이면 ‘기존 농장으로 합치기’로 기록을 옮기세요.</p>}
        {merging && current && <MergeDialog farm={current} farms={farms} token={session.token}
          onClose={() => setMerging(false)} onDone={(into) => { setMerging(false); setFarm(into); load(); }} />}
        <nav className={css.tabs} role="tablist">
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); if (k === "notes") setSel(undefined); }}>
              {label} <b>{k === "notes" ? notes.length : k === "waiting" ? waiting.length : k === "unshared" ? unshared.length : all.length}</b>
            </button>
          ))}
        </nav>
        {tab === "notes" && !sel ? (
          <NoteJournal notes={notes} total={data.notes.length} farmName={farmName} token={session.token} current={noteId}
            onPick={setNoteId} onCompose={(n) => { setTab("visits"); open({ farm: n.farm_id ?? undefined, compose: true,
              source: { note_id: n.note_id, title: n.title, date_hint: n.date_hint, transcription: noteText(n), advisor, issue: n.issue || undefined } }); }} />
        ) : (
          <div className={css.split} data-sel={sel ? "" : undefined}>
            <div className={css.list} aria-label="방문 기록 목록">
              {rows.map((v) => {
                const wait = v.outcome || v.source ? 0 : daysSince(v.visited);
                return (
                  <button key={v.id} aria-current={sel?.visit === v.id || undefined} onClick={() => open({ farm: v.farm_id, visit: v.id })}>
                    <span className={css.when}>{v.visited}</span>
                    <span className={css.what}>
                      <strong>{farmName(v.farm_id)}{v.house ? ` · ${v.house}` : ""}</strong>
                      <span>{v.issue} · {v.advisor}</span>
                      <small>{firstLine(v.observation)}</small>
                    </span>
                    <span className={css.badges}>
                      <i data-tone={v.shared ? "ok" : "mute"}>{v.shared ? "공유됨" : "내부"}</i>
                      {v.outcome ? <i data-tone="ok">결과 등록</i> : v.source ? <i data-tone="mute">지난 노트에서 옮김</i>
                        : <i data-tone={wait >= 14 ? "bad" : "warn"}>{wait ? `결과 대기 ${wait}일째` : "결과 대기"}</i>}
                    </span>
                  </button>
                );
              })}
              {!rows.length && <p className={css.empty}>{q || farm ? "검색 결과가 없습니다." : tab === "waiting" ? "후속 결과를 기다리는 기록이 없습니다." : tab === "unshared" ? "공유하지 않은 기록이 없습니다." : "아직 방문 기록이 없습니다. ‘새 방문 기록’으로 시작하세요."}</p>}
            </div>
            <section className={css.detail} aria-label="방문 기록 내용">
              {!sel ? <p className={css.empty}>왼쪽 목록에서 기록을 고르면 여기에 내용과 그 농장의 이력이 나옵니다.</p> : <>
                <div className={css.detailHead}>
                  <button className={css.back} onClick={() => setSel(undefined)}>← 목록</button>
                  {sel.farm ? <strong>{farmName(sel.farm)}</strong> : <strong>새 방문 기록</strong>}
                  {sel.farm && sel.compose && <button onClick={() => setSel({ compose: true, source: sel.source })}>농장 바꾸기</button>}
                </div>
                {!sel.farm ? (<>
                  {sel.source && <p className={css.muted}>원본 노트 ‘{sel.source.title}’에 농장이 정해지지 않았습니다. 방문한 농장을 고르면 노트 내용이 채워진 방문 기록이 열립니다.</p>}
                  <FarmPicker farms={farms} token={session.token} onPick={(f) => {
                    if (!farms.some((x) => x.id === f.id)) setData((d) => d && { ...d, farms: [...d.farms, f].sort((a, b) => a.name.localeCompare(b.name)) });
                    setSel({ farm: f.id, compose: true, source: sel.source });
                  }} />
                </>) : (
                  <ConsultationPanel expanded key={JSON.stringify(sel)} compose={sel.compose} selected={sel.visit} imported={sel.source}
                    name={farmName(sel.farm)} token={session.token} role={session.user.role} farmId={sel.farm} farms={farms}
                    onSaved={saved} onChanged={load} />
                )}
              </>}
            </section>
          </div>
        )}
      </>}
    </div>
  );
}

function firstLine(text: string) {
  const lines = structuredText(text).split("\n").map((x) => x.trim()).filter(Boolean);
  if (lines.length > 1 && /컨설팅 (?:기록|일지) ·/.test(lines[0])) lines.shift();
  return (lines[0] || "").slice(0, 90);
}

function NoteJournal({ notes, total, farmName, token, current, onPick, onCompose }: {
  notes: Note[]; total: number; farmName: (id: number | null) => string; token: string; current: string;
  onPick: (id: string) => void; onCompose: (n: Note) => void;
}) {
  const [only, setOnly] = useState(true);
  const shown = only ? notes.filter((n) => !n.saved) : notes;
  const note = shown.find((n) => n.note_id === current) || shown[0];
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [note?.note_id]);
  const pages = note?.pages || [];
  const doc = pages[Math.min(page, pages.length - 1)];
  const step = useCallback((n: number) => setPage((p) => Math.max(0, Math.min(pages.length - 1, p + n))), [pages.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step]);
  useEffect(() => {  // 앞뒤 사진을 미리 받아 넘길 때 기다리지 않게
    for (const d of [pages[page + 1], pages[page - 1]]) if (d) prefetchPhoto(d.document_id, token);
  }, [pages, page, token]);
  const name = (n: Note) => farmName(n.farm_id) || n.title.replace(n.date_hint || "", "").trim() || n.title;
  return (
    <div className={css.archive}>
      <aside aria-label="원본 노트">
        <div className={css.count}>
          <label className={css.check}><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> 옮기지 않은 노트만</label>
          <span>{shown.length} / {total}건</span>
        </div>
        {shown.map((n) => (
          <button key={n.note_id} aria-current={note?.note_id === n.note_id || undefined} onClick={() => onPick(n.note_id)}>
            <small>{n.date_hint || "날짜 없음"}{n.pages.length ? ` · 사진 ${n.pages.length}장` : ""}</small>
            <strong>{name(n)}</strong>
            <span>{n.farm_id ? n.title : "농장 미확인 · " + n.title}</span>
            {n.saved ? <i data-tone="ok">방문 기록으로 옮김</i> : <i data-tone={n.reason === "아직 옮기지 않음" ? "warn" : "bad"}>{n.reason}</i>}
          </button>
        ))}
        {!shown.length && <p className={css.empty}>{only ? "옮기지 않은 노트가 없습니다." : "노트가 없습니다."}</p>}
      </aside>
      {note && <article>
        <header>
          <div>
            <small>{note.date_hint || "방문 날짜 없음"} · {note.farm_id ? "농장 " + farmName(note.farm_id) : "농장 미확인"}</small>
            <h2>{note.title}</h2>
          </div>
          {note.saved ? <span className={css.linked}>방문 기록으로 옮긴 노트입니다</span>
            : <button className={css.primary} onClick={() => onCompose(note)}>방문 기록으로 옮기기</button>}
        </header>
        {!note.saved && note.reason && note.reason !== "아직 옮기지 않음" &&
          <p className={css.reason}>옮기지 못한 사유: <b>{note.reason}</b>. ‘방문 기록으로 옮기기’를 누르고 {note.reason.includes("날짜") ? "방문일" : "농장"}을 정해 저장하면 됩니다.</p>}
        <div className={css.spread}>
          <div>
            {note.body.trim() && <><small>노트 본문</small><Reading text={note.body} /></>}
            {doc && <>
              <small>사진 {page + 1} 판독{doc.summary ? ` · ${doc.summary}` : ""}</small>
              {doc.transcription ? <Reading text={doc.transcription} /> : <p className={css.muted}>판독한 글이 없습니다.</p>}
            </>}
          </div>
          {doc && <div>
            <div className={css.controls}>
              <button disabled={page <= 0} onClick={() => step(-1)} aria-label="이전 사진">‹</button>
              {page + 1} / {pages.length}
              <button disabled={page >= pages.length - 1} onClick={() => step(1)} aria-label="다음 사진">›</button>
            </div>
            <Viewer key={doc.document_id} id={doc.document_id} token={token} />
          </div>}
        </div>
      </article>}
    </div>
  );
}

function MergeDialog({ farm, farms, token, onClose, onDone }: {
  farm: Farm; farms: Farm[]; token: string; onClose: () => void; onDone: (into: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<FarmItem>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { ref.current?.showModal(); }, []);
  async function go() {
    if (!target) return;
    setBusy(true); setError("");
    try {
      await request(`/api/consultations/farms/${farm.id}/merge`, { method: "POST", body: JSON.stringify({ into: target.id }) }, token);
      ref.current?.close(); onDone(target.id);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <dialog ref={ref} className={css.dialog} onClose={onClose} aria-label="기존 농장으로 합치기">
      <h3>‘{farm.name}’을 기존 농장으로 합치기</h3>
      <p className={css.muted}>이 농장의 방문 기록과 원본 노트가 고른 농장으로 옮겨지고, ‘{farm.name}’은 목록에서 사라집니다.</p>
      {!target ? <FarmPicker farms={farms.filter((f) => f.id !== farm.id && !f.auto)} token={token} label="합칠 기존 농장" allowNew={false} onPick={setTarget} />
        : <p>‘{farm.name}’ → <b>{target.name}</b> 으로 합칩니다.</p>}
      {error && <p role="alert" className={css.error}>{error}</p>}
      <div className={css.dialogActions}>
        <button onClick={() => ref.current?.close()}>취소</button>
        {target && <button onClick={() => setTarget(undefined)}>다시 고르기</button>}
        <button className={css.primary} disabled={!target || busy} onClick={go}>{busy ? "합치는 중" : "합치기"}</button>
      </div>
    </dialog>
  );
}
