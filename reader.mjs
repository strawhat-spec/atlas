import {answerBody} from './answers.mjs'
import {makeCopy,mergeLibrary} from './backup.mjs'
import {recall,chapters,search,release,semanticLine} from './research.mjs'
let chapter=null
import {inspect,reindexFile,openPDF,bindBook,readPage,pageRange,searchBook} from './long.mjs'
import {pageText,nativeSpans,createOCR,scanPage} from './layout.mjs'
import {rank,supported,reference,studyExtract,excerpt,streamAnswer,overviewQuery,words,measurements,measurementMatches} from './retrieval.mjs?v=3a2'
const $=id=>document.getElementById(id)
const el=(name,text='')=>Object.assign(document.createElement(name),{textContent:text})
const status=text=>{$('status').textContent=text}
function guard(fn){
  return async event=>{
    event?.preventDefault()
    try{await fn(event)}catch(e){status(e.message||'Action failed.');$('status').scrollIntoView({block:'nearest'})}
  }
}
function button(label,fn){
  const b=el('button',label)
  b.className='paper'
  b.onclick=guard(fn)
  return b
}
const route=location.pathname.replace(/\.html$/,'').replaceAll('/','')||'import'
const max=5*1024*1024
let db,docs=[],turns=[],selected=[],picked=new Set(),controller
function database(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('atlas-reader',3)
    req.onupgradeneeded=event=>{
      for(const name of ['shelf','pages','boxes','books'])if(!req.result.objectStoreNames.contains(name))req.result.createObjectStore(name)
      if(event.oldVersion===2){
        const tx=req.transaction,get=tx.objectStore('shelf').get('library')
        get.onsuccess=()=>{
          for(const d of get.result?.docs||[])if(d.total)tx.objectStore('books').put(d.total,d.id)
        }
      }
    }
    req.onblocked=()=>status('Close older ATLAS tabs and reload to upgrade storage.')

    req.onerror=()=>reject(Error('Allow browser storage to use this library.'))
    req.onsuccess=()=>{req.result.onversionchange=()=>req.result.close();resolve(req.result)}
  })
}
let revision=0,chatRevision=0
function shelf(write=false,chatOnly=false){
  return new Promise((resolve,reject)=>{
    let conflict=false
    const tx=db.transaction(write&&!chatOnly?['shelf','pages','boxes','books']:'shelf',write?'readwrite':'readonly')
    const store=tx.objectStore('shelf'),get=store.get('library')
    // Keep chat checkpoints separate so a reply never rewrites PDF blobs.
    const chat=store.get('chat')
    chat.onsuccess=()=>{
      const saved=get.result||{docs:[],turns:[],revision:0}
      const checkpoint=chat.result?.base===saved.revision?chat.result:null
      if(!write){
        docs=saved.docs
        turns=checkpoint?.turns??saved.turns
        revision=saved.revision
        chatRevision=checkpoint?.version??0
        return
      }
      if(saved.revision!==revision||(checkpoint?.version??0)!==chatRevision){
        conflict=true;tx.abort();return
      }
      if(chatOnly){
        store.put({base:revision,version:chatRevision+1,turns},'chat')
        return
      }
      store.delete('chat')
      for(const old of saved.docs)if(old.total&&!docs.some(d=>d.id===old.id)){
        tx.objectStore('books').delete(old.id)
        for(const table of ['pages','boxes'])tx.objectStore(table).delete(pageRange(old.id))
      }
      for(const d of docs)if(d.total)tx.objectStore('books').put(d.total,d.id)
      store.put({docs,turns,revision:revision+1},'library')
    }
    tx.oncomplete=()=>{
      if(write&&chatOnly)chatRevision++
      else if(write){revision++;chatRevision=0}
      resolve()
    }
    tx.onabort=()=>reject(Error(conflict?'Library changed in another tab. Reload before continuing.':tx.error?.name==='QuotaExceededError'?'Browser storage full. Free space before saving.':'Browser storage unavailable. Check site permissions.'))
  })
}
function checkDocs(list){
  if(!Array.isArray(list)||list.length>20)throw Error('Keep up to 20 sources on this device.')
  for(const d of list){
    if(d.total&&d.pdf instanceof Blob)continue
    if(!/^[a-f0-9-]{36}$/.test(d.id)||typeof d.name!=='string'||!d.name.trim()||d.name.length>180||
      !Array.isArray(d.pages)||d.pages.length>80||!d.pages.every(x=>typeof x==='string')||
      !d.pages.join('').trim()||d.pages.join('').length>250000)throw Error('Use readable text up to 250,000 characters per file.')
  }
  if(new Set(list.map(x=>x.id)).size!==list.length)throw Error('Duplicate source identifiers.')
}
async function extract(file,scans={}){
  if(file.size>max)throw Error('Choose a file up to 5 MB.')
  if(/\.txt$/i.test(file.name))return [await file.text()]
  if(!/\.pdf$/i.test(file.name))throw Error('Choose a PDF or TXT file.')
  const pdfjs=await import('/pdf.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs'
  const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
    enableXfa:false,disableFontFace:true,useSystemFonts:false,cMapUrl:'/cmaps/',cMapPacked:true,
    standardFontDataUrl:'/standard_fonts/',wasmUrl:'/wasm/',maxImageSize:4000000})
  let worker,expiry
  const deadline=new Promise((_,reject)=>{expiry=setTimeout(()=>{
    task.destroy()
    reject(Error('Import timed out. Try fewer pages.'))
  },180000)})
  const limit=action=>Promise.race([action,deadline])
  try{
    const pdf=await limit(task.promise)
    if(pdf.numPages>80)throw Error('Choose up to 80 pages.')
    const pages=[]
    for(let i=1;i<=pdf.numPages;i++){
      status('Reading page '+i+' of '+pdf.numPages+'…')
      const page=await limit(pdf.getPage(i))
      const content=await limit(page.getTextContent())
      const {text,boxes}=await limit(pageText(page,content.items,async()=>{
        if(Object.keys(scans).length>=10)throw Error('Split scans into files of up to 10 scanned pages.')
        status('Reading scan '+i+' of '+pdf.numPages+' · English OCR on this device…')
        worker??=await limit(createOCR())
        return scanPage(page,worker)
      },pdfjs.OPS))
      if(boxes)scans[i]=boxes
      pages.push(text)
      page.cleanup()
      if(pages.join('').length>250000)throw Error('Split the document into shorter parts.')
    }
    if(!pages.some(Boolean))throw Error('No readable text. Try a clearer upright English scan.')
    return pages
  }catch(e){
    if(e.name==='PasswordException')throw Error('Choose an unlocked PDF.')
    throw e
  }finally{clearTimeout(expiry);await worker?.terminate();await task.destroy()}
}
async function importFile(f,single){
  if(/\.pdf$/i.test(f.name)){
    const total=await inspect(f)
    if(total>10||f.size>max){
      if(!single)throw Error('Import a large PDF on its own.')
      const space=await navigator.storage?.estimate?.()
      if(space&&space.quota-space.usage<f.size)throw Error('Free up browser storage before importing this PDF.')
      const prev=docs.find(d=>d.total===total&&d.name===f.name&&d.pdf?.size===f.size&&d.pdf.lastModified===f.lastModified)
      if(prev)throw Error('Already imported. Open this book in Library to resume.')
      return {id:crypto.randomUUID(),name:f.name,pdf:f,total,pages:[],scans:{}}
    }
  }
  const scans={}
  return {id:crypto.randomUUID(),name:f.name,pages:await extract(f,scans),scans,pdf:/\.pdf$/i.test(f.name)?f:null}
}
async function add(list){
  checkDocs([...docs,...list])
  if(list.some(d=>!d.total&&docs.some(old=>old.id!==d.reindexedFrom&&old.pages.join('\n')===d.pages.join('\n'))))throw Error('Already imported. Open the library.')
  docs.unshift(...list)
  try{await shelf(true)}catch(e){docs.splice(0,list.length);throw e}
  if(list[0].total)sessionStorage.setItem("atlasAutostart",list[0].id)
  openDocs(list)
}
// Positions are device-local metadata, separate from backups and OCR checkpoints.
const positionKey=id=>'atlas.lastPage.'+id
function lastPage(d){
  try{
    const page=Number(localStorage.getItem(positionKey(d.id)))
    if(Number.isInteger(page)&&page>0&&page<=(d.total||d.pages.length))return page
  }catch{}
  return null
}
function forgetPosition(id){
  try{localStorage.removeItem(positionKey(id))}catch{}
}
function openDocs(list,resume=false){
  if(!list.length||list.length>3)throw Error('Choose one to three sources.')
  if(list.length>1&&list.some(d=>d.total))throw Error('Open large PDFs individually.')
  sessionStorage.setItem('atlasSelection',JSON.stringify(list.map(d=>d.id)))
  location.assign(resume?'/read#resume':'/read')
}
function imports(){
  for(let i=0;i<30;i++){
    const path=document.createElementNS('http://www.w3.org/2000/svg','path')
    const y=70+i*3.9
    path.setAttribute('d','M12 '+y+' Q100 '+(y-52+i)+' 193 '+(y+31)+' Q277 '+(y-43+i*.55)+' 378 '+(y-4))
    $('lines').append(path)
  }
  const files=guard(async event=>{
    if($('choose').disabled)return
    const list=[...(event.dataTransfer?.files||$('files').files)]
    $('drop').classList.remove('over')
    $('files').value=''
    if(!list.length||list.length>3)throw Error('Choose one to three documents.')
    $('choose').disabled=true
    try{
      const records=[]
      for(const f of list)records.push(await importFile(f,list.length===1))
      await add(records)
    }finally{$('choose').disabled=false}
  })
  $('choose').onclick=()=>$('files').click()
  $('files').onchange=files
  $('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('over')}
  $('drop').ondragleave=()=>$('drop').classList.remove('over')
  $('drop').ondrop=files
  $('notes').onsubmit=guard(()=>add([{id:crypto.randomUUID(),name:$('name').value.trim(),pages:[$('text').value]}]))
}
function save(name,text){
  const a=el('a')
  a.href=URL.createObjectURL(text instanceof Blob?text:new Blob([text],{type:'text/plain;charset=utf-8'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function library(){
  const books=new Map(docs.map(d=>[d.id,d]))
  const counts=new Map()
  const clear=button('Clear selection',()=>{picked.clear();draw()})
  clear.className='paper'
  $('items').before(clear)
  async function reindex(doc){
    if(!confirm('Create a separate searchable copy of “'+doc.name+'”? This uses extra device storage. The original, bookmarks and conversations will stay unchanged.'))return
    $('library').inert=true
    try{
      const file=reindexFile(doc,docs)
      status('Reindexing a copy on this device…')
      const copy=await importFile(file,true)
      if(!copy.total&&copy.pages.length===doc.pages.length&&copy.pages.every((s,i)=>s===doc.pages[i])&&
        JSON.stringify(copy.scans)===JSON.stringify(doc.scans||{})){
        status('The saved text and highlights are already current. No copy was added.')
        return
      }
      copy.reindexedFrom=doc.id
      await add([copy])
    }finally{$('library').inert=false}
  }
  function sync(){
    const shown=$('items').querySelectorAll('.book').length
    const hidden=picked.size-$('items').querySelectorAll('input:checked').length
    $('viewCount').textContent=shown+' of '+docs.length+' sources'+(hidden?' · '+hidden+' selected outside this view':'')
    const large=Array.from(picked).some(id=>books.get(id)?.total)
    for(const box of $('items').querySelectorAll('input[type=checkbox]')){
      box.disabled=!box.checked&&(picked.size>=3||large||(picked.size>0&&books.get(box.value)?.total>0))
    }
    clear.disabled=$('open').disabled=!picked.size
    $('open').textContent=picked.size?'Open selection ('+picked.size+') →':'Open selection →'
  }
  function draw(){
    $('items').replaceChildren()
    const term=$('filter').value.trim().toLowerCase()
    const kind=$('sourceKind').value
    const visible=docs.filter(d=>{
      if(!d.name.toLowerCase().includes(term))return false
      if(kind==='picked')return picked.has(d.id)
      if(kind==='large')return Boolean(d.total)
      if(kind==='pdf')return d.pdf instanceof Blob
      if(kind==='text')return !d.total&&!(d.pdf instanceof Blob)
      return true
    })
    const pages=d=>d.total||d.pages.length
    if($('sourceOrder').value==='title')visible.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}))
    if($('sourceOrder').value==='pages')visible.sort((a,b)=>pages(b)-pages(a))
    for(const d of visible){
      const row=el('div'),label=el('label'),box=el('input')
      box.type='checkbox'
      box.value=d.id
      box.checked=picked.has(d.id)
      box.onchange=()=>{if(box.checked)picked.add(d.id);else picked.delete(d.id)
        if(kind==='picked'){draw();$('sourceKind').focus()}else sync()}
      if(!d.total&&!counts.has(d.id))counts.set(d.id,d.pages.reduce((n,page)=>n+page.length,0))
      const info=el('span')
      if(d.total){
        // Count checkpoints without loading page text, PDF data or OCR boxes.
        info.textContent='Checking saved progress…'
        const pages=db.transaction('pages').objectStore('pages').count(pageRange(d.id))
        pages.onsuccess=()=>{
          const n=pages.result
          info.textContent=n.toLocaleString('en-US')+' / '+d.total.toLocaleString('en-US')+
            ' pages indexed · '+(n===d.total?'Ready to read':n?'Open to resume':'Open to start')
        }
        pages.onerror=()=>{info.textContent='Progress unavailable · Open to check'}
      }else info.textContent=d.pages.length+' pages · '+counts.get(d.id)+' characters'
      label.append(box,' '+d.name,info)
      row.className='book'
      row.append(label,button('Read',()=>openDocs([d])))
      const position=lastPage(d)
      if(position){
        const total=d.total||d.pages.length
        const progress=el('progress')
        progress.max=total
        progress.value=position
        progress.setAttribute('aria-label',d.name+' · Last viewed page '+position+' of '+total)
        row.append(progress,button('Resume page '+position+' of '+total,()=>openDocs([d],true)),
          button('Forget position',()=>{forgetPosition(d.id);draw()}))
      }
      if(d.pdf instanceof Blob){
        row.append(button('Save original PDF',()=>save(d.name,d.pdf)))
        row.append(button('Reindex as copy',()=>reindex(d)))
      }
      row.append(button('Remove',async()=>{
        if(!confirm('Remove this source and its conversations?'))return
        docs=docs.filter(x=>x.id!==d.id)
        turns=turns.filter(x=>!x.ids.includes(d.id))
        picked.delete(d.id)
        await shelf(true);forgetPosition(d.id);draw()
      }))
      $('items').append(row)
    }
    sync()
    if(!$('items').childElementCount)$('items').append(el('p',docs.length?'No sources match. Try resetting the filters.':'Your library is empty. Use Import to add a source.'))
  }
  draw()
  $('filter').oninput=draw
  $('sourceKind').onchange=$('sourceOrder').onchange=draw
  $('resetView').onclick=()=>{
    $('filter').value=''
    $('sourceKind').value='all'
    $('sourceOrder').value='saved'
    draw()
    $('filter').focus()
  }
  $('open').onclick=guard(()=>openDocs(docs.filter(d=>picked.has(d.id))))
  $('backup').onclick=guard(async()=>{
    await shelf()
    const copy=makeCopy(docs,turns)
    if(!copy.docs.length)throw Error('No text sources to back up. Save original PDFs separately.')
    save('atlas-library.json',JSON.stringify(copy))
    status('Saved '+copy.docs.length+' text sources and '+copy.turns.length+' answers. Original PDFs and large-book progress are not included.')
  })
  $('recover').onclick=()=>{$('restore').value='';$('restore').click()}
  $('restore').onchange=guard(async()=>{
    const file=$('restore').files[0]
    if(!file||file.size>32*1024*1024)throw Error('Choose an ATLAS copy up to 32 MB.')
    const next=mergeLibrary(docs,turns,JSON.parse(await file.text()))
    if(!next.sources&&!next.answers&&!next.bookmarks){status('This copy is already in your library. Nothing changed.');return}
    const preview=$('importPreview')
    const names=$('importSources')
    const added=next.docs.slice(docs.length)
    const count=(n,label)=>n+' '+label+(n===1?'':'s')
    $('importCounts').textContent=[
      count(next.sources,'new source'),count(next.answers,'new answer'),
      'Existing answers newly bookmarked: '+next.bookmarks
    ].join(' · ')
    names.replaceChildren(...added.map(d=>el('li',d.name+' · '+count(d.pages.length,'page'))))
    preview.returnValue='cancel'
    const decision=new Promise(resolve=>preview.addEventListener('close',()=>{
      names.replaceChildren()
      resolve(preview.returnValue==='add')
    },{once:true}))
    preview.showModal()
    if(!await decision){status('Import cancelled. Your library is unchanged.');return}
    const previous={docs,turns}
    docs=next.docs;turns=next.turns
    try{await shelf(true)}catch(e){docs=previous.docs;turns=previous.turns;throw e}
    location.reload()
  })
  $('erase').onclick=guard(async()=>{if(confirm('Erase all local sources and conversations?')){const ids=docs.map(d=>d.id)
    docs=[];turns=[];await shelf(true);ids.forEach(forgetPosition);location.reload()}})
}
const viewer=$('source')
const wide=matchMedia('(min-width: 1160px)')
function dockReader(docked){
  viewer.close()
  viewer.classList.toggle('docked',docked)
  $('dock').textContent=docked?'Expand':'Split view'
  if(docked)viewer.show()
  else viewer.showModal()
  $('dock').focus({preventScroll:true})
}
$('dock').onclick=()=>dockReader(!viewer.classList.contains('docked'))
wide.onchange=()=>{
  if(!wide.matches&&viewer.open&&viewer.classList.contains('docked'))dockReader(false)
}
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&viewer.open&&viewer.classList.contains('docked')&&!document.querySelector('dialog:modal'))viewer.close()
})
let sourceVersion=0
viewer.onclose=()=>{
  if(viewer.open)return
  sourceVersion++
  viewer.classList.remove('docked')
  $('dock').textContent='Split view'
  $('preview').replaceChildren()
  $('page').replaceChildren()
}
async function context(doc,page=1,match='',origin=page){
  const version=++sourceVersion
  const count=doc.total||doc.pages.length
  if(!Number.isInteger(page)||page<1||page>count)throw Error('Page out of range.')
  let text=doc.pages?.[page-1],boxes=doc.scans?.[page]
  if(doc.total){
    const item=await readPage(db,doc.id,page)
    if(version!==sourceVersion)return
    if(!item.page)throw Error('This page is not indexed yet.')
    text=item.page.text
    boxes=item.boxes
  }
  const quote=page===origin?match:''
  const focus=el('small','Page '+page+' of '+count),p=el('p',text||'No text layer')
  const index=text?.indexOf(quote)??-1
  if(quote&&index>=0)p.replaceChildren(text.slice(0,index),el('mark',quote),text.slice(index+quote.length))
  $('label').textContent=doc.name
  $('page').replaceChildren(focus,p)
  $('pager').replaceChildren()
  if(count>1){
    const step=(title,n)=>{
      const link=button(title,()=>context(doc,n,match,origin))
      link.type='button'
      link.disabled=n<1||n>count
      $('pager').append(link)
    }
    step('← Previous',page-1)
    step('Next →',page+1)
    if(page!==origin&&match)step('Back to citation',origin)
  }
  $('preview').replaceChildren()
  if(!viewer.open)viewer.showModal()
  if(count>1){
    try{localStorage.setItem(positionKey(doc.id),String(page))}
    catch{status('Could not save your reading position on this device.')}
  }
  if(doc.pdf instanceof Blob){
    renderPage(doc.pdf,page,quote,boxes,text).catch(()=>{
      if(version===sourceVersion)$('preview').textContent='Preview unavailable. Showing extracted text.'
    })
  }
  const matchTarget=$('page').querySelector('mark')||focus
  if(matchTarget)viewer.scrollTop=Math.max(0,matchTarget.offsetTop-viewer.clientHeight/2)
}
const docOf=id=>selected.find(d=>d.id===id)
const current=()=>turns.filter(t=>t.ids.join()===selected.map(d=>d.id).join())

async function renderPage(file,n,match,boxes,pageText){
  const target=el('div')
  $('preview').append(target)
  const pdfjs=await import('/pdf.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs'
  const task=await openPDF(file)
  const timer=setTimeout(()=>task.destroy(),30000)
  try{
    const pdf=await task.promise,page=await pdf.getPage(n)
    const base=page.getViewport({scale:1})
    const view=page.getViewport({scale:Math.min(2.5,1800/Math.max(base.width,base.height))})
    const canvas=el('canvas'),ctx=canvas.getContext('2d')
    canvas.width=Math.ceil(view.width);canvas.height=Math.ceil(view.height)
    canvas.setAttribute('aria-label','Original PDF page '+n)
    const {items}=await page.getTextContent()
    await page.render({canvasContext:ctx,viewport:view}).promise
    const {text,spans}=boxes?{text:pageText}:nativeSpans(items,pageText)
    if(!boxes)match=match.replace(/\s+/g,' ')
    const start=match?text.indexOf(match):-1
    let first
    ctx.globalCompositeOperation='multiply'
    ctx.fillStyle='#ffe28c'
    if(boxes&&start>=0)for(const box of boxes){
      if(box.start>=start+match.length||box.start+box.len<=start)continue
      const y=box.y*canvas.height
      ctx.fillRect(box.x*canvas.width-2,y-3,box.w*canvas.width+4,box.h*canvas.height+6)
      first??=y
    }
    if(!boxes&&start>=0)for(const {item,start:i,s} of spans){
      const left=Math.max(0,start-i),right=Math.min(s.length,start+match.length-i)
      if(right<=left)continue
      const [a,b,,,x,y]=pdfjs.Util.transform(view.transform,item.transform)
      const h=Math.hypot(a,b),w=item.width*view.scale
      ctx.save();ctx.translate(x,y);ctx.rotate(Math.atan2(b,a))
      ctx.font=h+'px serif'
      const width=ctx.measureText(s).width||1
      const edge=k=>ctx.measureText(s.slice(0,k)).width*w/width
      ctx.fillRect(edge(left),-h,edge(right)-edge(left),1.26*h)
      ctx.restore()
      first??=y
    }
    if(!target.isConnected||!$('source').open)return
    target.append(el('small','Original · Page '+n),canvas)
    $('source').scrollTop=first==null?0:Math.max(0,canvas.offsetTop+first*canvas.clientHeight/canvas.height-$('source').clientHeight*.45)
  }finally{clearTimeout(timer);await task.destroy()}
}
function card(t){
  const a=el('article')
  a.append(el('h3',t.q))
  if(t.info)a.append(el('div',t.info))
  if(t.kind==='quote'||t.kind==='fallback'){
    a.append(el('small',t.kind==='quote'?'Exact from the book':'No verified AI answer · closest passage'),el('p',t.hits[0].text))
  }else{
    if(t.kind==='extract')a.append(el('small','Source excerpts · AI summary unverified'))
    if(t.kind==='summary')a.append(el('small','Study summary'))
    a.append(t.kind==='extract'?el('p',t.a):answerBody(t.a))
  }
  t.hits.forEach((h,i)=>{
    if(t.a.includes('['+(i+1)+']')){
      const d=docOf(h.id)
      a.append(button('['+(i+1)+'] '+d.name+' · p. '+h.page,()=>context(d,h.page,h.text)))
    }
  })
  const star=el('input'),label=el('label')
  star.type='checkbox'
  star.checked=t.starred===true
  label.className='bookmark'
  label.append(star,' Bookmark answer')
  star.onchange=guard(async()=>{
    const previous=t.starred===true
    star.disabled=true
    try{
      if($('ask').disabled)throw Error('Finish the current answer before bookmarking.')
      t.starred=star.checked
      await shelf(true,true)
    }catch(error){
      star.checked=t.starred=previous
      throw error
    }finally{star.disabled=false}
  })
  a.append(label)
  return a
}
const exportNotes=(turns,name)=>save(name,turns.map(t=>[t.q,t.a,...t.hits.map((h,i)=>'['+(i+1)+'] '+docOf(h.id).name+' p. '+h.page+' — '+h.text)].join('\n')).join('\n\n'))
// Treat the search as plain text, including punctuation and mathematical symbols.
function markMatch(node,text,query){
  node.replaceChildren()
  const index=query?text.toLocaleLowerCase().indexOf(query):-1
  if(index<0){node.textContent=text;return}
  const mark=document.createElement('mark')
  mark.textContent=text.slice(index,index+query.length)
  node.append(text.slice(0,index),mark,text.slice(index+query.length))
}
function searchTurns(){
  const query=$('term').value.trim().replace(/\s+/g,' ').toLocaleLowerCase()
  const page=$('citedPage')
  const results=$('matches')
  const matches=[]
  const pages=new Map()
  const study=new Map()
  $('studyIndex').disabled=true
  $('studyIndex').onclick=null
  $('savePages').disabled=true
  $('savePages').onclick=null
  $('saveMatches').disabled=true
  $('saveMatches').onclick=null
  results.replaceChildren()
  if(!page.validity.valid){
    $('matchCount').textContent='Enter a whole page number starting at 1.'
    return
  }
  const scope=$('scope').value
  const book=$('citedBook').value
  current().forEach((turn,index)=>{
    const citations=turn.hits.filter(hit=>
      (!book||String(hit.id)===book)&&(!page.value||hit.page===page.valueAsNumber))
    if((page.value||book)&&!citations.length)return
    if($('starOnly').checked&&turn.starred!==true)return
    const fields=scope==='all'?[turn.q,turn.a]:[turn[scope]]
    if(!fields.some(value=>String(value).replace(/\s+/g,' ').toLocaleLowerCase().includes(query)))return
    for(const hit of citations){
      if(!pages.has(hit.id))pages.set(hit.id,new Set())
      pages.get(hit.id).add(hit.page)
      if(!study.has(hit.id))study.set(hit.id,new Map())
      const byPage=study.get(hit.id)
      if(!byPage.has(hit.page))byPage.set(hit.page,new Map())
      byPage.get(hit.page).set(index,turn.q)
    }
    matches.push(turn)
    const item=button((index+1)+' · '+turn.q,()=>{
      $('turns').close()
      const article=$('history').children[index]
      if(!article)return
      article.tabIndex=-1
      article.focus({preventScroll:true})
      article.scrollIntoView({block:'start'})
    })
    markMatch(item,(index+1)+' · '+turn.q.replace(/\s+/g,' '),scope==='a'?'':query)
    const excerpt=document.createElement('span')
    const text=String(turn.a).replace(/\s+/g,' ').trim()
    const position=query&&scope!=='q'?text.toLocaleLowerCase().indexOf(query):-1
    const start=Math.max(0,position-35)
    const end=start+Math.max(150,35+query.length)
    markMatch(excerpt,(start?'…':'')+text.slice(start,end)+(text.length>end?'…':''),scope==='q'?'':query)
    item.append(excerpt)
    const refs=[...new Set(citations.map(h=>(docOf(h.id)?.name||'Source')+' · p. '+h.page))]
    if(refs.length){
      const sources=document.createElement('small')
      sources.textContent=refs.slice(0,2).join(' / ')+(refs.length>2?' +'+(refs.length-2):'')
      item.append(sources)
    }
    results.prepend(item)
  })
  if(matches.length){
    $('saveMatches').disabled=false
    $('saveMatches').onclick=()=>exportNotes(matches,'atlas-matches.txt')
  }
  if(pages.size){
    $('studyIndex').disabled=false
    $('studyIndex').onclick=()=>{
      const lines=[]
      for(const [id,byPage] of study){
        lines.push(docOf(id)?.name||'Source')
        for(const [number,questions] of [...byPage].sort(([a],[b])=>a-b)){
          lines.push('p. '+number)
          for(const [i,q] of questions)lines.push('  '+(i+1)+' · '+q.replace(/\s+/g,' '))
        }
        lines.push('')
      }
      save('atlas-study-index.txt',lines.join('\n'))
    }
    $('savePages').disabled=false
    $('savePages').onclick=()=>{
      const lines=Array.from(pages,([id,numbers])=>
        (docOf(id)?.name||'Source')+' · '+Array.from(numbers).sort((a,b)=>a-b).map(n=>'p. '+n).join(', '))
      save('atlas-cited-pages.txt',lines.join('\n'))
    }
  }
  const count=results.childElementCount
  $('matchCount').textContent=count+' of '+current().length+' answers'
  if(!results.childElementCount)results.textContent='No matching questions or answers.'
}
$('findTurn').onclick=()=>{
  $('findTurn').closest('details').open=false
  $('citedBook').replaceChildren(new Option('All open PDFs',''),...selected.map(d=>new Option(d.name,d.id)))
  $('citedPage').value=''
  $('starOnly').checked=false
  $('scope').value='all'
  $('term').value=''
  searchTurns()
  $('turns').showModal()
  $('term').focus()
}
$('scope').onchange=$('citedBook').onchange=$('starOnly').onchange=searchTurns
$('term').oninput=$('citedPage').oninput=searchTurns
function historyList(){
  if($('turns').open)searchTurns()
  $('history').replaceChildren(...current().map(card))
  $('welcome').hidden=!!current().length
  bottom()
}
function bottom(){$('thread').scrollTop=$('thread').scrollHeight}
function mode(exact,summary=false){
  $('summary').setAttribute('aria-pressed',String(summary))
  $('question').placeholder=summary?'Ask about a topic or send empty for an overview…':'Ask a question…'
  $('exact').setAttribute('aria-pressed',String(exact))
  $('notice').textContent=exact?'Local matches only. Quotes preserve extracted wording.':
    'Send shares your question and excerpts with Cloudflare AI. Memory adds up to four short exchanges. Short files may be shared in full.'
}
function modelState(state){
  const messages={
    idle:'On demand · about 35 MB on first use',
    loading:'Downloading and checking model files…',
    verified:'Model files verified · starting local runtime…',
    searching:'Comparing passages on this device…',
    ready:'Verified · running on this device',
    fallback:'Unavailable · keyword search only. Retry with your next search.'
  }
  $('modelState').textContent=messages[state]
}
async function send(){
  if(controller)return
  status('')
  const input=$('question').value.trim()
  const tag=/^#exact(?:\s+from the book)?\b/i
  const summary=$('summary').getAttribute('aria-pressed')==='true'&&!tag.test(input)
  const q=input.replace(tag,'').trim()||(summary?'Summarise the main points.':'')
  if(!q)throw Error('Enter a question first.')
  const exact=$('exact').getAttribute('aria-pressed')==='true'||tag.test(input)
  const scope=chapter?chapter.start+'@'+chapter.offset:''
  const {previous,prior}=$('memory').getAttribute('aria-pressed')==='true'?recall(current(),q,scope):{previous:'',prior:''}
  const hybrid=$('hybrid').getAttribute('aria-pressed')==='true'
  const book=selected.find(d=>d.total)
  let hits=[],info=''
  const controls=document.querySelectorAll('#compose button:not(#stop),#question,#rail button,#more,#tools button')
  controls.forEach(b=>b.disabled=true)
  $('welcome').hidden=true
  const draft=el('article')
  draft.append(el('h3',q),el('p','Reading…'))
  $('results').replaceChildren(draft);bottom()
  controller=new AbortController()
  let timer
  try{
    $('stop').hidden=false
    if(chapter||hybrid){
      const result=await search(db,selected,q,prior,chapter,hybrid,controller.signal,text=>draft.lastChild.textContent=text,modelState)
      hits=result.hits
      info=[chapter?.title,result.label].filter(Boolean).join(' · ')
    }else hits=book?await searchBook(db,book,q,prior,controller.signal):rank(selected,q,prior)
    if(!hits.length)throw Error((info?info+' · ':'')+'No match. Try another term.')
    controller.signal.throwIfAborted()
    const terms=words(q),quantities=new Set(measurements(q))
    const followUp=/\b(it|they|them|that|those|its|this|he|she|there|more|why|their)\b/i.test(q)
    if(!hits.some(h=>h.similarity>=.26)&&!overviewQuery(q)&&terms.length&&!followUp&&!hits.some(h=>words(h.text).some(w=>terms.includes(w))||measurementMatches(quantities,h.text)))
      throw Error('No matching text. Try words from the document.')
    timer=setTimeout(()=>controller.abort(),55000)
    let answer='',kind='answer',rawUnsupported=false
    if(!exact){
      $('stop').hidden=false
      const response=await fetch('/api/ask',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({mode:summary?'summary':'answer',question:q,previous:overviewQuery(q)?'':previous,passages:hits.map(h=>h.text),consent:true})})
      const raw=await streamAnswer(response,()=>{})
      rawUnsupported=raw.includes('UNKNOWN')
      answer=supported(raw,hits)
      if(summary&&answer&&answer.split(/(?<=[.!?。！？])\s+(?=[^\s\[])/u).length<2&&hits[0].text.length>160)answer=''
    }
    if(!answer&&summary&&!rawUnsupported){
      const quotes=studyExtract(hits,q)
      if(quotes.length){
        hits=quotes
        answer=quotes.map((h,i)=>h.text+' ['+(i+1)+']').join(' ')
        kind='extract'
      }
    }
    if(!answer){
      const best=hits[0]
      if(!exact&&rawUnsupported)throw Error('No supported answer. Try naming the topic or use Exact from the book.')
      hits=[(exact&&await semanticLine(best,q,controller.signal,modelState))||excerpt(best,q,prior)]
      answer=hits[0].text+' [1]'
      kind=exact?'quote':'fallback'
    }else if(kind!=='extract'){
      hits=hits.map((h,i)=>reference(h,answer,i+1,q))
      if(summary)kind='summary'
    }
    turns=[...turns,{ids:selected.map(d=>d.id),q,a:answer,hits,kind,scope,info}]
    if(current().length>30)turns.splice(turns.indexOf(current()[0]),1)
    turns=turns.slice(-120)
    try{await shelf(true,true)}catch(err){
      status('Answer shown but not saved. Export this chat before leaving. '+err.message)
    }
    $('question').value=''
    historyList()
  }catch(e){
    status(e.name==='AbortError'?'Request stopped.':e.message)
  }finally{
    clearTimeout(timer)
    controls.forEach(b=>b.disabled=false)
    controller=null
    $('stop').hidden=true
    $('results').replaceChildren()
    $('welcome').hidden=!!current().length
    $('question').focus();bottom()
  }
}
async function reader(){
  selected=docs.filter(d=>JSON.parse(sessionStorage.getItem('atlasSelection')||'[]').includes(d.id)).slice(0,3)
  if(!selected.length)selected=docs.slice(0,1)
  if(!selected.length){location.replace('/');return}
  // Upgrade pre-layout PDFs once without invalidating old page references.
  for(const d of selected){
    if(!(d.pdf instanceof Blob)||d.scans)continue
    const scans={}
    try{
      const pages=await extract(d.pdf,scans)
      if(pages.every((s,i)=>s.replace(/\s+/g,' ')===d.pages[i]||!d.pages[i])){
        for(const turn of turns)for(const h of turn.hits){
          if(h.id!==d.id)continue
          const text=pages[h.page-1]
          const flat=text.replace(/\n\n/g,' ')
          const offset=flat.indexOf(h.text)
          if(offset<0)continue
          const parts=text.split('\n\n')
          let pos=0
          const original=parts.map(part=>{
            const left=Math.max(0,offset-pos),right=Math.min(part.length,offset+h.text.length-pos)
            pos+=part.length+1
            return right>left?part.slice(left,right):''
          }).filter(Boolean).join('\n\n')
          if(original&&text.includes(original)){
            if(turn.kind==='quote'||turn.kind==='fallback'){
              h.text=excerpt({...h,text:original},turn.q).text
              turn.a=h.text+' [1]'
            }else h.text=original.slice(0,1000)
          }
        }
        d.pages=pages
        d.scans=scans
      }
      status('')
    }catch{status('Using saved text. Reimport for updated page layout.')}
  }
  for(const d of selected){
    const chip=el('span'),open=button(d.name,()=>context(d)),remove=button('×',()=>{
      const rest=selected.filter(item=>item!==d)
      if(rest.length)openDocs(rest)
      else{sessionStorage.removeItem('atlasSelection');location.assign('/')}
    })
    if(Object.keys(d.scans||{}).length){
      open.textContent+=' · OCR'
      open.title='Recognized text may contain errors. Verify against the scan.'
    }else open.title=d.name
    remove.setAttribute('aria-label','Detach '+d.name)
    remove.title='Detach from chat. Delete in Library.'
    chip.append(open,remove);$('books').append(chip)
    if(d.pages.some(s=>!s))status('Some pages have no readable text. Check the original PDF.')
  }
  const book=selected.find(d=>d.total)
  if(book)await bindBook(db,book,{
    root:$('indexer'),label:$('indexLabel'),progress:$('meter'),toggle:$('pause'),
    number:$('jump'),go:$('priority'),show:n=>guard(()=>context(book,n))()
  })
  $('add').hidden=!!book||selected.length>=3
  $('add').onclick=()=>$('more').click()
  $('more').onchange=guard(async()=>{
    const files=[...$('more').files]
    $('more').value=''
    if(!files.length)return
    if(files.length+selected.length>3)throw Error('Attach up to three files.')
    $('add').disabled=$('ask').disabled=true
    try{
      const list=[...selected],fresh=[]
      for(const f of files){
        if(/\.pdf$/i.test(f.name)&&(f.size>max||await inspect(f)>10))throw Error('Use Import to open a large PDF individually.')
        const scans={},pages=await extract(f,scans)
        let d=[...docs,...fresh].find(x=>x.pages.join('\n')===pages.join('\n'))
        if(!d){
          d={id:crypto.randomUUID(),name:f.name,pages,scans,pdf:/\.pdf$/i.test(f.name)?f:null}
          fresh.push(d)
        }
        if(!list.includes(d))list.push(d)
      }
      checkDocs([...fresh,...docs])
      if(fresh.length){
        docs.unshift(...fresh)
        try{await shelf(true)}catch(e){docs.splice(0,fresh.length);throw e}
      }
      openDocs(list)
    }finally{$('add').disabled=$('ask').disabled=false}
  })
  historyList();mode(false)
  $('chapters').hidden=selected.length!==1
  $('compareOpen').hidden=selected.length<2||!!book
  $('compareOpen').onclick=()=>{
    $('compareSources').showModal()
    $('topic').focus()
  }
  const exportStudy=button('Download comparison',()=>save('atlas-comparison.txt',report.join('\n')))
  const report=[]
  function resetComparison(){
    exportStudy.hidden=true
    indexPanel.hidden=true
    indexPanel.open=false
    indexPanel.replaceChildren()
    coverage.textContent=""
    report.length=0
    $('evidenceGrid').replaceChildren()
  }
  const coverage=el('p')
  coverage.className='hint'
  coverage.setAttribute('role','status')
  const indexPanel=el('details')
  $('evidenceGrid').before(coverage,indexPanel)
  $('compareSources').append(exportStudy)
  $('topic').oninput=resetComparison
  resetComparison()
  $('compareForm').onsubmit=guard(()=>{
    resetComparison()
    const topic=$('topic').value.trim()
    const grid=$('evidenceGrid')
    if(!words(topic).length){grid.textContent='Enter a specific keyword.';return}
    // Use the same normalization as retrieval, preserving the spelling for display.
    const terms=new Map()
    for(const token of topic.match(/[\p{L}\p{N}]+/gu)||[]){
      const key=words(token)[0]
      if(key&&!terms.has(key))terms.set(key,token)
    }
    const sources=new Map([...terms.keys()].map(key=>[key,[]]))
    let matchedFiles=0
    report.push('Research topic · '+topic)
    let count=0
    for(const doc of selected){
      report.push('',doc.name)
      const panel=el('div')
      panel.append(el('h3',doc.name))
      const seen=new Set(),found=new Set()
      for(const hit of rank([doc],topic)){
        const quoted=excerpt(hit,topic,'')
        if(!quoted.text||seen.has(quoted.page))continue
        seen.add(quoted.page)
        count++
        report.push('p. '+quoted.page+' · '+quoted.text)
        const line=el('p')
        let last=0
        for(const m of quoted.text.matchAll(/[\p{L}\p{N}]+/gu)){
          const key=words(m[0])[0]
          if(!terms.has(key))continue
          found.add(key)
          line.append(quoted.text.slice(last,m.index),el('mark',m[0]))
          last=m.index+m[0].length
        }
        line.append(quoted.text.slice(last))
        panel.append(line,button('Open page '+quoted.page,()=>context(doc,quoted.page,quoted.text)))
        if(seen.size===2)break
      }
      if(found.size)matchedFiles++
      for(const key of found)sources.get(key).push({panel,name:doc.name})
      const missing=[...terms].filter(([key])=>!found.has(key)).map(([,word])=>word)
      const detail=found.size+' of '+terms.size+' terms in excerpts'+(missing.length?' · Missing: '+missing.join(', '):'')
      panel.querySelector('h3').after(el('small',detail))
      report.push(detail)
      if(!seen.size)panel.append(el('p','No matching passage.'))
      if(!seen.size)report.push('No matching passage.')
      grid.append(panel)
    }
    coverage.textContent=matchedFiles+' of '+selected.length+' files have keyword matches in the displayed excerpts.'
    report.splice(1,0,coverage.textContent)
    if(count){
      indexPanel.hidden=false
      indexPanel.append(el('summary','Find sources by term'))
      report.push('','Term index · displayed excerpts only')
      for(const [key,label] of terms){
        const files=sources.get(key)
        const row=el('p',label+' · '+files.length+' of '+selected.length+' files ')
        for(const {panel,name} of files){
          row.append(button(name,()=>{
            panel.tabIndex=-1
            panel.focus()
            panel.scrollIntoView({block:'nearest'})
          }))
        }
        indexPanel.append(row)
        report.push(label+' — '+(files.map(f=>f.name).join(', ')||'No match'))
      }
    }
    exportStudy.hidden=!count
  })
  $('chapters').onclick=guard(async()=>{
    const root=$('sections')
    function choose(c){
      chapter=c
      $('chapters').textContent=c?c.title:'Chapters'
      $('contents').close()
      status('')
      mode(false,!!c)
      $('question').focus()
    }
    root.replaceChildren(button('Whole document',()=>choose(null)),el('p','Reading headings…'))
    $('contents').showModal()
    try{
      const sections=await chapters(db,selected[0])
      root.lastChild.remove()
      for(const c of sections){
        const last=c.until===0?c.end-1:c.end
        root.append(button(c.title+' · p. '+c.start+(last>c.start?'–'+last:''),()=>choose(c)))
      }
      if(!sections.length)root.append(el('p','No numbered chapter, part, unit or lesson headings found.'))
    }catch(e){root.lastChild.textContent=e.message}
  })
  for(const key of ['memory','hybrid'])$(key).onclick=()=>{
    const on=$(key).getAttribute('aria-pressed')!=='true'
    $(key).setAttribute('aria-pressed',String(on))
    if(key==='memory'){
      $(key).textContent='Memory '+(on?'on':'off')
      status('')
    }else{
      if(!on)release()
      $('modelInfo').hidden=!on
      modelState('idle')
      status('')
    }
  }
  window.addEventListener('pagehide',release)
  $('compose').onsubmit=guard(send)
  $('stop').onclick=()=>controller?.abort()
  $('question').onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!$('ask').disabled)$('compose').requestSubmit()}
  }
  $('question').oninput=()=>status('')
  $('exact').onclick=()=>{status('');mode($('exact').getAttribute('aria-pressed')!=='true')}
  $('summary').onclick=()=>{status('');mode(false,$('summary').getAttribute('aria-pressed')!=='true');$('question').focus()}
  document.addEventListener('click',e=>{if(!e.target.closest('summary'))document.querySelector('details').open=false})
  const study=button('Study bookmarks',()=>{
    const deck=current().filter(t=>t.starred===true)
    if(!deck.length){status('Bookmark an answer to create study cards.');return}
    const dialog=el('dialog'),queue=deck.slice()
    dialog.id='studyCards'
    dialog.setAttribute('aria-label','Study bookmarks')
    dialog.onclose=()=>dialog.remove()
    document.body.append(dialog)
    const close=button('End session',()=>dialog.close())
    function draw(){
      const t=queue[0]
      dialog.replaceChildren(close)
      if(!t){
        dialog.append(el('h2','Review complete'),el('p',deck.length+' cards learned this session. Your bookmarks are unchanged.'))
        close.focus()
        return
      }
      const count=el('p',queue.length+' remaining · '+(deck.length-queue.length)+' learned')
      count.setAttribute('role','status')
      const answer=el('div'),flip=button('Reveal answer',()=>{
        flip.remove()
        answer.hidden=false
        learned.focus()
      })
      const again=button('Review again',()=>{queue.push(queue.shift());draw()})
      const learned=button('Got it',()=>{queue.shift();draw()})
      answer.hidden=true
      const content=card(t)
      content.querySelector('h3').remove()
      content.querySelector('.bookmark').remove()
      answer.append(content,again,learned)
      dialog.append(count,el('h2',t.q),flip,answer)
      dialog.scrollTop=0
      flip.focus()
    }
    dialog.showModal()
    draw()
  })
  $('exportStars').before(study)
  $('export').onclick=()=>exportNotes(current(),'atlas-notes.txt')
  $('exportStars').onclick=()=>{
    const marked=current().filter(t=>t.starred===true)
    if(!marked.length){
      $('rail').querySelector('details').open=false
      status('Bookmark an answer before exporting.')
      return
    }
    exportNotes(marked,'atlas-bookmarks.txt')
  }
  if(location.hash==='#resume'&&selected.length===1){
    history.replaceState(null,'',location.pathname)
    const position=lastPage(selected[0])
    if(position)await context(selected[0],position)
    else status('No saved position. Open the source to start reading.')
  }
  $('clear').onclick=guard(async()=>{
    if(confirm('Clear the conversation for this selection?')){
      const remove=current()
      turns=turns.filter(t=>!remove.includes(t))
      await shelf(true);historyList()
    }
  })
}
guard(async()=>{
  $(route).hidden=false
  document.querySelectorAll('header a').forEach(a=>{if(a.pathname===location.pathname)a.setAttribute('aria-current','page')})
  if(route==='privacy')return
  db=await database()
  await shelf()
  await ({import:imports,library,read:reader})[route]()
})()
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})

