// Portable text copies deliberately exclude PDF blobs and incremental page stores.
const FORMAT='atlas-text-library'
const fail=message=>{throw Error(message)}
const short=(s,n)=>typeof s==='string'&&s.length<=n
const identity=t=>JSON.stringify([t.ids,t.q,t.a,t.hits.map(({id,page,text})=>[id,page,text]),t.kind??'',t.scope??''])
export function makeCopy(docs,turns){
  const sources=docs.filter(d=>!d.total).map(({id,name,pages})=>({id,name,pages}))
  const ids=new Set(sources.map(d=>d.id))
  return {format:FORMAT,version:1,docs:sources,turns:turns.filter(t=>t.ids.every(id=>ids.has(id)))}
}
export function validateCopy(raw){
  if(!raw||typeof raw!=='object'||(raw.format!==undefined&&(raw.format!==FORMAT||raw.version!==1))||
    (raw.format===undefined&&raw.version!==undefined))fail('Unsupported ATLAS copy format.')
  if(!Array.isArray(raw.docs)||raw.docs.length>20)fail('Keep up to 20 sources.')
  const docs=raw.docs.map(d=>{
    if(!d||!short(d.id,36)||! /^[a-f0-9-]{36}$/.test(d.id)||!short(d.name,180)||!d.name.trim()||
      !Array.isArray(d.pages)||!d.pages.length||d.pages.length>80||!d.pages.every(x=>typeof x==='string')||
      d.pages.reduce((n,s)=>n+s.length,0)>250000||!d.pages.some(s=>s.trim()))fail('Invalid source in copy.')
    return {id:d.id,name:d.name,pages:d.pages}
  })
  const byId=new Map(docs.map(d=>[d.id,d]))
  if(byId.size!==docs.length)fail('Duplicate source identifiers.')
  if(!Array.isArray(raw.turns)||raw.turns.length>120)fail('Invalid history.')
  const turns=raw.turns.map(t=>{
    if(!t||!Array.isArray(t.ids)||!t.ids.length||t.ids.length>3||new Set(t.ids).size!==t.ids.length||
      !t.ids.every(id=>byId.has(id))||!short(t.q,500)||!short(t.a,8000)||
      !Array.isArray(t.hits)||!t.hits.length||t.hits.length>6||
      // reference() leaves uncited slots empty to preserve citation numbers.
      !t.hits.some(h=>h?.text)||
      !t.hits.every((h,i)=>h&&t.ids.includes(h.id)&&Number.isInteger(h.page)&&h.page>0&&
        short(h.text,1000)&&byId.get(h.id).pages[h.page-1]?.includes(h.text)&&
        (h.text.trim()||(h.text===''&&['answer','summary'].includes(t.kind)&&!t.a.includes('['+(i+1)+']'))))||
      (t.kind!==undefined&&!short(t.kind,30))||(t.scope!==undefined&&!short(t.scope,500))||
      (t.info!==undefined&&!short(t.info,1000))||(t.starred!==undefined&&typeof t.starred!=='boolean'))fail('Invalid conversation in copy.')
    const {ids,q,a,kind,scope,info,starred}=t
    return {ids,q,a,hits:t.hits.map(({id,page,text})=>({id,page,text})),kind,scope,info,starred}
  })
  return {docs,turns}
}
// Keep the original PDF, page checkpoints and current history on this device.
// Reject conflicts or capacity overflow instead of replacing or truncating data.
export function mergeLibrary(currentDocs,currentTurns,raw){
  const copy=validateCopy(raw)
  const docs=[...currentDocs],turns=[...currentTurns]
  const byId=new Map(docs.map(d=>[d.id,d]))
  let sources=0,answers=0,bookmarks=0
  for(const d of copy.docs){
    const old=byId.get(d.id)
    if(old){
      if(old.total||old.name!==d.name||JSON.stringify(old.pages)!==JSON.stringify(d.pages))fail('Source conflict: '+d.name+'. No data was changed.')
    }else{docs.push(d);byId.set(d.id,d);sources++}
  }
  if(docs.length>20)fail('Not enough room for these sources. Keep up to 20 without removing your existing data.')
  const known=new Map()
  for(const [i,t] of turns.entries()){
    const key=identity(t)
    if(!known.has(key))known.set(key,[])
    known.get(key).push(i)
  }
  for(const t of copy.turns){
    const key=identity(t)
    if(known.get(key)?.length){
      const i=known.get(key).shift()
      if(t.starred&&!turns[i].starred){turns[i]={...turns[i],starred:true};bookmarks++}
    }else{turns.push(t);answers++}
  }
  if(turns.length>120)fail('Not enough room in history. Export existing chats before importing more.')
  return {docs,turns,sources,answers,bookmarks}
}
