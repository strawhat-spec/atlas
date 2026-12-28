import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const code=readFileSync(new URL('./index.html',import.meta.url),'utf8').split('<script>')[1].split('</script>')[0].split('\ninit()')[0]
await vm.runInNewContext(code+'\n(async()=>{'+"assert.equal(retrieve('One---Launch May','when launch').page,2)\nassert.equal(retrieve('Launch May','launch cost'),null)\nassert.equal(retrieve('Launch May','when'),null)" +'})()', {assert,crypto:globalThis.crypto,TextEncoder})
console.log('atlas core tests passed')
