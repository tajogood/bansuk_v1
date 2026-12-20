"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { request } from "@/lib/api";
import Reading, { structuredText } from "./Reading";
import FarmPicker from "@/app/consultations/FarmPicker";
import Viewer, { prefetchPhoto } from "@/app/consultations/Viewer";
import { PhotoPicker, VisitShots, uploadVisitPhotos, type Shot } from "./VisitPhotos";
import styles from "./ConsultationPanel.module.css";

type Metrics = Record<string, number | null>;
type Visit = {
  id: number; provider: string; advisor: string; house_id: number | null; visited: string;
  observation: string; action: string; outcome: string | null; followed: string | null;
  issue: string; private_note?: string; source_key?: string; photos?: string[]; imported?: boolean; shots?: Shot[]; can_photo?: boolean; shared: boolean; external: boolean;
  at: Metrics; later: Metrics; signals: string[];
};
type Signal = { house_id: number; date: string; code: string; message: string; metrics: Metrics;
  matches: { id: number; reason: string[] }[] };
type History = {
  staff: boolean; writable: boolean; advisor: string; today: string;
  houses: { id: number; name: string }[]; issues: Record<string,string>;
  visits: Visit[]; signals: Signal[];
};
type Source = { title: string; note_id: string; document_id?: string; date_hint: string | null; transcription: string; advisor?: string; issue?: string };
type FarmItem = { id: number; name: string; test_only?: boolean };
type Props = { expanded?: boolean; compose?: boolean; selected?: number; imported?: Source; onSaved?: () => void; onChanged?: () => void; farmId: number; name: string; token: string; role: string; farms?: FarmItem[] };

export default function ConsultationPanel(props: Props) {
  if (!["farm_owner","farm_manager","farm_viewer","admin","bansuk_staff","bansuk_vet"].includes(props.role)) return null;
  return <Panel key={props.token + props.farmId} {...props}/>;
}

function Panel({ farmId, name, token, role, expanded, compose, selected, imported, onSaved, onChanged, farms }: Props) {
  const path = "/api/farms/" + farmId + "/consultations";
  const [data, setData] = useState<History>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(!!expanded);
  const [draft, setDraft] = useState<Partial<Signal> | undefined>(compose ? {} : undefined);
  const [provider, setProvider] = useState("");
  const [advisor, setAdvisor] = useState("");
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<Source[]>([]);
  const [source, setSource] = useState<Source | undefined>(imported);
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const [pending, setPending] = useState<File[]>([]);  // 쓰는 중인 기록에 붙일 사진
  const [pendingInternal, setPendingInternal] = useState(false);
  const [uploading, setUploading] = useState("");
  const [sharing, setSharing] = useState<Visit>();
  const [moving, setMoving] = useState<Visit>();
  const moveDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (moving) moveDialog.current?.showModal(); }, [moving]);
  const shareDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (sharing) shareDialog.current?.showModal(); }, [sharing]);
  const load = useCallback(async () => {
    try {
      setData(await request<History>(path, {cache:"no-store"}, token));
      setError("");
    } catch (err) { setError((err as Error).message); }
  }, [path, token]);
  useEffect(() => {
    load();
    const refresh = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus",refresh);
    const timer = setInterval(refresh, 120000);
    return () => { window.removeEventListener("focus",refresh); clearInterval(timer); };
  }, [load]);
  if (!data) return error ? <p role="alert">컨설팅 이력 · {error} <button onClick={load}>다시 조회</button></p> : null;
  const { visits, houses, staff, issues, writable } = data;
  const house = (id: number|null) => id == null ? "농장 전체" : houses.find(h=>h.id===id)?.name || "이전 계사";
  const list = visits.filter(v=>(!provider || v.provider===provider) && (!advisor || v.advisor===advisor)
    && [v.visited,house(v.house_id),v.observation,v.action,v.outcome,issues[v.issue],v.private_note].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function start(s:Partial<Signal>) {
    setDraft(s); setSource(undefined); setSources([]); setOpen(true); setError("");
  }
  async function submit(body: object, id?: number) {
    if (busy) return;
    setBusy(true);
    try {
      const out = await request<{id:number}>(path+(id ? "/"+id : ""), {method:id ? "PATCH":"POST",body:JSON.stringify(body)},token);
      if (!id && pending.length) {
        setUploading(`사진 0 / ${pending.length}장 올리는 중`);
        try {
          const r = await uploadVisitPhotos(path, out.id, pending, staff && pendingInternal, token, (d)=>setUploading(`사진 ${d} / ${pending.length}장 올리는 중`));
          if (r.failed) setError(`기록은 저장했고, 사진 ${r.failed}장은 읽지 못해 빠졌습니다`);
        } catch (e) { setError(`기록은 저장했지만 사진을 올리지 못했습니다: ${(e as Error).message}. 기록을 펼쳐 '사진 추가'로 다시 올려 주세요`); }
        finally { setUploading(""); }
      }
      setPending([]); setPendingInternal(false);
      setDraft(undefined); setSource(undefined); setSources([]); setQuery(""); setAdvisor(""); setProvider("");
      await load();
      if (id) onChanged?.(); else onSaved?.();
    } catch (e) {setError((e as Error).message);}
    finally { setBusy(false); }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    submit({...Object.fromEntries(f),house_id:Number(f.get("house_id"))||null,
      source_key:source ? source.note_id+(source.document_id ? ":"+source.document_id : "") : null});
  }
  const matchCount = data.signals.filter(s=>s.matches.length).length;
  const providers = Array.from(new Set(visits.map(v=>v.provider)));
  const advisors = Array.from(new Set(visits.filter(v=>!provider||v.provider===provider).map(v=>v.advisor)));
  return <section className={styles.panel} data-flat={expanded ? "" : undefined} data-alert={matchCount && !open ? "" : undefined}>
    <div className={styles.bar}>
      <strong>컨설팅 이력 {visits.length}건</strong>
      <span>{matchCount ? `지금 경고 ${matchCount}건과 관련된 지난 상담이 있습니다` : data.signals.length ? `지금 경고 ${data.signals.length}건 · 관련된 지난 상담 없음` : ""}</span>
      {!expanded && <button onClick={()=>setOpen(!open)} aria-expanded={open}>{open?"접기":"펼치기"}</button>}
      {writable && !draft && <button className={styles.primary} onClick={()=>start({})}>{staff?"방문 기록 쓰기":"받은 상담 기록하기"}</button>}
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {open && data.signals.map(s=><div className={styles.signal} key={s.house_id+s.code}>
      <b>{house(s.house_id)} · {s.date}</b>　{s.message}
      {writable && <button onClick={()=>start(s)}>이 경고로 기록</button>}
      {!s.matches.length && <small>유사 이력이 없습니다.</small>}
      {s.matches.map((m,i)=>{
        const v=visits.find(x=>x.id===m.id)!;
        return <details key={v.id} open={i===0}>
          <summary>{v.visited} · {v.provider} / {v.advisor} · {house(v.house_id)} — {m.reason.join(" · ")}</summary>
          <Reading text={v.observation}/><p>당시 조치　{v.action}</p>
          <p>후속 결과　{v.outcome||"미확인"}</p>
          <Comparison v={v} current={s.metrics}/>
        </details>;
      })}
    </div>)}
    {open && <>
      {draft && <form className={styles.form} onSubmit={save}>
        <b>{name} 방문 기록</b>
        <p className={styles.hint}>{staff ? "저장하면 컨설팅사 내부 기록이 됩니다. 농장 계정에는 ‘농장에 공유’를 눌러야 보입니다." : "농장 계정에만 보관되는 기록입니다."}</p>
        {imported && source && <p className={styles.hint}>원본 노트 · {source.title}</p>}
        {role === "admin" && !imported && <details className={styles.import}><summary>자료 이관 (관리자) · 부분판독.json에서 한 장 가져오기</summary>
          <input type="file" accept=".json" onChange={async e=>{
            const f=e.target.files?.[0]; setSource(undefined); setSources([]); if(!f)return;
            try {
              const rows=JSON.parse(await f.text());
              if(!Array.isArray(rows)||!rows.every(x=>x?.status==="partial" && typeof x.transcription==="string" && x.document_id && x.note_id))throw Error();
              setSources(rows); setError("");
            } catch {setError("부분판독.json을 선택해 주세요.");}
          }}/>
          <select aria-label="원본 노트" value={source?.document_id||""} onChange={e=>setSource(sources.find(x=>x.document_id===e.target.value))}>
            <option value="">직접 작성</option>
            {sources.map(x=><option key={x.document_id} value={x.document_id}>{x.title} · {x.document_id}</option>)}
          </select>
          {source && <Reading text={source.transcription}/>}
        </details>}
        <div key={(source?.note_id||"")+(source?.document_id||"")||JSON.stringify(draft)}>
          <div className={styles.fields}>
            <label>방문일<input required type="date" name="visited" max={data.today} defaultValue={source?(source.date_hint||""):(draft.date||data.today)}/></label>
            {!staff && <label>방문 업체<input name="provider" required placeholder="업체명" maxLength={100}/></label>}
            <label>담당 수의사<input name="advisor" required placeholder="이름" defaultValue={source?.advisor||(staff&&!source?data.advisor:"")} maxLength={100}/></label>
            <label>대상 계사<select name="house_id" defaultValue={draft.house_id||""}><option value="">농장 전체 (계사 지정 안 함)</option>{houses.map(h=><option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
            <label>상담 주제<select name="issue" defaultValue={draft.code||source?.issue||"other"}>{Object.entries(issues).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
          </div>
          {source&&!source.date_hint&&<p className={styles.need}>원본 노트에 방문 날짜가 없습니다. 방문일을 적어야 저장됩니다.</p>}
          <textarea name="observation" required placeholder="관찰한 상황과 판단 근거" defaultValue={structuredText(source?.transcription||"")||draft.message||""}/>
          <textarea name="action" required placeholder="권고 또는 실시한 조치와 후속 확인 사항"/>
          {staff && <textarea name="private_note" placeholder="컨설팅사 내부 메모 · 농장 비공개"/>}
          <PhotoPicker files={pending} onChange={setPending} staff={staff} internal={pendingInternal} onInternal={setPendingInternal}/>
          {uploading && <p className={styles.hint} role="status">{uploading}</p>}
        </div>
        <button disabled={busy} className={styles.primary}>저장</button> <button type="button" onClick={()=>setDraft(undefined)}>취소</button>
      </form>}
      {visits.length > 1 && <div className={styles.bar}>
        <span className={styles.hint}>이 농장 지난 기록 {visits.length}건</span>
        {providers.length > 1 && <select aria-label="방문 업체로 거르기" value={provider} onChange={e=>{setProvider(e.target.value);setAdvisor("");}}><option value="">방문 업체: 전체</option>
          {providers.map(x=><option key={x}>{x}</option>)}</select>}
        {advisors.length > 1 && <select aria-label="담당자로 거르기" value={advisor} onChange={e=>setAdvisor(e.target.value)}><option value="">담당자: 전체</option>
          {advisors.map(x=><option key={x}>{x}</option>)}</select>}
        <input type="search" placeholder="지난 기록에서 찾기 (날짜, 계사, 주제, 조치)" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>}
      {!list.length && <p>표시할 기록이 없습니다.</p>}
      {list.map(v=><details key={v.id} open={selected===v.id} onToggle={e=>{const open=e.currentTarget.open;setOpened(o=>open&&!o.has(v.id)?new Set(o).add(v.id):o);}}>
        <summary>{v.visited}　{v.provider} / {v.advisor}　{house(v.house_id)} · {issues[v.issue]}　{v.external?"농장 등록":v.shared?"공유됨":"내부"} · {v.outcome?"결과 등록":v.imported?"지난 노트에서 옮김":"결과 대기"}</summary>
        <div className={styles.visit}>
          {!!v.photos?.length && (opened.has(v.id)||selected===v.id) && <NotePhotos ids={v.photos} token={token}/>}
          {(opened.has(v.id)||selected===v.id) && <VisitShots shots={v.shots||[]} path={path} visitId={v.id} token={token} staff={staff} canEdit={!!v.can_photo}
            onChange={(shots)=>setData(d=>d && {...d, visits:d.visits.map(x=>x.id===v.id?{...x,shots}:x)})}/>}
          <Reading text={v.observation}/>
          <dl className={styles.meta}>
            {v.action && <><dt>조치</dt><dd>{v.action}</dd></>}
            {v.signals.length>0 && <><dt>방문일 경고</dt><dd>{v.signals.map(a=>issues[a]).join(", ")}</dd></>}
            {staff && v.private_note && <><dt>내부 메모</dt><dd>{v.private_note}</dd></>}
            {v.outcome && <><dt>후속 결과</dt><dd>{v.outcome}{v.followed && <small>{v.followed}</small>}</dd></>}
          </dl>
          {v.house_id!=null && <Comparison v={v}/>}
          {!v.outcome && !v.imported && writable && <form className={styles.follow} onSubmit={e=>{e.preventDefault();submit({op:"follow",outcome:new FormData(e.currentTarget).get("result")},v.id);}}>
            <input name="result" required aria-label="후속 결과" placeholder={v.external?"후속 결과 (농장 보관용)":"후속 결과 (농장과 공유)"}/><button disabled={busy}>결과 확정</button></form>}
          {staff && <div className={styles.tools}>
            {v.source_key && <a href={"/consultations/?note="+encodeURIComponent(v.source_key.split(":")[0])}>원본 노트 보기</a>}
            {!v.shared && <button disabled={busy} onClick={()=>setSharing(v)}>농장에 공유…</button>}
            {farms && <button disabled={busy} onClick={()=>setMoving(v)}>다른 농장으로 옮기기…</button>}
          </div>}
        </div>
      </details>)}
    </>}
    <dialog ref={moveDialog} className={styles.dialog} aria-label="다른 농장으로 옮기기" onClose={()=>setMoving(undefined)}>
      {moving && farms && <>
        <h3>{moving.visited} 기록을 다른 농장으로</h3>
        <p className={styles.hint}>이 기록과 원본 노트가 고른 농장으로 옮겨집니다. 계사 지정은 풀립니다.</p>
        <FarmPicker farms={farms.filter(f=>f.id!==farmId)} token={token} label="옮겨 갈 농장" onPick={async f=>{
          const id=moving.id; moveDialog.current?.close();
          await submit({op:"move",farm_id:f.id},id); onSaved?.();
        }}/>
        <div className={styles.actions}><button onClick={()=>moveDialog.current?.close()}>취소</button></div>
      </>}
    </dialog>
    <dialog ref={shareDialog} className={styles.dialog} aria-label="농장에 공유" onClose={()=>setSharing(undefined)}>
      {sharing && <>
        <h3>{name}에 공유</h3>
        <p className={styles.hint}>공유하면 농장 계정에 아래 내용이 보입니다. 내부 메모와 원본 사진 번호는 보이지 않고, 공유는 되돌릴 수 없습니다.</p>
        <div className={styles.preview}>
          <b>{sharing.visited} · {sharing.provider} / {sharing.advisor} · {house(sharing.house_id)} · {issues[sharing.issue]}</b>
          <Reading text={sharing.observation}/>
          <p>조치　{sharing.action}</p>
          {sharing.outcome && <p>후속 결과　{sharing.outcome}</p>}
        </div>
        <div className={styles.actions}>
          <button onClick={()=>shareDialog.current?.close()}>취소</button>
          <button className={styles.primary} disabled={busy} onClick={async()=>{const id=sharing.id; shareDialog.current?.close(); await submit({op:"share"},id);}}>농장에 공유</button>
        </div>
      </>}
    </dialog>
  </section>;
}

function Comparison({v,current}:{v:Visit;current?:Metrics}) {
  const keys=Object.keys(v.at);
  if(!keys.length)return <small>해당 계사 방문일의 일보가 연결되지 않았습니다.</small>;
  return <div className={styles.compare}><table><thead><tr><th>지표</th><th>방문일</th><th>7일 뒤</th>{current&&<th>이번 경고일</th>}</tr></thead>
    <tbody>{keys.map(k=><tr key={k}><td>{k}</td><td>{v.at[k]??"—"}</td><td>{v.later[k]??"—"}</td>{current&&<td>{current[k]??"—"}</td>}</tr>)}</tbody></table>
    <small>7일 뒤 수치는 동일 계군이 확인될 때만 표시합니다. 변화만으로 조치 효과를 판단할 수 없습니다.</small></div>;
}

/** 방문 기록의 손글씨 원본 사진 (컨설팅사에게만 내려옴). 여러 장이면 앞뒤로 넘긴다. */
function NotePhotos({ ids, token }: { ids: string[]; token: string }) {
  const [i, setI] = useState(0);
  useEffect(() => { for (const d of [ids[i + 1], ids[i - 1]]) if (d) prefetchPhoto(d, token); }, [ids, i, token]);
  return <div className={styles.photos}>
    <div className={styles.photoBar}>
      <span>원본 노트 사진{ids.length > 1 ? ` ${i + 1} / ${ids.length}` : ""}</span>
      {ids.length > 1 && <span>
        <button type="button" disabled={i <= 0} onClick={() => setI(i - 1)} aria-label="이전 사진">‹</button>
        <button type="button" disabled={i >= ids.length - 1} onClick={() => setI(i + 1)} aria-label="다음 사진">›</button>
      </span>}
    </div>
    <Viewer key={ids[i]} id={ids[i]} token={token} />
  </div>;
}
