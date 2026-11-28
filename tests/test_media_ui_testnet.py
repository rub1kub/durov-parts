import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageChops

from scripts import media, metadata, metadata_testnet


class UIStickerTests(unittest.TestCase):
    def test_input_pose_and_both_public_layers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            names = media.write_sticker_media(root)
            self.assertEqual(set(names), {'sticker-puzzle.webp', 'puzzle-ui.webp', 'sticker-layout.json'})
            published = (root / 'sticker-layout.json').read_bytes()
            self.assertEqual(published, (media.ROOT / 'config/sticker-layout.json').read_bytes())
            layout = json.loads(published)
            canvas = layout['canvas']['width'], layout['canvas']['height']
            with Image.open(root / 'puzzle-ui.webp') as im:
                self.assertEqual((im.mode, im.size), ('RGBA', canvas))
                plane = im.copy()
            with Image.open(root / 'sticker-puzzle.webp') as im:
                self.assertEqual((im.mode, im.size), ('RGBA', canvas))
                poster = im.copy()
            for img, low, high in ((plane, .10, .20), (poster, .35, .49)):
                alpha = img.getchannel('A')
                self.assertEqual(alpha.getextrema(), (0, 255))
                self.assertTrue(all(alpha.getpixel(p) == 0 for p in (
                    (0, 0), (0, img.height - 1), (img.width - 1, 0), (img.width - 1, img.height - 1))))
                coverage = sum(alpha.histogram()[128:]) / (img.width * img.height)
                self.assertTrue(low < coverage < high)
            x, y, w, h = media.layer_rect(layout['animation'], canvas)
            with Image.open(media.ROOT / media.LAYOUT['identitySource']['path']) as original:
                sticker = original.resize((w, h), media.LANCZOS)
            expected = plane.copy()
            expected.alpha_composite(sticker, (x, y))
            alpha = expected.getchannel('A')
            self.assertIsNone(ImageChops.difference(alpha, poster.getchannel('A')).getbbox())
            colors = ImageChops.difference(expected.convert('RGB'), poster.convert('RGB'))
            visible = alpha.point(lambda value: 255 if value else 0)
            self.assertIsNone(Image.composite(colors, Image.new('RGB', canvas), visible).getbbox())
            # The stone and boots in the lower band of the original sit on the solid gold face.
            band = round(h * .90)
            feet = sticker.getchannel('A').crop((0, band, w, h)).point(lambda v: 255 if v >= 128 else 0)
            surface = plane.getchannel('A').crop((x, y + band, x + w, y + h)).point(lambda v: 255 if v >= 250 else 0)
            self.assertIsNotNone(feet.getbbox())
            self.assertIsNone(ImageChops.subtract(feet, surface).getbbox())


class TestnetMediaTests(unittest.TestCase):
    def test_four_indices_cover_uris_test_rights_and_repeatability(self):
        with tempfile.TemporaryDirectory() as tmp:
            first, second = Path(tmp) / 'a', Path(tmp) / 'b'
            metadata_testnet.write_testnet_files(first, media.SAMPLES)
            metadata_testnet.write_testnet_files(second, reversed(media.SAMPLES))
            self.assertEqual(metadata.directory_hashes(first), metadata.directory_hashes(second))
            filenames = ['collection.json', 'original-collection.json', 'original.json']
            filenames += [f'item-{index}.json' for index in media.SAMPLES]
            for filename in filenames:
                record = json.loads((first / filename).read_bytes())
                self.assertTrue(record['image'].startswith(metadata_testnet.BASE_URI))
                image_file = first / record['image'][len(metadata_testnet.BASE_URI):]
                with Image.open(image_file) as image:
                    self.assertEqual((image.format, image.size), ('WEBP', (512, 512)))
                details = record['durov_parts']
                self.assertEqual(details['network'], '-3')
                self.assertIs(details['realGiftRights'], False)
                self.assertIn('testnet', record['description'].lower())
                self.assertEqual(media.digest(image_file), details['imageSha256'])
            for index in media.SAMPLES:
                record = json.loads((first / f'item-{index}.json').read_bytes())
                number = media.label(index)
                self.assertIn('Part ' + number, record['name'])
                self.assertEqual(record['durov_parts']['index'], index)
                self.assertEqual(record['durov_parts']['displayNumber'], number)
                self.assertEqual(record['durov_parts']['share'], {'numerator': 1, 'denominator': 1000})
                self.assertEqual(record['image'], metadata_testnet.BASE_URI + f'images/part-{number}.webp')


if __name__ == '__main__':
    unittest.main()
