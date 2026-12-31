"""Browser stress check using synthetic scans and local exact search."""
import os
import tempfile
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

class Assets(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path in ('/read','/library','/privacy'):
            self.path+='.html'
        super().do_GET()

    def end_headers(self):
        for line in Path('dist/_headers').read_text().splitlines()[1:]:
            if ':' in line:
                k,v=line.strip().split(': ',1)
                self.send_header(k,v)
        super().end_headers()

    def log_message(self,*args):
        pass

with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(('127.0.0.1',0),lambda *a:Assets(*a,directory='dist')) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever,daemon=True).start()
    import time,sys
    from long_fixture import fixture
    file=Path(tmp)/'Stress.pdf'
    count=int(sys.argv[1]) if len(sys.argv)>1 else 64
    fixture(file,count)
    b=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'))
    p=b.new_page()
    p.set_default_timeout(45000)
    p.on('pageerror',lambda e: print('error',e))
    p.on('console',lambda m:print(m.text[:150]) if m.type=='error' else None)
    session=p.context.new_cdp_session(p)
    start=time.monotonic()
    def report():
        heap=session.send('Runtime.getHeapUsage')
        print(round(time.monotonic()-start,1),p.inner_text('#indexLabel'),p.inner_text('#status'),'main JS heap MiB',round(heap['usedSize']/1048576,1))
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/')
    p.set_input_files('#files',file)
    p.wait_for_timeout(400)
    print(p.inner_text('body')[:500])
    p.wait_for_selector('#meter[value]:not([value="0"])')
    report()
    if p.is_visible('#pause'):
        p.click('#pause')
        p.wait_for_timeout(800)
        p.reload()
        p.wait_for_selector('#indexer')
        assert p.inner_text('#pause')=='Resume'
        report()
        p.fill('#jump',str(count))
        p.click('#priority')
    while p.evaluate('document.getElementById("meter").value')<count:
        p.wait_for_timeout(4000 if count>500 else 1000)
        report()
        if p.inner_text('#pause')=='Resume' and p.is_visible('#pause'):raise RuntimeError('unexpected stop')
        if time.monotonic()-start>1800:raise RuntimeError('timeout')
    report()
    p.reload()
    p.wait_for_selector('#indexer')
    assert p.evaluate('document.getElementById("meter").value')==count
    p.fill('#jump',str(count))
    p.click('#priority')
    p.wait_for_selector('canvas')
    p.keyboard.press('Escape')
    for keyword,expected,n in [('opening','Cedar',1),('midway','Silver',count//2),('final','Maple',count)]:
        p.fill('#question','#exact '+keyword+' station')
        p.click('#ask')
        p.wait_for_selector('#history article:last-child button:text("p. '+str(n)+'")')
        print(p.inner_text('#history article:last-child'))
        assert expected in p.inner_text('#history article:last-child')
    for idx in [0,2]:
        box=p.locator('#history article').nth(idx).locator('.bookmark input')
        box.check()
        box.wait_for(state='attached')
        p.wait_for_function("i=>!document.querySelectorAll('#history .bookmark input')[i].disabled",arg=idx)
    p.click('#rail summary')
    p.click('button:text("Study bookmarks")')
    study=p.locator('#studyCards')
    assert 'Cedar' not in study.inner_text()
    study.get_by_text('Reveal answer').click()
    assert 'Cedar' in study.inner_text()
    study.get_by_text('Review again').click()
    study.get_by_text('Reveal answer').click()
    assert 'Maple' in study.inner_text()
    study.get_by_text('Got it').click()
    study.get_by_text('Reveal answer').click()
    study.get_by_text('Got it').click()
    assert 'Review complete' in study.inner_text()
    study.get_by_text('End session').click()
    assert p.locator('#history .bookmark input:checked').count()==2
    p.locator('#history article').last.locator('button').click()
    p.wait_for_selector('canvas')
    assert 'Maple' in p.inner_text('mark')
    p.keyboard.press('Escape')
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/library')
    p.locator('#items').filter(has_text=f'{count:,} / {count:,} pages indexed · Ready to read').wait_for()
    p.get_by_role('button',name=f'Resume page {count} of {count}').click()
    p.wait_for_selector('#preview canvas')
    assert f'Page {count} of {count}' in p.text_content('#page small')
    assert 'Maple' in p.inner_text('#page')
    p.keyboard.press('Escape')
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/library')
    p.click('button:text("Forget position")')
    assert not p.locator('button:text("Resume page")').count()
    assert p.locator('.book').count()==1
    p.on('dialog',lambda d:d.accept())
    p.click('#items button:text("Remove")')
    p.wait_for_selector('#items p')
    assert p.evaluate("""async()=>{const db=await new Promise(r=>indexedDB.open('atlas-reader').onsuccess=e=>r(e.target.result));return Promise.all(['pages','boxes'].map(k=>new Promise(r=>db.transaction(k).objectStore(k).count().onsuccess=e=>r(e.target.result))))}""")==[0,0]
    b.close()
    server.shutdown()
    print('PASS',count)

