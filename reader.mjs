import {rank,cited,streamAnswer} from './retrieval.mjs'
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
let db,docs=[],turns=[],selected=[],picked=new Set(),packet=[],controller
function database(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('atlas-reader',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('shelf')
    req.onerror=()=>reject(Error('Allow browser storage to use this library.'))
    req.onsuccess=()=>resolve(req.result)
  })
}
let revision=0
function shelf(write=false){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('shelf',write?'readwrite':'readonly')
    const store=tx.objectStore('shelf'),get=store.get('library')
    get.onsuccess=()=>{
      const saved=get.result||{docs:[],turns:[],revision:0}
      if(!write){({docs,turns,revision}=saved);return}
      if(saved.revision!==revision){tx.abort();return}
      store.put({docs,turns,revision:revision+1},'library')
    }
    tx.oncomplete=()=>{if(write)revision++;resolve()}
    tx.onabort=()=>reject(Error('Storage full or another tab changed your library. Reload before continuing.'))
  })
}
function checkDocs(list){
  if(!Array.isArray(list)||list.length>20)throw Error('Keep up to 20 sources on this device.')
  for(const d of list){
    if(!/^[a-f0-9-]{36}$/.test(d.id)||typeof d.name!=='string'||!d.name.trim()||d.name.length>180||
      !Array.isArray(d.pages)||d.pages.length>80||!d.pages.every(x=>typeof x==='string')||
      !d.pages.join('').trim()||d.pages.join('').length>250000)throw Error('Use readable text up to 250,000 characters per file.')
  }
  if(new Set(list.map(x=>x.id)).size!==list.length)throw Error('Duplicate source identifiers.')
}
async function extract(file){
  if(file.size>max)throw Error('Choose a file up to 5 MB.')
  if(/\.txt$/i.test(file.name))return [await file.text()]
  if(!/\.pdf$/i.test(file.name))throw Error('Choose a PDF or TXT file.')
  const pdfjs=await import('/pdf.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs'
  const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
    enableXfa:false,disableFontFace:true,useSystemFonts:false,cMapUrl:'/cmaps/',cMapPacked:true,
    standardFontDataUrl:'/standard_fonts/',wasmUrl:'/wasm/',maxImageSize:4000000})
  const timeout=window.setTimeout(()=>task.destroy(),30000)
  try{
    const pdf=await task.promise
    if(pdf.numPages>80)throw Error('Choose up to 80 pages.')
    const pages=[]
    for(let i=1;i<=pdf.numPages;i++){
      status('Reading page '+i+' of '+pdf.numPages+'…')
      const page=await pdf.getPage(i)
      const content=await page.getTextContent()
      const text=content.items.map(item=>item.str||'').join(' ').replace(/\s+/g,' ').trim()
      pages.push(text)
      page.cleanup()
      if(pages.join('').length>250000)throw Error('Split the document into shorter parts.')
    }
    if(!pages.some(Boolean))throw Error('Image-only PDF. Run OCR first or use the offline ATLAS edition.')
    return pages
  }catch(e){
    if(e.name==='PasswordException')throw Error('Choose an unlocked PDF.')
    throw e
  }finally{clearTimeout(timeout);await task.destroy()}
}
async function add(list){
  checkDocs([...docs,...list])
  if(list.some(d=>docs.some(old=>old.pages.join('\n')===d.pages.join('\n'))))throw Error('Already imported. Open the library.')
  docs.unshift(...list)
  await shelf(true)
  openDocs(list)
}
function openDocs(list){
  if(!list.length||list.length>3)throw Error('Choose one to three sources.')
  sessionStorage.setItem('atlasSelection',JSON.stringify(list.map(d=>d.id)))
  location.assign('/read')
}
function imports(){
  for(let i=0;i<30;i++){
    const path=document.createElementNS('http://www.w3.org/2000/svg','path')
    const y=70+i*3.9
    path.setAttribute('d','M12 '+y+' Q100 '+(y-52+i)+' 193 '+(y+31)+' Q277 '+(y-43+i*.55)+' 378 '+(y-4))
    $('lines').append(path)
  }
  const files=guard(async event=>{
    const list=[...(event.dataTransfer?.files||$('files').files)]
    $('drop').classList.remove('over')
    $('files').value=''
    if(!list.length||list.length>3)throw Error('Choose one to three documents.')
    $('choose').disabled=true
    try{
      const records=[]
      for(const f of list)records.push({id:crypto.randomUUID(),name:f.name,pages:await extract(f)})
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
  a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function library(){
  function draw(){
    $('items').replaceChildren()
    for(const d of docs.filter(d=>d.name.toLowerCase().includes($('filter').value.toLowerCase()))){
      const row=el('div'),label=el('label'),box=el('input')
      box.type='checkbox'
      box.checked=picked.has(d.id)
      box.onchange=()=>{if(box.checked)picked.add(d.id);else picked.delete(d.id)}
      label.append(box,' '+d.name,el('span',d.pages.length+' pages · '+d.pages.join('').length+' characters'))
      row.className='book'
      row.append(label,button('Read',()=>openDocs([d])),button('Remove',async()=>{
        if(!confirm('Remove this source and its conversations?'))return
        docs=docs.filter(x=>x.id!==d.id)
        turns=turns.filter(x=>!x.ids.includes(d.id))
        picked.delete(d.id)
        await shelf(true);draw()
      }))
      $('items').append(row)
    }
    if(!$('items').childElementCount)$('items').append(el('p',docs.length?'No titles match.':'Your library is empty. Use Import to add a source.'))
  }
  draw()
  $('filter').oninput=draw
  $('open').onclick=guard(()=>openDocs(docs.filter(d=>picked.has(d.id))))
  $('backup').onclick=()=>save('atlas-library.json',JSON.stringify({docs,turns}))
  $('recover').onclick=()=>$('restore').click()
  $('restore').onchange=guard(async()=>{
    const file=$('restore').files[0]
    if(!file||file.size>32*1024*1024)throw Error('Choose an ATLAS copy up to 32 MB.')
    const copy=JSON.parse(await file.text())
    checkDocs(copy.docs)
    if(!Array.isArray(copy.turns)||copy.turns.length>120)throw Error('Invalid history.')
    for(const t of copy.turns){
      if(!Array.isArray(t.ids)||!t.ids.length||t.ids.length>3||!t.ids.every(id=>copy.docs.some(d=>d.id===id))||
        typeof t.q!=='string'||typeof t.a!=='string'||t.q.length>500||t.a.length>8000||
        !Array.isArray(t.hits)||t.hits.length>6||!t.hits.every(h=>t.ids.includes(h.id)&&Number.isInteger(h.page)&&
        typeof h.text==='string'&&h.text.length<=1000&&copy.docs.find(d=>d.id===h.id).pages[h.page-1]?.includes(h.text)))throw Error('Invalid conversation.')
    }
    if(confirm('Replace the current library with this copy?')){docs=copy.docs;turns=copy.turns;await shelf(true);location.reload()}
  })
  $('erase').onclick=guard(async()=>{if(confirm('Erase all local sources and conversations?')){docs=[];turns=[];await shelf(true);location.reload()}})
}
function context(doc,page=1,match=''){
  $('label').textContent=doc.name
  $('page').replaceChildren()
  let focus
  doc.pages.forEach((text,n)=>{
    const h=el('small','Page '+(n+1)),p=el('p',text||'No text layer')
    if(n+1===page){
      focus=h
      const i=text.indexOf(match)
      if(match&&i>=0)p.replaceChildren(text.slice(0,i),el('mark',match),text.slice(i+match.length))
    }
    $('page').append(h,p)
  })
  $('source').showModal()
  focus.scrollIntoView({block:'start'})
}
const docOf=id=>selected.find(d=>d.id===id)
const current=()=>turns.filter(t=>t.ids.join()===selected.map(d=>d.id).join())
function card(t){
  const a=el('article')
  a.append(el('small','Llama 3.3 · Check the references'),el('h3',t.q),el('p',t.a))
  t.hits.forEach((h,i)=>{
    if(t.a.includes('['+(i+1)+']'))a.append(button('['+(i+1)+'] '+docOf(h.id).name+' · p. '+h.page,()=>context(docOf(h.id),h.page,h.text)))
  })
  return a
}
function historyList(){
  $('history').replaceChildren(...current().reverse().map(card))
}
function hits(){
  const q=$('question').value.trim()
  if(!q)throw Error('Enter a question first.')
  const result=rank(selected,q,$('prior')?.checked===false?'':current().at(-1)?.q)
  if(!result.length)throw Error('No matching passages. Try words from the text or request a summary.')
  return result
}
function localSearch(){
  status('')
  $('results').replaceChildren()
  for(const hit of hits()){
    const a=el('article'),d=docOf(hit.id)
    a.append(el('p',hit.text),button(d.name+' · p. '+hit.page,()=>context(d,hit.page,hit.text)))
    $('results').append(a)
  }
}
function prepare(){
  status('')
  packet=hits()
  $('packet').replaceChildren()
  $('prompt').textContent=$('question').value.trim()
  function choice(label,text,id){
    const row=el('label'),box=el('input'),body=el('span',text)
    box.type='checkbox';box.checked=true;box.id=id
    body.className='passage'
    row.append(box,' '+label,body);$('packet').append(row)
  }
  const last=current().at(-1)
  if(last)choice('Previous exchange',(last.q+'\n'+last.a).slice(0,950),'prior')
  packet.forEach((hit,i)=>choice(docOf(hit.id).name+' · p. '+hit.page,hit.text,'check'+i))
  $('review').showModal()
  $('review').scrollTop=0
}
async function send(){
  const q=$('prompt').textContent
  const evidence=packet.filter((_,i)=>$('check'+i).checked)
  if(!evidence.length){alert('Select at least one passage.');return}
  const previous=$('prior')?.checked?$('prior').parentNode.querySelector('span').textContent:''
  $('review').close()
  const a=el('article'),draft=el('p'),stop=button('Stop',()=>controller.abort())
  a.append(el('small','Receiving draft · citations pending'),draft,stop)
  $('results').replaceChildren(a)
  const controls=document.querySelectorAll('#compose button,#question,#clear')
  controls.forEach(b=>b.disabled=true)
  controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),55000)
  try{
    const response=await fetch('/api/ask',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({question:q,previous,passages:evidence.map(h=>h.text),consent:true})})
    const answer=await streamAnswer(response,s=>draft.textContent=s)
    if(!cited(answer,evidence.length))throw Error('No answer with valid references. Check the passages using local search.')
    const ids=selected.map(d=>d.id)
    turns.push({ids,q,a:answer,hits:evidence})
    if(current().length>30)turns.splice(turns.indexOf(current()[0]),1)
    turns=turns.slice(-120)
    await shelf(true)
    $('question').value=''
    historyList()
  }catch(e){
    $('results').replaceChildren(el('p',e.name==='AbortError'?'Request stopped.':e.message))
    return
  }finally{
    clearTimeout(timer)
    controls.forEach(b=>b.disabled=false)
    controller=null
  }
  $('results').replaceChildren()
}
function reader(){
  selected=docs.filter(d=>JSON.parse(sessionStorage.getItem('atlasSelection')||'[]').includes(d.id)).slice(0,3)
  if(!selected.length)selected=docs.slice(0,1)
  if(!selected.length){location.replace('/');return}
  for(const d of selected){
    $('books').append(button(d.name+' ↗',()=>context(d)),el('p',d.pages.length+' pages'))
    if(d.pages.some(s=>!s))status('Some pages lack readable text. Use OCR before asking about them.')
  }
  historyList()
  $('compose').onsubmit=guard(prepare)
  $('cancel').onclick=()=>$('review').close()
  $('send').onclick=guard(send)
  $('search').onclick=guard(localSearch)
  $('summary').onclick=guard(()=>{$('question').value='Summarize the main points of these excerpts.';prepare()})
  $('export').onclick=()=>save('atlas-notes.txt',current().map(t=>[t.q,t.a,...t.hits.map((h,i)=>'['+(i+1)+'] '+docOf(h.id).name+' p. '+h.page+' — '+h.text)].join('\n')).join('\n\n'))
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
  ;({import:imports,library,read:reader})[route]()
})()
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
