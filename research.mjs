import {words,overviewQuery,measurements,measurementMatches} from './retrieval.mjs'
import {pageRange} from './long.mjs'

export function recall(turns,q,scope=''){
  const recent=turns.filter(t=>(t.scope||'')===scope&&['answer','summary'].includes(t.kind||'answer')).slice(-8)
  const terms=new Set(words(q))
  const ranked=recent.map((t,i)=>{
    const overlap=[...new Set(words(t.q+' '+t.a))].filter(w=>terms.has(w)).length
    return {t,i,score:overlap*3+i*.15+(i===recent.length-1?2:0)}
  }).sort((a,b)=>b.score-a.score).slice(0,4).sort((a,b)=>a.i-b.i)
  const previous=ranked.map(({t})=>'Q '+t.q.slice(0,100)+' A '+t.a.replace(/\[\d+\]/g,'').slice(0,128)).join('\n')
  return {previous,prior:ranked.reverse().map(({t})=>t.q+' '+t.a.slice(0,140)).join(' ')}
}

async function* pages(db,doc){
  if(!doc.total){
    for(const [i,text] of doc.pages.entries())yield {n:i+1,text}
    return
  }
  for(let i=1;i<=doc.total;){
    const batch=await new Promise((resolve,reject)=>{
      const r=db.transaction('pages').objectStore('pages').getAll(pageRange(doc.id,i,doc.total),32)
      r.onsuccess=()=>resolve(r.result)
      r.onerror=()=>reject(r.error)
    })
    if(!batch.length)break
    i=batch.at(-1).n+1
    for(const p of batch)yield p
  }
}

export async function chapters(db,doc){
  const list=[]
  let count=0
  for await(const {n,text} of pages(db,doc)){
    count++
    for(const m of text.matchAll(/^(?:chapter|unit|part|lesson)\s+(?:\d{1,4}|[ivxlcdm]+)\b[^\n]{0,90}$/gim)){
      const title=m[0].trim()
      if(/\.{3}/.test(title)||list.at(-1)?.title===title)continue
      if(list.length>=500)throw Error('Too many headings. Open a smaller section.')
      const prefix=text.slice(0,m.index).trim()
      const boundary=prefix.length<75&&!/[.!?]/.test(prefix)?0:m.index
      list.push({title,start:n,offset:m.index,boundary})
    }
  }
  if(count!==doc.total&&doc.total)throw Error('Finish indexing before detecting chapter boundaries.')
  return list.map((c,i)=>({...c,end:list[i+1]?.start??(doc.total||doc.pages.length),until:list[i+1]?.boundary}))
}

export function splitPassages(text){
  const chunks=[]
  let start=0
  while(start<text.length){
    let end=Math.min(start+940,text.length)
    if(end<text.length){
      const cut=Math.max(text.lastIndexOf('. ',end-1),text.lastIndexOf('\n',end-1))
      if(cut>start+400)end=cut+1
    }
    const part=text.slice(start,end).trim()
    if(part)chunks.push(part)
    if(end>=text.length)break
    start=end-(text[end-1]==='.'||text[end-1]==='\n'?0:100)
  }
  return chunks
}

export async function* passages(db,docs,chapter,signal){
  let deadline=performance.now()+12
  for(const d of docs)for await(const {n,text} of pages(db,d)){
    signal?.throwIfAborted()
    if(chapter&&n>chapter.end)break
    if(chapter&&n<chapter.start)continue
    const piece=text.slice(n===chapter?.start?chapter.offset:0,n===chapter?.end?chapter.until:undefined)
    for(const part of splitPassages(piece)){
      // In-memory books can otherwise keep the main thread in microtasks.
      if(performance.now()>=deadline){
        if(globalThis.scheduler?.yield)await globalThis.scheduler.yield()
        else await new Promise(resolve=>setTimeout(resolve,0))
        deadline=performance.now()+12
      }
      signal?.throwIfAborted()
      yield {id:d.id,page:n,text:part}
    }
  }
}

let worker,idle,cancel
export function release(){
  clearTimeout(idle)
  worker?.terminate()
  worker=null
  cancel?.()
}
function semantic(query,texts,signal,onState=()=>{}){
  signal.throwIfAborted()
  if(cancel)release()
  clearTimeout(idle)
  if(!worker){
    onState('loading')
    worker=new Worker('/semantic.mjs',{type:'module'})
  }
  const active=worker
  return new Promise((resolve,reject)=>{
    const finish=(error,scores)=>{
      if(cancel!==stop)return
      cancel=null
      clearTimeout(timeout)
      signal.removeEventListener('abort',abort)
      active.onmessage=active.onerror=active.onmessageerror=null
      if(error){
        release()
        onState(error.name==='AbortError'?'idle':'fallback')
        reject(error)
      }else{
        onState('ready')
        idle=setTimeout(()=>{release();onState('idle')},90000)
        resolve(scores)
      }
    }
    const timeout=setTimeout(()=>finish(Error('Semantic search timed out.')),90000)
    const abort=()=>finish(signal.reason)
    const stop=()=>finish(new DOMException('Search stopped.','AbortError'))
    cancel=stop
    signal.addEventListener('abort',abort,{once:true})
    active.onerror=active.onmessageerror=()=>finish(Error('Semantic worker failed.'))
    active.onmessage=({data})=>{
      if(data?.stage==='verified'||data?.stage==='searching'){onState(data.stage);return}
      const scores=data?.scores
      if(!Array.isArray(scores)||scores.length!==texts.length||!scores.every(Number.isFinite)){
        finish(Error('Invalid semantic results.'))
      }else finish(null,scores)
    }
    try{active.postMessage({query,texts})}catch(error){finish(error)}
  })
}

// Keep distinct evidence within each source. Identical text from separate
// documents remains independently citable.
function passageKey(h){
  return JSON.stringify([h.id,h.text?.normalize('NFKC').replace(/\s+/gu,' ').trim()??h.page])
}
function shortlist(ranked,limit){
  const keep=new Set(),keys=new Set(),sources=new Set()
  for(const h of ranked){
    if(keep.size===limit)break
    if(sources.has(h.id))continue
    sources.add(h.id)
    keys.add(passageKey(h))
    keep.add(h)
  }
  for(const h of ranked){
    if(keep.size===limit)break
    const key=passageKey(h)
    if(keys.has(key))continue
    keys.add(key)
    keep.add(h)
  }
  return ranked.filter(h=>keep.has(h))
}
export function combine(candidates,scores){
  return shortlist(candidates.map((h,i)=>({...h,similarity:scores[i],
    score:h.lex*.52+Math.max(0,scores[i])*.48}))
    .filter(h=>h.lex>0||h.similarity>=.26)
    .sort((a,b)=>b.score-a.score),6)
}

// Bound the candidate pool even on a 10,000-page book. Sample across the
// selection plus top lexical results, never retaining the full text index.
export async function search(db,docs,q,prior,chapter,hybrid,signal,notify,onState=()=>{}){
  const summary=overviewQuery(q),terms=new Set(words(q)),context=new Set(words(prior).slice(0,18))
  const quantities=new Set(measurements(q))
  const phrases=Array.from(q.matchAll(/["“]([^"”]{3,160})["”]/gu),m=>m[1].trim().replace(/\s+/gu,' ').toLowerCase()).filter(p=>p.length>=3).slice(0,4)
  let top=[],sample=[],count=0
  const cap=summary?6:40
  const stream=()=>passages(db,docs,chapter,signal)
  for await(const h of stream()){
    count++
    if(!summary){
      let score=0
      for(const w of new Set(words(h.text)))score+=terms.has(w)?1:context.has(w)?.12:0
      score+=3*measurementMatches(quantities,h.text)
      h.lex=Math.min(1,score/Math.max(1,terms.size+3*quantities.size))
      if(phrases.length){
        const source=h.text.toLowerCase().replace(/\s+/gu,' ')
        const found=phrases.filter(p=>source.includes(p)).length
        h.lex=h.lex*.65+.35*found/phrases.length
      }
      if(h.lex>0){
        top.push(h)
        top.sort((a,b)=>b.lex-a.lex)
        if(top.length>12)top=shortlist(top,12)
      }
    }
    if(count<=cap)sample.push(h)
  }
  if(count>cap&&(summary||hybrid)){
    sample=[]
    let i=0
    for await(const h of stream()){
      if(i++===Math.round(sample.length*(count-1)/(cap-1)))sample.push({...h,lex:0})
    }
  }
  signal.throwIfAborted()
  if(summary)return {hits:sample,label:count>cap?'Sampled 6 of '+count+' passages':'All '+count+' passage'+(count===1?'':'s')}
  top=shortlist(top,12)
  if(!hybrid)return {hits:shortlist(top,6),label:'Chapter search'}
  const unique=new Map()
  for(const h of [...top,...sample]){
    const key=passageKey(h)
    if(!unique.has(key))unique.set(key,h)
  }
  const pool=[...unique.values()]
  if(!pool.length)return {hits:[]}
  notify('Searching by meaning on this device…')
  try{
    const follow=/\b(it|they|them|that|those|its|this|he|she|there|more|why|their)\b/i.test(q)
    const query=follow&&prior?q+' '+prior.slice(0,160):q
    const scores=await semantic(query,pool.map(h=>h.text),signal,onState)
    return {hits:combine(pool,scores),label:'Hybrid · '+pool.length+' of '+count+' passages compared by meaning'}
  }catch(e){
    signal.throwIfAborted()
    if(e.name==='AbortError')throw e
    onState('fallback')
    return {hits:shortlist(top,6),label:'Model unavailable · keyword results only'}
  }
}

// If no query terms occur in the winning passage, compare its sentences
// instead of silently quoting the first sentence.
export async function semanticLine(hit,q,signal,onState){
  if(!(hit.similarity>=.26))return null
  const tokens=new Set(words(q))
  if(words(hit.text).some(w=>tokens.has(w)))return null
  const segmenter=new Intl.Segmenter('en',{granularity:'sentence'})
  const unique=new Set()
  for(const paragraph of hit.text.split(/\n{2,}/)){
    for(const {segment} of segmenter.segment(paragraph)){
      const line=segment.trim()
      if(line.length>=8&&/[.!。！]$/u.test(line))unique.add(line)
      if(unique.size===16)break
    }
    if(unique.size===16)break
  }
  if(!unique.size)return null
  const distinct=[...unique]
  const scores=await semantic(q,distinct,signal,onState)
  const best=Math.max(...scores)
  if(best<.22)throw Error('No close sentence found. Try another phrase.')
  return {...hit,text:distinct[scores.indexOf(best)]}
}

