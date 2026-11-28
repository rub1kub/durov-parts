"""Prepare a local preview or an immutable off-chain TEP-64 publication bundle.

The release config supplies network, limit, original, originalCollection,
partsCollection, depositedAt and version. The public facts JSON supplies vault,
mediaBaseUri, termsUri, termsSha256 and gift (name, number, model, backdrop, symbol).
Its verification object records network, masterchainSeqno, originalIndex, original,
originalCollection, collectionItemByIndex, owner, depositTxHash and sourceSha256.
Pass the exact UTF-8 terms separately with --terms.
"""
import argparse
import base64
import binascii
import hashlib
import ipaddress
import json
import re
import shutil
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

if __package__:
    from . import media
else:
    import media

RELEASE_FIELDS = ('network', 'limit', 'original', 'originalCollection', 'partsCollection',
                  'depositedAt', 'version')
GIFT_FIELDS = ('name', 'number', 'model', 'backdrop', 'symbol')
EVIDENCE_FIELDS = ('network', 'masterchainSeqno', 'originalIndex', 'original', 'originalCollection',
                   'collectionItemByIndex', 'owner', 'depositTxHash', 'sourceSha256')
SOURCE_FILE = media.LAYOUT['identitySource']['path']
SHARE = {'numerator': 1, 'denominator': media.LIMIT}


def json_bytes(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
            + '\n').encode('utf-8')


def read_json(path):
    obj = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(obj, dict):
        raise ValueError(f'Ожидается объект JSON в {path.name}')
    return obj


def check_fields(obj, names, group):
    if not isinstance(obj, dict):
        raise ValueError(f'Нужен объект {group}')
    missing = [name for name in names if obj.get(name) is None or obj[name] == '']
    if missing:
        raise ValueError(f'Отсутствуют поля {group}: {", ".join(missing)}')


def address(value, network, field):
    """Canonical raw TON address; a friendly checksum and its test-only flag matter."""
    if isinstance(value, str):
        raw = re.fullmatch(r'(-?\d{1,3}):([a-fA-F0-9]{64})', value, re.ASCII)
        if raw:
            wc, account = int(raw[1]), bytes.fromhex(raw[2])
            if -128 <= wc <= 127 and any(account):
                return f'{wc}:{account.hex()}'
        if re.fullmatch(r'[A-Za-z0-9+/_-]{48}', value):
            data = base64.b64decode(value, altchars=b'-_', validate=True)
            tag, account = data[0], data[2:34]
            crc = binascii.crc_hqx(data[:34], 0).to_bytes(2, 'big')
            if (tag & 0x7f in (0x11, 0x51) and data[34:] == crc and any(account)
                    and not (network == '-239' and tag & 0x80)):
                return f'{int.from_bytes(data[1:2], "big", signed=True)}:{account.hex()}'
    raise ValueError(f'Некорректный TON-адрес или сеть: {field}')


def valid_cid(value):
    # CIDv0 (base58btc SHA-256) and CIDv1 in canonical base32, including UnixFS directories.
    if re.fullmatch(r'Qm[1-9A-HJ-NP-Za-km-z]{44}', value):
        alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
        n = 0
        for c in value:
            n = n * 58 + alphabet.index(c)
        raw = n.to_bytes((n.bit_length() + 7) // 8, 'big')
        return len(raw) == 34 and raw[:2] == b'\x12\x20'
    if not re.fullmatch(r'b[a-z2-7]{8,512}', value):
        return False
    encoded = value[1:].upper()
    try:
        data = base64.b32decode(encoded + '=' * (-len(encoded) % 8))
    except ValueError:
        return False
    fields, n, shift = [], 0, 0
    for i, byte in enumerate(data):
        n |= (byte & 127) << shift
        if byte & 128:
            shift += 7
            continue
        fields.append(n)
        n, shift = 0, 0
        if len(fields) == 4:
            version, codec, _, length = fields
            return version == 1 and codec > 0 and length > 0 and len(data) - i - 1 == length
    return False


def public_uri(value, field):
    """Validate a permanent-style ASCII URI offline; availability is checked at publication."""
    if not isinstance(value, str) or not value.isascii() or re.search(r'[\x00-\x20\x7f\\]', value):
        raise ValueError(f'Нужен абсолютный ASCII URI: {field}')
    p = urlsplit(value)
    if (not p.netloc or p.username is not None or p.password is not None or p.query or p.fragment
            or any(segment in ('.', '..') for segment in p.path.split('/'))):
        raise ValueError(f'Нужен постоянный URI: {field}')
    if p.scheme == 'ipfs':
        if valid_cid(p.netloc):
            return value
    elif p.scheme == 'https':
        host = (p.hostname or '').lower().rstrip('.')
        try:
            port = p.port
        except ValueError:
            raise ValueError(f'Некорректный порт: {field}') from None
        try:
            ip = ipaddress.ip_address(host)
            valid_host = ip.is_global and not ip.is_multicast
        except ValueError:
            labels = host.split('.')
            reserved = ('localhost', 'local', 'internal', 'test', 'invalid', 'example',
                        'example.com', 'example.net', 'example.org', 'home.arpa')
            valid_host = (len(labels) > 1 and not labels[-1].isdigit()
                          and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', s)
                                  for s in labels)
                          and not any(host == s or host.endswith('.' + s) for s in reserved))
        if valid_host and (port is None or port > 0):
            return value
    raise ValueError(f'Нужен публичный HTTPS или IPFS URI: {field}')


def nonempty_text(value, field):
    if not isinstance(value, str) or not value.strip() or not value.isprintable():
        raise ValueError(f'Нужен текст: {field}')
    return value.strip()


def uint(value, field, maximum, minimum=0):
    if isinstance(value, str) and re.fullmatch('[0-9]+', value):
        value = int(value)
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f'Некорректное целое: {field}')
    return value


def sha256_hex(value, field):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-fA-F]{64}', value) or not int(value, 16):
        raise ValueError(f'Нужен 32-байтный хеш в hex: {field}')
    return value.lower()


def release_inputs(release_file, facts_file, terms_file):
    release = read_json(release_file or media.ROOT / 'config/release.json')
    check_fields(release, RELEASE_FIELDS, 'release')
    if not facts_file or not terms_file:
        raise ValueError('Для выпуска нужны --facts и --terms')
    facts = read_json(facts_file)
    check_fields(facts, ('gift', 'vault', 'mediaBaseUri', 'termsUri', 'termsSha256', 'verification'), 'facts')
    gift, observed = facts['gift'], facts['verification']
    check_fields(gift, GIFT_FIELDS, 'gift')
    check_fields(observed, EVIDENCE_FIELDS, 'verification')

    network = str(release['network'])
    if network not in ('-239', '-3') or str(observed['network']) != network:
        raise ValueError('Сеть release и verification должна совпадать (-239/-3)')
    if type(release['limit']) is not int or release['limit'] != media.LIMIT:
        raise ValueError(f'Предел выпуска должен быть {media.LIMIT}')
    version = nonempty_text(release['version'], 'version')
    dated = nonempty_text(release['depositedAt'], 'depositedAt')
    if datetime.fromisoformat(dated.replace('Z', '+00:00')).utcoffset() is None:
        raise ValueError('depositedAt требует дату и время депозита с часовым поясом')
    original = address(release['original'], network, 'original')
    collection = address(release['originalCollection'], network, 'originalCollection')
    parts = address(release['partsCollection'], network, 'partsCollection')
    vault = address(facts['vault'], network, 'vault')
    if len({original, collection, parts}) != 3 or vault in (original, collection):
        raise ValueError('Конфликт адресов оригинала, коллекций или хранилища')
    if release.get('vault') is not None and address(release['vault'], network, 'release.vault') != vault:
        raise ValueError('Адрес хранилища расходится с release')
    for key, expected in (('original', original), ('originalCollection', collection),
                          ('collectionItemByIndex', original), ('owner', vault)):
        if address(observed[key], network, f'verification.{key}') != expected:
            raise ValueError(f'Наблюдение блокчейна расходится с выпуском: {key}')
    source_hash = media.SOURCE_SHA256[SOURCE_FILE]
    if sha256_hex(observed['sourceSha256'], 'sourceSha256') != source_hash:
        raise ValueError('Хеш привязанного к подарку PNG расходится с архивом')

    terms_hash = sha256_hex(facts['termsSha256'], 'termsSha256')
    terms = terms_file.read_bytes()
    if not terms.decode('utf-8-sig').strip() or hashlib.sha256(terms).hexdigest() != terms_hash:
        raise ValueError('Текст условий пуст или не совпадает с termsSha256')
    uri = public_uri(facts['mediaBaseUri'], 'mediaBaseUri').rstrip('/') + '/'
    gift_info = {k: nonempty_text(gift[k], f'gift.{k}') for k in GIFT_FIELDS if k != 'number'}
    gift_info.update(number=uint(gift['number'], 'gift.number', 2**64 - 1, 1), address=original,
                     collection=collection,
                     index=str(uint(observed['originalIndex'], 'originalIndex', 2**256 - 1)))
    info = {
        'network': network, 'original': gift_info, 'vault': vault, 'partsCollection': parts,
        'terms': {'version': version, 'uri': public_uri(facts['termsUri'], 'termsUri'), 'sha256': terms_hash},
    }
    evidence = {
        'masterchainSeqno': uint(observed['masterchainSeqno'], 'masterchainSeqno', 2**32 - 1, 1),
        'depositTxHash': sha256_hex(observed['depositTxHash'], 'depositTxHash'), 'depositedAt': dated,
        'collectionItemByIndex': original, 'owner': vault, 'network': network,
        'originalCollection': collection, 'originalIndex': gift_info['index'], 'sourceSha256': source_hash,
    }
    return uri, info, evidence, terms


def metadata_document(index, asset_dir, hashes, media_uri, release_info):
    source_name = Path(SOURCE_FILE).name
    source = {'file': source_name, 'sha256': media.SOURCE_SHA256[SOURCE_FILE]}
    master = media.LAYOUT['figure']['path']
    details = {'editionLimit': media.LIMIT, 'share': SHARE, 'source': source,
               'studioMasterSha256': media.SOURCE_SHA256[master]}
    title = 'Durov Parts'
    rights = '1 part = 0.1% (1/1000) of the rights defined in the release terms.'
    cover = thumbnail = 'gift.webp'
    if index is not None:
        number = media.label(index)
        title = f'Durov Figurine · Part {number}'
        cover = f'part-{number}.png'
        thumbnail = f'part-{number}-{max(media.WIDTHS)}.webp'
        details.update(index=index, displayNumber=number)
    details['coverSha256'] = hashes['media/' + cover]
    obj = {'name': title, 'description': rights, 'external_url': media.BOT_URL, 'durov_parts': details}
    if release_info is None:
        details['status'] = 'preview'
        obj['description'] = 'Artwork preview. ' + rights
        obj['image_data'] = base64.b64encode((asset_dir / thumbnail).read_bytes()).decode('ascii')
        return obj

    details.update(release_info)
    source['uri'] = media_uri + source_name
    gift = release_info['original']
    obj['description'] = f"{gift['name']} #{gift['number']}. {rights}"
    obj['image'] = media_uri + cover
    obj['attributes'] = [
        {'trait_type': trait, 'value': gift[key]}
        for trait, key in (('Model', 'model'), ('Backdrop', 'backdrop'), ('Symbol', 'symbol'))
    ]
    if index is not None:
        obj.update(content_url=obj['image'], content_type='image/png')
        details['previews'] = []
        for size in media.WIDTHS:
            name = f'part-{number}-{size}.webp'
            details['previews'].append({'width': size, 'uri': media_uri + name,
                                        'sha256': hashes['media/' + name]})
    return obj


def gallery_html(indices):
    cards = []
    for index in indices:
        number = media.label(index)
        name = f'media/part-{number}'
        srcset = ', '.join(f'{name}-{n}.webp {n}w' for n in media.WIDTHS)
        cards.append(f'<a href="{name}.png"><img src="{name}-320.webp" srcset="{srcset}" '
                     f'sizes="(max-width: 640px) calc(100vw - 48px), 320px" width="320" height="320" '
                     f'alt="Durov Figurine · Part {number}"></a>')
    return """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="favicon.ico"><title>Durov Parts · Artwork gallery</title><style>
*{box-sizing:border-box}body{margin:0;background:#f7f5f0;color:#28221e;font:16px/1.5 system-ui,sans-serif}
main{max-width:1460px;margin:auto;padding:clamp(24px,4vw,64px)}
h1{font-size:clamp(32px,5vw,56px);font-weight:500;letter-spacing:-.035em;line-height:1.1;margin:0 0 10px}
p{margin:0 0 28px;color:#625951}section{display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}
a{display:block;color:inherit;text-decoration:none}a:focus-visible{outline:3px solid #77533b;outline-offset:5px}
img{display:block;width:100%;height:auto;border-radius:12px}
</style></head><body><main><h1>Durov Parts</h1><p>Artwork previews · 2048&nbsp;×&nbsp;2048</p>
<section aria-label="Numbered covers">""" + '\n'.join(cards) + '</section></main></body></html>\n'


def directory_hashes(root):
    return {p.relative_to(root).as_posix(): media.digest(p)
            for p in sorted(root.rglob('*')) if p.is_file()}


def publish_bundle(stage, dest):
    try:
        stage.rename(dest)
    except OSError:
        if not dest.is_dir():
            raise
        existing = dest / 'manifest.json'
        if (dest.is_symlink() or not existing.is_file() or existing.is_symlink()
                or existing.read_bytes() != (stage / 'manifest.json').read_bytes()
                or directory_hashes(stage) != directory_hashes(dest)):
            raise ValueError(f'Каталог содержит другой экспорт: {dest}') from None


def export(mode, indices, dest, release_file=None, facts_file=None, terms_file=None):
    """Stage an entire batch, then publish atomically. A byte-identical retry is harmless."""
    if mode not in ('check', 'release', 'preview'):
        raise ValueError('Неизвестный режим экспорта')
    indices = media.selected_indices(indices)
    media.verify_sources()
    uri, info, evidence, terms = '', None, None, None
    if mode != 'preview':
        uri, info, evidence, terms = release_inputs(release_file, facts_file, terms_file)
    if mode == 'check':
        return

    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as temp:
        stage = Path(temp) / 'bundle'
        assets, metadata = stage / 'media', stage / 'metadata'
        assets.mkdir(parents=True)
        metadata.mkdir()
        _, _, clean, bounds = media.compose()
        media.write_covers(indices, assets, clean, bounds[3])
        shutil.copyfile(media.ROOT / SOURCE_FILE, assets / Path(SOURCE_FILE).name)
        if terms is not None:
            (stage / 'terms.txt').write_bytes(terms)
        else:
            clean.resize((48, 48), media.LANCZOS).save(stage / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
            (stage / 'index.html').write_bytes(gallery_html(indices).encode('utf-8'))
        hashes = directory_hashes(stage)
        rows = []
        for index in [None, *indices]:
            name = 'collection.json' if index is None else f'item-{index}.json'
            payload = json_bytes(metadata_document(index, assets, hashes, uri, info))
            (metadata / name).write_bytes(payload)
            hashes['metadata/' + name] = hashlib.sha256(payload).hexdigest()
            if index is not None:
                rows.append({'index': index, 'displayNumber': media.label(index), 'individualContent': name})
        manifest = {'mode': mode, 'schemaVersion': 1, 'collectionContent': 'collection.json',
                    'items': rows, 'files': hashes, 'sourceSha256': media.SOURCE_SHA256,
                    'renderer': media.renderer_versions(), 'layoutSha256': media.digest(media.ROOT / 'config/nft-layout.json'),
                    'footerSha256': media.digest(media.ROOT / 'config/nft-footer.json'), 'external_url': media.BOT_URL}
        if evidence:
            manifest['verification'] = evidence
        (stage / 'manifest.json').write_bytes(json_bytes(manifest))
        publish_bundle(stage, dest)
        return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        'Формат --facts и порядок публикации описаны в output/nft/README.md. '
        'Индексы 0…999. По умолчанию строятся только 001, 017, 500, 1000.'))
    parser.add_argument('mode', choices=('preview', 'check', 'release'))
    parser.add_argument('--release', type=Path, default=media.ROOT / 'config/release.json', help='Конфигурация выпуска')
    parser.add_argument('--facts', type=Path, help='Проверенные публичные реквизиты и чтения блокчейна')
    parser.add_argument('--terms', type=Path, help='Фактический текст условий в UTF-8')
    parser.add_argument('--indices', nargs='+', type=int, default=media.SAMPLES)
    parser.add_argument('--dest', type=Path, help='Каталог пакета, по умолчанию output/nft/<режим>')
    args = parser.parse_args()
    dest = args.dest or media.ROOT / 'output/nft' / args.mode
    try:
        result = export(args.mode, args.indices, dest, args.release, args.facts, args.terms)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    if result is None:
        print('Входные данные выпуска согласованы.')
    else:
        print(f"{dest} · {len(result['items'])} NFT · manifest SHA-256 {media.digest(dest / 'manifest.json')}")


if __name__ == '__main__':
    main()
