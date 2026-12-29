const stop=new Set('a the and are of at in to my me is this on it where who how what when which would will could should i was do does that for an with from about please explain'.split(' '))
export const words=text=>(text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)||[]).filter(w=>!stop.has(w)).map(w=>w.replace(/(ing|ed|s)$/i,m=>w.length>5? '':m))
export function rank(docs,question,previous=''){
  const chunks=[]
  for(const d of docs) d.pages.forEach((page,n)=>{
    for(let i=0;i<page.length;i+=820){
      const text=page.slice(i,i+940).trim()
      if(text)chunks.push({id:d.id,page:n+1,text})
      if(i+940>=page.length)break
    }
  })
  if(!chunks.length)return []
  const ask=[...new Set(words(question))]
  const prior=[...new Set(words(previous))].slice(0,18)
  const overview=/summari[sz]e|summary|overview|main (ideas|points)|key (findings|points)/i.test(question)
  if(overview){
    const groups=docs.map(d=>chunks.filter(c=>c.id===d.id)).filter(g=>g.length)
    const result=[]
    for(let i=0;i<Math.ceil(6/groups.length);i++)for(const group of groups){
      const item=group[Math.floor(i*group.length/Math.ceil(6/groups.length))]
      if(!result.includes(item))result.push(item)
    }
    return result.slice(0,6)
  }
  const vocabulary=[...new Set([...ask,...prior])]
  const bags=chunks.map(c=>new Set(words(c.text)))
  const weights=vocabulary.map(w=>Math.log(1+(chunks.length+1)/(1+bags.filter(b=>b.has(w)).length))*(ask.includes(w)?1:.24))
  const ranked=chunks.map((c,i)=>({c,score:vocabulary.reduce((s,w,k)=>s+(bags[i].has(w)?weights[k]:0),0)}))
    .sort((a,b)=>b.score-a.score).filter(r=>r.score>0)
  // Preserve evidence from each selected source before filling the remaining slots.
  const best=docs.map(d=>ranked.find(r=>r.c.id===d.id)).filter(Boolean)
  return [...new Set([ranked[0],...best,...ranked].filter(Boolean))].slice(0,6).map(r=>r.c)
}

export function cited(text,total){
  if(!text.trim()||text.includes('UNKNOWN'))return false
  return text.trim().split(/\n+/).every(p=>{
    const refs=[...p.matchAll(/\[(\d+)\]/g)]
    return refs.length&&refs.every(m=>Number(m[1])>0&&Number(m[1])<=total)
  })
}

export async function streamAnswer(response,progress){
  if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||'Cloud service unavailable.')
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending='',answer='',complete=false
  try{
    while(!complete){
      const {done,value}=await reader.read()
      pending+=(value||'')+(done?'\n':'')
      const lines=pending.split('\n')
      pending=lines.pop()
      for(const line of lines){
        if(!line.startsWith('data:'))continue
        const raw=line.slice(5).trim()
        if(raw==='[DONE]'){complete=true;break}
        const data=JSON.parse(raw)
        if(data.error)throw Error('The service could not finish the answer.')
        answer+=data.response??data.choices?.[0]?.delta?.content??''
        if(answer.length>8000)throw Error('Answer too long.')
        progress(answer)
      }
      if(done)break
    }
  }finally{await reader.cancel().catch(()=>{})}
  if(!complete||!answer.trim())throw Error('Incomplete response. Try again.')
  return answer.trim()
}

// Derive references from the source text, never from a generated quotation.
export function excerpt(hit,question,prior=''){
  const terms=new Set(words(question)), context=new Set(words(prior))
  const pieces=hit.text.split(/\n{2,}/).map(s=>s.trim()).filter(Boolean)
  const body=pieces.filter(s=>/[.!?。！？]/u.test(s))
  const sentences=(body.length?body:pieces).flatMap(s=>Array.from(
    new Intl.Segmenter('en',{granularity:'sentence'}).segment(s),part=>part.segment))
  let text='',score=-1
  for(const part of sentences){
    const candidate=part.trim()
    let n=0
    for(const w of new Set(words(candidate)))n+=terms.has(w)?1:context.has(w)?.12:0
    if(n>score){score=n;text=candidate}
  }
  return text?{...hit,text}:hit
}
export function grounded(raw,hits){
  // Normalize grouped IDs and a citation placed on its own line.
  const answer=raw.replace(/\[(\d+(?:,\s*\d+)+)\]/g,(_,ids)=>ids.split(/,\s*/).map(x=>'['+x+']').join(' '))
    .replace(/\n+\s*(\[\d+\])(?=\s*$)/g,' $1').trim()
  if(cited(answer,hits.length))return answer
  // Repair only a literal, unique source match. Never guess a citation for a paraphrase.
  if(answer.length<16||/[\[\]]|UNKNOWN/.test(answer))return ''
  const matches=hits.filter(h=>h.text.includes(answer))
  return matches.length===1?answer+' ['+(hits.indexOf(matches[0])+1)+']':''
}
