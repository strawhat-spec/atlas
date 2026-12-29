"""Generate a compact image-only stress fixture with three distinct checkpoints."""
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import ImageReader
from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
import sys
def fixture(path,count=10000):
    book=Canvas(str(path),pagesize=(420,100),pageCompression=1)
    font=ImageFont.truetype(str(next(Path('/usr/share/fonts').rglob('DejaVuSans.ttf'))),33)
    for key,msg in dict(start='The opening station is Cedar.',middle='The midway station is Silver.',end='The final station is Maple.',regular='The trail follows the river.').items():
        img=Image.new('RGB',(840,200),'white')
        ImageDraw.Draw(img).text((60,75),msg,font=font,fill='black')
        book.beginForm(key)
        book.drawImage(ImageReader(img),0,0,420,100)
        book.endForm()
    for i in range(1,count+1):
        book.doForm({1:'start',count//2:'middle',count:'end'}.get(i,'regular'))
        book.showPage()
    book.save()
if __name__=='__main__': fixture(sys.argv[1],int(sys.argv[2]))
