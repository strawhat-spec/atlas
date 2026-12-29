"""Local end-to-end checks. Synthetic input, intercepted model transport."""
import json
import os
import tempfile
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from reportlab.pdfgen.canvas import Canvas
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
    pdf=Path(tmp)/'Workshop guide.pdf'
    book=Canvas(str(pdf))
    for text in ['Workshop registration ends on 12 March.', 'Participants must bring a notebook and a compass.']:
        book.drawString(50,600,text)
        book.showPage()
    book.save()
    b=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'))
    p=b.new_page(viewport={'width':1320,'height':880})
    p.set_default_timeout(20000)
    p.on('pageerror',lambda e:print(e))
    p.on('console',lambda m:print(m.text[:240]) if m.type=='error' else None)
    requests=[]
    def answer(route):
        requests.append(route.request.post_data_json)
        if len(requests)==2:
            route.fulfill(content_type='text/event-stream',body='data: {"response":"Participants must bring a notebook and a compass."}\n\ndata: [DONE]\n\n')
            return
        route.fulfill(content_type='text/event-stream',body='data: {"response":"Registration closes on 12 March. [1]"}\n\ndata: [DONE]\n\n')
    p.route('**/api/ask',answer)
    def view(name):
        p.wait_for_timeout(480)
        if os.getenv('SNAPS'):
            p.screenshot(path=os.environ['SNAPS']+'/'+name+'.png',full_page=True)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/')
    view('import')
    p.set_input_files('#files',pdf)
    try:
        p.wait_for_selector('#books button')
    except Exception:
        print(p.inner_text('body')[:1100])
        raise
    p.fill('#question','When does workshop registration end?')
    view('focus')
    assert not requests
    p.click('#ask')
    p.wait_for_selector('#history button')
    assert len(requests)==1 and 'Workshop guide.pdf' not in str(requests[0])
    p.click('#history button')
    p.wait_for_selector('#preview canvas')
    assert 'March' in p.inner_text('mark')
    p.keyboard.press('Escape')
    p.fill('#question','What should I bring to it?')
    p.press('#question','Enter')
    p.wait_for_selector('#history article:nth-child(2) button')
    assert 'March' in requests[1]['previous'] and 'compass' in requests[1]['passages'][0]
    assert 'p. 2' in p.inner_text('#history article:last-child button')
    p.click('#exact')
    p.fill('#question','What must participants bring?')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(3) button')
    assert len(requests)==2
    p.click('#history article:last-child button')
    p.wait_for_selector('#preview canvas')
    assert 'compass' in p.inner_text('mark')
    assert p.locator('canvas').evaluate('c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((x,i,a)=>i%4===0 && x>240 && a[i+2]<175)')
    assert not p.inner_text('#status')
    view('citation')
    p.keyboard.press('Escape')
    p.reload()
    p.wait_for_selector('#history button')
    view('read')
    p.set_viewport_size({'width':375,'height':812})
    view('mobile')
    txt=Path(tmp)/'Extra.txt'
    txt.write_text('Bring a map too.')
    p.set_input_files('#more',txt)
    p.wait_for_selector('button[aria-label="Detach Extra.txt"]')
    view('attached')
    p.click('button[aria-label="Detach Extra.txt"]')
    p.wait_for_selector('#history article:nth-child(3)')
    p.click('summary')
    p.click('details a[href="/library"]')
    p.wait_for_selector('.book')
    view('library')
    with p.expect_download() as dl:
        p.click('#backup')
    data=dl.value.path()
    p.on('dialog',lambda d:d.accept())
    p.click('#erase')
    p.wait_for_selector('#items p')
    p.set_input_files('#restore',data)
    p.wait_for_selector('.book')
    p.click('nav a[href="/"]')
    view('small')
    p.fill('#name','Field notes')
    p.fill('#text','Workshop starts next week.')
    p.click('#notes button')
    p.wait_for_selector('#books button')
    p.click('summary')
    p.click('details a[href="/library"]')
    p.wait_for_selector('.book')
    assert p.locator('.book').count()==3
    for box in p.locator('.book input').all():
        box.check()
    p.click('#open')
    p.wait_for_selector('#books button')
    assert p.locator('#books span').count()==3
    p.fill('#question','#exact compass')
    p.click('#ask')
    p.wait_for_selector('#history button')
    assert len(requests)==2
    b.close()
    server.shutdown()
    print('Browser checks passed with an intercepted stream.')
