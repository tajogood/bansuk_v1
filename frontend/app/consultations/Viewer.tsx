import {useEffect,useRef,useState} from "react";
import {API_URL} from "@/lib/api";
import css from "./office.module.css";

function Photo({id,token,full=false}:{id:string;token:string;full?:boolean}){
  const [src,set]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    let url="";
    fetch(API_URL+"/api/consultations/photos/"+encodeURIComponent(id)+(full?"":"?preview=true"),{
      headers:{Authorization:"Bearer "+token},cache:"no-store",signal:controller.signal
    }).then(r=>{if(!r.ok)throw Error();return r.blob();}).then(blob=>{
      if(!controller.signal.aborted){url=URL.createObjectURL(blob);set(url);}
    }).catch(()=>{if(!controller.signal.aborted)set("failed");});
    return ()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[id,token,full]);
  return src==="failed"?<span role="alert">사진을 불러올 수 없습니다.</span>:src?<img src={src} alt={"상담 원본 "+id}/>:<span>사진 불러오는 중…</span>;
}

export default function Viewer({id,token}:{id:string;token:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,show]=useState(false);
  const [zoom,scale]=useState(1);
  const [turn,rotate]=useState(0);
  return <>
    <button className={css.preview} onClick={()=>{show(true);dialog.current?.showModal();}}>
      <Photo id={id} token={token}/><strong>원본 확대 ↗</strong>
    </button>
    <dialog className={css.modal} aria-label="원본 사진" ref={dialog} onClose={()=>{show(false);rotate(0);scale(1);}}>
      <div className={css.controls}>
        <button disabled={zoom<=1} onClick={()=>scale(zoom-.5)}>축소</button>{zoom*100}%
        <button disabled={zoom>=4} onClick={()=>scale(zoom+.5)}>확대</button>
        <button onClick={()=>rotate((turn+1)%4)}>회전</button>
        <button onClick={()=>dialog.current?.close()}>닫기</button>
      </div>
      <div className={css.scroll}>
        <div style={{width:zoom*100+"%",height:zoom*100+"%"}}>
          <div style={{transform:"rotate("+turn*90+"deg)",width:turn%2?zoom*72+"dvh":"100%",height:turn%2?zoom*90+"vw":"100%"}}>
            {open&&<Photo id={id} token={token} full/>}
          </div>
        </div>
      </div>
    </dialog>
  </>;
}
