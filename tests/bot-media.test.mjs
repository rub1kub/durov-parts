import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {gzipSync} from 'node:zlib';
import config from '../config/release.json' with {type: 'json'};
import {installBotMedia} from '../scripts/bot-branding.mjs';
import {botCopy, botHandler} from '../server/bot.mjs';
import {decorateReply, emojiRoles, readReplyIcons, roleEmoji, sendReply} from '../server/bot-media.mjs';
import {openStore} from '../server/store.mjs';
import {telegram, TelegramError} from '../server/telegram.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'durov-bot-media-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(join(dir, 'emoji'));
  for (const name of emojiRoles) {
    writeFileSync(join(dir, 'emoji', name + '.tgs'), gzipSync(JSON.stringify({
      nm: name, w: 512, h: 512, fr: 60, ip: 0, op: 120, layers: [{ty: 4}]
    })));
  }
  writeFileSync(join(dir, 'avatar.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return {dir, file: join(dir, 'data', 'telegram-media.json')};
}

function api() {
  const calls = [];
  let pack;
  async function send(method, body = {}) {
    calls.push([method, body]);
    switch (method) {
      case 'getMe': return {username: config.botUsername, id: 10};
      case 'getStickerSet':
        if (!pack || body.name !== pack.name) throw new TelegramError('missing', 400, 0, 'set-missing');
        return pack;
      case 'createNewStickerSet': {
        assert.ok(body instanceof FormData);
        const inputs = JSON.parse(body.get('stickers'));
        assert.equal(inputs.length, 3);
        assert.equal(body.get('sticker_type'), 'custom_emoji');
        const name = body.get('name');
        assert.ok(name.endsWith('_by_' + config.botUsername.toLowerCase()) && name.length <= 64);
        const stickers = inputs.map((input, i) => {
          const role = emojiRoles[i];
          assert.equal(input.format, 'animated');
          assert.deepEqual(input.emoji_list, [roleEmoji[role]]);
          if (input.sticker === 'attach://' + role) assert.equal(body.get(role).name, role + '.tgs');
          else {
            assert.equal(input.sticker, 'file-' + role);
            assert.equal(body.get(role), null);
          }
          return {type: 'custom_emoji', is_animated: true, is_video: false, set_name: name,
            custom_emoji_id: String(i + 1), file_unique_id: role, file_id: 'file-' + role, emoji: roleEmoji[role]};
        });
        pack = {name, sticker_type: 'custom_emoji', stickers: stickers.reverse()};
        return true;
      }
      case 'getCustomEmojiStickers':
        assert.deepEqual(body.custom_emoji_ids, pack.stickers.map(sticker => sticker.custom_emoji_id));
        return pack.stickers.toReversed().map(sticker => ({...sticker}));
      case 'setMyProfilePhoto':
        assert.deepEqual(JSON.parse(body.get('photo')), {type: 'static', photo: 'attach://avatar'});
        assert.equal(body.get('avatar').type, 'image/jpeg');
        return true;
      default: assert.fail('Unexpected method ' + method);
    }
  }
  return {calls, send, count: method => calls.filter(([name]) => name === method).length};
}

test('media preview is local and repeat installations reuse verified animated IDs and the avatar', async t => {
  const files = fixture(t), remote = api();
  assert.equal((await installBotMedia({...files, send: remote.send})).animatedRoles, 3);
  assert.deepEqual(remote.calls, []);
  assert.equal(readReplyIcons(files.file), null);
  const args = {...files, apply: true, ownerId: '41', send: remote.send};
  assert.equal((await installBotMedia(args)).avatar, 'applied');
  assert.equal(remote.calls.find(([name]) => name === 'createNewStickerSet')[1].get('user_id'), '41');
  assert.equal((await installBotMedia({...args, ownerId: ''})).avatar, 'already applied');
  assert.equal(remote.count('createNewStickerSet'), 1);
  assert.equal(remote.count('setMyProfilePhoto'), 1);
  assert.equal(remote.count('getCustomEmojiStickers'), 2);
  const roles = readReplyIcons(files.file);
  assert.deepEqual(Object.fromEntries(emojiRoles.map(role => [role, roles[role].id])), {figurine: '1', share: '2', vote: '3'});
  const saved = JSON.parse(readFileSync(files.file));
  assert.equal(saved.avatar.status, 'applied');
  assert.ok(!('user_id' in saved) && !('ownerId' in saved));
  saved.pack.format = 'static';
  writeFileSync(files.file, JSON.stringify(saved));
  assert.equal(readReplyIcons(files.file), null);
});

test('changing only the JPEG or only one TGS uploads only the changed media', async t => {
  const files = fixture(t), remote = api();
  const args = {...files, apply: true, ownerId: '', send: remote.send};
  await installBotMedia(args);
  writeFileSync(join(files.dir, 'avatar.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]));
  await installBotMedia(args);
  assert.equal(remote.count('setMyProfilePhoto'), 2);
  assert.equal(remote.count('createNewStickerSet'), 1);
  writeFileSync(join(files.dir, 'emoji', 'vote.tgs'), gzipSync(JSON.stringify({
    nm: 'new vote', w: 512, h: 512, fr: 60, ip: 0, op: 60, layers: [{ty: 4}]
  })));
  await installBotMedia(args);
  assert.equal(remote.count('setMyProfilePhoto'), 2);
  const packs = remote.calls.filter(([name]) => name === 'createNewStickerSet').map(([, data]) => data.get('name'));
  assert.equal(new Set(packs).size, 2);
  const latest = remote.calls.filter(([name]) => name === 'createNewStickerSet').at(-1)[1];
  assert.deepEqual(JSON.parse(latest.get('stickers')).map(x => x.sticker), ['file-figurine', 'file-share', 'attach://vote']);
});

test('invalid assets or the wrong bot prevent uploads and a failed set lookup prevents set creation', async t => {
  const files = fixture(t), remote = api();
  const wrongBot = async method => { assert.equal(method, 'getMe'); return {username: 'unrelated'}; };
  await assert.rejects(installBotMedia({...files, apply: true, send: wrongBot}), /does not match/);
  const error = new TelegramError('invalid request', 400);
  const failedLookup = (method, data) => {
    if (method === 'getStickerSet') throw error;
    return remote.send(method, data);
  };
  await assert.rejects(installBotMedia({...files, apply: true, send: failedLookup}), caught => caught === error);
  assert.deepEqual(remote.calls.map(([method]) => method), ['getMe', 'setMyProfilePhoto']);
  writeFileSync(join(files.dir, 'emoji', 'vote.tgs'), 'invalid');
  const invalid = api();
  await assert.rejects(installBotMedia({...files, apply: true, send: invalid.send}), /Invalid animated TGS for vote/);
  assert.equal(invalid.calls.length, 0);
});

test('avatar is saved before bot ownership is rejected and reused when a human owner is supplied', async t => {
  const files = fixture(t), remote = api();
  const send = (method, data) => {
    if (method === 'createNewStickerSet') {
      assert.equal(data.get('user_id'), '10');
      throw new TelegramError('rejected', 400, 0, 'owner');
    }
    return remote.send(method, data);
  };
  await assert.rejects(installBotMedia({...files, apply: true, ownerId: '', send}), /BOT_STICKER_OWNER_ID/);
  assert.deepEqual(remote.calls.map(([method]) => method), ['getMe', 'setMyProfilePhoto', 'getStickerSet']);
  assert.equal(JSON.parse(readFileSync(files.file)).avatar.status, 'applied');
  assert.equal(readReplyIcons(files.file), null);
  const result = await installBotMedia({...files, apply: true, ownerId: '41', send: remote.send});
  assert.equal(result.avatar, 'already applied');
  assert.ok(readReplyIcons(files.file));
  assert.equal(remote.count('setMyProfilePhoto'), 1);
});

test('lost creation responses are reconciled by name and lost avatar responses never cause blind reuploads', async t => {
  const files = fixture(t), remote = api();
  const send = async (method, data) => {
    const result = await remote.send(method, data);
    if (['createNewStickerSet', 'setMyProfilePhoto'].includes(method)) throw Error('response lost');
    return result;
  };
  const args = {...files, apply: true, ownerId: '', send};
  await assert.rejects(installBotMedia(args), /response lost/);
  assert.equal(JSON.parse(readFileSync(files.file)).avatar.status, 'pending');
  assert.equal(readReplyIcons(files.file), null);
  await assert.rejects(installBotMedia(args), /result is unknown/);
  assert.equal(remote.count('getStickerSet'), 0);
  assert.equal((await installBotMedia({...args, pendingAvatar: 'confirm'})).avatar, 'confirmed by operator');
  assert.ok(readReplyIcons(files.file));
  assert.equal((await installBotMedia(args)).avatar, 'already applied');
  assert.equal(remote.count('createNewStickerSet'), 1);
  assert.equal(remote.count('setMyProfilePhoto'), 1);
});

test('a second installer cannot enter during upload and a definite avatar rejection allows a retry', async t => {
  const files = fixture(t), remote = api();
  const args = {...files, apply: true, ownerId: '', send: remote.send};
  const rejecting = async (method, data) => {
    if (method === 'setMyProfilePhoto') {
      await assert.rejects(installBotMedia(args), /holds the lock/);
      throw new TelegramError('flood wait', 429, 10);
    }
    return remote.send(method, data);
  };
  await assert.rejects(installBotMedia({...args, send: rejecting}), error => error.code === 429);
  assert.equal(remote.count('getStickerSet'), 0);
  assert.equal((await installBotMedia(args)).avatar, 'applied');
  assert.equal(remote.count('createNewStickerSet'), 1);
});

test('incomplete, mixed-format or mismatched readbacks never activate new emoji IDs', async t => {
  for (const change of [
    row => { row.is_animated = false; }, row => { row.is_video = true; },
    row => { row.type = 'regular'; }, row => { row.file_unique_id = 'wrong'; },
    row => { row.emoji = '🍎'; }, row => { row.custom_emoji_id = '9'; }, row => { row.set_name = 'unrelated'; }
  ]) {
    const files = fixture(t), remote = api();
    const send = async (method, data) => {
      const result = await remote.send(method, data);
      if (method === 'getCustomEmojiStickers') change(result[0]);
      return result;
    };
    await assert.rejects(installBotMedia({...files, apply: true, ownerId: '', send}), /confirm all three/);
    assert.equal(readReplyIcons(files.file), null);
    assert.equal(remote.count('setMyProfilePhoto'), 1);
  }
});

const icons = Object.fromEntries(emojiRoles.map((role, i) => [role, {id: String(i + 1), emoji: roleEmoji[role]}]));
const style = {roles: ['share', 'vote'], buttonRole: 'vote', chatType: 'private'};
const plain = {text: 'Первый 🧑‍🚀 абзац\n\nSecond paragraph', chat_id: 11,
  reply_markup: {inline_keyboard: [[{text: 'Open App', web_app: {url: 'https://example.test/'}}]]}};

test('entities cover full Unicode fallback emoji in UTF-16 and only decorate supported contexts', () => {
  for (const chatType of ['private', 'group', 'supergroup']) {
    const decorated = decorateReply(plain, {...style, chatType}, icons);
    assert.deepEqual(decorated.entities.map(e => [e.type, e.offset, e.length, decorated.text.slice(e.offset, e.offset + e.length)]), [
      ['custom_emoji', 0, 2, '🧩'], ['custom_emoji', ('🧩 Первый 🧑‍🚀 абзац\n\n').length, 3, '🗳️']
    ]);
    assert.deepEqual(decorated.reply_markup.inline_keyboard[0][0], {...plain.reply_markup.inline_keyboard[0][0], icon_custom_emoji_id: '3'});
  }
  for (const chatType of ['channel', 'inline', 'business', undefined]) {
    assert.equal(decorateReply(plain, {...style, chatType}, icons), plain);
  }
  assert.equal(decorateReply(plain, style, null), plain);
});

test('only explicit decoration rejections get one plain reply and preserve the actionable button', async () => {
  for (const error of [new TelegramError('bad entity', 400), new TelegramError('restriction', 403, 0, 'emoji'),
    new TelegramError('blocked', 403), new TelegramError('wait', 429), new TelegramError('server', 500), Error('timeout')]) {
    const calls = [];
    const send = async (method, data) => {
      assert.equal(method, 'sendMessage');
      calls.push(data);
      if (calls.length === 1) throw error;
      return true;
    };
    const result = sendReply(send, plain, style, icons);
    if (error.code === 400 || error.kind === 'emoji') {
      assert.equal(await result, true);
      assert.deepEqual(calls, [decorateReply(plain, style, icons), plain]);
    } else {
      await assert.rejects(result, caught => caught === error);
      assert.equal(calls.length, 1);
    }
  }
});

test('private incoming commands localize menus, keep test referral routing, and retry only failed menu settings', async t => {
  const {dir} = fixture(t), db = openStore(dir);
  t.after(() => db.close());
  const calls = [];
  const send = async (method, data) => {
    calls.push([method, data]);
    if (method === 'setChatMenuButton' && calls.filter(([m]) => m === method).length === 1) throw Error('lost');
    return true;
  };
  const bot = botHandler(db, 'https://example.test', send, {network: '-3'}, () => icons);
  const update = (id, text, language = 'ru', type = 'private') => ({update_id: id, message: {
    from: {id: 11, language_code: language}, chat: {id: 11, type}, text
  }});
  await bot(update(1, '/start test_r_abcdefghijklmnop'));
  await bot(update(1, '/start test_r_abcdefghijklmnop'));
  await bot(update(2, '/help'));
  await bot(update(3, '/profile'));
  await bot(update(4, '/start', 'en'));
  await bot(update(5, '/start', 'en', 'channel'));
  const messages = calls.filter(([m]) => m === 'sendMessage').map(([, x]) => x);
  assert.equal(messages.length, 4);
  assert.equal(messages[0].reply_markup.inline_keyboard[0][0].url, 'https://t.me/' + config.botUsername + '?startapp=test_r_abcdefghijklmnop');
  assert.deepEqual(messages.map(x => x.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id), ['1', '3', '2', '1']);
  assert.equal(messages[1].reply_markup.inline_keyboard[0][0].text, 'Открыть приложение');
  assert.equal(messages[3].reply_markup.inline_keyboard[0][0].text, 'Open App');
  const menus = calls.filter(([m]) => m === 'setChatMenuButton').map(([, x]) => x.menu_button);
  assert.deepEqual(menus, [
    {type: 'web_app', text: botCopy.ru.open, web_app: {url: 'https://example.test/'}},
    {type: 'web_app', text: botCopy.ru.open, web_app: {url: 'https://example.test/'}}, {type: 'default'}
  ]);
});

test('the running bot picks up the verified sidecar and clears an unacknowledged Russian menu on switching to English', async t => {
  const files = fixture(t), db = openStore(files.dir), remote = api();
  t.after(() => db.close());
  const calls = [];
  const send = async (method, data) => {
    calls.push([method, data]);
    if (method === 'setChatMenuButton' && data.menu_button.type === 'web_app') throw Error('response lost');
    return true;
  };
  const bot = botHandler(db, 'https://example.test', send, {network: '-3'}, () => readReplyIcons(files.file));
  const update = (id, locale) => ({update_id: id, message: {from: {id: 11, language_code: locale},
    chat: {id: 11, type: 'private'}, text: '/start'}});
  await bot(update(1, 'ru'));
  await installBotMedia({...files, apply: true, ownerId: '', send: remote.send});
  await bot(update(2, 'en'));
  writeFileSync(files.file, '{');
  await bot(update(3, 'en'));
  const messages = calls.filter(([m]) => m === 'sendMessage').map(([, x]) => x);
  assert.equal(messages[0].entities, undefined);
  assert.deepEqual(messages[1].entities.map(e => e.custom_emoji_id), ['1', '2', '3']);
  assert.equal(messages[2].entities, undefined);
  assert.deepEqual(calls.filter(([m]) => m === 'setChatMenuButton').map(([, x]) => x.menu_button.type), ['web_app', 'default']);
});

test('Telegram multipart requests retain native boundaries and error messages redact upstream identifiers', async () => {
  const form = new FormData();
  form.set('avatar', new Blob(['image'], {type: 'image/jpeg'}), 'avatar.jpg');
  await telegram('setMyProfilePhoto', form, 'fixture', async (url, options) => {
    const request = new Request(url, options);
    assert.match(request.headers.get('content-type'), /^multipart\/form-data; boundary=/);
    assert.equal((await request.formData()).get('avatar').name, 'avatar.jpg');
    return Response.json({ok: true, result: true});
  });
  for (const [description, kind] of [['Bad Request: STICKERSET_INVALID', 'set-missing'],
    ['Bad Request: user_id_invalid', 'owner'], ['Forbidden: CUSTOM_EMOJI_NOT_ALLOWED', 'emoji']]) {
    await assert.rejects(telegram('getStickerSet', {}, 'fixture', async () =>
      Response.json({ok: false, error_code: 400, description}, {status: 400})),
    error => error.kind === kind && !error.message.includes(description));
  }
});
