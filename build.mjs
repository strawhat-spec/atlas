import {cp, mkdir, copyFile, rm, writeFile} from 'node:fs/promises'
await rm('dist',{recursive:true,force:true})
await mkdir('dist')
for (const file of ['reader.mjs','long.mjs','retrieval.mjs','reader.css','backup.mjs']) await copyFile(file,'dist/'+file)
for (const name of ['index','library','read','privacy']) await copyFile('reader.html','dist/'+name+'.html')
for(const file of ['pdf.mjs','pdf.worker.mjs']) await copyFile('node_modules/pdfjs-dist/legacy/build/'+file,'dist/'+file)
for(const dir of ['cmaps','standard_fonts','wasm'])await cp('node_modules/pdfjs-dist/'+dir,'dist/'+dir,{recursive:true})
await copyFile('node_modules/pdfjs-dist/LICENSE','dist/pdfjs-license.txt')
await writeFile('dist/_headers',`/*
  Content-Security-Policy: default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; img-src 'self' data: blob:; form-action 'self'
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cache-Control: no-cache
`)

// Self-host OCR so neither scans nor language downloads touch a third party.
await mkdir('dist/ocr')
for(const file of ['tesseract.esm.min.js','worker.min.js','worker.min.js.LICENSE.txt','tesseract.min.js.LICENSE.txt']){
  await copyFile('node_modules/tesseract.js/dist/'+file,'dist/ocr/'+file)
}
for(const variant of ['','simd-','relaxedsimd-']){
  const name='tesseract-core-'+variant+'lstm.wasm.js'
  await copyFile('node_modules/tesseract.js-core/'+name,'dist/ocr/'+name)
}
await copyFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz','dist/ocr/eng.traineddata.gz')
await copyFile('node_modules/tesseract.js/LICENSE.md','dist/ocr/tesseract-license.txt')
await copyFile('node_modules/tesseract.js-core/LICENSE','dist/ocr/core-license.txt')
await copyFile('layout.mjs','dist/layout.mjs')

// Extract only model assets. Do not install optional native runtimes or run scripts.
import {execFileSync} from 'node:child_process'
import {mkdtemp,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
const tmp=await mkdtemp(join(tmpdir(),'atlas-model-'))
try{
  const archive=join(tmp,'ryanstark24-sfgraph-models-1.10.0.tgz')
  execFileSync('npm',['pack','--ignore-scripts','--prefer-offline','--silent','@ryanstark24/sfgraph-models@1.10.0'],{cwd:tmp})
  const hash=createHash('sha256').update(await readFile(archive)).digest('hex')
  if(hash!=='81a1b7306ded1750e31325f02349c249fca34e4a65024164dc3c07ca7fd8550b')throw Error('Unexpected MiniLM archive')
  const model='package/data/Xenova/all-MiniLM-L6-v2/'
  const files={
    'minilm.onnx':model+'onnx/model_quantized.onnx',
    'tokenizer.json':model+'tokenizer.json',
    'model-license.txt':'package/THIRD_PARTY_LICENSES/all-MiniLM-L6-v2/LICENSE',
    'model-notice.txt':'package/NOTICE',
    'package-license.txt':'package/LICENSE'
  }
  execFileSync('tar',['-xzf',archive,'-C',tmp,...Object.values(files)])
  for(const [name,path] of Object.entries(files))await copyFile(join(tmp,path),'dist/'+name)
}finally{await rm(tmp,{recursive:true,force:true})}
for(const file of ['ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm'])
  await copyFile('node_modules/onnxruntime-web/dist/'+file,'dist/'+file)
for(const file of ['semantic.mjs','research.mjs','runtime-license.txt'])await copyFile(file,'dist/'+file)
await copyFile('node_modules/katex/dist/katex.mjs','dist/katex.mjs')
await copyFile('node_modules/katex/LICENSE','dist/katex-LICENSE.txt')
await copyFile('answers.mjs','dist/answers.mjs')
