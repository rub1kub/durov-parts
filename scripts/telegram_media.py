"""Build the Telegram profile JPEGs from the handoff figurine and draw three vector emoji."""
import argparse
import gzip
import json
from pathlib import Path

from PIL import Image


CANVAS = 512
FRAMES = 120
FPS = 60
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / 'assets' / 'telegram'
FIGURINE_SOURCE = ROOT / 'assets' / 'original' / 'durov-figurine.png'
INK = '#44271F'
HAIR = '#48281F'
SKIN = '#F4B778'
GOLD = '#F2B75E'


def color(hex_value):
    return [round(int(hex_value[n:n + 2], 16) / 255, 5) for n in (1, 3, 5)] + [1]


def prop(value):
    if isinstance(value, dict) and 'k' in value:
        return value
    return {'a': 0, 'k': value}


def keys(*stops):
    """Explicit temporal cubic easing. Positions follow straight segments."""
    frames = []
    for frame, value in stops:
        start = value if isinstance(value, list) else [value]
        if frames:
            frames[-1].update(e=start, o={'x': [0.33], 'y': [0]},
                              i={'x': [0.67], 'y': [1]})
        frames.append({'t': frame, 's': start})
    return {'a': 1, 'k': frames}


def transform(anchor=(0, 0), position=None, scale=(100, 100), rotation=0, opacity=100):
    return {'ty': 'tr', 'a': prop(anchor), 'p': prop(anchor if position is None else position),
            's': prop(scale), 'r': prop(rotation), 'o': prop(opacity),
            'sk': prop(0), 'sa': prop(0)}


def group(name, children, **motion):
    # Author the drawing back to front. Lottie stacks the first group on top.
    return {'ty': 'gr', 'nm': name, 'it': [*reversed(children), transform(**motion)]}


def path(start, *segments, closed=True):
    """Each segment is an endpoint or two cubic control points and an endpoint."""
    vertices = [start]
    incoming, outgoing = [[0, 0]], [[0, 0]]
    for segment in segments:
        end = segment[-2:]
        tangent = [0, 0]
        if len(segment) == 6:
            last = vertices[-1]
            outgoing[-1] = [segment[0] - last[0], segment[1] - last[1]]
            tangent = [segment[2] - end[0], segment[3] - end[1]]
        if closed and end == start:
            incoming[0] = tangent
        else:
            vertices.append(end)
            incoming.append(tangent)
            outgoing.append([0, 0])
    return {'ty': 'sh', 'ks': prop({'v': vertices, 'i': incoming, 'o': outgoing, 'c': closed})}


def oval(x, y, w, h):
    return {'ty': 'el', 'p': prop([x, y]), 's': prop([w, h]), 'd': 1}


def paint(name, shape, fill=None, edge=None, width=0):
    styles = []
    if edge:
        styles.append({'ty': 'st', 'c': prop(color(edge)), 'o': prop(100),
                       'w': prop(width), 'lc': 2, 'lj': 2, 'ml': 4})
    if fill:
        styles.append({'ty': 'fl', 'c': prop(color(fill)), 'o': prop(100), 'r': 1})
    return {'ty': 'gr', 'nm': name, 'it': [shape, *styles, transform()]}


def line(name, shade, width, start, *segments):
    return paint(name, path(start, *segments, closed=False), edge=shade, width=width)


def eye(x, y, w, h, wink=False):
    parts = [
        paint('Obsidian', oval(x, y, w, h), '#201917'),
        paint('Catchlight', oval(x - w * 0.17, y - h * 0.22, w * 0.28, w * 0.28), '#FFF0D5'),
    ]
    if wink:
        scale = keys((0, [100, 100]), (34, [100, 100]), (42, [108, 14]),
                     (50, [108, 14]), (60, [100, 100]), (120, [100, 100]))
    else:
        scale = [100, 100]
    return group('Eye', parts, anchor=[x, y], scale=scale)


def figurine():
    cape = paint('Trailing cape', path((46, 89), (69, 87, 79, 90, 89, 99),
                 (98, 107, 109, 107, 117, 95), (116, 110, 110, 119, 96, 119),
                 (84, 118, 69, 111, 53, 112), (46, 89)), '#373033', INK, 2.8)
    cape_fold = line('Cape fold', '#6E5143', 2.4, (80, 98), (93, 110, 105, 114, 113, 105))
    cape = group('Cape flutter', [cape, cape_fold], anchor=[64, 95],
                 rotation=keys((0, 0), (28, -6), (49, 5), (72, -2), (98, 0), (120, 0)))
    torso = paint('Bare shoulders', path((45, 88), (34, 91, 26, 100, 23, 111),
                  (31, 117, 45, 120, 63, 120), (79, 120, 92, 117, 98, 111),
                  (94, 99, 84, 92, 74, 89), (45, 88)), SKIN, INK, 2.8)
    shoulder = paint('Shoulder shadow', path((77, 96), (88, 97, 94, 105, 96, 111),
                     (89, 115, 83, 116, 78, 117), (80, 108, 80, 102, 77, 96)), '#D88E59')
    collar = paint('Cape collar', path((33, 86), (49, 81, 72, 83, 84, 87),
                   (84, 93, 79, 98, 71, 100), (56, 102, 46, 107, 41, 111),
                   (38, 105, 34, 101, 31, 96), (30, 92, 30, 88, 33, 86)), '#383032', INK, 2.5)
    collar_fold = line('Collar fold', '#775544', 2.3, (37, 94), (47, 98, 63, 95, 73, 91))
    face = paint('Vinyl face', path((23, 45), (23, 26, 40, 16, 64, 16),
                 (89, 16, 103, 30, 103, 52), (104, 66, 100, 83, 89, 88),
                 (77, 94, 45, 96, 31, 88), (23, 82, 20, 66, 23, 45)), SKIN, INK, 2.7)
    ear_l = paint('Far ear', oval(23, 63, 13, 23), '#E5A266', INK, 2.6)
    ear_r = paint('Near ear', oval(100, 61, 17, 25), SKIN, INK, 2.6)
    ear_fold = line('Ear fold', '#C9814B', 2.1, (101, 64), (99, 57, 105, 55, 105, 59))
    chin = paint('Warm cheek', path((25, 71), (29, 86, 44, 88, 65, 88),
                 (80, 88, 91, 85, 99, 77), (96, 90, 83, 93, 66, 93),
                 (45, 94, 29, 91, 25, 82), (25, 71)), '#E7A468')
    hair = paint('Swept chestnut hair', path((22, 63), (19, 54, 15, 48, 16, 39),
                 (16, 31, 19, 25, 24, 22), (20, 19, 23, 16, 28, 14),
                 (36, 10, 45, 9, 53, 11), (62, 5, 75, 6, 81, 13),
                 (87, 10, 96, 14, 99, 22), (108, 25, 110, 37, 106, 48),
                 (100, 47, 96, 55, 97, 67), (94, 69, 91, 65, 90, 60),
                 (88, 53, 89, 44, 84, 39), (80, 33, 76, 33, 70, 36),
                 (59, 42, 47, 49, 32, 43), (27, 41, 24, 50, 25, 62),
                 (25, 65, 23, 66, 22, 63)), HAIR, '#E8AB69', 2.1)
    wave = paint('Broad sculpted wave', path((23, 31), (29, 20, 42, 18, 53, 21),
                 (61, 23, 66, 24, 74, 20), (66, 29, 58, 31, 50, 28),
                 (40, 24, 31, 26, 23, 31)), '#885037')
    hair_light = line('Ridge light', '#A76A46', 2.3, (61, 15), (67, 11, 74, 13, 77, 17))
    far_brow = line('Far eyebrow', HAIR, 4.8, (32, 55), (37, 52, 42, 54, 47, 56))
    near_brow = line('Raised eyebrow', HAIR, 5.3, (66, 53), (73, 51, 78, 46, 85, 47))
    near_brow = group('Lift the eyebrow', [near_brow], anchor=[75, 50],
                      position=keys((0, [75, 50]), (32, [75, 50]), (43, [75, 47]),
                                    (53, [75, 47]), (65, [75, 50]), (120, [75, 50])))
    nose = paint('Toy nose', path((56, 65), (57, 64, 58, 65, 59, 67), (62, 73),
                 (62, 75, 56, 76, 53, 74), (56, 65)), '#D79052')
    beard = line('Goatee', HAIR, 3.6, (49, 84), (49, 89, 52, 89, 57, 89),
                 (63, 89, 67, 89, 67, 83))
    moustache_l = line('Moustache left', HAIR, 3.3, (48, 81), (54, 80))
    moustache_r = line('Moustache right', HAIR, 3.3, (60, 80), (67, 80))
    head = group('Tilt and wink', [
        ear_l, face, chin, ear_r, ear_fold, hair, wave, hair_light,
        eye(40, 66, 13, 17), eye(76, 64, 16, 20, wink=True),
        far_brow, near_brow, nose, beard, moustache_l, moustache_r,
    ], anchor=[60, 89],
        rotation=keys((0, 0), (15, 2), (38, -7), (52, -7), (78, 2), (98, 0), (120, 0)),
        position=keys((0, [60, 89]), (15, [60, 90]), (38, [59, 88]), (52, [59, 88]),
                      (78, [60, 90]), (98, [60, 89]), (120, [60, 89])))
    return [cape, torso, shoulder, collar, collar_fold, head]


def tile(name, contour, shade, details, pivot, positions, rotations):
    # A second copy several units lower is the machined edge, drawn behind the top.
    lip = group('Metal side', [paint('Edge', contour, '#A56637', '#643B25', 2.5)],
                position=[0, 4.5])
    top = paint('Top', contour, shade, '#70432A', 2.5)
    return group(name, [lip, top, *details], anchor=pivot, position=keys(*positions),
                 rotation=keys(*rotations))


def share():
    left = path((25, 29), (60, 29), (60, 46),
                (60, 50, 64, 48, 67, 48), (79, 48, 80, 66, 67, 67),
                (63, 67, 60, 64, 60, 70), (60, 92), (25, 92),
                (20, 92, 18, 89, 18, 85), (18, 70), (18, 66, 21, 67, 24, 67),
                (37, 67, 37, 49, 25, 49), (21, 49, 18, 52, 18, 46),
                (18, 36), (18, 31, 20, 29, 25, 29))
    right = path((60, 29), (92, 29), (96, 29, 99, 31, 99, 36), (99, 46),
                 (99, 50, 102, 48, 105, 48), (119, 48, 119, 67, 105, 67),
                 (102, 67, 99, 65, 99, 70), (99, 85), (99, 90, 96, 92, 92, 92),
                 (60, 92), (60, 70), (60, 64, 63, 67, 67, 67),
                 (80, 66, 79, 48, 67, 48), (64, 48, 60, 50, 60, 46), (60, 29))
    left_detail = [line('Warm bevel', '#FFDE95', 2.8, (22, 43), (22, 37),
                        (22, 34, 24, 33, 28, 33), (54, 33))]
    right_detail = [
        line('Bright bevel', '#FFF0B8', 2.8, (65, 33), (90, 33), (93, 33, 95, 34, 95, 37)),
        line('Rounded tab edge', '#FFF0B8', 2.4, (104, 52), (109, 51, 111, 54, 111, 57)),
    ]
    a = tile('Amber part', left, '#EBA94E', left_detail, [44, 63],
             [(0, [39, 68]), (18, [37, 69]), (44, [44, 63]), (52, [45, 62]),
              (66, [44, 63]), (78, [44, 63]), (105, [39, 68]), (120, [39, 68])],
             [(0, -7), (18, -10), (44, 0), (52, 1), (66, 0), (78, 0), (105, -7), (120, -7)])
    b = tile('Champagne part', right, '#FAD084', right_detail, [82, 62],
             [(0, [88, 55]), (18, [89, 53]), (44, [82, 62]), (52, [83, 61]),
              (66, [82, 62]), (78, [82, 62]), (105, [88, 55]), (120, [88, 55])],
             [(0, 10), (18, 12), (44, 0), (52, 1), (66, 0), (78, 0), (105, 10), (120, 10)])
    flash = group('Click', [
        line('Short ray', '#E5A652', 3.2, (48, 21), (45, 17)),
        line('Long ray', '#FAD58B', 3.5, (56, 19), (55, 12))], anchor=[53, 26],
        scale=keys((0, [40, 40]), (40, [40, 40]), (50, [105, 105]),
                   (66, [120, 120]), (120, [120, 120])),
        opacity=keys((0, 0), (40, 0), (47, 100), (55, 100), (66, 0), (120, 0)))
    return [b, a, flash]


def vote():
    lid = paint('Gold lid', path((18, 66), (29, 49), (30, 47, 32, 46, 35, 46),
                (95, 46), (98, 46, 99, 47, 100, 49), (111, 65),
                (111, 69), (18, 69), (18, 66)), GOLD, INK, 2.8)
    slot = paint('Open slot', path((35, 60), (40, 54), (89, 54), (93, 60), (35, 60)),
                 '#3B2823', '#A66C40', 1.3)
    paper = paint('Ivory ballot', path((47, 14), (80, 14), (87, 21), (87, 57),
                  (87, 59, 86, 60, 84, 60), (47, 60), (45, 60, 44, 59, 44, 57),
                  (44, 17), (44, 15, 45, 14, 47, 14)), '#FFE5AD', '#754A31', 2.8)
    corner = paint('Folded corner', path((78, 15), (86, 23), (80, 23),
                   (78, 23, 78, 22, 78, 20), (78, 15)), '#DCA361')
    check = line('Brush check', '#543525', 6, (53, 36), (60, 43), (76, 27))
    ballot = group('Cast ballot', [paper, corner, check], anchor=[65, 54],
                   position=keys((0, [65, 53]), (18, [65, 49]), (43, [65, 72]),
                                 (57, [65, 81]), (70, [65, 80]), (98, [65, 53]), (120, [65, 53])),
                   rotation=keys((0, -9), (18, -14), (43, 2), (57, 4),
                                 (70, 4), (98, -9), (120, -9)))
    body = paint('Ballot box', path((21, 64), (107, 64), (104, 103),
                 (104, 108, 102, 111, 97, 111), (32, 111), (27, 111, 24, 108, 24, 104),
                 (21, 64)), '#AA683C', INK, 3.2)
    panel = paint('Enamel front', path((25, 69), (91, 69), (90, 104),
                  (90, 107, 88, 108, 85, 108), (33, 108),
                  (29, 108, 28, 106, 28, 103), (25, 69)), '#D8944C')
    relief = line('Inset brass line', '#F0B766', 2.4, (34, 98), (34, 102, 35, 103, 39, 103),
                  (61, 103))
    rim = paint('Front lip', path((22, 60), (107, 60), (111, 65), (111, 69),
                (111, 71, 109, 72, 107, 72), (22, 72), (19, 72, 17, 71, 17, 68),
                (17, 66), (22, 60)), '#E7A54F', INK, 2.6)
    rim_top = line('Polished lip', '#FFE1A1', 2.3, (24, 64), (103, 64))
    return [group('Box settles', [lid, slot, ballot, body, panel, relief, rim, rim_top], anchor=[64, 111],
                  position=keys((0, [64, 111]), (42, [64, 111]), (54, [64, 113]),
                                (64, [64, 110]), (78, [64, 111]), (120, [64, 111])))]


def animation(name, artwork):
    # Drawing coordinates are 128 square. Scale uniformly about their centre.
    ks = {'a': prop([64, 64, 0]), 'p': prop([256, 256, 0]),
          's': prop([400, 400, 100]), 'r': prop(0), 'o': prop(100)}
    layer = {'ty': 4, 'ind': 1, 'nm': name, 'ks': ks, 'ao': 0, 'ddd': 0,
             'shapes': list(reversed(artwork)), 'ip': 0, 'op': FRAMES, 'st': 0, 'sr': 1}
    return {'tgs': 1, 'v': '5.5.2', 'fr': FPS, 'ip': 0, 'op': FRAMES,
            'w': CANVAS, 'h': CANVAS, 'ddd': 0, 'nm': name, 'assets': [], 'layers': [layer]}


def profile_images(source, output):
    # Portrait framing uses the coordinates of the 1024-square handoff master.
    with Image.open(source) as original:
        if original.size != (1024, 1024) or original.mode != 'RGBA':
            raise ValueError('Expected the original 1024-square RGBA handoff artwork')
        portrait = original.crop((102, -46, 862, 714)).resize((640, 640), Image.Resampling.LANCZOS)
        subject = original.crop(original.getchannel('A').getbbox())
        subject.thumbnail((640, 326), Image.Resampling.LANCZOS)
    for name, size, art, position in [
        ('avatar', (640, 640), portrait, (0, 0)),
        ('description', (640, 360), subject, ((640 - subject.width) // 2 + 6, 17)),
    ]:
        canvas = Image.new('RGB', size, 'white')
        canvas.paste(art, position, art.getchannel('A'))
        canvas.save(output / f'{name}.jpg', quality=95, subsampling=0, optimize=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT)
    output = parser.parse_args().output
    emoji_dir = output / 'emoji'
    emoji_dir.mkdir(parents=True, exist_ok=True)
    profile_images(FIGURINE_SOURCE, output)
    for name, draw in [('figurine', figurine), ('share', share), ('vote', vote)]:
        data = json.dumps(animation(name, draw()), separators=(',', ':')).encode('ascii')
        with (emoji_dir / f'{name}.tgs').open('wb') as target:
            with gzip.GzipFile(filename='', fileobj=target, mode='wb', mtime=0) as compressed:
                compressed.write(data)


if __name__ == '__main__':
    main()
