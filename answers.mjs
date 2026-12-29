// Keep source quotations verbatim. Render only explicit markup in generated answers.
export function answerBody(text){
  const body=document.createElement('div')
  body.className='answer'
  for(const part of text.split(/(```[^\n]*\n[\s\S]*?```)/g)){
    if(!part)continue
    if(part.startsWith('```')&&part.endsWith('```')){
      const pre=document.createElement('pre'),code=document.createElement('code')
      code.textContent=part.slice(part.indexOf('\n')+1,-3)
      pre.tabIndex=0
      pre.append(code)
      body.append(pre)
      continue
    }
    const p=document.createElement('p')
    for(const chunk of part.split(/(\$\$[\s\S]+?\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|`[^`\n]+`)/g)){
      if(!chunk)continue
      if(chunk.startsWith('`')&&chunk.endsWith('`')){
        const code=document.createElement('code')
        code.textContent=chunk.slice(1,-1)
        p.append(code)
      }else if(chunk.length<=2004&&/^(\$\$|\\\(|\\\[)/.test(chunk)){
        const span=document.createElement('span')
        span.textContent=chunk
        p.append(span)
        import('./katex.mjs').then(({default:katex})=>{
          if(!span.isConnected)return
          katex.render(chunk.slice(2,-2),span,{output:'mathml',displayMode:!chunk.startsWith('\\('),trust:false,maxExpand:100,maxSize:8,throwOnError:true,strict:'error'})
        }).catch(()=>{span.textContent=chunk})
      }else p.append(chunk)
    }
    body.append(p)
  }
  return body
}
