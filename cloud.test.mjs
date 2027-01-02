import test from 'node:test'
import assert from 'node:assert/strict'
import worker from './worker.mjs'
import {cited,rank,streamAnswer} from './retrieval.mjs'
test('keep measurements paired with their source units',async()=>{
  const {supported}=await import('./retrieval.mjs')
  const hits=[{text:'The survey covered 12 km in 3 days. The response fell by 8 percent.'}]
  assert.ok(supported('The survey covered 12km in 3 days. [1]',hits))
  assert.ok(supported('The response fell by 8%. [1]',hits))
  for(const value of ['3 km in 12 days','12 mm','12%','−12 km'])
    assert.equal(supported('The survey covered '+value+'. [1]',hits),'')
})
test('separate measurements by citation group within one paragraph',async()=>{
  const {supported}=await import('./retrieval.mjs')
  const hits=[{text:'The first trail measures 12 km.'},{text:'The second trail measures 3 km.'}]
  assert.equal(supported('The first trail measures 3 km. [1] The second trail measures 12 km. [2]',hits),'')
  assert.ok(supported('The first trail measures 12 km. [1] The second trail measures 3 km. [2]',hits))
  assert.ok(supported('The first trail measures 12 km and 3 km. [1, 2]',hits))
})
const base='https://atlas.example'
const data={question:'When?',previous:'',passages:['On Tuesday.'],consent:true}
const good={limit:async()=>({success:true})}
function ask(payload=data,origin=base,overrides={}){
  return worker.fetch(new Request(base+'/api/ask',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(payload)}),
    {READER_LIMIT:good,SITE_LIMIT:good,...overrides})
}
test('rejects unapproved, invalid, excessive and cross-origin input',async()=>{
  for(const change of [{consent:false},{passages:[]},{question:' '},{previous:42},{passages:['x'.repeat(1001)]}])
    assert.equal((await ask({...data,...change})).status,400)
  assert.equal((await ask(data,'https://elsewhere.example')).status,403)
  assert.equal((await ask({...data,question:'x'.repeat(33000)})).status,400)
})
test('fails closed on quotas and missing bindings',async()=>{
  assert.equal((await ask()).status,503)
  assert.equal((await ask(data,base,{SITE_LIMIT:{limit:async()=>({success:false})}})).status,429)
})
test('passes only reviewed content to fixed binding and decodes split SSE',async()=>{
  const AI={run:async(model,settings)=>{
    assert.match(model,/llama-3.3/)
    assert.equal(settings.stream,true)
    assert.ok(!JSON.stringify(settings).includes('SECRET'))
    return new ReadableStream({start(c){
      for(const chunk of ['data: {"res','ponse":"Tuesday "}', '\n\ndata: {"response":"[1]"}\r\n\r\ndata: [DONE]\n'])
        c.enqueue(new TextEncoder().encode(chunk))
      c.close()
    }})
  }}
  const r=await ask({...data,filename:'SECRET'},base,{AI})
  assert.equal(r.status,200)
  assert.equal(r.headers.get('Cache-Control'),'no-store')
  assert.equal(await streamAnswer(r,()=>{}),'Tuesday [1]')
  await assert.rejects(streamAnswer(new Response('data: {"response":"partial"}\n'),()=>{}))
})
test('checks citation ranges and every paragraph',()=>{
  assert.ok(cited('First [1]\nSecond [2]',2))
  for(const x of ['UNKNOWN','missing','A [0]','A [3]','A [1]\nOops'])assert.ok(!cited(x,2))
})
test('references multiple sources with page numbers and limits',()=>{
  const docs=[{id:'a',pages:['Food','Workshop date']},{id:'b',pages:['Workshop address']}]
  assert.deepEqual(rank(docs,'workshop').map(h=>h.page),[2,1])
  assert.equal(rank(docs,'What about it?','workshop').length,2)
  assert.equal(rank(docs,'unrelated').length,0)
  assert.equal(rank(docs,'summary').length,3)
})
import {grounded,excerpt} from './retrieval.mjs'
test('follow-up prioritizes new evidence even across files',()=>{
  const docs=[{id:'a',pages:['The river workshop starts on 18 May in Muzaffarabad.']},
    {id:'b',pages:['Field workshop. Participants must bring a notebook and a compass to the river workshop.']}]
  const hits=rank(docs,'What should I bring to it?','When and where does the river workshop start?')
  assert.equal(hits[0].id,'b')
  const line=excerpt(hits[0],'What should I bring to it?').text
  assert.equal(line,'Participants must bring a notebook and a compass to the river workshop.')
  assert.equal(grounded(line,hits),line+' [1]')
  assert.equal(grounded(line,[...hits,hits[0]]),'')
  assert.equal(grounded('Bring a compass [1, 2]',hits),'Bring a compass [1] [2]')
  for(const bad of ['UNKNOWN','Bring a hat instead.','Try a hat [9]'])assert.equal(grounded(bad,hits),'')
})
import {nativeText,scanText} from './layout.mjs'
test('exclude page furniture and section titles while joining wrapped text',()=>{
 const item=(str,height,y)=>({str,height,transform:[height,0,0,height,40,y]})
 const text=nativeText([item('FIELD GUIDE',12,550),item('Field equipment',38,456),
   item('Participants must bring a notebook and a compass to the river',17,390),
   item('workshop.',17,363),item('Page 2',11,48)])
 assert.equal(excerpt({text},'What must participants bring to the workshop?').text,
   'Participants must bring a notebook and a compass to the river workshop.')
})
test('OCR offsets line up with the original word boxes after a heading',()=>{
 const line=(text,y,h)=>({bbox:{y0:y,y1:y+h},words:[{text,bbox:{x0:10,x1:90,y0:y,y1:y+h}}]})
 const {text,boxes}=scanText([{paragraphs:[{lines:[line('Meeting',5,20),line('Meet at noon.',54,12)]}]}],100,100)
 assert.equal(text.slice(boxes[1].start),'Meet at noon.')
 assert.equal(boxes[1].y,.54)
})
import {validate,nextPage,MAX_BYTES} from './long.mjs'
test('large import capacity is independent of legacy limits',()=>{
  validate(MAX_BYTES,10000)
  assert.throws(()=>validate(MAX_BYTES+1,10000),/512/)
  assert.throws(()=>validate(1,10001),/10,000/)
})
test('resume indexes gaps after prioritizing the end',()=>{
  const done=new Set([1,2,10000])
  assert.equal(nextPage(done,10000,10000),3)
  assert.equal(nextPage(done,10000,5000),5000)
  assert.equal(nextPage(done,2,1),0)
})
import {supported,reference,studyExtract,overviewQuery} from './retrieval.mjs'
test('summary is an allowlisted study mode with a dedicated prompt',async()=>{
  assert.equal((await ask({...data,mode:'override'})).status,400)
  let settings
  const AI={run:async(_,s)=>{settings=s;return new ReadableStream({start(c){c.close()}})}}
  assert.equal((await ask({...data,mode:'summary'},base,{AI})).status,200)
  assert.match(settings.messages[0].content,/four to six/)
  assert.equal(JSON.parse(settings.messages[1].content).mode,'summary')
})
test('new answer terms win over a shared location and subject',()=>{
  const sentence='They must bring binoculars and a field journal.'
  const hit={text:'Cedar station\n\nThe final survey team meets at the Violet Bridge. '+sentence}
  const q='What must the final survey team bring to the Violet Bridge?'
  assert.equal(reference(hit,'The final survey team must bring binoculars and a field journal to the Violet Bridge. [1]',1,q).text,sentence)
  assert.equal(excerpt(hit,q).text,sentence)
  assert.equal(reference(hit,'Unrelated. [1]',1,q).text,'')
})
test('discard unrelated citations, unsupported quantities and out-of-range IDs',()=>{
  const hits=[{text:'The survey team recorded 124 birds.'}]
  assert.ok(supported('The survey team recorded 124 birds. [1]',hits))
  for(const s of ['The survey team recorded 123 birds. [1]','Seven red foxes. [1]','The survey team recorded 124 birds. [2]','UNKNOWN'])assert.equal(supported(s,hits),'')
})
test('topic summaries stay focused and source fallback preserves sentences',()=>{
  assert.ok(overviewQuery('Summarise the main points.'))
  assert.ok(!overviewQuery('Summarise compilers'))
  const line='A compiler translates source code into a target language.'
  const hits=[{text:'Translation\n\n'+line+' It checks syntax. It can report errors.'}]
  assert.equal(studyExtract(hits,'What is a compiler?').length,3)
  assert.equal(reference(hits[0],line+' It checks syntax. [1]',1,'What is a compiler?').text,line)
})
test('skip a heading phrased as the exact user question',()=>{
  const q='What is a compiler?'
  const line='A compiler is a program that translates source code.'
  const hit={text:q+'\n\n'+line+' It can report errors.'}
  assert.equal(excerpt(hit,q).text,line)
  assert.equal(studyExtract([hit],q)[0].text,line)
  assert.equal(reference(hit,line+' [1]',1,q).text,line)
})
import {recall,chapters,search,splitPassages,combine} from './research.mjs'
test('memory finds older relevant AI turns, bounded and isolated by chapter',()=>{
  const rows=Array.from({length:8},(_,i)=>({q:i===0?'compass':'later',a:'a'.repeat(420),kind:'answer'}))
  rows.push({scope:'other',q:'secret',a:'compass'},{kind:'quote',q:'offline',a:'compass'})
  const {previous}=recall(rows,'Which compass?')
  assert.match(previous,/compass/)
  assert.doesNotMatch(previous,/secret|offline/)
  assert.ok(previous.length<=950)
  assert.equal(recall(rows,'why','different').previous,'')
})
test('chapter bounds exclude the next section on the same page',async()=>{
  const doc={id:'a',pages:['Chapter 1 - Bikes\n\nFix the puncture.\n\nChapter 2 - Maps\n\nOrient the map.','Look at landmarks.','Header\n\nChapter 3 - Birds\n\nCount birds.']}
  const sections=await chapters(null,doc)
  assert.equal(sections.length,3)
  const out=await search(null,[doc],'Summarise the main points.','',sections[1],false,new AbortController().signal)
  assert.deepEqual(out.hits.map(h=>h.page),[1,2])
  assert.doesNotMatch(JSON.stringify(out),/puncture|birds/i)
})
test('hybrid ranking uses lexical and vector scores, discards weak unrelated candidates',()=>{
  assert.deepEqual(combine([{lex:0,page:1},{lex:.8,page:2},{lex:0,page:3}],[.6,.4,.05]).map(h=>h.page),[2,1])
  assert.ok(splitPassages('sentence. '.repeat(500)).every(s=>s.length<=940))
})
test('a short chapter fallback keeps context even when the match is last',()=>{
  const hits=[{text:'A map shows the route. A compass shows north. The team stops in fog.'}]
  assert.equal(studyExtract(hits,'Summarise the main points.').length,3)
  assert.equal(studyExtract(hits,'What happens in fog?').length,3)
})

test('prevent borrowing years and counts from a different citation',async()=>{
  const {supported}=await import('./retrieval.mjs')
  const hits=[{text:'Alpha opened in 2017 with 13 students.'},{text:'Beta opened in 2024 with 31 students.'}]
  assert.ok(supported('Alpha opened in 2017 with 13 students [1]. Beta opened in 2024 with 31 students [2].',hits))
  for(const claim of ['Alpha opened in 2024','Alpha opened with 31 students'])
    assert.equal(supported(claim+' [1]. Beta opened in 2024 with 31 students [2].',hits),'')
})


import {makeCopy,mergeLibrary,validateCopy} from './backup.mjs'
const backupDoc=(n,name='Guide')=>({id:String(n).padStart(36,'0'),name,pages:['A verified source sentence.']})
const backupTurn=d=>({ids:[d.id],q:'What?',a:'A verified source sentence. [1]',hits:[{id:d.id,page:1,text:d.pages[0]}],kind:'quote',scope:'',starred:true})
test('merge text copies without losing originals, existing history or large book progress',()=>{
  const one=backupDoc(1),two=backupDoc(2),book={id:'3'.padStart(36,'0'),name:'Large.pdf',total:600,pdf:new Blob(['PDF'])}
  const old={...one,pdf:new Blob(['original'])},turn={...backupTurn(one),starred:false}
  const raw=makeCopy([one,two,book],[backupTurn(one),backupTurn(two),{...backupTurn(one),ids:[book.id]}])
  assert.equal(raw.version,1)
  assert.equal(raw.docs.length,2)
  assert.equal(raw.turns.length,2)
  const merged=mergeLibrary([old,book],[turn],raw)
  assert.equal(merged.sources,1);assert.equal(merged.answers,1);assert.equal(merged.bookmarks,1)
  assert.equal(merged.docs[0].pdf,old.pdf);assert.equal(merged.docs[1],book)
  assert.equal(merged.turns[0].starred,true);assert.equal(turn.starred,false)
  const repeated=mergeLibrary(merged.docs,merged.turns,raw)
  assert.equal(repeated.sources+repeated.answers+repeated.bookmarks,0)
})
test('accept legacy text copies and reject invalid evidence, conflicts and over-capacity without mutation',()=>{
  const one=backupDoc(1),turn=backupTurn(one),current=[one]
  assert.equal(validateCopy({docs:[one],turns:[turn]}).turns.length,1)
  assert.throws(()=>mergeLibrary(current,[],{docs:[{...one,name:'Conflict'}],turns:[]}),/conflict/)
  assert.throws(()=>validateCopy({format:'atlas-text-library',version:2,docs:[one],turns:[]}),/format/)
  assert.throws(()=>validateCopy({docs:[one],turns:[{...turn,hits:[{id:one.id,page:2,text:'wrong'}]}]}),/conversation/)
  const full=Array.from({length:20},(_,i)=>backupDoc(i+10))
  assert.throws(()=>mergeLibrary(full,[],makeCopy([one],[])),/room/)
  assert.equal(full.length,20);assert.equal(current[0].name,'Guide')
})

test('preserve repeated identical exchanges while making a repeated import idempotent',()=>{
  const doc=backupDoc(1),t=backupTurn(doc),raw=makeCopy([doc],[t,t])
  const merged=mergeLibrary([doc],[t],raw)
  assert.equal(merged.turns.length,2)
  assert.equal(mergeLibrary(merged.docs,merged.turns,raw).answers,0)
})

test('round-trip uncited slots without renumbering evidence or allowing blank citations',()=>{
  const d=backupDoc(1),base=backupTurn(d),hit=base.hits[0]
  const empty={...hit,text:''}
  const turn={...base,kind:'answer',a:d.pages[0]+' [2]',hits:[empty,hit]}
  const restore=t=>validateCopy(makeCopy([d],[t])).turns[0]
  assert.deepEqual(restore(turn).hits,[empty,hit])
  assert.equal(mergeLibrary([d],[turn],makeCopy([d],[turn])).answers,0)
  for(const hits of [[hit,empty],[empty,empty],[{...empty,page:9},hit],[empty,{...hit,text:'invented'}]]){
    assert.throws(()=>restore({...turn,hits}),/conversation/)
  }
})


test('local citation checks reject swapped claims and trailing unsupported prose',async()=>{
  const {supported}=await import('./retrieval.mjs')
  const hits=[{text:'Cedar forests support nesting owls.'},{text:'Coral reefs shelter young fish.'}]
  assert.equal(supported('Cedar forests support nesting owls [2]. Coral reefs shelter young fish [1].',hits),'')
  assert.equal(supported('Cedar forests support nesting owls [1]. Owls live for 900 years.',hits),'')
  assert.ok(supported('Cedar forests support nesting owls [1]. Coral reefs shelter young fish [2].',hits))
  assert.ok(supported('Cedar forests and coral reefs [1, 2].',hits))
})
test('source preview follows the claim attached to its own citation',()=>{
  const hit={text:'Cedar has a station. Cedar has a library.'}
  assert.equal(reference(hit,'Cedar has a station [1]. Cedar has a library [2].',2,'Cedar').text,'Cedar has a library.')
})

test('large book scans skip absent keys and summary buckets without losing sparse matches',async t=>{
  const {searchBook}=await import('./long.mjs')
  const old=globalThis.IDBKeyRange
  t.after(()=>{if(old===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=old})
  globalThis.IDBKeyRange={bound:([,lo],[,hi])=>({lo,hi})}
  let reads=0,rows=[1,5000,10000].map(n=>({n,text:'station '+n}))
  const db={transaction:()=>({objectStore:()=>({getAll({lo,hi},limit){
    reads++
    const req={result:rows.filter(r=>r.n>=lo&&r.n<=hi).slice(0,limit)}
    queueMicrotask(()=>req.onsuccess())
    return req
  }})})}
  const run=(q,signal=new AbortController().signal)=>searchBook(db,{id:'book',total:10000},q,'',signal)
  assert.deepEqual((await run('10000')).map(h=>h.page),[10000])
  assert.equal(reads,1)
  rows=Array.from({length:10000},(_,i)=>({n:i+1,text:i===0?'':'station'}))
  reads=0
  assert.deepEqual((await run('summary')).map(h=>h.page),[2,1668,3335,5001,6668,8335])
  assert.ok(reads<=6)
  const stop=new AbortController()
  const pending=run('station',stop.signal)
  stop.abort()
  await assert.rejects(pending,{name:'AbortError'})
})

test('hybrid ranking keeps a second source while collapsing repeated headers within one book',()=>{
  const pool=Array.from({length:10},(_,i)=>({id:'a',page:i+1,lex:1,text:'Forest '+(i%7)}))
  pool.push({id:'b',page:5,lex:0,text:'Forest 1'},{id:'c',page:3,lex:0,text:'Unrelated'})
  const hits=combine(pool,[1,.9,.8,.7,.6,.5,.4,.3,.3,.3,.55,.03])
  assert.equal(hits.length,6)
  assert.equal(hits[0].page,1)
  assert.equal(hits.at(-1).id,'b')
  assert.equal(new Set(hits.map(h=>h.id+h.text)).size,6)
})
test('large selections retain original page numbers through keyword fallback',async()=>{
  const docs=[{id:'a',pages:Array(45).fill('Blue river station.')},{id:'b',pages:['','River station.']}]
  const result=await search(null,docs,'blue river station','',null,true,new AbortController().signal,()=>{})
  assert.deepEqual(result.hits.map(h=>[h.id,h.page]),[['a',1],['b',2]])
  assert.match(result.label,/keyword/)
})

test('indexed search keeps new evidence ahead of repeated headers and old context',async t=>{
  const {searchBook}=await import('./long.mjs')
  const old=globalThis.IDBKeyRange
  t.after(()=>{if(old===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=old})
  globalThis.IDBKeyRange={bound:([,lo],[,hi])=>({lo,hi})}
  const prior='old field survey station trail cedar river bridge'
  const rows=Array.from({length:64},(_,i)=>({n:i+1,text:i%2?'Maple   guide':'Maple guide'}))
  rows.push({n:65,text:prior},{n:90,text:'Maple closes at sunset.'},{n:10000,text:'Maple station closes at 5.'})
  const db={transaction:()=>({objectStore:()=>({getAll({lo,hi},limit){
    const req={result:rows.filter(r=>r.n>=lo&&r.n<=hi).slice(0,limit)}
    queueMicrotask(()=>req.onsuccess())
    return req
  }})})}
  const run=q=>searchBook(db,{id:'book',total:10000},q,prior,new AbortController().signal)
  const hits=await run('Maple')
  assert.deepEqual(hits.map(h=>h.page),[10000,1,90,65])
  assert.equal(hits[1].text,'Maple guide')
  assert.equal((await run('why?'))[0].page,65)
})

test('10,000 indexed pages retain a late phrase ahead of scattered terms and history',async t=>{
  const {searchBook}=await import('./long.mjs')
  const old=globalThis.IDBKeyRange
  t.after(()=>{if(old===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=old})
  globalThis.IDBKeyRange={bound:([,lo],[,hi])=>({lo,hi})}
  let reads=0
  const db={transaction:()=>({objectStore:()=>({getAll({lo,hi},limit){
    assert.equal(limit,32)
    reads++
    const result=[]
    for(let n=lo;n<=hi&&result.length<limit;n++){
      const text=n===10000?'Cedar\nStation opens at dawn.':
        n===1?'Cedar Stationary supplies. Station map.':
        'Maple station serves the cedar forest. Trail '+n
      result.push({n,text})
    }
    const req={result}
    queueMicrotask(()=>req.onsuccess())
    return req
  }})})}
  const hits=await searchBook(db,{id:'book',total:10000},'Cedar station','Maple forest trail',new AbortController().signal)
  assert.equal(hits[0].page,10000)
  assert.equal(hits[0].text,'Cedar\nStation opens at dawn.')
  assert.equal(hits[1].page,2)
  assert.equal(hits.length,6)
  assert.equal(reads,Math.ceil(10000/32))
})

test('citation preview distinguishes signed quantities and units with identical word tokens',()=>{
  const q='What was the measured change?'
  for(const [wrong,right,claim] of [
    ['−12%','12 percent','12%'],
    ['12%','−12%','-12 percent'],
    ['12 kg','12 km','12km'],
    ['2 hours','2 days','2 days']
  ]){
    const sentence='The measured change was '+right+'.'
    const other='The measured change was '+wrong+'.'
    const answer='The measured change was '+claim+' [1].'
    for(const text of [other+' '+sentence,sentence+' '+other]){
      const hit={id:'source',page:77,text}
      assert.equal(supported(answer,[hit]),answer)
      assert.deepEqual(reference(hit,answer,1,q),{...hit,text:sentence})
    }
  }
})
test('measurement ranking preserves lexical ties, grouped citations and exact mode',()=>{
  const hit={text:'Harbor covers 12 km. Riverside covers 12 km.'}
  assert.equal(reference(hit,'Riverside covers 12 km [1].',1,'Distance?').text,'Riverside covers 12 km.')
  const other={text:'Harbor covers −12 km. Harbor covers 3 km.'}
  const answer='Harbor covers 12 km and 3 km [1, 2].'
  assert.ok(supported(answer,[hit,other]))
  assert.equal(reference(other,supported(answer,[hit,other]),2,'Harbor').text,'Harbor covers 3 km.')
  assert.equal(reference(other,answer,3,'Harbor').text,'')
  assert.equal(excerpt(other,'Harbor covers').text,'Harbor covers −12 km.')
})

test('touching PDF font runs preserve exact words, signed values and source offsets',async()=>{
 const item=(str,x,width,y=740)=>({str,dir:'ltr',height:16,width,transform:[16,0,0,16,x,y]})
 const items=[item('The final station is Ce',40,153.84000000000003),item('dar',193.84,24.896),
  item(' ',218.736,4.448),item('Grove.',223.184,48.016),
  item('Attendance changed by -',40,177.888,700),item('12',217.888,17.792,700),item('%.',235.68,18.672,700)]
 const page=nativeText(items)
 assert.equal(page,'The final station is Cedar Grove.\n\nAttendance changed by -12%.')
 const {nativeSpans}=await import('./layout.mjs')
 const old='The final station is Ce dar Grove.\n\nAttendance changed by - 12 %.'
 for(const saved of [page,old]){
   const {text,spans}=nativeSpans(items,saved)
   assert.equal(text,saved.replace(/\s+/g,' '))
   for(const span of spans)assert.equal(text.slice(span.start,span.start+span.s.length),span.s)
   assert.equal(spans[4].start,text.indexOf('12'))
 }
})
test('preserve PDF word boundaries across real gaps, line breaks, whitespace and rotated text',()=>{
 const a={str:'East',dir:'ltr',height:12,width:23,transform:[12,0,0,12,40,400]}
 const b={...a,str:'West',transform:[12,0,0,12,63,400]}
 for(const change of [{width:18},{width:29},{hasEOL:true},{str:'East '},{dir:'rtl'},
   {transform:[0,12,-12,0,40,400]},{transform:[12,0,0,12,40,393]}])
   assert.equal(nativeText([{...a,...change},b]),'East West')
 assert.equal(nativeText([a,{str:' '},b]),'East West')
 assert.equal(nativeText([a,{...b,str:' West'}]),'East West')
})

const columnFixture=(u=1,v=0)=>[
 ['The expedition reached the','The laboratory measured the'],
 ['northern platform just before','water temperature during the'],
 ['sunrise at Cedar Grove.','storm near Maple Bridge.']
].flatMap((pair,i)=>pair.map((str,k)=>{
 const x=35+279*k,y=440-i*17
 return {str,dir:'ltr',height:13,width:165,transform:[u*13,v*13,-v*13,u*13,600+u*x-v*y,600+v*x+u*y]}
}))
test('row-interleaved prose reads down columns and highlights original PDF runs at quarter turns',async()=>{
 const {nativeSpans}=await import('./layout.mjs')
 for(const [u,v] of [[1,0],[0,1],[-1,0],[0,-1]]){
   const items=columnFixture(u,v)
   const text=nativeText(items)
   assert.equal(text,'The expedition reached the northern platform just before sunrise at Cedar Grove.\n\nThe laboratory measured the water temperature during the storm near Maple Bridge.')
   const saved=items.map(i=>i.str).join(' ')
   for(const [page,order] of [[text,[0,2,4,1,3,5]],[saved,[0,1,2,3,4,5]]]){
     const result=nativeSpans(items,page)
     assert.equal(result.text,page.replace(/\s+/g,' '))
     for(const [idx,span] of result.spans.entries()){
       assert.equal(span.item,items[order[idx]])
       assert.equal(result.text.slice(span.start,span.start+span.s.length),span.s)
     }
   }
 }
})
test('keep original order for short, tabular, misaligned, or already column-ordered PDF text',()=>{
 const items=columnFixture()
 const table=items.map((item,i)=>i%2?{...item,str:'USD 20 million'}:item)
 const uneven=columnFixture()
 uneven[3].transform[4]+=40
 for(const page of [items.slice(0,4),table,uneven,[0,2,4,1,3,5].map(i=>items[i])])
   assert.equal(nativeText(page).replace(/\s+/g,' '),page.map(item=>item.str).join(' '))
})

test('uneven PDF columns retain complete paragraphs and saved citation coordinates',async()=>{
 const {nativeSpans}=await import('./layout.mjs')
 for(const [u,v] of [[1,0],[0,1],[-1,0],[0,-1]]){
   const items=columnFixture(u,v)
   items[4].str='sunrise at the distant'
   for(const str of ['village located just beyond','the hills of Cedar Grove.']){
     const t=items[4].transform.slice()
     const n=items.length-5
     t[4]=items[4].transform[4]+17*n*v
     t[5]=items[4].transform[5]-17*n*u
     items.push({...items[4],str,transform:t})
   }
   const left='The expedition reached the northern platform just before sunrise at the distant village located just beyond the hills of Cedar Grove.'
   const right='The laboratory measured the water temperature during the storm near Maple Bridge.'
   const page=nativeText(items)
   assert.equal(page,left+'\n\n'+right)
   assert.equal(excerpt({text:page},'Cedar Grove').text,left)
   for(const order of [[0,2,4,6,7,1,3,5],[0,2,4,1,3,5,6,7]]){
     const saved=order.map(i=>items[i].str).join(' ')
     const {text,spans}=nativeSpans(items,saved)
     assert.equal(text,saved)
     for(const [i,span] of spans.entries()){
       assert.equal(span.item,items[order[i]])
       assert.equal(text.slice(span.start,span.start+span.s.length),span.s)
     }
   }
 }
})
test('unrelated footers and incomplete or crossing lines stay outside paired PDF prose',()=>{
 const items=columnFixture()
 items[4].str='sunrise at the distant'
 const base=nativeText(items)
 const tail={...items[4],str:'village of Cedar Grove.',transform:[13,0,0,13,635,989]}
 for(const change of [{str:'Copyright notice.'},{str:'unfinished fragment'},{width:300},
   {transform:[13,0,0,13,635,790]},{dir:'rtl'},{transform:[13,0,0,13,914,989]}]){
   const last={...tail,...change}
   assert.equal(nativeText([...items,last]).replace(/\s+/g,' '),base.replace(/\s+/g,' ')+' '+last.str)
 }
})

test('page labels do not suppress scanned body text or its highlight boxes',async()=>{
 const {pageText}=await import('./layout.mjs')
 const ops={paintImageXObject:1,paintInlineImageXObject:2,paintImageXObjectRepeat:3}
 const result={text:'The final station is Maple.',boxes:[{start:21,len:5}]}
 for(const op of Object.values(ops)){
   const page={getOperatorList:async()=>({fnArray:[4,op,5]})}
   for(const str of ['Page 1','7','p. 19','2 of 50','Page 6 / 120']){
     const items=[{str,height:8,transform:[8,0,0,8,190,5]}]
     const read=await pageText(page,items,async()=>result,ops)
     assert.equal(read,result)
     for(const text of ['',str,'1']){
       assert.deepEqual(await pageText(page,items,async()=>({text,boxes:[]}),ops),{text:str})
     }
   }
 }
})
test('native text avoids extra PDF work and image-free folios skip OCR',async()=>{
 const {pageText}=await import('./layout.mjs')
 const items=str=>[{str,height:12,transform:[12,0,0,12,50,100]}]
 const unexpected=()=>assert.fail('unexpected OCR or drawing inspection')
 for(const str of ['Page 2 of the report','12 km','-12%','The station is Cedar.']){
   assert.deepEqual(await pageText({getOperatorList:unexpected},items(str),unexpected),{text:str})
 }
 const page={getOperatorList:async()=>({fnArray:[7,8]})}
 assert.deepEqual(await pageText(page,items('Page 11'),unexpected,{paintImageXObject:1}),{text:'Page 11'})
 const result={text:'Scanned page',boxes:[]}
 assert.equal(await pageText({getOperatorList:unexpected},[],async()=>result),result)
})

test('reindex prepares a separate named PDF without changing its source or progress',async()=>{
 const {reindexFile}=await import('./long.mjs')
 const pdf=new File(['original bytes'],'Atlas.pdf',{lastModified:42})
 const doc=Object.freeze({id:'original',name:pdf.name,total:12,pdf,pages:[]})
 const copy=reindexFile(doc,[doc])
 assert.notEqual(copy,pdf)
 assert.equal(copy.name,'Atlas (reindexed).pdf')
 assert.equal(copy.lastModified,42)
 assert.equal(await copy.text(),'original bytes')
 assert.equal(copy.type,'application/pdf')
 assert.equal(doc.pdf.name,'Atlas.pdf')
 assert.equal(doc.total,12)
 assert.ok(reindexFile({...doc,name:'a'.repeat(179)},[]).name.length<=180)
})
test('reindex rejects missing originals, full shelves and repeat copies',async()=>{
 const {reindexFile}=await import('./long.mjs')
 const doc={id:'book',name:'Report.pdf',pdf:new Blob(['pdf'])}
 assert.throws(()=>reindexFile({id:'plain'},[]),/no saved PDF/)
 assert.throws(()=>reindexFile(doc,Array(20).fill(doc)),/free library slot/)
 assert.throws(()=>reindexFile(doc,[doc,{id:'new',reindexedFrom:'book'}]),/existing reindexed copy/)
})

test('checkpoint reports page and recovery steps for write and commit quota failures',async()=>{
 const {checkpoint}=await import('./long.mjs')
 for(const step of ['pages','boxes','request','commit','removed','other','success']){
   const get={result:step==='removed'?undefined:12}
   const writes=[]
   const quota=new DOMException('No space','QuotaExceededError')
   let aborted=false
   const tx={
     objectStore:table=>({get:()=>get,put:(value,key)=>{
       if(step===table)throw quota
       writes.push([table,key])
     }}),
     abort(){aborted=true;this.onabort()}
   }
   const db={transaction:(names,mode)=>{
     assert.deepEqual(names,['books','pages','boxes'])
     assert.equal(mode,'readwrite')
     return tx
   }}
   const pending=checkpoint(db,{id:'a',total:12},{text:'Maple',n:4},[])
   get.onsuccess()
   if(step==='success'){
     tx.oncomplete()
     await pending
     assert.deepEqual(writes,[['pages',['a',4]],['boxes',['a',4]]])
     continue
   }
   if(step==='request')tx.onerror({target:{error:quota}})
   if(step==='commit')tx.error=quota
   if(['request','commit','other'].includes(step))tx.abort()
   assert.ok(aborted)
   if(step==='removed'){
     assert.deepEqual(writes,[])
     await assert.rejects(pending,/no longer in the library/)
   }else await assert.rejects(pending,step==='other'?/Page 4.*Check browser storage.*Resume/:
     /Page 4.*storage full.*without clearing site data.*Resume/)
 }
})

test('quarter-turn OCR highlights retain word offsets in original page coordinates',async()=>{
 const {originalBox}=await import('./layout.mjs')
 const box={start:12,len:5,x:.125,y:.25,w:.25,h:.125}
 for(const [turns,x,y,w,h] of [[0,.125,.25,.25,.125],[1,.25,.625,.125,.25],
   [2,.625,.625,.25,.125],[3,.625,.125,.125,.25]]){
   const result=originalBox(box,turns)
   assert.deepEqual(result,{...box,x,y,w,h})
   assert.deepEqual(originalBox(result,(4-turns)%4),box)
 }
})
test('rotated OCR requires a meaningful sentence fragment and a clear confidence gain',async()=>{
 const {clearerScan}=await import('./layout.mjs')
 const candidate={text:'The station is Cedar.',confidence:80}
 assert.ok(clearerScan({confidence:65},candidate))
 assert.equal(clearerScan({confidence:66},candidate),false)
 for(const text of ['','Page 2','?? x R','two words',undefined]){
   assert.equal(clearerScan({confidence:10},{...candidate,text}),false)
 }
 assert.equal(clearerScan({confidence:15},{...candidate,confidence:79}),false)
})

test('signed amount on the last of 10,000 pages wins over repeated opposite values',async t=>{
 const {searchBook}=await import('./long.mjs')
 const old=globalThis.IDBKeyRange
 t.after(()=>{if(old===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=old})
 globalThis.IDBKeyRange={bound:([,lo],[,hi])=>({lo,hi})}
 const correct='Attendance changed by −12%.'
 const db={transaction:()=>({objectStore:()=>({getAll({lo,hi},limit){
   const result=[]
   for(let n=lo;n<=hi&&result.length<limit;n++){
     const text='Report '+n+'. Attendance changed by 12%.'+(n===10000?' '+correct:'')
     result.push({n,text})
   }
   const req={result}
   queueMicrotask(()=>req.onsuccess())
   return req
 }})})}
 const q='Attendance changed by -12%'
 const hits=await searchBook(db,{id:'book',total:10000},q,'Report 1',new AbortController().signal)
 assert.equal(hits.length,6)
 assert.equal(hits[0].page,10000)
 assert.equal(excerpt(hits[0],q).text,correct)
})
test('short and scoped search distinguish signed quantities and joined units',async()=>{
 for(const [q,wrong,right] of [['-12 percent','12 percent','−12%'],['12%','-12%','12%'],['37km','37 kg','37 km']]){
   const docs=[{id:'a',pages:['Measured '+wrong+'.','Measured '+right+'.']}]
   const question='Measured '+q
   const hits=rank(docs,question)
   assert.equal(hits[0].page,2)
   const scoped=await search(null,docs,question,'',null,false,new AbortController().signal,()=>{})
   assert.equal(scoped.hits[0].page,2)
   assert.equal(excerpt({text:docs[0].pages.join(' ')},question).text,docs[0].pages[1])
 }
})

test('unpunctuated native and OCR labels remain eligible for exact and generated citations',()=>{
 const label='Pickup location Cedar Grove'
 const sentence='Rail service runs daily.'
 for(const text of [label+'\n\n'+sentence,sentence+'\n\n'+label]){
   const hit={id:'route',page:1500,text}
   assert.deepEqual(excerpt(hit,'Cedar'),{...hit,text:label})
   assert.deepEqual(reference(hit,'Pickup location Cedar Grove [1].',1,'Where?'),{...hit,text:label})
   assert.equal(excerpt(hit,'rail service').text,sentence)
 }
 const table='Meet at the station.\n\nRoute length 37 km\n\nPage 2 of 8'
 assert.equal(excerpt({text:table},'37km').text,'Route length 37 km')
})
test('matching prose beats headings on ties and memory cannot promote unrelated rows',()=>{
 const sentence='Cedar station opens daily.'
 const hit={text:'Cedar station\n\n'+sentence+'\n\nViolet Bridge\n\nPage 2 of 8'}
 assert.equal(excerpt(hit,'Cedar station').text,sentence)
 assert.equal(excerpt(hit,'Why?','Violet Bridge').text,sentence)
 assert.equal(excerpt(hit,'Page 2').text,sentence)
 assert.equal(excerpt({text:'Violet Bridge\n\nCedar station'},'Cedar').text,'Cedar station')
})

test('only portfolio GET health exposes the configuration boolean across origins',async()=>{
 const allowed='https://taimoor-strawhat.pages.dev'
 const read=(origin,method='GET',env={})=>worker.fetch(new Request(base+'/api/health',{method,headers:{origin}}),env)
 const key='Access-Control-Allow-Origin'
 const ok=await read(allowed,'GET',{AI:{},SITE_LIMIT:good,READER_LIMIT:good})
 assert.equal(ok.headers.get(key),allowed)
 assert.equal(ok.headers.get('vary'),'Origin')
 assert.deepEqual(await ok.json(),{configured:true})
 assert.deepEqual(await (await read(allowed)).json(),{configured:false})
 for(const origin of ['null',allowed+'.example.org','http://taimoor-strawhat.pages.dev'])
   assert.equal((await read(origin)).headers.get(key),null)
 for(const method of ['POST','HEAD','OPTIONS']){
   const response=await read(allowed,method)
   assert.equal(response.status,405)
   assert.equal(response.headers.get(key),null)
 }
 const denied=await ask(data,allowed)
 assert.equal(denied.status,403)
 assert.equal(denied.headers.get(key),null)
})

test('semantic worker validates results, retries failed loads, reuses and releases sessions',async t=>{
 const {release}=await import('./research.mjs')
 const old=globalThis.Worker
 t.after(()=>{release();if(old===undefined)delete globalThis.Worker;else globalThis.Worker=old})
 const states=[]
 let started=0,stopped=0,reply={scores:[NaN]}
 globalThis.Worker=class{
   constructor(){started++}
   terminate(){stopped++}
   postMessage(){
     this.onmessage({data:{stage:'verified'}})
     this.onmessage({data:{stage:'searching'}})
     if(reply)this.onmessage({data:reply})
   }
 }
 const run=signal=>search(null,[{id:'a',pages:['Rail service runs daily.']}],'rail','',null,true,signal,()=>{},state=>states.push(state))
 const ctrl=new AbortController()
 assert.match((await run(ctrl.signal)).label,/keyword/)
 assert.equal(states.at(-1),'fallback')
 assert.equal(stopped,1)
 reply={scores:[.85]}
 assert.match((await run(ctrl.signal)).label,/Hybrid/)
 assert.deepEqual(states.slice(-4),['loading','verified','searching','ready'])
 await run(ctrl.signal)
 assert.equal(started,2)
 reply=null
 const pending=run(ctrl.signal)
 await new Promise(resolve=>setImmediate(resolve))
 ctrl.abort()
 await assert.rejects(pending,{name:'AbortError'})
 assert.equal(stopped,2)
 assert.equal(states.at(-1),'idle')
 const waiting=run(new AbortController().signal)
 await new Promise(resolve=>setImmediate(resolve))
 release()
 await assert.rejects(waiting,{name:'AbortError'})
 assert.equal(stopped,3)
})

test('long in-memory searches yield to cancellation and recover',async()=>{
  const ctl=new AbortController()
  const doc={id:'large',pages:Array.from({length:10000},(_,i)=>'River station '+i+' has daily train service.')}
  const timer=setTimeout(()=>ctl.abort(),0)
  try{
    await assert.rejects(search(null,[doc],'train','',null,true,ctl.signal,()=>{}),{name:'AbortError'})
  }finally{clearTimeout(timer)}
  const result=await search(null,[{id:'small',pages:['River station.']}],'river','',null,false,new AbortController().signal)
  assert.equal(result.hits[0].page,1)
})

test('quoted phrase beats scattered words and preserves source coordinates',async()=>{
 const doc={id:'book',pages:[...Array(50).fill('River and station with blue paint.'),'The Blue  River station opened.']}
 for(const q of ['"blue river station"','“blue river station”']){
   const {hits}=await search(null,[doc],q,'',null,false,new AbortController().signal)
   assert.equal(hits[0].page,51)
   assert.equal(hits[0].text,doc.pages[50])
 }
})
