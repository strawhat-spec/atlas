import {pageText,createOCR,scanPage} from './layout.mjs'
import {words,overviewQuery,measurements,measurementMatches} from './retrieval.mjs'
export const MAX_PAGES=10000
export const MAX_BYTES=512*1024*1024
export function validate(size,count){
  if(size>MAX_BYTES)throw Error('Choose a PDF up to 512 MiB.')
  if(count>MAX_PAGES)throw Error('Choose a PDF up to 10,000 pages.')
}
// Reindex through the ordinary importer with a fresh identity. The original
// checkpoints, chat references and reading position stay on their source ID.
export function reindexFile(doc,docs){
  if(!(doc.pdf instanceof Blob))throw Error('This source has no saved PDF.')
  if(docs.some(d=>d.reindexedFrom===doc.id))throw Error('Open the existing reindexed copy in Library.')
  if(docs.length>=20)throw Error('Reindexing needs a free library slot. Keep up to 20 sources.')
  const stem=doc.name.replace(/\.pdf$/i,'').slice(0,160)
  return new File([doc.pdf],stem+' (reindexed).pdf',{type:'application/pdf',lastModified:doc.pdf.lastModified??0})
}
// A local Blob range transport avoids an additional full-file ArrayBuffer on
// the UI thread. PDF.js still needs address space for its own document cache.
export async function openPDF(file){
  validate(file.size,0)
  const pdfjs=await import('/pdf.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs'
  let task,closed=false
  class Source extends pdfjs.PDFDataRangeTransport{
    async requestDataRange(begin,end){
      try{
        const data=await file.slice(begin,end).arrayBuffer()
        if(!closed)this.onDataRange(begin,new Uint8Array(data))
      }catch{if(!closed)task.destroy()}
    }
    abort(){closed=true}
  }
  const chunk=262144
  const first=new Uint8Array(await file.slice(0,chunk).arrayBuffer())
  task=pdfjs.getDocument({range:new Source(file.size,first,true),rangeChunkSize:chunk,
    disableStream:true,disableAutoFetch:true,isEvalSupported:false,enableXfa:false,
    cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/',wasmUrl:'/wasm/',
    maxImageSize:32000000})
  return task
}
async function bounded(p,seconds=90){
  let id
  try{return await Promise.race([p,new Promise((_,reject)=>{
    id=setTimeout(()=>reject(Error('Page timed out. Resume or try another page.')),seconds*1000)
  })])}finally{clearTimeout(id)}
}
export async function inspect(file){
  const task=await openPDF(file)
  try{
    const pdf=await bounded(task.promise)
    validate(file.size,pdf.numPages)
    return pdf.numPages
  }finally{await task.destroy()}
}
export function pageRange(id,lo=1,hi=MAX_PAGES){
  return IDBKeyRange.bound([id,lo],[id,hi])
}
function request(req){
  return new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
}
function store(db,table){return db.transaction(table).objectStore(table)}
export async function readPage(db,id,n){
  const key=[id,n]
  const [page,boxes]=await Promise.all(['pages','boxes'].map(t=>request(store(db,t).get(key))))
  return {page,boxes}
}
export function checkpoint(db,doc,page,boxes){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['books','pages','boxes'],'readwrite')
    let failure,removed=false
    tx.oncomplete=resolve
    tx.onerror=event=>{failure??=event.target.error}
    tx.onabort=()=>{
      if(removed)return reject(Error('This book is no longer in the library. Reopen Library.'))
      const quota=[failure,tx.error].some(error=>error?.name==='QuotaExceededError')
      const hint=quota?'Browser storage full. Free space without clearing site data, then select Resume.':
        'Check browser storage, then select Resume.'
      reject(Error('Page '+page.n+' was not saved. '+hint))
    }
    const get=tx.objectStore('books').get(doc.id)
    get.onsuccess=()=>{
      if(get.result!==doc.total){removed=true;tx.abort();return}
      const key=[doc.id,page.n]
      try{
        tx.objectStore('pages').put(page,key)
        if(boxes)tx.objectStore('boxes').put(boxes,key)
      }catch(error){
        // A synchronous write failure must roll back the other half too.
        failure=error
        tx.abort()
      }
    }
  })
}
export function nextPage(done,total,from){
  for(let i=0;i<total;i++){
    const n=1+(from-1+i)%total
    if(!done.has(n))return n
  }
  return 0
}
export async function bindBook(db,doc,ui){
  const keys=await request(store(db,'pages').getAllKeys(pageRange(doc.id)))
  const done=new Set(keys.map(k=>k[1]))
  const {total}=doc
  let active=false,paused=true,target=0,position=1,message=''
  const count=n=>n.toLocaleString('en-US')
  function draw(){
    ui.progress.max=total
    ui.progress.value=done.size
    ui.toggle.hidden=done.size===total
    ui.toggle.textContent=paused?'Resume':'Pause'
    ui.label.textContent=count(done.size)+' / '+count(total)+' indexed'+
      (message?' · '+message:done.size===total?' · Complete':paused?' · Paused':' · Page '+count(position))
  }
  async function process(){
    let task,worker,pdf,batch=0
    const cache={}
    try{
      while(!paused&&done.size<total){
        position=nextPage(done,total,target||position)
        target=0
        if(!position)break
        if(!pdf){
          task=await openPDF(doc.pdf)
          pdf=await bounded(task.promise)
        }
        draw()
        const n=position
        const page=await bounded(pdf.getPage(n))
        try{
          const {items}=await bounded(page.getTextContent())
          const {text,boxes}=await bounded(pageText(page,items,async()=>{
            worker??=await bounded(createOCR())
            return scanPage(page,worker,cache)
          }))
          if(text.length>100000)throw Error('Page exceeds the safe text limit.')
          await checkpoint(db,doc,{text,n},boxes)
          done.add(n)
          position=n%total+1
          draw()
        }finally{page.cleanup()}
        // PDF.js retains page proxies, streams and fonts. Recycle periodically.
        if(++batch%200===0){
          await task.destroy();task=null;pdf=null
          await worker?.terminate();worker=null
        }
      }
    }finally{
      await worker?.terminate()
      await task?.destroy()
    }
  }
  async function run(){
    paused=false;message='';draw()
    if(active)return
    active=true
    try{
      const locked=async lock=>{
        if(!lock)throw Error('Already indexing in another tab. Reopen here later.')
        const saved=await request(store(db,'pages').getAllKeys(pageRange(doc.id)))
        done.clear()
        for(const key of saved)done.add(key[1])
        await process()
      }
      if(navigator.locks)await navigator.locks.request('atlas-'+doc.id,{ifAvailable:true},locked)
      else await locked(true)
    }catch(e){message=e.message||'Import interrupted. Resume to try again.'}
    finally{active=false;paused=true;draw()}
  }
  ui.toggle.onclick=()=>{if(paused)run();else{paused=true;draw()}}
  ui.number.max=total
  ui.go.onclick=async()=>{
    const n=ui.number.valueAsNumber
    if(!Number.isInteger(n)||n<1||n>total){ui.number.reportValidity();return}
    if(done.has(n)){await ui.show(n);return}
    target=n
    run()
  }
  ui.root.hidden=false
  draw()
  if(sessionStorage.getItem('atlasAutostart')===doc.id){
    sessionStorage.removeItem('atlasAutostart')
    run()
  }
}
// Stream small batches of text without deserializing the OCR coordinates.
export async function searchBook(db,doc,q,prior,signal){
  const terms=words(q),query=new Set(terms),previous=new Set(words(prior).slice(-18))
  const phrase=query.size>1?' '+terms.join(' ')+' ':''
  const quantities=new Set(measurements(q))
  const weight=previous.size+1
  const summary=overviewQuery(q)
  let top=[],count=0
  // Walk stored keys, skipping gaps in partially indexed books. For
  // overviews jump to the next sixth after finding its first nonblank text.
  let n=1
  while(n<=doc.total){
    signal.throwIfAborted()
    const batch=await request(store(db,'pages').getAll(pageRange(doc.id,n,doc.total),summary?4:32))
    signal.throwIfAborted()
    if(!batch.length)break
    n=batch.at(-1).n+1
    for(const page of batch){
      count++
      for(let i=0;i<page.text.length;i+=820){
        const text=page.text.slice(i,i+940).trim()
        if(!text)continue
        let score=0
        if(summary){
          const bucket=Math.floor((page.n-1)*6/doc.total)
          if(top.some(h=>h.bucket===bucket))break
          top.push({id:doc.id,page:page.n,text,bucket})
          n=Math.max(n,Math.ceil((bucket+1)*doc.total/6)+1)
          break
        }
        // One current term outweighs all memory terms. Memory still breaks ties
        // and supplies evidence when a follow-up contains only a pronoun.
        const tokens=words(text)
        for(const w of new Set(tokens))score+=query.has(w)?weight:previous.has(w)?1:0
        // Only full-coverage candidates can match the ordered query. Prefer
        // neighboring terms over scattered mentions, even with prior context.
        // Padding avoids partial tokens. Keep the source quotation untouched.
        if(phrase&&score>=query.size*weight&&(' '+tokens.join(' ')+' ').includes(phrase))score+=weight
        // Match the sign and unit even if a conflicting quantity has an exact lexical phrase.
        score+=3*weight*measurementMatches(quantities,text)
        if(score&&(top.length<6||score>top[5].score)){
          // Keep only six candidate keys, retaining the first original citation.
          const key=text.replace(/\s+/gu,' ')
          if(!top.some(h=>h.key===key)){
            top.push({id:doc.id,page:page.n,text,score,key})
            top.sort((a,b)=>b.score-a.score)
            top.length=Math.min(top.length,6)
          }
        }
        if(i+940>=page.text.length)break
      }
    }
  }
  if(!count)throw Error('Wait for the first page to finish.')
  if(!top.length)throw Error('No match in indexed pages. Try another term or index more pages.')
  return top.map(({key,...hit})=>hit)
}

