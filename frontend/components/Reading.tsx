import styles from "./ConsultationPanel.module.css";

export function structuredText(text:string) {
  // "2026. 11. 17." 처럼 띄어 쓴 날짜를 먼저 붙여 써서, 문장 나누기에서 날짜가 쪼개지지 않게 한다
  text=text.replace(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})(?=\.|\s|$)/g,"$1.$2.$3");
  return text.replace(/^(.*?수의 컨설팅 (?:기록|일지))\. (?:방문일자 )?(\d{4}[.년] ?\d{1,2}[.월] ?\d{1,2}일?)(?: [①②])?\. /,"$1 · $2\n")
    .replace(/\.\s+(?:\d\.\s+)?(?=\S)/g,".\n").trim();
}

export default function Reading({text}:{text:string}) {
  const lines=structuredText(text).split(/\n+/);
  const heading=lines[0]?.includes("컨설팅 기록 ·")||lines[0]?.includes("컨설팅 일지 ·")?lines.shift():null;
  // Compare only explicitly dated readings. Missing prior measurements stay blank.
  const prev=lines[0]?.match(/^(\d+동) (\d+월 \d+일) 방문 시 산란율 ([\d.~]+%)(?: 수준)?\.?$/);
  const now=lines[1]?.match(/^현재 ([\d.~]+%(?: 이상| 이하)?)\.?$/);
  const rows:string[][]=[];
  if(prev&&now){
    rows.push([prev[1],prev[3],now[1]]);
    lines.splice(0,2);
    const parts=lines[0]?.replace(/\.$/,"").split(/,\s*/).map(s=>s.match(/^(\d+동) ([\d.~]+%)$/));
    if(parts?.every(Boolean)){
      for(const m of parts)if(m)rows.push([m[1],"—",m[2]]);
      lines.shift();
    }
  }
  // Also group independent current-rate statements, preserving other notes.
  const current=lines.map(x=>x.match(/^(\d+동) 현재 산란율 ([\d.~]+%)\.?$/));
  if(!rows.length&&current.filter(Boolean).length>=2){
    for(const m of current)if(m)rows.push([m[1],"",m[2]]);
    for(let i=current.length-1;i>=0;i--)if(current[i])lines.splice(i,1);
  }
  return <section className={styles.reading}>
    {heading&&<div>{heading}</div>}
    {!!rows.length&&<div className={styles.compare}><strong>산란율</strong>
      <table><thead><tr><th>계사</th>{prev&&<th>{prev[2]}</th>}<th>이번 방문</th></tr></thead>
        <tbody>{rows.map(([house,before,after],i)=><tr key={i}><th>{house}</th>{prev&&<td>{before}</td>}<td><strong>{after}</strong></td></tr>)}</tbody></table></div>}
    {!!lines.length&&<ul>{lines.map((x,i)=><li key={i}>{x}</li>)}</ul>}
  </section>;
}
