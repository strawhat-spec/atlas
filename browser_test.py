"""Local end-to-end checks. Synthetic input, intercepted model transport."""
import json
import os
import tempfile
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from reportlab.pdfgen.canvas import Canvas
from playwright.sync_api import sync_playwright

from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import simpleSplit
from pathlib import Path
def make_guide(path):
    c=Canvas(str(path),pagesize=(600,660))
    c.setTitle('Trail handbook')
    for i,(title,paragraphs) in enumerate([
      ('Chapter 1 - Bicycle maintenance',[
       'A bicycle puncture can be repaired with a patch and rubber cement.',
       'Remove the inner tube and locate the air leak. Dry the surface before applying the adhesive. Press the patch firmly over the hole.',
       'Check the casing for sharp debris before fitting the tube again.']),
      ('Chapter 2 - Navigation',[
       'The navigation team carries a paper map and a compass. The compass needle shows magnetic north.',
       'To orient the map, align its north arrow with the needle after allowing for local magnetic declination. Compare nearby landmarks with the map before choosing a route.',
       'If fog hides the landmarks, the team stops at the last confirmed checkpoint.']),
      ('Chapter 3 - Field records',[
       'The research group records bird sightings in a notebook. Each entry includes the observation time, habitat and species.',
       'A second observer checks each record. The team sends the finished log to the archive every Friday.'])],1):
        c.setFillColorRGB(.08,.22,.17)
        c.setFont('Helvetica-Bold',11)
        c.drawString(44,608,'TRAIL HANDBOOK     /     FIELD NOTES')
        c.drawString(525,608,'0'+str(i))
        c.line(44,590,556,590)
        c.setFont('Times-Roman',30)
        c.drawString(44,530,title)
        c.setFont('Helvetica',15)
        y=468
        for para in paragraphs:
            for line in simpleSplit(para,'Helvetica',15,500):
                c.drawString(44,y,line)
                y-=22
            y-=21
        c.showPage()
    c.save()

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
    p.evaluate("""async text=>{
        const {answerBody}=await import('/answers.mjs')
        const host=answerBody(text)
        host.id='format-test'
        document.body.append(host)
    }""", 'Use `print` with $$x^2 + 1$$\n```python\nprint("<img src=x>")\n```')
    p.wait_for_selector('#format-test math',state='attached')
    assert p.locator('#format-test img').count()==0
    assert p.locator('#format-test pre code').text_content().strip()=='print("<img src=x>")'
    p.locator('#format-test').evaluate('e=>e.remove()')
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
    nrequests=len(requests)
    p.click('#compareOpen')
    p.fill('#topic','bring')
    p.press('#topic','Enter')
    p.wait_for_selector('#evidenceGrid button')
    assert p.locator('#evidenceGrid>div').count()==2
    assert 'map' in p.inner_text('#evidenceGrid') and 'compass' in p.inner_text('#evidenceGrid')
    with p.expect_download() as comparison:
        p.click('button:text("Download comparison")')
    study=comparison.value.path().read_text()
    assert 'Workshop guide.pdf' in study and 'Extra.txt' in study
    assert 'p. 2' in study and 'Bring a map too.' in study and 'registration' not in study
    p.fill('#topic','bring compass')
    p.press('#topic','Enter')
    assert '2 of 2 terms' in p.text_content('#evidenceGrid')
    assert 'Missing: compass' in p.text_content('#evidenceGrid')
    assert p.locator('#evidenceGrid mark').count()>=3
    assert '2 of 2 files' in p.inner_text('#compareSources')
    p.click('summary:text("Find sources by term")')
    source=p.locator('details p').filter(has_text='compass · 1 of 2 files')
    assert source.locator('button').all_text_contents()==['Workshop guide.pdf']
    source.locator('button').click()
    assert 'Workshop guide.pdf' in p.inner_text('#evidenceGrid>div:focus')
    with p.expect_download() as annotated:
        p.click('button:text("Download comparison")')
    assert 'Missing: compass' in annotated.value.path().read_text()
    assert 'compass — Workshop guide.pdf' in annotated.value.path().read_text()
    p.fill('#topic','nonsensezz')
    assert p.get_by_text('Find sources by term').count()==0
    p.press('#topic','Enter')
    assert p.is_hidden('button:text("Download comparison")')
    p.fill('#topic','compass')
    p.press('#topic','Enter')
    p.wait_for_selector('#evidenceGrid p:text("No matching passage")')
    p.click('#evidenceGrid button')
    p.wait_for_selector('#page mark')
    assert 'compass' in p.inner_text('#page mark') and len(requests)==nrequests
    p.keyboard.press('Escape')
    p.keyboard.press('Escape')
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
    before=p.locator('.book').count()
    p.set_input_files('#restore',data)
    p.wait_for_selector('#status:text("already in your library")')
    assert p.locator('.book').count()==before
    # A duplicate text import must keep the exact original, including PDF metadata.
    original_button=p.get_by_role('button',name='Save original PDF',exact=True)
    with p.expect_download() as original:
        original_button.click()
    assert original.value.suggested_filename==pdf.name
    assert original.value.path().read_bytes()==pdf.read_bytes()
    p.click('#erase')
    p.wait_for_selector('#items p')
    p.set_input_files('#restore',data)
    p.click('#applyImport')
    p.wait_for_selector('.book')
    assert p.locator('.book').count()==before
    assert original_button.count()==0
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
    assert p.is_disabled('#open')
    p.locator('.book input').first.check()
    p.fill('#filter','   no such book   ')
    assert '(1)' in p.inner_text('#open')
    p.get_by_role('button',name='Clear selection',exact=True).click()
    assert p.is_disabled('#open')
    p.fill('#filter','')
    assert p.locator('.book input:checked').count()==0
    for box in p.locator('.book input').all():
        box.check()
    p.click('#open')
    p.wait_for_selector('#books button')
    assert p.locator('#books span').count()==3
    p.fill('#question','#exact compass')
    p.click('#ask')
    p.wait_for_selector('#history button')
    assert len(requests)==2
    # Exercise native layout and an actual raster-only page with the same body.
    from reportlab.lib.utils import ImageReader
    from PIL import Image, ImageDraw, ImageFont
    line='Participants must bring a notebook and a compass.'
    for raster in (False,True):
        name='Workshop-scan.pdf' if raster else 'Workshop-text.pdf'
        source=Path(tmp)/name
        c=Canvas(str(source),pagesize=(610,500))
        if raster:
            image=Image.new('RGB',(1220,1000),'white')
            draw=ImageDraw.Draw(image)
            font=next(Path('/usr/share/fonts').rglob('DejaVuSans.ttf'))
            for y,size,label in [(120,56,'Field equipment'),(310,36,line),(450,36,'The group will meet at the north bridge.')]:
                draw.text((80,y),label,fill='black',font=ImageFont.truetype(str(font),size))
            c.drawImage(ImageReader(image),0,0,610,500)
        else:
            c.setFont('Helvetica-Bold',28)
            c.drawString(40,410,'Field equipment')
            c.setFont('Helvetica',18)
            c.drawString(40,325,line)
            c.drawString(40,255,'The group will meet at the south bridge.')
        c.save()
        if os.getenv('FIXTURES'):
            import shutil
            shutil.copy(source,Path(os.environ['FIXTURES'])/name)
        p.goto('http://127.0.0.1:'+str(server.server_port)+'/')
        p.set_input_files('#files',source)
        try:
            p.wait_for_selector('#books button',timeout=60000)
        except Exception:
            print(p.inner_text('body')[:500])
            raise
        assert ('OCR' in p.inner_text('#books'))==raster
        p.fill('#question','#exact What must participants bring?')
        p.click('#ask')
        p.wait_for_selector('#history button')
        assert p.inner_text('#history article p')==line,p.inner_text('#history')
        p.click('#history button')
        p.wait_for_selector('#preview canvas')
        assert p.inner_text('mark')==line
        assert p.locator('canvas').evaluate("""c=>{
          const ctx=c.getContext('2d')
          const yellow=(top,h)=>ctx.getImageData(0,c.height*top,c.width,c.height*h).data.some((v,i,a)=>i%4===0&&v>245&&a[i+2]<175)
          return yellow(.27,.13)&&!yellow(0,.25)&&!yellow(.42,.45)
        }""")
        view('scan' if raster else 'native')
    assert len(requests)==2
    # The study control must preserve the question and stay distinct from Exact.
    study=Path(tmp)/'Compiler.pdf'
    c=Canvas(str(study))
    c.setFont('Helvetica-Bold',24)
    c.drawString(48,700,'What is a compiler?')
    c.setFont('Helvetica',14)
    definition='A compiler translates source code into machine code.'
    c.drawString(48,640,definition)
    c.drawString(48,610,'It checks grammar and types. It reports errors in the input program.')
    c.drawString(48,580,'The compiler may optimise the program before generating target code.')
    c.save()
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/')
    p.set_input_files('#files',study)
    p.wait_for_selector('#books button')
    p.unroute('**/api/ask')
    responses=[]
    def study_answer(route):
        responses.append(route.request.post_data_json)
        reply=definition+' It checks grammar and types. It reports errors. It may optimise the program. [1]' if len(responses)==1 else 'Unverified claim. [8]'
        route.fulfill(content_type='text/event-stream',body='data: '+json.dumps({'response':reply})+'\n\ndata: [DONE]\n\n')
    p.route('**/api/ask',study_answer)
    p.fill('#question','What is a compiler?')
    p.click('#exact')
    p.click('#summary')
    assert p.get_attribute('#exact','aria-pressed')=='false'
    assert p.get_attribute('#summary','aria-pressed')=='true'
    for width in (320,375,1320):
        p.set_viewport_size({'width':width,'height':820})
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    p.click('#ask')
    p.wait_for_selector('#history button')
    assert responses[0]['mode']=='summary' and responses[0]['question']=='What is a compiler?'
    assert 'Study summary' in p.inner_text('#history') or 'STUDY SUMMARY' in p.inner_text('#history')
    p.click('#history button')
    p.wait_for_selector('#preview canvas')
    assert p.inner_text('mark')==definition
    p.keyboard.press('Escape')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(2) button')
    assert responses[1]['question']=='Summarise the main points.'
    assert 'Unverified claim' not in p.inner_text('#history')
    assert 'source excerpts' in p.inner_text('#history').lower()
    p.click('#exact')
    assert p.get_attribute('#summary','aria-pressed')=='false'
    p.fill('#question','compiler')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(3) button')
    assert len(responses)==2
    p.locator('#history article:nth-child(3) button').click()
    p.wait_for_selector('#preview canvas')
    assert p.inner_text('mark')==definition
    p.keyboard.press('Escape')
    p.set_viewport_size({'width':375,'height':812})
    guide=Path(tmp)/'Trail-Handbook.pdf'
    make_guide(guide)
    p.goto('http://127.0.0.1:'+str(server.server_port)+'/')
    p.set_input_files('#files',guide)
    p.wait_for_selector('#books button')
    p.unroute('**/api/ask')
    packets=[]
    def guide_answer(route):
        packet=route.request.post_data_json
        packets.append(packet)
        reply='The navigation team carries a paper map and a compass. The compass needle shows magnetic north. The team checks nearby landmarks. [1]'
        route.fulfill(content_type='text/event-stream',body='data: '+json.dumps({'response':reply})+'\n\ndata: [DONE]\n\n')
    p.route('**/api/ask',guide_answer)
    p.click('#hybrid')
    p.click('#exact')
    p.fill('#question','How can I fix a flat tyre?')
    p.click('#ask')
    try:
        p.wait_for_selector('#history button',timeout=100000)
    except Exception:
        print(p.inner_text('body')[:700])
        raise
    print(p.inner_text('#history'))
    assert 'Hybrid' in p.inner_text('#history') and 'puncture' in p.inner_text('#history')
    assert not packets
    p.click('#history button')
    p.wait_for_selector('canvas')
    assert 'puncture' in p.inner_text('mark')
    assert not p.is_visible('#dock')
    p.set_viewport_size({'width':1366,'height':850})
    p.click('#dock')
    p.fill('#question','Draft while reading')
    assert p.is_visible('#source.docked canvas')
    p.click('#pager button:text("Next")')
    p.wait_for_selector('#page small:text("Page 2")')
    assert p.locator('#page p').count()==1 and not p.locator('mark').count()
    p.click('#pager button:text("Back to citation")')
    p.wait_for_selector('#preview canvas')
    assert p.locator('#page p').count()==1
    assert 'puncture' in p.inner_text('mark')
    assert p.locator('#question').bounding_box()['x'] < p.locator('#source').bounding_box()['x']
    p.set_viewport_size({'width':375,'height':812})
    p.wait_for_selector('#source:modal')
    p.keyboard.press('Escape')
    p.click('#rail summary')
    p.click('#findTurn')
    p.fill('#term','zzzzmissing')
    assert p.locator('#matches button').count()==0
    p.fill('#term','flat   tyre')
    assert p.locator('#matches button > mark').first.inner_text()=='flat tyre'
    p.fill('#term','.*')
    assert p.locator('#matches button').count()==0
    p.fill('#term','PUNCTURE')
    p.select_option('#scope','q')
    assert p.locator('#matches button').count()==0 and p.is_disabled('#saveMatches')
    p.select_option('#scope','a')
    assert p.locator('#matches button > mark').count()==0
    assert p.locator('#matches button span mark').first.inner_text()=='puncture'
    assert 'puncture' in p.locator('#matches button span').first.inner_text().lower()
    assert 'Trail-Handbook.pdf · p. 1' in p.locator('#matches button small').first.inner_text()
    p.click('#matches button')
    assert p.locator('#history article:focus').count()==1
    assert p.input_value('#question')=='Draft while reading'
    p.fill('#question','')
    p.click('#chapters')
    p.wait_for_selector('#sections button:nth-child(4)')
    print(p.inner_text('#sections'))
    p.click('#sections button:text("Navigation")')
    assert p.get_attribute('#summary','aria-pressed')=='true'
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(2) button')
    assert 'p. 2' in p.inner_text('#history article:nth-child(2)')
    assert 'compass' in str(packets[0]) and 'puncture' not in str(packets[0]) and 'notebook' not in str(packets[0])
    p.click('#summary')
    p.fill('#question','What does it show?')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(3) button')
    assert 'compass' in packets[1]['previous']
    p.click('#memory')
    p.fill('#question','What does the compass show?')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(4) button')
    assert packets[2]['previous']==''
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    p.reload()
    p.wait_for_selector('#history article:nth-child(4) button')
    p.locator('#history .bookmark input').first.check()
    # A native locator works under the reader's production CSP. Wait for the
    # first bookmark to be persisted before navigating away.
    saved='#history article:first-child .bookmark input:checked:enabled'
    p.locator(saved).wait_for(state='visible')
    p.reload()
    p.locator(saved).wait_for(state='visible')
    p.click('#rail summary')
    p.click('#findTurn')
    assert p.locator('#citedBook option').count()==2
    p.select_option('#citedBook',label='Trail-Handbook.pdf')
    assert p.locator('#matches button').count()==4
    p.fill('#citedPage','0')
    assert 'whole page' in p.inner_text('#matchCount')
    p.fill('#citedPage','2')
    assert p.locator('#matches button').count()>=1
    p.check('#starOnly')
    assert p.locator('#matches button').count()==0
    assert p.is_disabled('#saveMatches') and p.is_disabled('#savePages') and p.is_disabled('#studyIndex')
    p.fill('#citedPage','1')
    with p.expect_download() as study:
        p.click('#studyIndex')
    notes=study.value.path().read_text().splitlines()
    assert notes[:2]==['Trail-Handbook.pdf','p. 1'] and len(notes)==3,notes
    assert notes[2].strip()=='1 · How can I fix a flat tyre?'
    with p.expect_download() as pages:
        p.click('#savePages')
    assert pages.value.path().read_text().strip()=='Trail-Handbook.pdf · p. 1'
    with p.expect_download() as matched:
        p.click('#saveMatches')
    assert matched.value.suggested_filename=='atlas-matches.txt'
    text=matched.value.path().read_text().lower()
    assert 'puncture' in text and 'p. 1' in text and 'what does it show?' not in text
    assert '1 of 4' in p.inner_text('#matchCount')
    assert p.locator('#matches button').count()==1
    p.click('#matches button')
    assert p.locator('#history article:first-child:focus').count()==1
    if not p.is_visible('#exportStars'): p.click('#rail summary')
    with p.expect_download() as export:
        p.click('#exportStars')
    assert export.value.suggested_filename=='atlas-bookmarks.txt'
    notes=export.value.path().read_text().lower()
    assert 'puncture' in notes and 'p. 1' in notes and 'what does it show?' not in notes
    if p.is_visible('#exportStars'): p.click('#rail summary')
    # Force a second-tab conflict. The stale tab must keep the answer visible
    # without replacing the winning tab's saved chat.
    p.evaluate('''async()=>{
      const db=await new Promise(r=>indexedDB.open('atlas-reader').onsuccess=e=>r(e.target.result))
      const tx=db.transaction('shelf','readwrite'),s=tx.objectStore('shelf'),get=s.get('chat')
      get.onsuccess=()=>s.put({...get.result,version:get.result.version+1},'chat')
      await new Promise(r=>tx.oncomplete=r)
      db.close()
    }''')
    p.fill('#question','#exact compass')
    p.click('#ask')
    p.wait_for_selector('#history article:nth-child(5) button')
    assert 'not saved' in p.inner_text('#status')
    p.reload()
    p.wait_for_selector('#history article:nth-child(4) button')
    assert p.locator('#history article').count()==4
    print('PASS semantic, chapter, memory, reload and write conflict')
    b.close()
    server.shutdown()
    print('Browser checks passed with an intercepted stream.')

# Include an incremental scan in the existing browser CI job.
import subprocess
import sys
subprocess.run([sys.executable, 'long_test.py', '64'], check=True)

# Check conflicts and preservation of incremental book progress in the same CI run.
subprocess.run([sys.executable, 'backup_browser_test.py'], check=True,
               env={**os.environ, 'CHROME_BIN': os.getenv('CHROME_BIN', '/usr/bin/google-chrome')})
