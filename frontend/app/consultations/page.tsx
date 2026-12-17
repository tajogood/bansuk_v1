"use client";
import { useCallback, useEffect, useState } from "react";
import { loadSession, request } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import NeedLogin from "@/components/NeedLogin";
import ConsultationPanel from "@/components/ConsultationPanel";
import css from "./office.module.css";

type Visit = { id:number; farm_id:number; visited:string; advisor:string; issue:string;
  observation:string; action:string; outcome:string|null; shared:boolean };
type Source = { farm_id:number; note_id:string; title:string; date_hint:string; document_id:string; transcription:string };
type Office = { farms:{id:number;name:string}[]; visits:Visit[]; pending:Source[] };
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
  const [tab,setTab]=useState(0);
  const [selection,setSelection]=useState<Selection>();
  const load=useCallback(async()=>{
    try {
      setData(await request<Office>("/api/consultations",{cache:"no-store"},session.token));
      setError("");
    } catch(e){ setError((e as Error).message); }
  },[session.token]);
  useEffect(()=>{load();},[load]);
  const farmName=(id:number)=>data?.farms.find(f=>f.id===id)?.name||"";
  const match=(id:number, fields:string[])=>(!farm||farm===id)&&[farmName(id),...fields].join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const all=(data?.visits||[]).filter(v=>match(v.farm_id,[v.advisor,v.visited,v.issue,v.observation,v.action,v.outcome||""]));
  const groups=[all,all.filter(v=>!v.outcome),all.filter(v=>!v.shared)];
  const pending=(data?.pending||[]).filter(d=>match(d.farm_id,[d.title,d.transcription,d.document_id]));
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
      <nav className={css.tabs}>{["전체 기록","결과 대기","미공유","이관 자료 검토"].map((label,i)=>
        <button key={i} aria-pressed={tab===i} onClick={()=>setTab(i)}>{label} <b>{groups[i]?.length??pending.length}</b></button>)}</nav>
      {tab===3&&<p>농장이 연결된 부분 판독문만 표시합니다. 사진 번호로 원본을 확인한 뒤 내부 기록으로 저장하세요.</p>}
      <div className={css.list}>
        {rows.map(v=><button key={v.id} onClick={()=>choose({farm:v.farm_id,visit:v.id})}>
          <span>{v.visited}<br/><strong>{farmName(v.farm_id)}</strong></span>
          <span><strong>{v.issue} · {v.advisor}</strong><small>{v.observation}</small></span>
          <span>{v.shared?"공유됨":"내부"} · {v.outcome?"결과 등록":"결과 대기"} ›</span>
        </button>)}
        {tab===3&&pending.map(d=><button key={d.document_id} onClick={()=>choose({farm:d.farm_id,source:d,compose:true})}>
          <span>{d.date_hint}<br/><strong>{farmName(d.farm_id)}</strong></span>
          <span>사진 {d.document_id}<small>{d.transcription}</small></span><span>검토하기 ›</span>
        </button>)}
        {!(tab===3?pending.length:rows.length)&&<p>{q?"검색 결과가 없습니다.":tab===3?"검토할 판독문이 없습니다.":tab===0?"등록된 방문 기록이 없습니다. 위에서 방문 기록을 작성하거나 이관 자료를 검토하세요.":"해당하는 기록이 없습니다."}</p>}
      </div>
    </>}
  </div>;
}
