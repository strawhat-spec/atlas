// Keep geometric breaks between headings and body, but join wrapped lines.
export function layout(lines){
  let text='',last
  const boxes=[]
  for(const line of lines){
    const s=line.text.trim()
    if(!s)continue
    if(last){
      const scale=Math.max(last.h,line.h)
      const gap=Math.abs(last.y-line.y)
      const separated=line.breakBefore||gap>1.75*scale || scale>1.24*Math.min(last.h,line.h) ||
        (last.text.length<55 && !/[.!?:,;]$/.test(last.text) && gap>1.45*scale && /^[A-Z]/.test(s))
      text+=separated?'\n\n':' '
    }
    for(const word of line.words||[])boxes.push({...word,start:text.length+word.start})
    text+=s
    last=line
  }
  return {text,boxes}
}
// PDF.js splits a word when its font changes. Only join abutting horizontal
// runs on the same baseline. Whitespace and explicit line endings take priority.
function horizontal(item){
  const [a,b,c,d]=item.transform
  return item.dir==='ltr'&&a>0&&d>0&&b===0&&c===0&&item.width>0
}
function* nativeRuns(items){
  let previous
  for(const item of items){
    const s=item.str?.replace(/\s+/g,' ').trim()
    if(!s){previous=null;continue}
    const join=!!previous&&!/^\s/.test(item.str)&&horizontal(item)&&
      Math.abs(previous.transform[5]-item.transform[5])<.1&&
      Math.abs(previous.transform[4]+previous.width-item.transform[4])<.1
    yield {item,s,join}
    previous=!item.hasEOL&&!/\s$/.test(item.str)&&horizontal(item)?item:null
  }
}
// Project uniform quarter-turn pages onto the reading axes. Keep the original
// item for rendering, since PDF.js already applies its rotation on the canvas.
function readingAxes(items){
  const first=items.find(i=>i.str?.trim())
  if(!first)return items
  const [a,b]=first.transform
  if((a>=0&&!b)||(a&&b))return items
  const u=Math.sign(a),v=Math.sign(b)
  const result=[]
  for(const item of items){
    if(!item.str?.trim()){result.push(item);continue}
    const [A,B,C,D,x,y]=item.transform
    if(item.dir!=='ltr'||Math.sign(A)!==u||Math.sign(B)!==v||u*C+v*D!==0)return items
    result.push({...item,original:item,transform:[u*A+v*B,0,0,u*D-v*C,u*x+v*y,u*y-v*x]})
  }
  return result
}

// A wide gap alone could be a table. Require repeated aligned gutters,
// substantial prose and a wrapped sentence on both sides before reordering.
function splitRow(row){
  let cut=0
  for(let i=0;i<row.runs.length;i++){
    const {item}=row.runs[i]
    if(!horizontal(item))return
    if(i){
      const prev=row.runs[i-1].item
      const gap=item.transform[4]-prev.transform[4]-prev.width
      if(gap< -row.h)return
      if(gap>2.5*row.h){
        if(cut)return
        cut=i
      }
    }
  }
  if(!cut)return
  const sides=[row.runs.slice(0,cut),row.runs.slice(cut)]
  return sides.map(runs=>({...row,runs,x:runs[0].item.transform[4],text:runText(runs)}))
}
function runText(runs){
  return runs.map(({s,join},i)=>i&&!join?' '+s:s).join('')
}
function wrappedProse(group){
  return [0,1].every(k=>{
    const lines=group.map(pair=>pair[k].text)
    return lines.every(s=>s.split(/\s+/).length>=3)&&
      lines.some((s,i)=>i&&/^\p{Ll}/u.test(s)&&!/[.!?:;]$/.test(lines[i-1]))
  })
}
// The left paragraph can outlast its neighbor. Only move a complete
// continuation that stays in the left column at the same line spacing.
function leftContinuation(rows,end,[left,right]){
  if(!/[.!?]$/.test(right.text)||/[.!?:;]$/.test(left.text))return end
  const h=left.h
  for(let j=end;j<rows.length;j++){
    const row=rows[j],gap=rows[j-1].y-row.y
    if(gap<.75*h||gap>1.75*h||Math.abs(row.h-h)>.2*h||
      Math.abs(row.runs[0].item.transform[4]-left.x)>.6*h)break
    const inside=row.runs.every(({item})=>horizontal(item)&&
      item.transform[4]>=left.x-.6*h&&item.transform[4]+item.width<=right.x-h)
    if(!inside)break
    const text=runText(row.runs)
    if(j===end&&!/^\p{Ll}/u.test(text))break
    if(/[.!?]$/.test(text))return j+1
  }
  return end
}
function readingRows(items,legacy=false){
  const rows=[]
  let row
  for(const run of nativeRuns(readingAxes(items))){
    const y=run.item.transform[5],h=Math.max(1,run.item.height)
    if(!row||Math.abs(row.y-y)>h*.55){
      row={runs:[],y,h}
      rows.push(row)
    }
    row.runs.push(run)
  }
  const pairs=rows.map(splitRow),ordered=[]
  for(let i=0;i<rows.length;){
    const first=pairs[i],h=rows[i].h
    let end=i+1
    if(first)while(pairs[end]){
      const gap=rows[end-1].y-rows[end].y
      if(gap<.75*h||gap>1.75*h||Math.abs(rows[end].h-h)>.2*h||
        pairs[end].some((side,k)=>Math.abs(side.x-first[k].x)>.6*h))break
      end++
    }
    const group=end-i>=3&&pairs.slice(i,end)
    if(group&&wrappedProse(group)){
      group[0][1].breakBefore=true
      for(const pair of group)ordered.push(pair[0])
      if(!legacy){
        const stop=leftContinuation(rows,end,group.at(-1))
        while(end<stop)ordered.push(rows[end++])
      }
      for(const pair of group)ordered.push(pair[1])
    }else for(let j=i;j<end;j++)ordered.push(rows[j])
    i=end
  }
  return ordered
}
export function nativeText(items){
  return layout(readingRows(items).map(row=>({...row,text:row.text??runText(row.runs)}))).text
}

function offsets(runs,spaceAll=false){
  let text=''
  const spans=[]
  for(const {item,s,join} of runs){
    if(text&&(spaceAll||!join))text+=' '
    spans.push({item:item.original??item,start:text.length,s})
    text+=s
  }
  return {text,spans}
}
export function nativeSpans(items,pageText){
  const current=offsets(readingRows(items).flatMap(row=>row.runs))
  const saved=pageText?.replace(/\s+/g,' ')
  if(!saved||saved===current.text)return current
  // Previously, trailing left lines followed the entire right column.
  const prior=offsets(readingRows(items,true).flatMap(row=>row.runs))
  if(saved===prior.text)return prior
  // Older citations follow stream order, with or without font-run joins.
  const stream=offsets(nativeRuns(items))
  if(saved===stream.text)return stream
  const spaced=offsets(nativeRuns(items),true)
  return saved===spaced.text?spaced:current
}

// A digital page number can hide an otherwise image-only page. Inspect
// drawing operators only for folios, keeping ordinary native pages cheap.
const folio=/^(?:p(?:age)?\.?\s*)?\d{1,5}(?:\s*(?:of|\/)\s*\d{1,5})?$/i
export async function pageText(page,items,scan,ops){
  const text=nativeText(items)
  if(!text)return scan()
  if(!folio.test(text))return {text}
  ops??=(await import('/pdf.mjs')).OPS
  const {fnArray}=await page.getOperatorList()
  if(!fnArray.some(op=>op===ops.paintImageXObject||op===ops.paintInlineImageXObject||
    op===ops.paintImageXObjectRepeat))return {text}
  const result=await scan()
  return result.text&&!folio.test(result.text)?result:{text}
}

export function scanText(blocks,width,height){
  const lines=[]
  for(const block of blocks||[])for(const para of block.paragraphs||[])for(const line of para.lines||[]){
    const {y0,y1}=line.bbox
    let text=''
    const words=[]
    for(const word of line.words||[]){
      const s=word.text.trim()
      if(!s)continue
      const b=word.bbox
      if(text)text+=' '
      words.push({start:text.length,len:s.length,x:b.x0/width,y:b.y0/height,w:(b.x1-b.x0)/width,h:(b.y1-b.y0)/height})
      text+=s
    }
    lines.push({text,words,y:y1,h:Math.max(1,y1-y0)})
  }
  return layout(lines)
}
export async function createOCR(){
  const {default:Tesseract}=await import('/ocr/tesseract.esm.min.js')
  const root=location.origin+'/ocr'
  return Tesseract.createWorker('eng',1,{
    workerPath:root+'/worker.min.js',workerBlobURL:false,corePath:root,
    langPath:root,cacheMethod:'none',errorHandler:()=>{}
  })
}
// OCR sees the rotated canvas. Map its normalized boxes back into the
// original PDF viewport so previews and stored citations stay aligned.
export function originalBox(box,turns){
  const {x,y,w,h}=box
  switch(turns){
    case 1:return {...box,x:y,y:1-x-w,w:h,h:w}
    case 2:return {...box,x:1-x-w,y:1-y-h}
    case 3:return {...box,x:1-y-h,y:x,w:h,h:w}
    default:return box
  }
}
export function clearerScan(first,candidate){
  return candidate.confidence>=80&&candidate.confidence-first.confidence>=15&&
    (candidate.text?.match(/[a-z]{2,}/gi)?.length??0)>=3
}
async function recognizeScan(canvas,worker){
  const read=async image=>(await worker.recognize(image,{}, {text:true,blocks:true})).data
  const first=await read(canvas)
  const {width,height}=canvas
  // Limit extra passes to low-confidence pages with some detected ink.
  if(first.confidence<70&&first.text?.trim()){
    const image=document.createElement('canvas')
    try{
      for(const turns of height>width?[1,3,2]:[2,1,3]){
        image.width=turns%2?height:width
        image.height=turns%2?width:height
        const ctx=image.getContext('2d')
        ctx.translate(image.width/2,image.height/2)
        ctx.rotate(turns*Math.PI/2)
        ctx.drawImage(canvas,-width/2,-height/2)
        const candidate=await read(image)
        if(!clearerScan(first,candidate))continue
        const result=scanText(candidate.blocks,image.width,image.height)
        if(result.boxes.length)return {text:result.text,boxes:result.boxes.map(b=>originalBox(b,turns))}
      }
    }finally{image.width=image.height=0}
  }
  return scanText(first.blocks,width,height)
}
export async function scanPage(page,worker,cache){
  const size=page.getViewport({scale:1})
  const viewport=page.getViewport({scale:Math.min(1900/Math.max(size.width,size.height),Math.max(2,900/Math.max(size.width,size.height)))})
  const canvas=document.createElement('canvas')
  canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
  try{
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise
    // Reuse only byte-identical adjacent scans. Bound the extra buffer to 1 MiB.
    if(cache&&canvas.width*canvas.height<=262144){
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
      const old=cache.pixels
      if(old&&cache.width===canvas.width&&old.length===pixels.length){
        let i=0
        while(i<old.length&&old[i]===pixels[i])i++
        if(i===old.length)return cache.result
      }
      cache.width=canvas.width
      cache.pixels=pixels
    }else if(cache)cache.pixels=null
    const result=await recognizeScan(canvas,worker)
    if(cache)cache.result=result
    return result
  }finally{canvas.width=canvas.height=0}
}
