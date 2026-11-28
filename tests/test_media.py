import base64
import binascii
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

from scripts import media, metadata


def synthetic_cid(data):
    # Raw CIDv1 for in-memory testnet fixtures. No network request or mint.
    raw = b'\x01\x55\x12\x20' + hashlib.sha256(data).digest()
    return 'b' + base64.b32encode(raw).decode().lower().rstrip('=')


def raw_address(name):
    return '0:' + hashlib.sha256(('testnet fixture ' + name).encode()).hexdigest()


def friendly_address(raw, test_only):
    wc, account = raw.split(':')
    payload = bytes([0x11 | (0x80 if test_only else 0), int(wc) & 255]) + bytes.fromhex(account)
    crc = binascii.crc_hqx(payload, 0).to_bytes(2, 'big')
    return base64.urlsafe_b64encode(payload + crc).decode()


class ArtworkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root = Path(cls.temp.name)
        cls.bundle = cls.root / 'preview'
        cls.manifest = metadata.export('preview', reversed(media.SAMPLES), cls.bundle)

    def test_archive_identity_studio_alpha_and_index(self):
        media.verify_sources()
        with Image.open(media.ROOT / metadata.SOURCE_FILE) as original:
            self.assertEqual(original.size, (1024, 1024))
            self.assertEqual(original.getchannel('A').getbbox(), (181, 24, 991, 1023))
        layer = media.LAYOUT['figure']
        with Image.open(media.ROOT / layer['path']) as master:
            alpha = master.getchannel('A')
            self.assertTrue(any(alpha.histogram()[1:-1]))
            self.assertEqual(media.alpha_bbox(master, layer), (225, 27, 1181, 1235))
            self.assertEqual(alpha.point(lambda v: 255 if v >= 8 else 0).getbbox(), (226, 27, 1179, 1233))
        self.assertEqual(len({media.label(i) for i in range(1000)}), 1000)
        self.assertEqual([media.label(i) for i in media.SAMPLES], ['001', '017', '500', '1000'])
        for bad in [(-1,), (1000,), (True,), (1.0,), (1, 1), ()]:
            with self.subTest(indices=bad), self.assertRaises(ValueError):
                media.selected_indices(bad)

    def test_full_composition_caption_margins_and_native_previews(self):
        c = media.LAYOUT
        with Image.open(media.ROOT / c['background']['path']) as base:
            clean = base.convert('RGBA').resize((2048, 2048), Image.Resampling.LANCZOS)
        with Image.open(media.ROOT / c['figure']['path']) as studio:
            visible = studio.getchannel('A').point(lambda v: 255 if v >= 4 else 0)
            figure = studio.crop(visible.getbbox())
        slot = c['figure']['slotNormalized']
        scale = min(2048 * slot['width'] / figure.width, 2048 * slot['height'] / figure.height)
        fw, fh = round(figure.width * scale), round(figure.height * scale)
        x = round(2048 * (slot['x'] + slot['width'] / 2) - fw / 2)
        y = round(2048 * (slot['y'] + slot['height'] / 2) - fh / 2)
        self.assertTrue(0 < x < x + fw < 2048 and 0 < y < y + fh < 2048)
        clean.alpha_composite(figure.resize((fw, fh), Image.Resampling.LANCZOS), (x, y))
        clean = clean.convert('RGB')
        face = ImageFont.truetype(str(media.ROOT / c['caption']['fontPath']),
                                  round(c['caption']['fontSizeNormalized'] * 2048),
                                  layout_engine=ImageFont.Layout.BASIC)
        face.set_variation_by_name('Medium')
        footer = media.FOOTER
        inset = round(footer['insetNormalized'] * 2048)
        baseline = round(footer['baselineNormalized'] * 2048)
        handle_face = ImageFont.truetype(str(media.ROOT / c['caption']['fontPath']),
                                         round(footer['handleSizeNormalized'] * 2048), layout_engine=ImageFont.Layout.BASIC)
        handle_face.set_variation_by_name('Medium')
        for i in media.SAMPLES:
            with self.subTest(index=i):
                number = media.label(i)
                assets = self.bundle / 'media'
                expected = clean.copy()
                draw = ImageDraw.Draw(expected)
                draw.text((inset, baseline), 'Part ' + number, anchor='ls', font=face, fill=c['caption']['fill'])
                draw.text((2048 - inset, baseline), '@durovparts_app', anchor='rs', font=handle_face, fill=footer['handleFill'])
                with Image.open(assets / f'part-{number}.png') as full:
                    self.assertEqual((full.format, full.size), ('PNG', (2048, 2048)))
                    self.assertIsNone(ImageChops.difference(expected, full).getbbox())
                    l, t, r, b = ImageChops.difference(clean, full).getbbox()
                    self.assertGreater(t, y + fh)
                    self.assertLess(abs((l + r) / 2 - 1024), 6)
                    self.assertTrue(0 < l < r < 2048 and t < b < 2048)
                    for n in (160, 240, 320):
                        path = assets / f'part-{number}-{n}.webp'
                        with Image.open(path) as thumb:
                            self.assertEqual((thumb.format, thumb.size), ('WEBP', (n, n)))
                        buf = io.BytesIO()
                        full.resize((n, n), Image.Resampling.LANCZOS).save(buf, format='WEBP', quality=86)
                        self.assertEqual(buf.getvalue(), path.read_bytes())

    def test_preview_links_hashes_and_absent_release_claims(self):
        hashes = metadata.directory_hashes(self.bundle)
        del hashes['manifest.json']
        self.assertEqual(self.manifest['files'], hashes)
        self.assertEqual(self.manifest['mode'], 'preview')
        with Image.open(self.bundle / 'favicon.ico') as icon:
            self.assertEqual(icon.format, 'ICO')
            self.assertEqual(icon.ico.sizes(), {(16, 16), (32, 32), (48, 48)})
        for row in self.manifest['items']:
            obj = json.loads((self.bundle / 'metadata' / row['individualContent']).read_bytes())
            number = row['displayNumber']
            self.assertEqual(obj['name'], f'Durov Figurine · Part {number}')
            self.assertEqual(obj['external_url'], 'https://t.me/durovparts_app')
            self.assertEqual(obj['durov_parts']['status'], 'preview')
            self.assertNotIn('original', obj['durov_parts'])
            self.assertNotIn('image', obj)
            self.assertEqual(base64.b64decode(obj['image_data'], validate=True),
                             (self.bundle / 'media' / f'part-{number}-320.webp').read_bytes())
            self.assertIn(f'href="media/part-{number}.png"', (self.bundle / 'index.html').read_text())

    def test_default_generator_poster_icons_and_sheet(self):
        dest = self.root / 'app'
        media.build(media.SAMPLES, dest)
        media.comparison_sheet(media.SAMPLES, dest, self.root / 'comparison.png')
        _, trimmed, clean, _ = media.compose()
        for name, size in (('icon-192.png', 192), ('icon-512.png', 512), ('gift.webp', 720)):
            with Image.open(dest / name) as im:
                self.assertEqual(im.size, (size, size))
                if name.endswith('.png'):
                    icon = Image.new('RGB', (size, size), '#f4ecdf')
                    thumb = trimmed.copy()
                    thumb.thumbnail((round(size * .77), round(size * .85)), media.LANCZOS)
                    icon.paste(thumb, ((size - thumb.width) // 2, (size - thumb.height) // 2), thumb)
                    self.assertIsNone(ImageChops.difference(icon, im).getbbox())
        output = io.BytesIO()
        clean.resize((720, 720), media.LANCZOS).save(output, format='WEBP', quality=88)
        self.assertEqual(output.getvalue(), (dest / 'gift.webp').read_bytes())
        self.assertEqual(json.loads((dest / 'gift-animation.json').read_bytes())['op'], 179)
        damaged = dest / 'part-017-160.webp'
        damaged.write_bytes(damaged.read_bytes()[:-1])
        with self.assertRaisesRegex(ValueError, 'Контрольная сумма'):
            media.comparison_sheet(media.SAMPLES, dest, self.root / 'damaged.png')


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.release, self.facts, self.terms = [self.root / n for n in ('release.json', 'facts.json', 'terms.txt')]
        terms = b'Testnet terms fixture.\n'
        self.terms.write_bytes(terms)
        original, collection, parts, vault = [raw_address(n) for n in ('original', 'collection', 'parts', 'vault')]
        self.config = {
            'network': '-3', 'limit': 1000, 'original': original, 'originalCollection': collection,
            'partsCollection': parts, 'depositedAt': '2026-01-01T00:00:00Z', 'version': 'testnet-fixture',
            'primaryPriceNano': '123', 'sold': 17,
        }
        self.inputs = {
            'vault': vault, 'gift': {'name': 'Test gift', 'number': 19, 'model': 'A', 'backdrop': 'B', 'symbol': 'C'},
            'mediaBaseUri': 'ipfs://' + synthetic_cid(b'fixture media'),
            'termsUri': 'ipfs://' + synthetic_cid(terms), 'termsSha256': hashlib.sha256(terms).hexdigest(),
            'verification': {
                'network': '-3', 'originalIndex': '7', 'original': original, 'originalCollection': collection,
                'collectionItemByIndex': friendly_address(original, True), 'owner': vault, 'masterchainSeqno': 123,
                'depositTxHash': hashlib.sha256(b'testnet transaction fixture').hexdigest(),
                'sourceSha256': media.SOURCE_SHA256[metadata.SOURCE_FILE],
            },
        }

    def inputs_to_disk(self):
        self.release.write_bytes(metadata.json_bytes(self.config))
        self.facts.write_bytes(metadata.json_bytes(self.inputs))

    def test_release_bundle_reproducible_and_retry_preserves_files(self):
        self.inputs_to_disk()
        first, second = self.root / 'first', self.root / 'second'
        args = self.release, self.facts, self.terms
        manifest = metadata.export('release', [999, 16], first, *args)
        metadata.export('release', [16, 999], second, *args)
        self.assertEqual(metadata.directory_hashes(first), metadata.directory_hashes(second))
        metadata.export('release', [16, 999], first, *args)
        hashes = metadata.directory_hashes(first)
        del hashes['manifest.json']
        self.assertEqual(hashes, manifest['files'])
        self.assertEqual([r['individualContent'] for r in manifest['items']], ['item-16.json', 'item-999.json'])
        path = first / 'metadata/item-999.json'
        obj = json.loads(path.read_bytes())
        fields = obj['durov_parts']
        self.assertEqual((fields['index'], fields['displayNumber']), (999, '1000'))
        self.assertEqual(fields['share'], {'numerator': 1, 'denominator': 1000})
        self.assertEqual(fields['terms']['sha256'], media.digest(first / 'terms.txt'))
        self.assertEqual(fields['source']['sha256'], media.digest(first / 'media/durov-figurine.png'))
        self.assertEqual(fields['original']['number'], 19)
        self.assertEqual(fields['original']['collection'], self.config['originalCollection'])
        self.assertEqual(fields['partsCollection'], self.config['partsCollection'])
        self.assertEqual(obj['image'], self.inputs['mediaBaseUri'] + '/part-1000.png')
        self.assertEqual(obj['content_type'], 'image/png')
        self.assertEqual([a['trait_type'] for a in obj['attributes']], ['Model', 'Backdrop', 'Symbol'])
        self.assertTrue(all(key not in path.read_text() for key in ('primaryPriceNano', '"sold"', '"owner"')))
        self.assertTrue((first / 'metadata/collection.json').is_file())
        path.write_bytes(b'already changed')
        with self.assertRaisesRegex(ValueError, 'другой экспорт'):
            metadata.export('release', [16, 999], first, *args)
        self.assertEqual(path.read_bytes(), b'already changed')

    def test_missing_or_contradictory_evidence_leaves_no_release(self):
        changes = [
            (self.config, 'original', None), (self.config, 'depositedAt', None),
            (self.config, 'partsCollection', None), (self.config, 'limit', 999),
            (self.config, 'depositedAt', '2026-01-01'), (self.inputs['gift'], 'model', ''),
            (self.inputs['gift'], 'number', False), (self.inputs['verification'], 'owner', self.config['original']),
            (self.inputs['verification'], 'collectionItemByIndex', self.config['partsCollection']),
            (self.inputs['verification'], 'network', '-239'), (self.inputs['verification'], 'depositTxHash', True),
            (self.inputs['verification'], 'masterchainSeqno', 0), (self.inputs['verification'], 'sourceSha256', '1' * 64),
            (self.inputs, 'termsSha256', '1' * 64), (self.inputs, 'mediaBaseUri', 'https://localhost/local'),
        ]
        for holder, field, bad in changes:
            with self.subTest(field=field, value=bad):
                old, holder[field] = holder[field], bad
                self.inputs_to_disk()
                dest = self.root / 'never-written'
                with self.assertRaises(ValueError):
                    metadata.export('release', [0], dest, self.release, self.facts, self.terms)
                self.assertFalse(dest.exists())
                holder[field] = old

    def test_address_checksum_test_flag_and_storage_uris(self):
        expected = self.config['original']
        friendly = friendly_address(expected, True)
        self.assertEqual(metadata.address(friendly, '-3', 'item'), expected)
        for addr in (friendly[:-2] + 'AA', '0:' + '0' * 64, 'absent'):
            with self.assertRaises(ValueError):
                metadata.address(addr, '-3', 'item')
        with self.assertRaises(ValueError):
            metadata.address(friendly, '-239', 'item')
        valid = self.inputs['mediaBaseUri']
        self.assertEqual(metadata.public_uri(valid + '/media', 'uri'), valid + '/media')
        for bad in ('file:///tmp/item', 'http://localhost/x', 'https://[::1]/x', 'https://10.0.0.2',
                    'https://127.1/x', 'https://224.0.0.1/x', 'https://local.test/x', 'https://example.com/x', 'ipfs://missing',
                    'ipfs://baaaaaaaa', 'https://user@localhost/x', 'https://localhost:80/file?key=value'):
            with self.subTest(uri=bad), self.assertRaises(ValueError):
                metadata.public_uri(bad, 'uri')


if __name__ == '__main__':
    unittest.main()
