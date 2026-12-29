import {cp, mkdir, copyFile, rm, writeFile} from 'node:fs/promises'
await rm('dist',{recursive:true,force:true})
await mkdir('dist')
for (const file of ['reader.mjs','long.mjs','retrieval.mjs','reader.css']) await copyFile(file,'dist/'+file)
for (const name of ['index','library','read','privacy']) await copyFile('reader.html','dist/'+name+'.html')
for(const file of ['pdf.mjs','pdf.worker.mjs']) await copyFile('node_modules/pdfjs-dist/build/'+file,'dist/'+file)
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
