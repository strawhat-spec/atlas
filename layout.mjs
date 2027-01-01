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
      const separated=gap>1.75*scale || scale>1.24*Math.min(last.h,line.h) ||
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
export function nativeText(items){
  const lines=[]
  let line
  for(const {item,s,join} of nativeRuns(items)){
    const y=item.transform[5],h=Math.max(1,item.height)
    if(!line||Math.abs(line.y-y)>h*.55){
      line={text:s,y,h}
      lines.push(line)
    }else line.text+=(join?'':' ')+s
  }
  return layout(lines).text
}

// Keep the rendered page offsets aligned with the stored index. Old indexes
// inserted a space at every font boundary and may contain saved citations.
export function nativeSpans(items,pageText){
  let text=''
  const spans=[]
  for(const {item,s,join} of nativeRuns(items)){
    if(text&&!join)text+=' '
    spans.push({item,start:text.length,s})
    text+=s
  }
  const saved=pageText?.replace(/\s+/g,' ')
  if(saved&&saved!==text&&saved===spans.map(run=>run.s).join(' ')){
    text=saved
    let offset=0
    for(const span of spans){
      span.start=offset
      offset+=span.s.length+1
    }
  }
  return {text,spans}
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
    const {data}=await worker.recognize(canvas,{}, {text:true,blocks:true})
    const result=scanText(data.blocks,canvas.width,canvas.height)
    if(cache)cache.result=result
    return result
  }finally{canvas.width=canvas.height=0}
}
