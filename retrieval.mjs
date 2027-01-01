const stop=new Set('a the and are of at in to my me is this on it where who how what when which would will could should i was do does that for an with from about please explain'.split(' '))
export const words=text=>(text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)||[]).filter(w=>!stop.has(w)).map(w=>w.replace(/(ing|ed|s)$/i,m=>w.length>5? '':m))
export function overviewQuery(q){
  return /^(?:please\s+)?(?:summari[sz]e|summary|overview|main (?:ideas|points)|key (?:findings|points))(?:\s+(?:of|the|this|these|my|book|pdf|document|files?|excerpts?|sources?|main|points|all|text|it))*[.?!\s]*$/i.test(q.trim())
}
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
  const quantities=new Set(measurements(question))
  const ask=[...new Set(words(question))]
  const prior=[...new Set(words(previous))].slice(0,18)
  const overview=overviewQuery(question)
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
  const ranked=chunks.map((c,i)=>({c,score:3*measurementMatches(quantities,c.text)+vocabulary.reduce((s,w,k)=>s+(bags[i].has(w)?weights[k]:0),0)}))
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
export function excerpt(hit,question,prior='',generated=false){
  const terms=new Set(words(question)), context=new Set(words(prior))
  const pieces=hit.text.split(/\n{2,}/).map(s=>s.trim()).filter(Boolean)
  const quantities=new Set(measurements(question))
  const punctuated=s=>/[.!?。！？]/u.test(s)
  const body=pieces.filter(punctuated)
  const segmenter=new Intl.Segmenter('en',{granularity:'sentence'})
  const sentences=(body.length?body:pieces).flatMap(s=>Array.from(
    segmenter.segment(s),part=>part.segment))
  const hasStatement=sentences.some(t=>/[.!。！]$/u.test(t.trim()))
  // Scanned labels and table rows often lack punctuation. Keep directly
  // matching rows eligible, after prose so headings lose lexical ties.
  if(body.length&&body.length<pieces.length)for(const row of pieces){
    if(punctuated(row)||/^(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(row))continue
    if(words(row).some(w=>terms.has(w))||measurementMatches(quantities,row))sentences.push(row)
  }
  let text='',score=-1,matched=0
  for(const part of sentences){
    const candidate=part.trim()
    if(hasStatement&&/[?？]$/u.test(candidate))continue
    let n=0
    for(const w of new Set(words(candidate))){
      // New evidence in the answer outweighs words copied from the question.
      if(terms.has(w))n+=generated&&!context.has(w)?5:1
      else if(!generated&&context.has(w))n+=.12
    }
    // In a request for an action, prefer the predicate over repeated place names.
    const action=question.match(/\b(?:must|should|can|will|does|did)\b(.+?)(?:\s+(?:at|to|from|for|on|in)\b|[?.!]|$)/i)
    if(!generated&&action&&words(candidate).includes(words(action[1]).at(-1)))n+=4
    if(n>0&&/^(?:a|an|the)?\s*[^.!?]{1,65}\s+(?:is|means|refers to)\s/i.test(candidate)&&/what (?:is|are)|define/i.test(generated?prior:question))n+=4
    const shared=measurementMatches(quantities,candidate)
    if(!generated)n+=3*shared
    const coverage=generated?shared:0
    if(coverage>matched||(coverage===matched&&n>score)){
      matched=coverage;score=n;text=candidate
    }
  }
  return generated&&!matched&&score<=0?{...hit,text:''}:text?{...hit,text}:hit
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

// Reject missing evidence and numbers absent from the cited passages.
// Lexical checks cannot prove entailment. Keep the source accessible.
// A number by itself cannot support a different unit or sign.
export function measurements(text){
  const tokens=text.normalize('NFKC').replaceAll('−','-').toLowerCase()
    .match(/[+-]?\d+(?:[.,]\d+)*\s*(?:%|percent(?:age)?\b|(?:km|cm|mm|mg|kg|ml|ms|gb|mb|kb|hz|mhz|ghz|kw|years?|months?|weeks?|days?|hours?|minutes?|seconds?)\b)/gu)||[]
  return tokens.map(x=>x.replace(/\s/g,'').replace(/percent(age)?$/,'%').replace(/(year|month|week|day|hour|minute|second)s$/,'$1').replace(/^\+/, ''))
}
// Count distinct signed amounts once. Skip scanning candidate text on
// ordinary queries, including long books with thousands of pages.
export function measurementMatches(quantities,text){
  if(!quantities.size)return 0
  let matches=0
  for(const value of new Set(measurements(text)))if(quantities.has(value))matches++
  return matches
}
// Keep each citation group coupled to the prose immediately before it.
function citationGroups(paragraph){
  const groups=[]
  let start=0
  for(const match of paragraph.matchAll(/(?:\[\d+\]\s*)+/g)){
    const statement=paragraph.slice(start,match.index).trim()
    if(!/[\p{L}\p{N}]/u.test(statement)||/[\[\]]/.test(statement))return []
    const ids=[...match[0].matchAll(/\[(\d+)\]/g)].map(m=>Number(m[1]))
    groups.push({statement,ids})
    start=match.index+match[0].length
  }
  return /[\p{L}\p{N}\[\]]/u.test(paragraph.slice(start))?[]:groups
}
export function supported(raw,hits){
  const answer=grounded(raw,hits)
  if(!answer)return ''
  // Keep adjacent references together. Never borrow a measurement from
  // another independently cited statement in the same paragraph.
  for(const paragraph of answer.split(/\n+/)){
    const groups=citationGroups(paragraph)
    if(!groups.length)return ''
    for(const {statement,ids} of groups){
      const local=ids.map(id=>hits[id-1].text)
      const tokens=new Set(words(statement))
      const meaningful=[...tokens].filter(t=>/\p{L}/u.test(t))
      const passages=local.map(s=>new Set(words(s)))
      if(meaningful.length&&passages.some(bag=>!meaningful.some(t=>bag.has(t))))return ''
      const matches=meaningful.filter(t=>passages.some(bag=>bag.has(t)))
      if(matches.length<Math.min(3,Math.ceil(meaningful.length*.4)))return ''
      const claims=measurements(statement)
      // Dates, counts and decimals without units also need local evidence.
      const literals=statement.match(/\d+(?:[.,]\d+)*/g)||[]
      if(!literals.length)continue
      const citedNumbers=new Set(local.flatMap(text=>text.match(/\d+(?:[.,]\d+)*/g)||[]))
      if(literals.some(n=>!citedNumbers.has(n)))return ''
      if(!claims.length)continue
      const evidence=new Set(local.flatMap(text=>measurements(text)))
      if(claims.some(q=>!evidence.has(q)))return ''
    }
    const sources=[...paragraph.matchAll(/\[(\d+)\]/g)].map(m=>hits[Number(m[1])-1].text)
    const claim=paragraph.replace(/\[\d+\]/g,'').trim()
    const terms=new Set(words(claim))
    if(!sources.every(s=>words(s).some(w=>terms.has(w))))return ''
    const numbers=new Set(sources.join(' ').match(/\d+(?:[.,]\d+)*/g))
    if((claim.match(/\d+(?:[.,]\d+)*/g)||[]).some(n=>!numbers.has(n)))return ''
    const quantities=new Set(sources.flatMap(measurements))
    if(measurements(claim).some(value=>!quantities.has(value)))return ''
    const evidence=new Set(words(sources.join(' ')))
    const overlap=[...terms].filter(w=>evidence.has(w)).length
    if(overlap<Math.min(3,Math.ceil(terms.size*.4)))return ''
  }
  return answer
}
export function reference(hit,answer,index,q){
  const claim=answer.split(/\n+/).flatMap(citationGroups)
    .filter(group=>group.ids.includes(index)).map(group=>group.statement).join(' ').trim()
  if(!claim)return {...hit,text:''}
  const lead=Array.from(new Intl.Segmenter('en',{granularity:'sentence'}).segment(claim))[0]?.segment
  const focus=lead&&words(lead).some(w=>words(hit.text).includes(w))?lead:claim
  return excerpt(hit,focus,q,true)
}

// A labelled extractive fallback, without silently presenting it as model output.
export function studyExtract(hits,q){
  const result=[]
  for(const hit of hits){
    const focus=excerpt(hit,q).text
    const sentences=hit.text.split(/\n{2,}/).flatMap(p=>Array.from(
      new Intl.Segmenter('en',{granularity:'sentence'}).segment(p),x=>x.segment.trim()))
      .filter(t=>t.length>=12&&/[.!。！]$/u.test(t))
    const i=sentences.indexOf(focus)
    if(i<0&&!overviewQuery(q))continue
    const width=overviewQuery(q)?Math.ceil(5/hits.length):4
    const start=overviewQuery(q)?0:Math.max(0,Math.min(i,sentences.length-width))
    for(const text of sentences.slice(start,start+width)){
      if(!result.some(h=>h.text===text))result.push({...hit,text})
      if(result.length===5)return result
    }
    if(!overviewQuery(q)&&result.length>=3)break
  }
  return result
}

