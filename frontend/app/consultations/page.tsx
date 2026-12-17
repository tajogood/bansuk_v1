"use client";
import { useCallback, useEffect, useState } from "react";
import { loadSession, request } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import NeedLogin from "@/components/NeedLogin";
import ConsultationPanel from "@/components/ConsultationPanel";
import Reading from "@/components/Reading";
import Viewer from "./Viewer";
import css from "./office.module.css";

type Visit = { id:number; farm_id:number; visited:string; advisor:string; issue:string;
  observation:string; action:string; outcome:string|null; shared:boolean };
type Source = { saved:boolean; summary:string; farm_id:number|null; note_id:string; title:string; date_hint:string; document_id:string; transcription:string };
type Office = { farms:{id:number;name:string}[]; visits:Visit[]; photos:Source[] };
type Selection = { farm:number; visit?:number; source?:Source; compose?:boolean };

export default function Consultations() {
  const [s,setSession]=useState<Session|null>(null);
  useEffect(()=>setSession(loadSession()),[]);
  if(!s)return <NeedLogin/>;
  if(!["admin","bansuk_staff","bansuk_vet"].includes(s.user.role)||s.token.startsWith("demo_"))
    return <p>컨설팅사 업무 계정으로 로그인해 주세요.</p>;
  return <OfficePage session={s}/>;
}

function OfficePage({session}: {session:Session}) {
  const t=useT();
  const [data,setData]=useState<Office>();
  const [error,setError]=useState("");
  const [farm,setFarm]=useState(0);
  const [q,setQ]=useState("");
  const [tab,setTab]=useState(3);
  const [id,pick]=useState("");
  useEffect(()=>pick(new URLSearchParams(location.search).get("photo")||""),[]);
  const [selection,setSelection]=useState<Selection>();
  const load=useCallback(async()=>{
    try {
      setData(await request<Office>("/api/consultations",{cache:"no-store"},session.token));
      setError("");
    } catch(e){ setError((e as Error).message); }
  },[session.token]);
  useEffect(()=>{load();},[load]);
  const farmName=(id:number|null)=>data?.farms.find(f=>f.id===id)?.name||"";
  const match=(id:number|null, fields:string[])=>(!farm||farm===id)&&[farmName(id),...fields].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const all=(data?.visits||[]).filter(v=>match(v.farm_id,[v.advisor,v.visited,v.issue,v.observation,v.action,v.outcome||""]));
  const groups=[all,all.filter(v=>!v.outcome),all.filter(v=>!v.shared)];
  const photos=(data?.photos||[]).filter(d=>match(d.farm_id,[d.title,d.summary,d.date_hint,d.transcription,d.document_id]));
  const doc=photos.find(d=>d.document_id===id)||photos[0];
  const pages=(data?.photos||[]).filter(d=>d.note_id===doc?.note_id);
  const notes=Array.from(new Set(photos.map(d=>d.note_id))).map(key=>photos.filter(d=>d.note_id===key));
  const index=pages.indexOf(doc);
  const title=(d:Source)=>farmName(d.farm_id)||d.title.replace(d.date_hint,"").trim()||d.title;
  const rows=groups[tab]||[];
  const choose=(s:Selection)=>{setSelection(s);window.scrollTo({top:0});};
  return <div className={"bh "+css.office}>
    <header className="bh-head">
      <div><h1>{t("컨설팅 관리")}</h1><span>담당 농장 {data?.farms.length??0}곳 · 방문 기록과 후속 조치</span></div>
      <button className={css.new} disabled={!data?.farms.length} onClick={()=>choose({farm,compose:true})}>＋ 방문 기록 작성</button>
    </header>
    {error&&<p role="alert">{error} <button onClick={load}>다시 조회</button></p>}
    {selection ? <>
      <div className={css.tools}>
        <button onClick={()=>{setSelection(undefined);load();}}>← 전체 목록</button>
        {selection.farm ? <strong>{farmName(selection.farm)}</strong> :
          <select autoFocus aria-label="방문 농장 선택" value="" onChange={e=>choose({farm:Number(e.target.value),compose:true})}>
            <option value="" disabled>방문 농장을 선택하세요</option>
            {data?.farms.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
          </select>}
      </div>
      {selection.farm>0&&<ConsultationPanel expanded key={JSON.stringify(selection)} compose={selection.compose}
        selected={selection.visit} imported={selection.source} name={farmName(selection.farm)}
        token={session.token} role={session.user.role} farmId={selection.farm} onSaved={()=>{load();setSelection(undefined);setTab(0);setQ("");}}/>}
    </> : data && <>
      <div className={css.tools}>
        <select aria-label="담당 농장" value={farm} onChange={e=>setFarm(Number(e.target.value))}>
          <option value="0">전체 농장</option>{data.farms.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <input type="search" value={q} placeholder="농장, 수의사, 날짜, 상담 내용 검색" onChange={e=>setQ(e.target.value)}/>
        {farm>0&&<button onClick={()=>choose({farm})}>생산 경고와 이력 보기</button>}
      </div>
      <nav className={css.tabs}>{[3,0,1,2].map(i=>
        <button key={i} aria-pressed={tab===i} onClick={()=>setTab(i)}>{["방문 기록","결과 대기","미공유","사진 일지"][i]} <b>{groups[i]?.length??photos.length}</b></button>)}</nav>
      {tab===3&&doc&&<div className={css.archive}>
        <aside aria-label="방문별 사진">
          <div className={css.count}>노트 {notes.length}건 · 사진 {photos.length}장</div>
          {notes.map(group=><button key={group[0].note_id} aria-pressed={doc.note_id===group[0].note_id}
              onClick={()=>pick(group[0].document_id)}>
            <small>{group[0].date_hint||"날짜 미상"} · {group.length}장</small>
            <strong>{title(group[0])}</strong><span>{group[0].summary}</span>
          </button>)}
        </aside>
        <article>
          <header><div><small>{doc.date_hint||"날짜 미상"} · {doc.farm_id?"농장 연결됨":"노트 기준"}</small>
            <h2>{title(doc)}</h2></div>
            <div className={css.controls}>
              <button disabled={!index} onClick={()=>{setQ("");pick(pages[index-1].document_id);}} aria-label="이전 사진">‹</button>
              {index+1} / {pages.length}
              <button disabled={index===pages.length-1} onClick={()=>{setQ("");pick(pages[index+1].document_id);}} aria-label="다음 사진">›</button>
            </div>
          </header>
          <div className={css.spread}>
            <div><small>사진 요약</small><h3>{doc.summary}</h3>
              {doc.transcription&&<><small>손글씨 부분 판독</small><Reading text={doc.transcription}/></>}
              {doc.saved?<strong>방문 기록에 연결됨</strong>:!!doc.farm_id&&<button onClick={()=>choose({farm:doc.farm_id!,source:{...doc,transcription:doc.transcription||doc.summary},compose:true})}>방문 기록 작성</button>}
            </div>
            <Viewer key={doc.document_id} id={doc.document_id} token={session.token}/>
          </div>
        </article>
      </div>}
      <div className={css.list}>
        {rows.map(v=><button key={v.id} onClick={()=>choose({farm:v.farm_id,visit:v.id})}>
          <span>{v.visited}<br/><strong>{farmName(v.farm_id)}</strong></span>
          <span><strong>{v.issue} · {v.advisor}</strong><small>{v.outcome?"후속 결과 등록됨":"후속 결과 대기"}</small></span>
          <span>{v.shared?"공유됨":"내부"} ›</span>
        </button>)}
        {!(tab===3?photos.length:rows.length)&&<p>{q||farm?"검색 결과가 없습니다.":tab===3?"이관된 사진 일지가 없습니다.": "해당하는 방문 기록이 없습니다."}</p>}
      </div>
    </>}
  </div>;
}
