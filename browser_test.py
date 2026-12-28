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
    for text in ['Workshop registration ends on 12 March.', 'Workshop materials include a compass.']:
        book.drawString(50,600,text)
        book.showPage()
    book.save()
    b=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'))
    p=b.new_page(viewport={'width':1320,'height':880})
    p.set_default_timeout(7500)
    p.on('pageerror',lambda e:print(e))
    p.on('console',lambda m:print(m.text[:240]) if m.type=='error' else None)
    requests=[]
    def answer(route):
        requests.append(route.request.post_data_json)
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
    p.click('#search')
    assert 'March' in p.inner_text('#results')
    p.click('#ask')
    view('review')
    assert not requests
    p.uncheck('#check1')
    p.click('#send')
    p.wait_for_selector('#history button')
    assert len(requests)==1 and 'compass' not in str(requests[0]) and 'Workshop guide.pdf' not in str(requests[0])
    p.click('#history button')
    assert 'March' in p.inner_text('mark')
    p.keyboard.press('Escape')
    p.reload()
    p.wait_for_selector('#history button')
    view('read')
    p.set_viewport_size({'width':375,'height':812})
    view('mobile')
    p.click('nav a[href="/library"]')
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
    p.click('nav a[href="/library"]')
    p.wait_for_selector('.book')
    assert p.locator('.book').count()==2
    for box in p.locator('.book input').all():
        box.check()
    p.click('#open')
    p.wait_for_selector('#books button')
    assert p.locator('#books button').count()==2
    p.click('#summary')
    p.wait_for_selector('#check2')
    p.click('#cancel')
    assert len(requests)==1
    b.close()
    server.shutdown()
    print('Browser checks passed with an intercepted stream.')
