// Run manually after free-account approval, using only synthetic evidence.
import {cited,streamAnswer} from './retrieval.mjs'
import assert from 'node:assert/strict'
const url=new URL(process.argv[2])
assert.equal(url.protocol,'https:')
assert.match(url.hostname,/^atlas-strawhat-spec\.[a-z0-9-]+\.workers\.dev$/)
const send=(origin,consent)=>fetch(url.origin+'/api/ask',{method:'POST',redirect:'error',
  signal:AbortSignal.timeout(55000),headers:{origin,'content-type':'application/json'},
  body:JSON.stringify({question:'In what month does the field trip depart?',previous:'',
    passages:['The field trip departs on 18 May.'],consent})})
assert.ok((await (await fetch(url.origin+'/api/health')).json()).configured)
assert.equal((await send('https://other.example',true)).status,403)
assert.equal((await send(url.origin,false)).status,400)
const answer=await streamAnswer(await send(url.origin,true),()=>{})
assert.ok(cited(answer,1)&&/\bMay\b/i.test(answer),'Check the live model and source reference.')
console.log('Live inference, citation and request boundary checks passed.')
