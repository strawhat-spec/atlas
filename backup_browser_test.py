"""Source-only browser smoke for local text backups; no AI or PDF dependencies."""
import json
import os
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright

class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def do_GET(self):
        if self.path in ['/', '/library', '/read', '/privacy']:
            self.path='/reader.html'
        super().do_GET()

server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
url='http://127.0.0.1:'+str(server.server_port)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN'))
    p=browser.new_page()
    p.set_default_timeout(8000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('dialog',lambda d:d.accept())
    def add_note(name,body):
        p.goto(url)
        p.fill('#name',name)
        p.fill('#text',body)
        p.click('#notes button')
        p.wait_for_selector('#books button')
        p.goto(url+'/library')
        p.wait_for_selector('.book')
    add_note('Field diary','The field workshop starts Tuesday.')
    with p.expect_download() as d:
        p.click('#backup')
    archive=d.value.path().read_bytes()
    copy=json.loads(archive)
    assert copy['format']=='atlas-text-library' and copy['version']==1
    source={"name":"atlas-library.json","mimeType":"application/json","buffer":archive}
    p.set_input_files('#restore',source)
    p.wait_for_selector('#status:text("already in your library")')
    assert p.locator('.book').count()==1
    p.click('#erase')
    p.wait_for_selector('#items p')
    add_note('Other notes','Keep this existing source.')
    # Seed one synthetic checkpoint to verify import never drops an incremental book.
    p.evaluate("""()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('atlas-reader',3)
      r.onsuccess=()=>{
        const db=r.result,tx=db.transaction(['shelf','books','pages'],'readwrite')
        const shelf=tx.objectStore('shelf'),g=shelf.get('library')
        const id='00000000-0000-0000-0000-000000000099'
        g.onsuccess=()=>{
          const value=g.result
          value.docs.push({id,name:'Large sample.pdf',pdf:new Blob(['synthetic PDF bytes'],{type:'application/pdf'}),total:30,pages:[],scans:{}})
          shelf.put(value,'library')
          tx.objectStore('books').put(30,id)
          tx.objectStore('pages').put({n:1,text:'Saved page'},[id,1])
        }
        tx.oncomplete=()=>{db.close();resolve()}
        tx.onabort=()=>reject(tx.error)
      }
    })""")
    p.reload()
    p.wait_for_selector('.book')
    p.locator('.book').filter(has_text='1 / 30 pages indexed').wait_for()
    with p.expect_download() as original:
        p.click('button:text("Save original PDF")')
    assert original.value.suggested_filename=='Large sample.pdf'
    p.set_viewport_size({'width':360,'height':740})
    p.set_input_files('#restore',source)
    p.wait_for_selector('#importPreview[open]')
    assert '1 new source' in p.inner_text('#importCounts')
    assert p.inner_text('#importSources')=='Field diary · 1 page'
    assert p.locator('#importPreview').evaluate('e=>e.scrollWidth<=e.clientWidth')
    p.keyboard.press('Escape')
    p.wait_for_selector('#status:text("Import cancelled")')
    p.reload()
    p.wait_for_selector('.book')
    assert p.locator('.book').count()==2
    p.set_input_files('#restore',source)
    p.click('#applyImport')
    p.locator('.book').filter(has_text='Field diary').wait_for()
    assert p.locator('.book').count()==3
    p.locator('.book').filter(has_text='1 / 30 pages indexed').wait_for()
    assert p.locator('.book').filter(has_text='Other notes').is_visible()
    p.select_option('#sourceOrder','pages')
    assert 'Large sample.pdf' in p.locator('.book').first.inner_text()
    p.select_option('#sourceKind','large')
    assert p.locator('.book').count()==1
    p.select_option('#sourceKind','text')
    assert p.locator('.book').count()==2
    p.select_option('#sourceOrder','title')
    assert 'Field diary' in p.locator('.book').first.inner_text()
    p.locator('.book input').first.check()
    p.fill('#filter','Other')
    assert '1 selected outside' in p.inner_text('#viewCount')
    p.click('#resetView')
    assert p.locator('.book').count()==3 and p.locator('.book input:checked').count()==1
    p.select_option('#sourceKind','picked')
    assert p.locator('.book').count()==1
    p.locator('.book input').click()
    assert p.locator('.book').count()==0 and p.is_disabled('#open')
    p.click('#resetView')
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    copy['docs'][0]['name']='Conflicting name'
    p.set_input_files('#restore',{"name":"conflict.json","mimeType":"application/json","buffer":json.dumps(copy).encode()})
    p.wait_for_selector('#status:text("Source conflict")')
    assert p.locator('.book').count()==3
    assert not errors,errors
    browser.close()
print('PASS ATLAS backup recovery')
