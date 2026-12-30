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
