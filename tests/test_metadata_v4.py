import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import media, metadata, metadata_testnet as generator


class GiftV4MetadataTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name) / 'nft'
        images = self.root / 'images'
        images.mkdir(parents=True)
        files = {}
        for name in ['collection', *(f'part-{i:03}' for i in range(1, 1001))]:
            relative = f'images/{name}.webp'
            # Only the byte identity of the previously released files matters to V4.
            data = name.encode('ascii')
            (self.root / relative).write_bytes(data)
            files[relative] = hashlib.sha256(data).hexdigest()
        self.legacy_manifest = metadata.json_bytes({'files': files})
        (self.root / 'manifest.json').write_bytes(self.legacy_manifest)
        pin = hashlib.sha256(self.legacy_manifest).hexdigest()
        self.pin = patch.object(generator, 'LEGACY_MANIFEST_SHA256', pin)
        self.pin.start()
        self.addCleanup(self.pin.stop)

    def test_all_urls_hashes_rights_and_identical_retry(self):
        first = generator.build_v4(self.root)
        release = self.root / 'v4'
        manifest = json.loads((release / 'manifest.json').read_bytes())
        base = 'https://durov.grampump.app/test/nft/'
        self.assertEqual(manifest['itemBaseUri'], base + 'v4/')
        self.assertEqual(manifest['collectionUri'], base + 'v4/collection.json')
        self.assertEqual(manifest['imageBaseUri'], base + 'images/')
        self.assertEqual(manifest['sourceManifestSha256'], hashlib.sha256(self.legacy_manifest).hexdigest())
        expected = {'collection.json'} | {f'item-{i}.json' for i in range(1000)}
        self.assertEqual(set(manifest['files']), expected)
        self.assertEqual({entry.name for entry in release.iterdir()}, expected | {'manifest.json'})
        for index in [None, *range(1000)]:
            filename = 'collection.json' if index is None else f'item-{index}.json'
            raw = (release / filename).read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), manifest['files'][filename])
            doc = json.loads(raw)
            details = doc['durov_parts']
            number = None if index is None else f'{index + 1:03}'
            picture = 'images/collection.webp' if index is None else f'images/part-{number}.webp'
            self.assertEqual(doc['image'], base + picture)
            self.assertEqual(details['imageSha256'], media.digest(self.root / picture))
            self.assertEqual(details['contractVersion'], 4)
            self.assertIs(details['realGiftRights'], False)
            self.assertEqual(details['share'], {'numerator': 1, 'denominator': 1000})
            self.assertEqual(details['governance'], {'votesPerPartPerRound': 1, 'threshold': 501,
                                                   'choices': ['keep', 'sell', 'upgrade_sell']})
            self.assertEqual(details['giftKind'], 'regular_telegram_gift')
            for phrase in ('testnet', 'regular', '1/1000', 'one vote per round', 'sell it as is',
                           'upgrade it to a collectible', 'keep the gift'):
                self.assertIn(phrase, doc['description'])
            if index is not None:
                self.assertIn(f'Part {number} ', doc['name'])
                self.assertEqual((details['index'], details['displayNumber']), (index, number))
        self.assertEqual(first, generator.build_v4(self.root))
        self.assertEqual((self.root / 'manifest.json').read_bytes(), self.legacy_manifest)

    def test_refuses_changed_image_and_manifest_without_partial_release(self):
        (self.root / 'images' / 'part-1000.webp').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'part-1000.webp'):
            generator.build_v4(self.root)
        self.assertFalse((self.root / 'v4').exists())
        (self.root / 'manifest.json').write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'манифеста'):
            generator.build_v4(self.root)
        self.assertFalse((self.root / 'v4').exists())

    def test_legacy_retry_accepts_only_the_separate_v4_tree(self):
        stage = Path(self.scratch.name) / 'legacy'
        dest = Path(self.scratch.name) / 'published'
        for path in [stage, dest]:
            path.mkdir()
            (path / 'manifest.json').write_bytes(b'{}\n')
        (dest / 'v4').mkdir()
        (dest / 'v4' / 'collection.json').write_bytes(b'{}\n')
        generator.publish_legacy(stage, dest)
        (dest / 'unexpected-file').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'другой экспорт'):
            generator.publish_legacy(stage, dest)


if __name__ == '__main__':
    unittest.main()
