"""Make the collection cover, print contact sheets and an optional portable archive."""
import argparse
import json
import os
import tempfile
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
STOCK, INK, RULE = '#f1f2eb', '#20352b', '#acb6a7'


def font(size, weight='Medium', western=True):
    name = 'DMSans-Variable.ttf' if western else 'DejaVuSans.ttf'
    result = ImageFont.truetype(str(ROOT / 'assets/fonts' / name), size)
    if western:
        result.set_variation_by_name(weight)
    return result


def picture(root, n):
    return root / 'images' / f'part-{n:04}.webp'


def web_previews(root, dest):
    edition=json.loads((root/'manifest.json').read_bytes())
    if [item['number'] for item in edition['items']] != list(range(1,1001)):
        raise ValueError('The Mini App needs the complete numbered edition')
    dest.mkdir(parents=True,exist_ok=True)
    def resize(item):
        src=picture(root,item['number'])
        data=src.read_bytes()
        if sha256(data).hexdigest()!=item['imageSha256']:
            raise ValueError(f'Unexpected artwork for {src.name}')
        with Image.open(BytesIO(data)) as image:
            image.resize((576,576),Image.Resampling.LANCZOS).save(dest/src.name,'WEBP',quality=86,method=4)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(resize,edition['items']))


def compare_prints(root, items):
    by_id = {item['number']: item for item in items}
    ids = [134, 350] if 134 in by_id and 350 in by_id else list(by_id)[:2]
    if len(ids) != 2:
        return
    pad, gap, size = 26, 18, 448
    width=pad*2+gap+size*2
    sheet=Image.new('RGB',(width,820),STOCK)
    draw=ImageDraw.Draw(sheet)
    draw.text((pad,23),'Durov Figurine Puzzle',font=font(37,'SemiBold'),fill=INK,anchor='lt')
    draw.text((width-pad,44),'Фон, отделка и палитра',font=font(17,western=False),fill=INK,anchor='rm')
    draw.line((pad,75,width-pad,75),fill=RULE)
    for i,n in enumerate(ids):
        x=pad+i*(size+gap)
        with Image.open(picture(root,n)) as src:
            sheet.paste(src.resize((size,size),Image.Resampling.LANCZOS),(x,89))
        draw.text((x,551),f'Part #{n}',font=font(25,'SemiBold'),fill=INK,anchor='lt')
        left, right=254, size-264
        for folder,offset,cell_width,label in [('backgrounds',0,left,'Фон'),('finishes',264,right,'Отделка')]:
            with Image.open(root/folder/f'part-{n:04}.webp') as src:
                if folder=='finishes':
                    # Show the same physical cut at a larger scale, as a material sample.
                    src=src.crop((33,53,479,459))
                src.thumbnail((cell_width,139),Image.Resampling.LANCZOS)
                sheet.paste(src,(x+offset+(cell_width-src.width)//2 if folder=='finishes' else x+offset,593))
            draw.text((x+offset,737),label,font=font(15,western=False),fill=INK,anchor='lt')
        inks=by_id[n]['colorway']
        for j,role in enumerate(('field','light','accent','core')):
            start=x+j*size//4
            draw.rectangle((start,772,start+size//4-3,798),fill=inks[role],outline='#b1b3a8')
    sheet.save(root/'individual-details.webp','WEBP',quality=94,method=5)


def sheet(root, rows, ids, dest, columns, tile):
    gap, edge, header, caption = 18, 31, 103, 46
    columns = min(columns, len(ids))
    lines = (len(ids) + columns - 1) // columns
    width = 2*edge + columns*tile + (columns-1)*gap
    height = header + lines*(tile+caption) + (lines-1)*gap + 16
    image = Image.new('RGB', (width, height), STOCK)
    draw = ImageDraw.Draw(image)
    draw.text((edge, 23), 'Durov Figurine Puzzle', fill=INK, font=font(38 if width>800 else 23, 'SemiBold'))
    if width > 800:
        draw.text((width-edge, 51), f'{len(ids)} из {len(rows):,} деталей'.replace(',', ' '),
                  anchor='rm', fill=INK, font=font(20, western=False))
    draw.line((edge, 83, width-edge, 83), fill=RULE, width=1)
    label, index = font(18, western=False), font(17, 'Bold')
    for i, n in enumerate(ids):
        x = edge + (i%columns)*(tile+gap)
        y = header + (i//columns)*(tile+caption+gap)
        with Image.open(picture(root, n)) as src:
            image.paste(src.resize((tile,tile), Image.Resampling.LANCZOS),(x,y))
        serial = f'#{n}'
        draw.text((x,y+tile+10),serial,font=index,fill=INK)
        offset = round(draw.textlength(serial,font=index))+10
        draw.text((x+offset,y+tile+9), rows[n],font=label,fill=INK)
    image.save(root/dest,'WEBP',quality=93,method=4)


def cover(root, ids):
    side, margin, gutter = 2048, 90, 24
    w = (side-2*margin-gutter)//2
    h = round(w*.695)
    result=Image.new('RGB',(side,side),'#eaece0')
    draw=ImageDraw.Draw(result)
    draw.text((margin,89),'Durov Figurine',font=font(126,'SemiBold'),fill=INK,anchor='lt')
    draw.text((margin,235),'Puzzle',font=font(126,'SemiBold'),fill=INK,anchor='lt')
    draw.text((side-margin,253),'1,000 PUZZLE PARTS',font=font(39,'SemiBold'),fill=INK,anchor='rm')
    draw.line((margin,408,side-margin,408),fill='#7a8a79',width=3)
    for i in range(4):
        n=ids[i%len(ids)]
        with Image.open(picture(root,n)) as art:
            panel=art.crop((0,round(art.height*.113),art.width,round(art.height*.808)))
            panel=panel.resize((w,h),Image.Resampling.LANCZOS)
        result.paste(panel,(margin+(i%2)*(w+gutter),457+(i//2)*(h+gutter)))
    draw.line((margin,1825,side-margin,1825),fill='#7a8a79',width=3)
    draw.text((margin,1906),'One Telegram gift in 1,000 equal parts.',font=font(49),fill=INK,anchor='lm')
    draw.text((side-margin,1906),'@durovparts_app',font=font(42,'SemiBold'),fill=INK,anchor='rm')
    result.save(root/'collection.webp','WEBP',quality=93,method=4)


def archive(root):
    dest=root.parent / (root.name+'.zip')
    files=sorted(f for f in root.rglob('*') if f.is_file() and not f.name.startswith('.'))
    with tempfile.NamedTemporaryFile(dir=dest.parent,prefix='.puzzle-pack-',suffix='.zip',delete=False) as file:
        tmp=Path(file.name)
    try:
        with ZipFile(tmp,'w') as z:
            for path in files:
                name=(Path('Durov-Figurine-Puzzle') / path.relative_to(root)).as_posix()
                index=ZipInfo(name,(1980,1,1,0,0,0))
                index.external_attr=0o100644 << 16
                index.compress_type=ZIP_STORED if path.suffix=='.webp' else ZIP_DEFLATED
                z.writestr(index,path.read_bytes())
        with ZipFile(tmp) as z:
            bad=z.testzip()
            if bad: raise ValueError('Unreadable file in archive: '+bad)
        os.replace(tmp,dest)
    finally:
        tmp.unlink(missing_ok=True)
    print(f'{dest} ({dest.stat().st_size:,} bytes)')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    parser.add_argument('--archive-only',action='store_true')
    parser.add_argument('--web-previews',type=Path)
    args=parser.parse_args()
    root=args.directory
    if args.web_previews:
        web_previews(root,args.web_previews)
        return
    if args.archive_only:
        archive(root)
        return
    manifest=json.loads((root/'manifest.json').read_text())
    titles={item['number']:manifest['layouts'][item['layout']][1] for item in manifest['items']}
    ids=manifest['showcase']
    by_layout={item['layout']:item['number'] for item in manifest['items'] if item['number'] in ids}
    featured=[by_layout[i] for i in [5,13,14,12,7,11,21,16,18,19,8,23] if i in by_layout]
    if len(featured)<min(6,len(ids)):featured=ids[:12]
    sheet(root,titles,featured,'preview.webp',4,330)
    sheet(root,titles,ids,'compositions.webp',6,318)
    compare_prints(root,manifest['items'])
    cover_ids=[by_layout[i] for i in [0,1,2,5] if i in by_layout]
    cover(root,cover_ids or ids[:4])


if __name__=='__main__':
    main()
