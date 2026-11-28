"""Render Durov Parts from the immutable handoff artwork or inspect existing covers."""
import argparse
import gzip
import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, __version__ as pillow_version, features

ROOT = Path(__file__).resolve().parents[1]
LAYOUT = json.loads((ROOT / 'config/nft-layout.json').read_text(encoding='utf-8'))
FOOTER = json.loads((ROOT / 'config/nft-footer.json').read_text(encoding='utf-8'))
BOT_NAME = json.loads((ROOT / 'config/release.json').read_text(encoding='utf-8'))['botUsername']
if not re.fullmatch(r'[A-Za-z0-9_]{5,32}', BOT_NAME):
    raise ValueError('Invalid public Telegram bot username')
BOT_URL = 'https://t.me/' + BOT_NAME
LANCZOS = Image.Resampling.LANCZOS
SAMPLES = tuple(n - 1 for n in LAYOUT['previews']['indices'])
WIDTHS = tuple(LAYOUT['previews']['widths'])
LIMIT = LAYOUT['index']['onchainMax'] + 1

# From manifest.json in durov-codex-handoff v4. These pins are independent of the
# local files so replacing a layer cannot silently produce an apparently valid run.
# The v2 art direction adds separate pins for the studio cutout and its typeface.
SOURCE_SHA256 = {
    'assets/fonts/DejaVuSans.ttf': '57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e',
    'assets/fonts/LICENSE.txt': '63d3ba759d12804c5b31a9d5940d855c1820d1f5999e6b0872eb1c7ff045fbc9',
    'assets/nft/puzzle-base.png': '815a0cd545b9711dae72e44241a9e948c6880a2c4ef4d1863a71741276d3d8ff',
    'assets/original/durov-figurine.png': 'e4a5d6ca82868bf0c1fd6554e18dc48fe9dc58677dfcb218ae5e22978f52bb20',
    'assets/original/durov-figurine.tgs': '72c8cd37e31ff6b0342e9fb972c82e238cc2ed1827a70fb4759d643b269a834d',
    LAYOUT['figure']['path']: LAYOUT['figure']['sha256'],
    LAYOUT['caption']['fontPath']: LAYOUT['caption']['fontSha256'],
    'assets/fonts/DMSans-OFL.txt': '9af36190332437f5ecd09974de43c1f7c77a310a996cdd8ceb25628b458840e1',
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_sources():
    for name, expected in SOURCE_SHA256.items():
        if digest(ROOT / name) != expected:
            raise ValueError(f'Исходный SHA-256 не совпал: {name}')

    origin = LAYOUT['identitySource']
    with Image.open(ROOT / origin['path']) as original:
        alpha_bbox(original, origin)


def alpha_bbox(src, layer):
    expected = layer['sourceAlphaBBox']
    box = tuple(expected[k] for k in ('left', 'top', 'rightExclusive', 'bottomExclusive'))
    if src.mode != 'RGBA' or src.size != (layer['sourceWidth'], layer['sourceHeight']):
        raise ValueError(f"Неверный формат слоя: {layer['path']}")
    alpha = src.getchannel('A')
    threshold = layer['alphaThreshold']
    visible = alpha.point(lambda value: 255 if value >= threshold else 0)
    if alpha.getextrema() != (0, 255) or visible.getbbox() != box:
        raise ValueError(f"Неверная геометрия или альфа-канал: {layer['path']}")
    return box


def renderer_versions():
    return {
        'pillow': pillow_version, 'freetype': features.version('freetype2'),
        'fontLayout': 'BASIC', 'fontInstance': LAYOUT['caption']['fontStyle'],
        'webp': features.version('webp'), 'zlib': features.version('zlib'),
    }


def label(index):
    if type(index) is not int or not 0 <= index < LIMIT:
        raise ValueError(f'Индекс должен быть целым от 0 до {LIMIT - 1}')
    return f"{index + LAYOUT['index']['displayOffset']:0{LAYOUT['index']['minimumDigits']}d}"


def selected_indices(indices):
    indices = tuple(indices)
    for index in indices:
        label(index)
    if not indices or len(set(indices)) != len(indices):
        raise ValueError('Нужны уникальные индексы частей')
    return sorted(indices)


@lru_cache(maxsize=16)
def font(size):
    caption = LAYOUT['caption']
    face = ImageFont.truetype(str(ROOT / caption['fontPath']), size, layout_engine=ImageFont.Layout.BASIC)
    face.set_variation_by_name(caption['fontStyle'])
    return face


def compose():
    canvas, background, figure = (LAYOUT[k] for k in ('canvas', 'background', 'figure'))
    w, h = canvas['width'], canvas['height']
    with Image.open(ROOT / background['path']) as src:
        base = src.convert('RGB')

    with Image.open(ROOT / figure['path']) as src:
        trimmed = src.crop(alpha_bbox(src, figure))
    slot = figure['slotNormalized']
    scale = min(slot['width'] * w / trimmed.width, slot['height'] * h / trimmed.height)
    fitted = trimmed.resize((round(trimmed.width * scale), round(trimmed.height * scale)), LANCZOS)
    x = round(w * (slot['x'] + slot['width'] / 2) - fitted.width / 2)
    y = round(h * (slot['y'] + slot['height'] / 2) - fitted.height / 2)
    bounds = (x, y, x + fitted.width, y + fitted.height)
    if x < 0 or y < 0 or bounds[2] > w or bounds[3] > h:
        raise ValueError('Фигурка выходит за границы холста')
    composite = base.convert('RGBA').resize((w, h), LANCZOS)
    composite.alpha_composite(fitted, (x, y))
    return base, trimmed, composite.convert('RGB'), bounds


def numbered_frame(clean, index, figure_bottom, face, *, branded=True):
    caption = LAYOUT['caption']
    w, h = clean.size
    text = caption['template'].format(index=label(index))
    frame = clean.copy()
    draw = ImageDraw.Draw(frame)
    if branded:
        inset = round(w * FOOTER['insetNormalized'])
        baseline = round(h * FOOTER['baselineNormalized'])
        handle_face = font(round(w * FOOTER['handleSizeNormalized']))
        labels = [((inset, baseline), text, face, 'ls', caption['fill']),
                  ((w - inset, baseline), '@' + BOT_NAME, handle_face, 'rs', FOOTER['handleFill'])]
    else:
        pos = (round(w * caption['centerXNormalized']), round(h * caption['baselineYNormalized']))
        labels = [(pos, text, face, 'ms', caption['fill'])]
    zone = caption['boundsNormalized']
    last_right = 0
    for pos, value, typeface, anchor, color in labels:
        left, top, right, bottom = draw.textbbox(pos, value, font=typeface, anchor=anchor)
        if (left < max(w * zone['x'], last_right) or right > w * (zone['x'] + zone['width'])
                or top < max(h * zone['y'], figure_bottom) or bottom > h * (zone['y'] + zone['height'])):
            raise ValueError(f'Подпись выходит за отведённую область: {value}')
        draw.text(pos, value, font=typeface, fill=color, anchor=anchor)
        last_right = right + round(w * .025)
    return frame


def write_covers(indices, dest, clean, figure_bottom):
    clean.resize((720, 720), LANCZOS).save(dest / 'gift.webp', quality=88)
    face = font(round(clean.width * LAYOUT['caption']['fontSizeNormalized']))
    for index in indices:
        name = f'part-{label(index)}'
        frame = numbered_frame(clean, index, figure_bottom, face)
        frame.save(dest / f'{name}.png', compress_level=6)
        for n in WIDTHS:
            frame.resize((n, n), LANCZOS).save(dest / f'{name}-{n}.webp', quality=86)


def layer_rect(layer, canvas):
    x, y = round(layer['x'] * canvas[0]), round(layer['y'] * canvas[1])
    w, h = round(layer['width'] * canvas[0]), round(layer['height'] * canvas[1])
    if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > canvas[0] or y + h > canvas[1]:
        raise ValueError('Слой стикера выходит за границы холста')
    return x, y, w, h


def write_sticker_media(dest):
    layout_bytes = (ROOT / 'config/sticker-layout.json').read_bytes()
    layout = json.loads(layout_bytes)
    canvas = layout['canvas']['width'], layout['canvas']['height']
    px, py, pw, ph = layer_rect(layout['puzzle'], canvas)
    sx, sy, sw, sh = layer_rect(layout['animation'], canvas)
    if sw != sh:
        raise ValueError('Для нативного TGS нужен квадратный слой')

    source = ROOT / 'assets/nft/puzzle-ui-cutout.png'
    if digest(source) != 'ee52fa4975a85b2437d0fe230da5c212f2d1d5c081c91be43e7428e5a3e73e5b':
        raise ValueError('Изменился исходный SHA-256 прозрачного пазла')
    with Image.open(source) as cutout:
        # Discard nearly invisible extraction noise before fitting the top face of the pedestal.
        alpha = cutout.getchannel('A').point(lambda value: value if value >= 4 else 0)
        cutout.putalpha(alpha)
        tile = cutout.crop(alpha.getbbox()).resize((pw, ph), LANCZOS)
    plane = Image.new('RGBA', canvas)
    plane.alpha_composite(tile, (px, py))
    plane.save(dest / 'puzzle-ui.webp', quality=86, method=5)

    # Both states share the decoded WebP pedestal and the same native sticker canvas.
    with Image.open(dest / 'puzzle-ui.webp') as encoded_plane:
        poster = encoded_plane.convert('RGBA')
    with Image.open(ROOT / LAYOUT['identitySource']['path']) as sticker:
        poster.alpha_composite(sticker.resize((sw, sh), LANCZOS), (sx, sy))
    poster.save(dest / 'sticker-puzzle.webp', lossless=True, quality=90, method=5)
    (dest / 'sticker-layout.json').write_bytes(layout_bytes)
    return ['puzzle-ui.webp', 'sticker-puzzle.webp', 'sticker-layout.json']


def build(indices, dest):
    indices = selected_indices(indices)
    verify_sources()
    base, trimmed, clean, bounds = compose()
    dest.mkdir(parents=True, exist_ok=True)
    sticker_files = write_sticker_media(dest)
    write_covers(indices, dest, clean, bounds[3])
    base.thumbnail((760, 760), LANCZOS)
    base.save(dest / 'base.webp', quality=86)
    for n in (192, 512):
        icon = Image.new('RGB', (n, n), '#f4ecdf')
        thumb = trimmed.copy()
        thumb.thumbnail((round(n * .77), round(n * .85)), LANCZOS)
        icon.paste(thumb, ((n - thumb.width) // 2, (n - thumb.height) // 2), thumb)
        icon.save(dest / f'icon-{n}.png', optimize=True)
    animation = LAYOUT['animation']
    data = gzip.decompress((ROOT / animation['path']).read_bytes())
    parsed = json.loads(data)
    keys = ('sourceWidth', 'sourceHeight', 'frameRate', 'inPoint', 'outPointExclusive')
    if tuple(parsed[k] for k in ('w', 'h', 'fr', 'ip', 'op')) != tuple(animation[k] for k in keys):
        raise ValueError('Изменилась геометрия или длительность анимации')
    (dest / 'gift-animation.json').write_bytes(data)
    names = ['base.webp', 'gift.webp', 'icon-192.png', 'icon-512.png', 'gift-animation.json']
    names.extend(sticker_files)
    for index in indices:
        name = f'part-{label(index)}'
        names.append(name + '.png')
        names.extend(f'{name}-{n}.webp' for n in WIDTHS)
    manifest = {name: digest(dest / name) for name in sorted(names)}
    (dest / 'sha256.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')


def comparison_sheet(indices, media_dir, path):
    """Show each actual WebP at native resolution and native PNG details side by side."""
    indices = selected_indices(indices)
    verify_sources()
    manifest = json.loads((media_dir / 'sha256.json').read_text(encoding='utf-8'))
    gap, margin, header, row_height, detail_width = 24, 32, 117, 346, 648
    height = header + row_height * len(indices)
    width = 2 * margin + sum(WIDTHS) + len(WIDTHS) * gap + detail_width
    sheet = Image.new('RGB', (width, height), '#f6f2eb')
    draw = ImageDraw.Draw(sheet)
    ink, muted = '#30261f', '#69584c'
    draw.text((margin, 16), 'Durov Parts  /  Artwork proofs', font=font(32), fill=ink)
    x = margin
    for n in WIDTHS:
        draw.text((x, 74), f'WebP · {n} px', font=font(18), fill=muted)
        x += n + gap
    draw.text((x, 74), '2048 px PNG · footer and 1:1 details', font=font(18), fill=muted)

    def checked_image(name, expected_format, size):
        src = media_dir / name
        if manifest.get(name) != digest(src):
            raise ValueError(f'Контрольная сумма не совпала: {name}')
        with Image.open(src) as img:
            if img.format != expected_format or img.size != (size, size):
                raise ValueError(f'Неверный формат или размер: {name}')
            return img.convert('RGB')

    for row, index in enumerate(indices):
        y = header + row_height * row
        x = margin
        name = f'part-{label(index)}'
        draw.line((margin, y - 9, width - margin, y - 9), fill='#d6cbbf')
        for n in WIDTHS:
            thumb = checked_image(f'{name}-{n}.webp', 'WEBP', n)
            sheet.paste(thumb, (x, y + (320 - n) // 2))
            x += n + gap
        frame = checked_image(f'{name}.png', 'PNG', LAYOUT['canvas']['width'])
        zone = LAYOUT['caption']['boundsNormalized']
        footer = frame.crop((round(frame.width * zone['x']), round(frame.height * zone['y']),
                             round(frame.width * (zone['x'] + zone['width'])),
                             round(frame.height * (zone['y'] + zone['height']))))
        footer.thumbnail((detail_width, 120), LANCZOS)
        sheet.paste(footer, (x, y + (120 - footer.height) // 2))
        for i, (text, left, top) in enumerate((
            ('Hair', 941, 50), ('Cape', 1554, 1037), ('Boot', 973, 1576)
        )):
            tile_x = x + i * 220
            draw.text((tile_x, y + 136), text, font=font(17), fill=muted)
            sheet.paste(frame.crop((left, top, left + 208, top + 148)), (tile_x, y + 164))
    path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(path, format='PNG', compress_level=6)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--indices', nargs='+', type=int, default=SAMPLES, help='Индексы контракта 0…999')
    parser.add_argument('--dest', type=Path, default=ROOT / 'var/media', help='Каталог медиа')
    parser.add_argument('--comparison-sheet', type=Path, help='Собрать лист из существующих медиа')
    args = parser.parse_args()
    try:
        if args.comparison_sheet:
            comparison_sheet(args.indices, args.dest, args.comparison_sheet)
        else:
            build(args.indices, args.dest)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
