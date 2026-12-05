# Turn black-on-white art into theme masks for public/art.
# Usage: uv run --with pillow python -I scripts/theme-masks.py <source-dir> public
import sys,os,glob
from PIL import Image
src,dst=sys.argv[1],sys.argv[2]
os.makedirs(dst+'/art',exist_ok=True)
def save(im,p): im.save(p,optimize=True); print(os.path.basename(p),im.size,os.path.getsize(p))
for f in sorted(glob.glob(src+'/*.png')):
    n=os.path.basename(f)[:-4]
    im=Image.open(f).convert('RGB')
    l=im.convert('L')
    if n.startswith('tile-') or n=='empty-dandelion':
        box=l.point(lambda v:255 if v<128 else 0).getbbox()
        pad=int(max(box[2]-box[0],box[3]-box[1])*0.04)
        l=l.crop((max(0,box[0]-pad),max(0,box[1]-pad),min(l.width,box[2]+pad),min(l.height,box[3]+pad)))
    a=l.point(lambda v:255 if v<128 else 0)
    out=Image.new('LA',l.size,0); out.putalpha(a)
    save(out,f"{dst}/art/{n}.png")
