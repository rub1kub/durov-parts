"""Generate the complete static TON testnet fixture at var/testnet-nft/."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image

if __package__:
    from . import media, metadata
else:
    import media
    import metadata

BASE_URI = 'https://durov.grampump.app/test/nft/'
V4_BASE_URI = BASE_URI + 'v4/'
BOT_EDITION = 'v4-art-1'
# The released manifest pins the original URL-to-image hash mapping for this edition.
LEGACY_MANIFEST_SHA256 = 'a5763c38c0cc111e5851c08948d9684f14b1b30dd1cf641abf8a39eb700d9a63'
SIZE = 512
V4_RIGHTS = (
    'This TON testnet collection simulates one regular, unupgraded Telegram gift. '
    'Each part represents 1/1000 (0.1%) of the simulated gift and gives its holder one vote per round. '
    'Holders can keep the gift, sell it as is, or upgrade it to a collectible and then sell it. '
    'A choice requires at least 501 of the 1,000 votes. After a simulated sale is funded, '
    'each part can be redeemed for its share of the net proceeds in test TON. '
    'These rights apply only within the testnet simulation.'
)
PART_RIGHTS = ('TON testnet fixture. One part represents a simulated 1/1000 (0.1%) share '
               'in a simulated Telegram gift. Its rights exist only within the test simulation.')


def testnet_document(name, description, image_file, image_hash, role):
    return {
        'name': name, 'description': description, 'image': BASE_URI + image_file,
        'durov_parts': {'network': '-3', 'status': 'testnet', 'role': role,
                        'realGiftRights': False, 'imageSha256': image_hash},
    }


def write_testnet_files(root, indices):
    """Use the same studio master, layout and caption code as the full PNG generator."""
    images = root / 'images'
    images.mkdir(parents=True)
    _, _, full, bounds = media.compose()
    clean = full.resize((SIZE, SIZE), media.LANCZOS)
    figure_bottom = round(bounds[3] * SIZE / full.height)
    face = media.font(round(media.LAYOUT['caption']['fontSizeNormalized'] * SIZE))
    clean.save(images / 'collection.webp', quality=82, method=4)
    with Image.open(media.ROOT / media.LAYOUT['identitySource']['path']) as original:
        original.resize((SIZE, SIZE), media.LANCZOS).save(images / 'original.webp', quality=86, method=4)

    originals_hash = media.digest(images / 'original.webp')
    common = (
        ('collection.json', 'Durov Parts · Testnet Collection', PART_RIGHTS,
         'images/collection.webp', media.digest(images / 'collection.webp'), 'parts_collection'),
        ('original-collection.json', 'Durov Parts · Testnet Originals',
         'Collection of simulated original NFTs for TON testnet custody tests. Test fixtures only.',
         'images/original.webp', originals_hash, 'original_collection'),
        ('original.json', 'Durov Figurine · Testnet Original',
         'Stand-in for a Telegram gift in TON testnet custody and transfer tests. Its rights apply only to the simulated gift.',
         'images/original.webp', originals_hash, 'original'),
    )
    for filename, name, description, image_file, image_hash, role in common:
        record = testnet_document(name, description, image_file, image_hash, role)
        (root / filename).write_bytes(metadata.json_bytes(record))

    for index in indices:
        number = media.label(index)
        filename = f'images/part-{number}.webp'
        # The scene is downsampled once; each distinct number is rasterized at 512 px.
        # The deployed pilot points to these exact, hash-pinned pre-attribution images.
        part = media.numbered_frame(clean, index, figure_bottom, face, branded=False)
        part.save(root / filename, quality=82, method=4)
        record = testnet_document(f'Durov Figurine · Part {number} (Testnet)', PART_RIGHTS,
                                  filename, media.digest(root / filename), 'part')
        record['durov_parts'].update(index=index, displayNumber=number, editionLimit=media.LIMIT,
                                     share=metadata.SHARE)
        (root / f'item-{index}.json').write_bytes(metadata.json_bytes(record))


def publish_legacy(stage, dest):
    # The two editions have independent manifests and share only the original image URLs.
    if not (dest / 'v4').is_dir() and not (dest / BOT_EDITION).is_dir():
        metadata.publish_bundle(stage, dest)
        return
    legacy_files = {name: digest for name, digest in metadata.directory_hashes(dest).items()
                    if not name.startswith(('v4/', BOT_EDITION + '/'))}
    if (dest.is_symlink() or (dest / 'manifest.json').is_symlink()
            or legacy_files != metadata.directory_hashes(stage)):
        raise ValueError(f'Каталог содержит другой экспорт: {dest}')


def write_v4_documents(stage, root, released_hashes):
    stage.mkdir()
    for index in [None, *range(media.LIMIT)]:
        if index is None:
            filename, image = 'collection.json', 'images/collection.webp'
            title, role = 'Durov Parts · V4 Testnet Collection', 'parts_collection'
        else:
            number = media.label(index)
            filename, image = f'item-{index}.json', f'images/part-{number}.webp'
            title, role = f'Durov Figurine · Part {number} (Testnet V4)', 'part'
        image_hash = released_hashes[image]
        if media.digest(root / image) != image_hash:
            raise ValueError(f'SHA-256 изображения расходится с предыдущим выпуском: {image}')
        record = testnet_document(title, V4_RIGHTS, image, image_hash, role)
        details = record['durov_parts']
        details.update(contractVersion=4, editionLimit=media.LIMIT, share=metadata.SHARE,
                       giftKind='regular_telegram_gift',
                       governance={'votesPerPartPerRound': 1, 'choices': ['keep', 'sell', 'upgrade_sell'],
                                   'threshold': 501})
        if index is not None:
            details.update(index=index, displayNumber=number)
        (stage / filename).write_bytes(metadata.json_bytes(record))


def build_v4(root):
    """Publish V4 JSON atomically beside its immutable predecessor and shared WebP files."""
    source = (root / 'manifest.json').read_bytes()
    if hashlib.sha256(source).hexdigest() != LEGACY_MANIFEST_SHA256:
        raise ValueError('SHA-256 манифеста предыдущего выпуска не совпал')
    dest = root / 'v4'
    with TemporaryDirectory(dir=root.parent) as temp:
        stage = Path(temp) / 'v4'
        write_v4_documents(stage, root, json.loads(source)['files'])
        manifest = {
            'schemaVersion': 1, 'network': '-3', 'mode': 'testnet', 'contractVersion': 4,
            'collectionUri': V4_BASE_URI + 'collection.json', 'itemBaseUri': V4_BASE_URI,
            'imageBaseUri': BASE_URI + 'images/', 'editionLimit': media.LIMIT,
            'sourceManifestSha256': LEGACY_MANIFEST_SHA256, 'files': metadata.directory_hashes(stage),
        }
        (stage / 'manifest.json').write_bytes(metadata.json_bytes(manifest))
        metadata.publish_bundle(stage, dest)
    return media.digest(dest / 'manifest.json')


def build_testnet(dest):
    media.verify_sources()
    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as temp:
        stage = Path(temp) / 'bundle'
        write_testnet_files(stage, range(media.LIMIT))
        manifest = {
            'schemaVersion': 1, 'network': '-3', 'mode': 'testnet', 'itemBaseUri': BASE_URI,
            'collectionUri': BASE_URI + 'collection.json', 'originalUri': BASE_URI + 'original.json',
            'originalCollectionUri': BASE_URI + 'original-collection.json',
            'editionLimit': media.LIMIT, 'size': SIZE, 'files': metadata.directory_hashes(stage),
            'layoutSha256': media.digest(media.ROOT / 'config/nft-layout.json'),
            'sourceSha256': media.SOURCE_SHA256, 'renderer': media.renderer_versions(),
        }
        (stage / 'manifest.json').write_bytes(metadata.json_bytes(manifest))
        publish_legacy(stage, dest)
    return media.digest(dest / 'manifest.json')


def build_bot_edition(root):
    """Publish an independent V4 artwork edition without changing existing item URLs."""
    media.verify_sources()
    source = root / 'v4'
    previous = json.loads((source / 'manifest.json').read_bytes())
    if previous['contractVersion'] != 4 or previous['sourceManifestSha256'] != LEGACY_MANIFEST_SHA256:
        raise ValueError('Ожидается манифест действующей тестовой коллекции V4')
    uri = BASE_URI + BOT_EDITION + '/'
    dest = root / BOT_EDITION
    _, _, full, bounds = media.compose()
    scene = full.resize((SIZE, SIZE), media.LANCZOS)
    floor = round(bounds[3] * SIZE / full.height)
    face = media.font(round(media.LAYOUT['caption']['fontSizeNormalized'] * SIZE))
    with TemporaryDirectory(dir=root.parent) as temp:
        stage = Path(temp) / BOT_EDITION
        (stage / 'images').mkdir(parents=True)
        for index in [None, *range(media.LIMIT)]:
            filename = 'collection.json' if index is None else f'item-{index}.json'
            original = source / filename
            if media.digest(original) != previous['files'][filename]:
                raise ValueError(f'Изменился исходный документ V4: {filename}')
            record = json.loads(original.read_bytes())
            record['external_url'] = media.BOT_URL
            if index is not None:
                image = f'images/part-{media.label(index)}.webp'
                media.numbered_frame(scene, index, floor, face).save(stage / image, quality=88, method=4)
                record['image'] = uri + image
                record['durov_parts']['imageSha256'] = media.digest(stage / image)
            (stage / filename).write_bytes(metadata.json_bytes(record))
        manifest = {'schemaVersion': 1, 'network': '-3', 'contractVersion': 4, 'mode': 'testnet',
                    'editionLimit': media.LIMIT, 'collectionUri': uri + 'collection.json',
                    'itemBaseUri': uri, 'external_url': media.BOT_URL, 'sourceManifestSha256': media.digest(source / 'manifest.json'),
                    'footerSha256': media.digest(media.ROOT / 'config/nft-footer.json'), 'files': metadata.directory_hashes(stage)}
        (stage / 'manifest.json').write_bytes(metadata.json_bytes(manifest))
        metadata.publish_bundle(stage, dest)
    return media.digest(dest / 'manifest.json')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dest', type=Path, default=media.ROOT / 'var/testnet-nft')
    edition = parser.add_mutually_exclusive_group()
    edition.add_argument('--v4', action='store_true',
                        help='Собрать V4 JSON в <dest>/v4 из ранее выпущенных изображений в <dest>/images')
    edition.add_argument('--bot-covers', action='store_true', help='Собрать V4 с именем Telegram-бота на каждой обложке')
    args = parser.parse_args()
    try:
        generator, output = build_testnet, args.dest
        if args.bot_covers:
            generator, output = build_bot_edition, args.dest / BOT_EDITION
        elif args.v4:
            generator, output = build_v4, args.dest / 'v4'
        digest = generator(args.dest)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    print(f'{output} · {media.LIMIT} testnet items · manifest SHA-256 {digest}')
