"""Publish the approved puzzle artwork with absolute TON metadata URLs."""
import hashlib
import json
import shutil
import tempfile
from pathlib import Path

from edition import HANDLE, HOST, LIMIT, ROOT, document, install, write_json

EDITION = 'puzzle-01'
PUBLIC = f'{HOST}/nft/{EDITION}/'


def package(art, destination):
    records = json.loads((art / 'manifest.json').read_bytes())['items']
    if [r['number'] for r in records] != list(range(1, LIMIT + 1)):
        raise ValueError('Expected the complete, ordered collection.')
    for field in ('imageSha256', 'backgroundSha256', 'finishSha256'):
        if len({r[field] for r in records}) != LIMIT:
            raise ValueError(f'Repeated artwork in {field}.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        stage = Path(temp) / EDITION
        images = stage / 'images'
        images.mkdir(parents=True)
        files = {}

        def image(source, expected=None):
            target = images / source.name
            shutil.copyfile(source, target)
            digest = hashlib.sha256(target.read_bytes()).hexdigest()
            if expected is not None and digest != expected:
                raise ValueError(f'Artwork hash differs for {source.name}.')
            files['images/' + source.name] = digest
            return digest

        cover = image(art / 'collection.webp')
        collection = document(None, 'collection.webp', cover, False)
        collection.update(name='Durov Figurine Puzzle', image=PUBLIC + 'images/collection.webp',
                          description=collection['description'] + ' ' + HANDLE)
        collection['durov_parts']['artEdition'] = EDITION
        files['collection.json'] = write_json(stage / 'collection.json', collection)
        for record in records:
            n = record['number']
            filename = f'part-{n:04d}.webp'
            digest = image(art / 'images' / filename, record['imageSha256'])
            metadata = f'item-{n - 1}.json'
            raw = (art / 'metadata' / metadata).read_bytes()
            if hashlib.sha256(raw).hexdigest() != record['metadataSha256']:
                raise ValueError(f'Metadata hash differs for Part #{n}.')
            design = json.loads(raw)
            item = document(n - 1, filename, digest, False)
            item.update(name=design['name'], attributes=design['attributes'],
                        image=PUBLIC + 'images/' + filename, description=item['description'] + ' ' + HANDLE)
            item['durov_parts']['artEdition'] = EDITION
            files[metadata] = write_json(stage / metadata, item)
        write_json(stage / 'manifest.json', {
            'artEdition': EDITION, 'network': '-239', 'editionLimit': LIMIT,
            'collectionUri': HOST + '/nft/collection.json', 'itemBaseUri': HOST + '/nft/', 'files': files,
        })
        install(stage, destination)


def publish_governance(art):
    base = art.parent / 'governance-11'
    with tempfile.TemporaryDirectory(dir=art.parent) as temp:
        stage = Path(temp) / base.name
        stage.mkdir()
        collection = json.loads((art / 'collection.json').read_bytes())
        manifest = json.loads((art / 'manifest.json').read_bytes())
        assert hashlib.sha256((art / 'collection.json').read_bytes()).hexdigest() == manifest['files']['collection.json']
        collection['description'] = ('The Durov Figurine is a Telegram gift shared through 1,000 numbered NFTs. '
            'Each Part gives one vote and 0.1% of net sale proceeds. A holder of 11 or more Parts can start a vote. '
            'Co-owners can keep the gift, sell it, or upgrade and sell it. An option needs 501 votes. '
            'The custodian carries out the decision in Telegram. ' + HANDLE)
        collection['durov_parts']['governance']['minProposerParts'] = 11
        manifest['filesBaseUri'] = HOST + '/nft/'
        manifest['imageBaseUri'] = PUBLIC + 'images/'
        manifest['files'] = {EDITION + '/' + key if key.startswith('images/') else key: sha
                             for key, sha in manifest['files'].items()}
        manifest['files']['collection.json'] = write_json(stage / 'collection.json', collection)
        write_json(stage / 'manifest.json', manifest)
        if base.exists():
            for name in ('collection.json', 'manifest.json'):
                if (base / name).read_bytes() != (stage / name).read_bytes():
                    raise ValueError(f'Published {name} differs from the release.')
        else:
            stage.rename(base)


if __name__ == '__main__':
    package(ROOT / 'output/nft-concepts/puzzle-collection-individual', ROOT / 'var/mainnet-nft' / EDITION)
    publish_governance(ROOT / 'var/mainnet-nft' / EDITION)
    print(f'{EDITION}: {LIMIT} verified mainnet cards')
