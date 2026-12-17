"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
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
type Source = { saved: boolean; summary: string; farm_id: number | null; note_id: string; title: string;
  date_hint: string; document_id: string; transcription: string };
type Office = { farms: FarmItem[]; visits: Visit[]; photos: Source[]; pending: Source[] };
type Tab = "visits" | "waiting" | "unshared" | "photos";
type Selection = { farm?: number; visit?: number; source?: Source; compose?: boolean };

const TABS: [Tab, string][] = [["visits", "방문 기록"], ["waiting", "결과 대기"], ["unshared", "미공유"], ["photos", "사진 일지"]];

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
  const [photoId, setPhotoId] = useState("");
  const [sel, setSel] = useState<Selection>();
  const load = useCallback(async () => {
    try {
      setData(await request<Office>("/api/consultations", { cache: "no-store" }, session.token));
      setError("");
    } catch (e) { setError((e as Error).message); }
  }, [session.token]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const p = new URLSearchParams(location.search).get("photo");
    if (p) { setPhotoId(p); setTab("photos"); }
  }, []);

  const farms = useMemo(() => data?.farms ?? [], [data]);
  const farmName = useCallback((id: number | null) => farms.find((f) => f.id === id)?.name || "", [farms]);
  const match = (id: number | null, fields: (string | null)[]) =>
    (!farm || farm === id) && [farmName(id), ...fields].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const all = (data?.visits || []).filter((v) => match(v.farm_id, [v.advisor, v.visited, v.issue, v.house, v.observation, v.action, v.outcome]));
  const waiting = all.filter((v) => !v.outcome);
  const unshared = all.filter((v) => !v.shared);
  const rows = tab === "waiting" ? waiting : tab === "unshared" ? unshared : all;
  const photos = (data?.photos || []).filter((d) => match(d.farm_id, [d.title, d.summary, d.date_hint, d.transcription, d.document_id]));
  const pendingNotes = new Set((data?.pending || []).map((d) => d.note_id)).size;
  const oldest = Math.max(0, ...(data?.visits || []).filter((v) => !v.outcome).map((v) => daysSince(v.visited)));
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
        <button className={css.primary} disabled={!data} onClick={() => { setTab(tab === "photos" ? "visits" : tab); open({ compose: true, farm: farm || undefined }); }}>
          ＋ 새 방문 기록
        </button>
      </header>
      {error && <p role="alert" className={css.error}>{error} <button onClick={load}>다시 불러오기</button></p>}
      {data && <>
        <div className={css.todo}>
          <button onClick={() => { setTab("waiting"); setSel(undefined); }} data-on={!!waiting.length || undefined}>
            <b>{(data.visits || []).filter((v) => !v.outcome).length}</b>
            <span>후속 결과 대기{oldest ? ` · 가장 오래된 것 ${oldest}일째` : ""}</span>
          </button>
          <button onClick={() => { setTab("unshared"); setSel(undefined); }}>
            <b>{(data.visits || []).filter((v) => !v.shared).length}</b>
            <span>농장에 아직 공유 안 함</span>
          </button>
          <button onClick={() => { setTab("photos"); setSel(undefined); }}>
            <b>{pendingNotes}</b>
            <span>방문 기록으로 옮기지 않은 사진 노트</span>
          </button>
        </div>
        <div className={css.tools}>
          <select aria-label="농장" value={farm} onChange={(e) => setFarm(Number(e.target.value))}>
            <option value="0">전체 농장</option>
            <optgroup label="관리 농장">{owned.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>
            {!!clients.length && <optgroup label="검사 의뢰처">{clients.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>}
          </select>
          <input type="search" value={q} placeholder="농장, 계사, 수의사, 날짜, 상담 내용 검색" onChange={(e) => setQ(e.target.value)} />
        </div>
        <nav className={css.tabs} role="tablist">
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); if (k === "photos") setSel(undefined); }}>
              {label} <b>{k === "photos" ? photos.length : k === "waiting" ? waiting.length : k === "unshared" ? unshared.length : all.length}</b>
            </button>
          ))}
        </nav>
        {tab === "photos" && !sel ? (
          <PhotoJournal photos={photos} all={data.photos} farmName={farmName} token={session.token} current={photoId}
            onPick={setPhotoId} onCompose={(d) => { setTab("visits"); open({ farm: d.farm_id!, compose: true, source: { ...d, transcription: d.transcription || d.summary } }); }} />
        ) : (
          <div className={css.split} data-sel={sel ? "" : undefined}>
            <div className={css.list} aria-label="방문 기록 목록">
              {rows.map((v) => {
                const wait = v.outcome ? 0 : daysSince(v.visited);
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
                      <i data-tone={v.outcome ? "ok" : wait >= 14 ? "bad" : "warn"}>{v.outcome ? "결과 등록" : wait ? `결과 대기 ${wait}일째` : "결과 대기"}</i>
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
                  {sel.farm && sel.compose && !sel.source && <button onClick={() => setSel({ compose: true })}>농장 바꾸기</button>}
                </div>
                {!sel.farm ? (
                  <FarmPicker farms={farms} token={session.token} onPick={(f) => {
                    if (!farms.some((x) => x.id === f.id)) setData((d) => d && { ...d, farms: [...d.farms, f].sort((a, b) => a.name.localeCompare(b.name)) });
                    setSel({ farm: f.id, compose: true });
                  }} />
                ) : (
                  <ConsultationPanel expanded key={JSON.stringify(sel)} compose={sel.compose} selected={sel.visit} imported={sel.source}
                    name={farmName(sel.farm)} token={session.token} role={session.user.role} farmId={sel.farm} onSaved={saved} onChanged={load} />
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

function PhotoJournal({ photos, all, farmName, token, current, onPick, onCompose }: {
  photos: Source[]; all: Source[]; farmName: (id: number | null) => string; token: string; current: string;
  onPick: (id: string) => void; onCompose: (d: Source) => void;
}) {
  const doc = photos.find((d) => d.document_id === current) || photos[0];
  const pages = all.filter((d) => d.note_id === doc?.note_id);
  const notes = Array.from(new Set(photos.map((d) => d.note_id))).map((key) => photos.filter((d) => d.note_id === key));
  const index = doc ? pages.indexOf(doc) : -1;
  const title = (d: Source) => farmName(d.farm_id) || d.title.replace(d.date_hint, "").trim() || d.title;
  const step = useCallback((n: number) => { const next = pages[index + n]; if (next) onPick(next.document_id); }, [pages, index, onPick]);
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
    for (const d of [pages[index + 1], pages[index - 1]]) if (d) prefetchPhoto(d.document_id, token);
  }, [pages, index, token]);
  if (!doc) return <p className={css.empty}>{all.length ? "검색 결과가 없습니다." : "옮겨 온 사진 일지가 없습니다."}</p>;
  const status = (group: Source[]) =>
    group[0].farm_id == null ? ["농장 미확인", "mute"] : group.every((d) => d.saved || !d.transcription) && group.some((d) => d.saved)
      ? ["기록됨", "ok"] : group.some((d) => d.transcription && !d.saved) ? ["기록 전", "warn"] : ["사진만", "mute"];
  return (
    <div className={css.archive}>
      <aside aria-label="사진 노트">
        <div className={css.count}>노트 {notes.length}건 · 사진 {photos.length}장</div>
        {notes.map((group) => {
          const [label, tone] = status(group);
          return (
            <button key={group[0].note_id} aria-current={doc.note_id === group[0].note_id || undefined} onClick={() => onPick(group[0].document_id)}>
              <small>{group[0].date_hint || "날짜 미상"} · {group.length}장</small>
              <strong>{title(group[0])}</strong>
              <span>{group[0].summary}</span>
              <i data-tone={tone}>{label}</i>
            </button>
          );
        })}
      </aside>
      <article>
        <header>
          <div>
            <small>{doc.date_hint || "날짜 미상"} · {doc.farm_id ? "농장 " + farmName(doc.farm_id) : "농장 미확인"}</small>
            <h2>{title(doc)}</h2>
          </div>
          <div className={css.controls}>
            <button disabled={index <= 0} onClick={() => step(-1)} aria-label="이전 사진">‹</button>
            {index + 1} / {pages.length}
            <button disabled={index >= pages.length - 1} onClick={() => step(1)} aria-label="다음 사진">›</button>
          </div>
        </header>
        <div className={css.spread}>
          <div>
            <small>사진 요약</small>
            <h3>{doc.summary}</h3>
            {doc.transcription && <><small>손글씨 부분 판독</small><Reading text={doc.transcription} /></>}
            {doc.saved ? <p className={css.linked}>이 사진은 방문 기록에 연결되어 있습니다.</p>
              : doc.farm_id ? <button className={css.primary} onClick={() => onCompose(doc)}>이 사진으로 방문 기록 만들기</button>
                : <p className={css.muted}>농장이 확인되지 않은 노트라 방문 기록으로 옮길 수 없습니다.</p>}
          </div>
          <Viewer key={doc.document_id} id={doc.document_id} token={token} />
        </div>
      </article>
    </div>
  );
}
