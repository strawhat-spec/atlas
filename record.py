"""Record an isolated browser with a synthetic PDF. Run with an empty ATLAS_DATA."""
from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import os, subprocess, math, shutil

fps=18
Path('captures').mkdir(exist_ok=True)
proc=subprocess.Popen([shutil.which("ffmpeg") or __import__("imageio_ffmpeg").get_ffmpeg_exe(),'-loglevel','error','-y','-f','image2pipe','-framerate',str(fps),'-vcodec','mjpeg','-i','-','-c:v','libx264','-crf','17','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart','captures/Tour.mp4'],stdin=subprocess.PIPE)
frames=0
def shot(repeat=1):
    global frames
    data=p.screenshot(type='jpeg',quality=93)
    proc.stdin.write(data*repeat)
    frames+=repeat

def hold(duration, motion=.5):
    amount=int(duration*fps)
    for _ in range(min(amount,int(motion*fps))): shot()
    if amount>int(motion*fps): shot(amount-int(motion*fps))

def travel(dest,n=14,hero=False):
    pos=p.evaluate('scrollY')
    for k in range(1,n+1):
        p.evaluate("""async y=>{
          scrollTo({top:y,behavior:'instant'})
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
          const v=document.querySelector('video')
          if(v?.seeking)await Promise.race([new Promise(r=>v.addEventListener('seeked',r,{once:true})),new Promise(r=>setTimeout(r,600))])
        }""",pos+(dest-pos)*(.5-.5*math.cos(math.pi*k/n)))
        shot()

def aim(selector):
    global xy
    loc=p.locator(selector).first
    loc.wait_for(state='visible',timeout=7000)
    box=loc.bounding_box()
    if box['y']<35 or box['y']+box['height']>852:
        travel(max(0,p.evaluate('scrollY')+box['y']-380))
        box=loc.bounding_box()
    x,y=box['x']+box['width']*.5,box['y']+box['height']*.5
    for i in range(1,12):
        a=.5-.5*math.cos(math.pi*i/11)
        px,py=xy[0]*(1-a)+x*a,xy[1]*(1-a)+y*a
        p.mouse.move(px,py)
        p.evaluate("""([x,y])=>{
          let dot=document.querySelector('#tourPointer')
          if(!dot){
            dot=document.createElement('div');dot.id='tourPointer';
            Object.assign(dot.style,{position:'fixed',width:'22px',height:'22px',background:'#702df1bb',border:'3px solid white',borderRadius:'100%',boxShadow:'0 1px 6px #17172b77',zIndex:2147483646,pointerEvents:'none'})
            document.body.append(dot)
          }
          dot.style.left=(x-11)+'px';dot.style.top=(y-11)+'px'
        }""",[px,py])
        shot()
    xy=x,y
    p.evaluate("document.querySelector('#tourPointer').style.transform='scale(1.55)'")
    shot(3)
    p.evaluate("document.querySelector('#tourPointer').style.transform='scale(1)'")
    return loc

def click(selector,duration=1.7):
    aim(selector).click(timeout=7000)
    hold(duration,.85)

from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.pagesizes import A4

file = "captures/River Lab.pdf"
pdf=Canvas(file,pagesize=A4)
for i,(title,content) in enumerate([
    ("Field study","The River Lab workshop will take place on 18 May in Muzaffarabad."),
    ("Equipment","Each workshop participant must bring a notebook and a water bottle.")],1):
    pdf.setFillColorRGB(.22,.12,.43)
    pdf.setFont("Helvetica-Bold",24)
    pdf.drawString(50,725,title)
    pdf.setFont("Helvetica",14)
    pdf.drawString(50,680,content)
    pdf.drawString(50,70,f"RIVER LAB    /    SAMPLE DOCUMENT     {i} of 2")
    pdf.showPage()
pdf.save()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    ctx=browser.new_context(viewport={"width":1440,"height":900})
    p=ctx.new_page()
    p.set_default_timeout(15000)
    p.on("pageerror", lambda error: print(error,flush=True))
    p.goto("http://127.0.0.1:8101/")
    xy=(960,120)
    p.wait_for_selector("#count:not(:empty)")
    assert p.inner_text("#count")=="0 documents"
    hold(2)
    aim("#file").set_input_files(file)
    hold(1.5)
    aim("#upload").click()
    p.wait_for_url("**/ask",timeout=15000)
    p.wait_for_timeout(600)
    p.wait_for_selector("#query:enabled")
    p.wait_for_selector("#model:not(:empty)")
    assert p.inner_text("#status")=="Ready", p.inner_text("#status")
    hold(2)
    checks=[]
    for n,(question,check) in enumerate([
        ("When and where is the workshop?",["18","may","muzaffarabad"]),
        ("What should I bring to it?",["notebook","water bottle"])]):
        aim("#query").click()
        for i in range(0,len(question),2):
            p.keyboard.insert_text(question[i:i+2])
            shot(2)
        hold(.8)
        assert p.input_value("#query")==question
        with p.expect_response("**/api/chat",timeout=115000) as response:
            click("#ask",1)
        answer=response.value.json()
        print(answer,flush=True)
        p.wait_for_function("n=>document.querySelectorAll('#answers article').length===n",arg=n+1)
        hold(4)
        p.screenshot(path=f"captures/answer-{n}.png")
        if os.getenv("LIVE_AI"):
            checks.append("local AI" in answer["mode"])
            checks.append(all(word in (answer.get("answer") or "").lower() for word in check))
        if n==0:
            click("#answers article button",2.8)
            click("#dialog button",.6)
    with p.expect_download() as download:
        click("#export",.8)
    assert "workshop" in Path(download.value.path()).read_text()
    aim('nav a[href="/library"]').click()
    p.wait_for_url("**/library",timeout=15000)
    p.wait_for_timeout(600)
    hold(2)
    aim("#list button").click()
    p.wait_for_url("**/ask",timeout=15000)
    p.wait_for_timeout(600)
    p.wait_for_function("document.querySelectorAll('#answers article').length===2")
    hold(3)
    p.set_viewport_size({"width":390,"height":844})
    p.wait_for_timeout(600)
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
    p.screenshot(path="captures/mobile.png",full_page=True)
    browser.close()
proc.stdin.close()
assert proc.wait()==0
assert all(checks), checks
