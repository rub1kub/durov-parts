"""Render the current public TEP-64 edition from the two approved studio masters."""
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import tempfile
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
HOST = 'https://durov.grampump.app'
EDITION = 'studio-01'
LIMIT = 1000
SIZE = 896
HANDLE = '@durovparts_app'
BOT = 'https://t.me/durovparts_app?startapp'
RIGHTS = ('The Durov Figurine is a Telegram gift shared through 1,000 numbered NFTs. '
          'Each Part carries one vote and represents one thousandth of the net proceeds if the gift is sold. '
          'Any holder can call a vote to keep the figurine, sell it, or upgrade it and then sell it. '
          'A choice needs at least 501 votes. The custodian carries out the decision in Telegram.')
ITEM = ('One of 1,000 equal parts of the Durov Figurine Telegram gift. '
        'This Part carries one vote and 0.1% of the net proceeds if the figurine is sold.')
TEST = 'Testnet edition. This NFT represents a simulated gift on TON testnet.'


@lru_cache
def plate(name):
    with Image.open(ROOT / f'assets/nft/studio-edition-{name}.png') as image:
        return image.convert('RGB').resize((SIZE, SIZE), Image.Resampling.LANCZOS)


@lru_cache
def font(size, weight):
    face = ImageFont.truetype(str(ROOT / 'assets/fonts/DMSans-Variable.ttf'), size)
    axes = face.get_variation_axes()
    face.set_variation_by_axes([weight if ax['name'] == b'Weight' else ax['default'] for ax in axes])
    return face


def draw_cover(index, path):
    cover = plate('collection' if index is None else 'item').copy()
    draw = ImageDraw.Draw(cover)
    if index is None:
        draw.text((42, 58), 'TELEGRAM GIFT', font=font(23, 600), fill='#f1d0a1', anchor='ls')
        for row, y in [('Durov', 581), ('Parts', 648)]:
            draw.text((38, y), row, font=font(88, 620), fill='#fff4de', anchor='ls', stroke_width=0)
        draw.text((42, 699), 'Edition of 1,000', font=font(31, 450), fill='#eed7b4', anchor='ls')
        draw.text((42, 843), HANDLE, font=font(28, 500), fill='#f9ead3', anchor='ls')
    else:
        # A fixed paper band keeps the serial and handle legible at wallet tile sizes.
        draw.rectangle((0, 745, SIZE, SIZE), fill='#f3eee4')
        draw.text((42, 790), 'DUROV FIGURINE', font=font(21, 580), fill='#544d44', anchor='ls')
        draw.text((39, 854), f'Part {index + 1:03d}', font=font(65, 630), fill='#251f1a', anchor='ls')
        draw.text((SIZE - 42, 850), HANDLE, font=font(31, 500), fill='#423b33', anchor='rs')
    cover.save(path, 'WEBP', quality=88, method=4)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def render(args):
    index, folder = args
    image = 'collection.webp' if index is None else f'part-{index + 1:03d}.webp'
    return index, image, draw_cover(index, folder / image)


def write_json(path, document):
    data = (json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def document(index, image, digest, test):
    name = 'Durov Parts' if index is None else f'Durov Figurine · Part {index + 1:03d}'
    attributes = [{'trait_type': 'Edition size', 'value': str(LIMIT)}]
    if index is not None:
        attributes += [{'trait_type': 'Part', 'value': f'{index + 1:03d}'}, {'trait_type': 'Voting weight', 'value': '1 vote'}]
    extra = {'network': '-3' if test else '-239', 'editionLimit': LIMIT, 'artEdition': EDITION, 'imageSha256': digest,
             'contractVersion': 4, 'giftKind': 'regular_telegram_gift', 'role': 'parts_collection' if index is None else 'part',
             'governance': {'threshold': 501, 'votesPerPartPerRound': 1, 'choices': ['keep', 'sell', 'upgrade_sell']}}
    if index is not None:
        extra.update(index=index, displayNumber=f'{index + 1:03d}', share={'numerator': 1, 'denominator': LIMIT})
    if test:
        extra.update(status='testnet', realGiftRights=False)
    return {'name': name + (' (Testnet)' if test else ''), 'description': (TEST + ' ' if test else '') + (RIGHTS if index is None else ITEM),
            'image': f'{HOST}/nft/images/{image}?v={digest[:16]}', 'external_url': BOT + ('=test' if test else ''),
            'social_links': ['https://t.me/durovparts_app'], 'attributes': attributes, 'durov_parts': extra}


def install(stage, target):
    if target.exists():
        same = (target / 'manifest.json').read_bytes() == (stage / 'manifest.json').read_bytes()
        if not same:
            raise ValueError(f'Another art edition already exists in {target}. Choose a new edition explicitly.')
        manifest = json.loads((stage / 'manifest.json').read_text())
        for name, digest in manifest['files'].items():
            if hashlib.sha256((target / name).read_bytes()).hexdigest() != digest:
                raise ValueError(f'Existing artwork differs: {name}')
        return
    stage.rename(target)


def main():
    base = ROOT / 'var'
    base.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=base) as scratch:
        work = Path(scratch)
        production, pilot = work / 'mainnet-nft', work / EDITION
        images = production / 'images'
        images.mkdir(parents=True)
        pilot.mkdir()
        files, testfiles = {}, {}
        jobs = ((i, images) for i in (None, *range(LIMIT)))
        with ProcessPoolExecutor(max_workers=4) as pool:
            for index, image, sha in pool.map(render, jobs, chunksize=10):
                filename = 'collection.json' if index is None else f'item-{index}.json'
                files['images/' + image] = sha
                files[filename] = write_json(production / filename, document(index, image, sha, False))
                testfiles[filename] = write_json(pilot / filename, document(index, image, sha, True))
        for folder, network, uri, hashes in [(production, '-239', '/nft/', files), (pilot, '-3', '/test/nft/v4/', testfiles)]:
            write_json(folder / 'manifest.json', {'network': network, 'artEdition': EDITION, 'editionLimit': LIMIT,
                       'collectionUri': HOST + uri + 'collection.json', 'itemBaseUri': HOST + uri, 'files': hashes})
        install(production, base / 'mainnet-nft')
        install(pilot, base / 'testnet-nft' / EDITION)
    print(f'{EDITION}: {LIMIT} numbered items, two collections and their manifests')


if __name__ == '__main__':
    main()
