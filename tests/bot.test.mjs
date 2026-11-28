import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {botCopy, botHandler, commandsFor} from '../server/bot.mjs';
import {createApp} from '../server/main.mjs';
import {getUser, openStore, register} from '../server/store.mjs';
import {telegram, TelegramError} from '../server/telegram.mjs';
import {configureBot} from '../scripts/bot-setup.mjs';

const origin = 'https://mini.example.test';
const now = 1800000000;
const tempDirectory = () => mkdtempSync(fileURLToPath(new URL('./.bot-test-', import.meta.url)));

function stores(t, count = 1) {
  const dir = tempDirectory();
  const connections = Array.from({length: count}, () => openStore(dir));
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return connections;
}

function plainBot(db, origin, send, settings) {
  return botHandler(db, origin, send, settings, () => null);
}

function captureReplies(replies) {
  return async (method, data) => {
    if (method === 'sendMessage') replies.push(data);
    return true;
  };
}

function message(updateId, text, user = 11) {
  return {update_id: updateId, message: {
    date: now + updateId, from: {id: user, first_name: 'Fixture'}, chat: {id: user, type: 'private'}, text
  }};
}

test('private start links open the app, preserve the first invitation and route to the profile', async t => {
  const [db] = stores(t);
  const replies = [];
  const bot = plainBot(db, origin, async (method, payload) => {
    assert.equal(method, 'sendMessage');
    replies.push(payload);
  });
  await bot(message(1, '/start'));
  assert.deepEqual(replies.at(-1).reply_markup.inline_keyboard, [
    [{text: 'Open App', web_app: {url: origin + '/'}}]
  ]);

  const referral = 'r_' + getUser(db, 11).code;
  await bot(message(2, '/start@DUROVPARTS_APP ' + referral, 12));
  await bot(message(3, '/start', 13));
  await bot(message(4, '/start r_' + getUser(db, 13).code, 12));
  await bot(message(5, '/start ' + referral));
  assert.equal(getUser(db, 12).referred_by, 11);
  assert.equal(getUser(db, 11).referred_by, null);
  for (const [id, command] of [[6, '/profile'], [7, '/start profile']]) {
    await bot(message(id, command));
    assert.equal(replies.at(-1).reply_markup.inline_keyboard[0][0].web_app.url, origin + '/?tab=profile');
    assert.ok(replies.at(-1).text.includes('https://t.me/durovparts_app?start=' + referral));
    assert.match(replies.at(-1).text, /80% of the fee/);
  }
  await bot(message(8, '/help'));
  assert.match(replies.at(-1).text, /0\.1%/);
  assert.match(replies.at(-1).text, /\/profile/);
  assert.doesNotMatch(JSON.stringify(replies), /\p{Script=Cyrillic}/u);
});

test('both bot profiles explain the sale of shares in one gift and give a support contact within Telegram limits', () => {
  for (const [language, supply, split, purchase] of [
    ['en','1,000',/we split/i,/buy|sell/i], ['ru','1 000',/мы разделили/i,/куп|прода[ёе]м/i]
  ]) {
    const {home, help, description, shortDescription} = botCopy[language];
    for (const text of [home, description, shortDescription]) {
      assert.match(text, /Telegram/i);
      assert.match(text, split); assert.match(text, purchase);
      assert.ok(text.includes(supply));
      assert.match(text, /NFT/);
    }
    for (const text of [home, description]) {
      assert.match(text, /0[.,]1%/);
      assert.match(text, /one vote|один голос/i);
      assert.match(text, /net proceeds|чист[а-я]+ выручк/i);
    }
    for (const text of [description, shortDescription]) assert.match(text, /@rub1kub/);
    for (const text of [description, help]) assert.match(text, /\/support/);
    assert.match(help, /11 or more shares|11 долями/);
    assert.match(help, /501/);
    assert.match(help, /10 NFTs.+10 votes|10 NFT.+10 голосов/);
    assert.ok(description.length <= 512 && shortDescription.length <= 120);
  }
});

test('support opens the named Telegram contact in either language', async t => {
  const [db] = stores(t), replies = [];
  const bot = plainBot(db, origin, captureReplies(replies));
  for (const [id,language] of [[1,'en'],[2,'ru']]) {
    const update = message(id,'/support@durovparts_app'); update.message.from.language_code=language;
    await bot(update);
    assert.equal(replies.at(-1).text,botCopy[language].support);
    assert.deepEqual(replies.at(-1).reply_markup.inline_keyboard,[[{text:botCopy[language].contact,url:'https://t.me/rub1kub'}]]);
  }
});

test('start describes the gift in either language across release phases', async t => {
  const [db] = stores(t);
  const texts = [];
  const send = async (method, data) => { if (method === 'sendMessage') texts.push(data.text); return true; };
  const main = {network: '-239', partsCollection: null, depositedAt: null};
  const bot = plainBot(db, origin, send, main);
  let id = 0;
  for (const language of ['en', 'ru']) {
    const start = message(++id, '/start');
    start.message.from.language_code = language;
    await bot(start);
    assert.equal(texts.at(-1), botCopy[language].home);
    for (const command of ['/profile', '/start profile', '/help', '/start test']) {
      await bot(message(++id, command));
      assert.doesNotMatch(texts.at(-1),/sales have not|haven’t started|продажи.{0,24}не начались/i);
    }
  }
  for (const settings of [{...main, network: '-3'}, {...main, partsCollection: 'configured'}, {...main, depositedAt: 1}]) {
    await plainBot(db, origin, send, settings)(message(++id, '/start'));
    assert.equal(texts.at(-1), botCopy.ru.home);
  }
  db.prepare('INSERT INTO snapshot(id,data,updated) VALUES(1,?,?)').run(JSON.stringify({phase: 'primary'}), now);
  await bot(message(++id, '/start'));
  assert.equal(texts.at(-1), botCopy.ru.home);
});

test('private commands use Telegram language and keep the known language when the code is missing', async t => {
  const [db] = stores(t);
  const replies = [];
  const bot = plainBot(db, origin, captureReplies(replies));
  let id = 0;
  for (const [command, label] of [
    ['/start', 'Открыть приложение'], ['/profile', 'Открыть приложение'],
    ['/help', 'Открыть приложение']
  ]) {
    const update = message(++id, command);
    update.message.from.language_code = 'ru-RU';
    await bot(update);
    assert.match(replies.at(-1).text, /\p{Script=Cyrillic}/u);
    assert.equal(replies.at(-1).reply_markup.inline_keyboard[0][0].text, label);
  }
  await bot(message(++id, '/help'));
  assert.equal(replies.at(-1).text, botCopy.ru.help);
  assert.equal(getUser(db, 11).locale, 'ru');
  const english = message(++id, '/help');
  english.message.from.language_code = 'fr';
  await bot(english);
  assert.equal(replies.at(-1).text, botCopy.en.help);
  assert.equal(getUser(db, 11).locale, 'en');
});

test('only the test start link opens the test app, with a localized private button', async t => {
  const [db] = stores(t);
  const publicOrigin = 'https://durov.grampump.app';
  const replies = [];
  const bot = plainBot(db, publicOrigin, captureReplies(replies));
  let id = 0;
  for (const [locale, user, label, text] of [
    ['en', 11, 'Open test app', 'Test version of Durov Parts.'],
    ['ru-RU', 12, 'Открыть тестовую версию', 'Тестовая версия Durov Parts.']
  ]) {
    const update = message(++id, '/start test', user);
    update.message.from.language_code = locale;
    await bot(update);
    assert.equal(replies.at(-1).text, text);
    assert.deepEqual(replies.at(-1).reply_markup.inline_keyboard, [
      [{text: label, web_app: {url: publicOrigin + '/test/'}}]
    ]);
    assert.equal(getUser(db, user), undefined);
    await bot(message(++id, '/start', user));
    const code = getUser(db, user).code;
    for (const [command, path] of [
      ['/start', '/'], ['/help', '/'], ['/start unknown', '/'], ['/start test extra', '/'],
      ['/profile', '/?tab=profile'], ['/start profile', '/?tab=profile']
    ]) {
      await bot(message(++id, command, user));
      const rows = replies.at(-1).reply_markup.inline_keyboard;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].length, 1);
      assert.equal(rows[0][0].web_app.url, publicOrigin + path);
    }
    assert.equal(getUser(db, user).code, code);
  }

  const count = replies.length;
  await bot(message(++id, '/start@another_bot test', 13));
  const group = message(++id, '/start test', 13);
  group.message.chat.type = 'group';
  await bot(group);
  const forwarded = message(++id, '/start test', 13);
  forwarded.message.forward_origin = {type: 'hidden_user'};
  await bot(forwarded);
  assert.equal(replies.length, count);
  assert.equal(getUser(db, 13), undefined);
});

test('test invitations preserve the Telegram startapp payload and leave public attribution for the public app', async t => {
  const [db] = stores(t);
  const inviter = register(db, {id: 50, name: 'Fixture'});
  const payload = 'test_r_' + inviter.code;
  const replies = [];
  const bot = plainBot(db, origin, captureReplies(replies));
  let id = 0;
  for (const [user, language, label] of [[51, 'ru', 'Открыть тестовую версию'], [52, 'en', 'Open test app']]) {
    const update = message(++id, '/start ' + payload, user);
    update.message.from.language_code = language;
    const count = replies.length;
    await bot(update);
    await bot(update);
    assert.equal(replies.length, count + 1);
    assert.deepEqual(replies.at(-1).reply_markup.inline_keyboard, [
      [{text: label, url: 'https://t.me/durovparts_app?startapp=' + payload}]
    ]);
    assert.equal(getUser(db, user), undefined);
    assert.ok(db.prepare('SELECT 1 FROM bot_private_contacts WHERE user_id=?').get(user));
    await bot(message(++id, '/start r_' + inviter.code, user));
    assert.equal(getUser(db, user).referred_by, inviter.id);
  }
  for (const invalid of ['test_r_short', payload + '&bad', payload + ' extra']) {
    await bot(message(++id, '/start ' + invalid));
    assert.deepEqual(replies.at(-1).reply_markup.inline_keyboard, [
      [{text: 'Open App', web_app: {url: origin + '/'}}]
    ]);
  }
});

test('private contact history requires a user message and stays separate from Mini App registrations', async t => {
  const [db] = stores(t);
  const appOnly = register(db, {id: 30, name: 'Mini App fixture', languageCode: 'ru'});
  let replies = 0;
  const bot = plainBot(db, origin, async method => { if (method === 'sendMessage') replies++; return true; });
  const contacts = () => db.prepare('SELECT user_id,first_message_at FROM bot_private_contacts ORDER BY user_id')
    .all().map(c => [c.user_id, c.first_message_at]);
  const service = message(1, undefined, 30);
  service.message.write_access_allowed = {from_request: true};
  const group = message(2, 'hello', 30);
  group.message.chat.type = 'group';
  const wrongSender = message(3, 'hello', 30);
  wrongSender.message.chat.id = 99;
  const fromBot = message(4, 'hello', 30);
  fromBot.message.from.is_bot = true;
  const business = message(5, 'hello', 30);
  business.message.business_connection_id = 'fixture';
  for (const update of [service, group, wrongSender, fromBot, business]) await bot(update);
  assert.deepEqual(contacts(), []);

  const plain = message(8, 'hello', 31);
  await bot(plain);
  await bot(plain);
  await bot(message(7, 'earlier message', 31));
  const photo = message(9, undefined, 32);
  photo.message.photo = [{file_id: 'fixture'}];
  await bot(photo);
  assert.equal(replies, 0);
  assert.deepEqual(contacts(), [[31, now + 7], [32, now + 9]]);
  assert.equal(getUser(db, 31), undefined);
  assert.deepEqual(getUser(db, 30), appOnly);
  await bot(message(10, '/start test', 30));
  assert.equal(replies, 1);
  assert.deepEqual(contacts(), [[30, now + 10], [31, now + 7], [32, now + 9]]);
  assert.equal(getUser(db, 30).code, appOnly.code);
});

test('overlapping handlers and a restarted handler acknowledge a webhook update once', async t => {
  const [db, other] = stores(t, 2);
  let sent = 0, finish;
  const send = () => { sent++; return new Promise(resolve => { finish = resolve; }); };
  const first = plainBot(db, origin, send);
  const second = plainBot(other, origin, send);
  const update = message(1, '/start');
  const replies = [first(update), first(update), second(update)];
  assert.equal(sent, 1);
  finish();
  await Promise.all(replies);
  const contact = getUser(other, 11);
  assert.equal(contact.id, 11);
  await plainBot(other, origin, send)(update);
  assert.equal(sent, 1);
  assert.deepEqual(getUser(other, 11), contact);
});

test('API retries preserve the user record and an ambiguous reply is never replayed', async t => {
  const [db] = stores(t);
  let attempts = 0;
  const bot = plainBot(db, origin, async () => {
    attempts++;
    if (attempts === 1) throw new TelegramError('rate limited', 429);
  });
  const start = message(1, '/start');
  await assert.rejects(bot(start), TelegramError);
  const profile = message(2, '/profile');
  profile.message.from.first_name = 'Updated fixture';
  await bot(profile);
  await bot(start);
  assert.equal(getUser(db, 11).name, 'Updated fixture');
  assert.equal(attempts, 3);
  const lost = plainBot(db, origin, async () => { attempts++; throw Error('lost reply'); });
  await assert.rejects(lost(message(3, '/profile')), /lost reply/);
  await lost(message(3, '/profile'));
  assert.equal(attempts, 4);
});

test('the local webhook authenticates requests and a Telegram retry produces one reply', async () => {
  const dir = tempDirectory();
  let sent = 0;
  const {app, db} = createApp({dir, origin, webhookSecret: 'fixture', botSend: async () => { sent++; }});
  try {
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + app.address().port + '/telegram/webhook';
    async function post(key) {
      return fetch(url, {method: 'POST', headers: {
        'content-type': 'application/json', 'x-telegram-bot-api-secret-token': key
      }, body: JSON.stringify(message(1, '/start'))});
    }
    assert.equal((await post('wrong')).status, 403);
    assert.equal(getUser(db, 11), undefined);
    assert.equal((await post('fixture')).status, 200);
    assert.equal((await post('fixture')).status, 200);
    assert.equal(sent, 1);
    assert.equal(getUser(db, 11).id, 11);
  } finally {
    await new Promise(resolve => app.close(resolve));
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Bot API preserves retry intervals and removes upstream descriptions and URLs from errors', async () => {
  const reject = async () => Response.json({
    ok: false, error_code: 429, description: 'upstream detail', parameters: {retry_after: 9}
  }, {status: 429});
  await assert.rejects(telegram('sendMessage', {}, 'test', reject), error => {
    assert.ok(error instanceof TelegramError);
    assert.equal(error.code, 429);
    assert.equal(error.retryAfter, 9);
    assert.doesNotMatch(error.message, /upstream detail/);
    return true;
  });
  await assert.rejects(telegram('sendMessage', {}, 'test', async () => { throw Error('private URL'); }),
    error => !error.message.includes('private URL'));
});

function setupAPI({username = 'durovparts_app', url = ''} = {}) {
  const calls = [], commands = new Map(), descriptions = new Map(), short = new Map();
  let menu = {type: 'default'};
  async function send(method, data = {}) {
    calls.push({method, data});
    switch (method) {
      case 'getMe': return {username};
      case 'getWebhookInfo': return {url, pending_update_count: 0};
      case 'setWebhook': url = data.url; break;
      case 'setMyCommands': commands.set(data.language_code ?? '', data.commands); break;
      case 'getMyCommands': return commands.get(data.language_code ?? '') ?? [];
      case 'setMyDescription': descriptions.set(data.language_code ?? '', data.description); break;
      case 'getMyDescription': return {description: descriptions.get(data.language_code ?? '') ?? ''};
      case 'setMyShortDescription': short.set(data.language_code ?? '', data.short_description); break;
      case 'getMyShortDescription': return {short_description: short.get(data.language_code ?? '') ?? ''};
      case 'setChatMenuButton':
        menu = {...data.menu_button, web_app: {url: new URL(data.menu_button.web_app.url).href}};
        break;
      case 'getChatMenuButton': return menu;
    }
    return true;
  }
  return {calls, send};
}

test('setup publishes and verifies default English, EN and RU metadata and the default Open App menu', async () => {
  const {calls, send} = setupAPI();
  const request = async url => {
    assert.equal(url, origin + '/healthz');
    return Response.json({service: 'durov-parts', ok: true});
  };
  const report = await configureBot({origin: origin + '/', apply: true, secret: 'fixture', send, request});
  assert.ok(report.menu && report.webhook);
  assert.deepEqual(report.commands, ['start', 'profile', 'help', 'support']);
  for (const locale of [undefined, 'en', 'ru']) {
    const language = locale ?? 'en';
    const published = method => calls.find(c => c.method === method && c.data.language_code === locale)?.data;
    assert.equal(published('setMyName').name, 'Durov Parts');
    assert.equal(published('setMyDescription').description, botCopy[language].description);
    assert.equal(published('setMyShortDescription').short_description, botCopy[language].shortDescription);
    assert.deepEqual(published('setMyCommands').commands, commandsFor(language));
    assert.ok(published('getMyDescription') && published('getMyShortDescription') && published('getMyCommands'));
    const readback = report.locales[locale ?? 'default'];
    assert.ok(readback.description && readback.shortDescription && readback.commandsMatch);
    if (locale === 'ru') assert.equal(published('setMyCommands').commands[2].description, 'Как устроено владение');
    else assert.doesNotMatch(JSON.stringify(published('setMyCommands')), /\p{Script=Cyrillic}/u);
  }
  assert.equal(calls.find(c => c.method === 'setChatMenuButton').data.menu_button.text, 'Open App');
  const {data} = calls.find(c => c.method === 'setWebhook');
  assert.equal(data.url, origin + '/telegram/webhook');
  assert.equal(data.secret_token, 'fixture');
  assert.equal(data.drop_pending_updates, undefined);
  assert.deepEqual(data.allowed_updates, ['message', 'chat_join_request']);
  assert.deepEqual(commandsFor('en').map(c => c.command), report.commands);
});

test('setup leaves the bot alone on read-only checks and fails before a misdirected publication', async () => {
  const preview = setupAPI();
  await configureBot({origin, send: preview.send});
  assert.ok(preview.calls.every(c => c.method.startsWith('get')));
  for (const [remote, secret, service] of [
    [{username: 'another_bot'}, 'fixture', 'durov-parts'],
    [{url: origin + '/elsewhere'}, 'fixture', 'durov-parts'],
    [{}, '', 'durov-parts'], [{}, 'fixture', 'another-service']
  ]) {
    const api = setupAPI(remote);
    await assert.rejects(configureBot({
      origin, apply: true, secret, send: api.send, request: async () => Response.json({service})
    }));
    assert.ok(api.calls.every(c => c.method.startsWith('get')));
  }
});

test('setup fails when Telegram reads back a stale localized description', async () => {
  const api = setupAPI();
  async function send(method, data) {
    if (method === 'getMyShortDescription' && data?.language_code === 'ru') return {short_description: 'old'};
    return api.send(method, data);
  }
  await assert.rejects(configureBot({
    origin, send, secret: 'fixture', apply: true, request: async () => Response.json({service: 'durov-parts'})
  }), /did not confirm/);
});

test('setup matches the canonical root menu URL and rejects other app links', async () => {
  const api = setupAPI();
  for (const [url, expected] of [
    [origin, true], [origin + '/', true], [origin + '/other', false], [origin + '/?app=other', false],
    [origin + '/#other', false], ['https://other.example.test/', false], ['invalid URL', false]
  ]) {
    const send = (method, data) => method === 'getChatMenuButton'
      ? {type: 'web_app', text: 'Open App', web_app: {url}} : api.send(method, data);
    assert.equal((await configureBot({origin, send})).menu, expected, url);
  }
});

test('setup reads serially and repeats apply after a dropped webhook read', async () => {
  const api = setupAPI();
  let activeReads = 0, peakReads = 0, webhookReads = 0;
  async function send(method, data) {
    if (!method.startsWith('get')) return api.send(method, data);
    activeReads++;
    peakReads = Math.max(peakReads, activeReads);
    try {
      await Promise.resolve();
      if (method === 'getWebhookInfo' && ++webhookReads === 2) throw new Error('response lost');
      return await api.send(method, data);
    } finally {
      activeReads--;
    }
  }
  const request = async () => Response.json({service: 'durov-parts'});
  for (const appOrigin of [origin, origin + '/']) {
    const report = await configureBot({origin: appOrigin, apply: true, secret: 'fixture', send, request});
    assert.ok(report.webhook && report.menu);
  }
  assert.equal(peakReads, 1);
  assert.equal(webhookReads, 5);
  assert.equal(api.calls.filter(c => c.method === 'setWebhook').length, 2);
});

test('setup bounds read retries and surfaces rejected reads and failed writes immediately', async () => {
  for (const [target, error, expected] of [
    ['getWebhookInfo', new Error('response lost'), 2],
    ['getMyCommands', new TelegramError('unavailable', 503), 2],
    ['getMe', new TelegramError('unauthorized', 401), 1],
    ['setWebhook', new Error('response lost'), 1]
  ]) {
    const api = setupAPI();
    let attempts = 0;
    function send(method, data) {
      if (method !== target) return api.send(method, data);
      attempts++;
      throw error;
    }
    await assert.rejects(configureBot({
      origin, apply: true, secret: 'fixture', send, request: async () => Response.json({service: 'durov-parts'})
    }), caught => caught === error);
    assert.equal(attempts, expected, target);
  }
});
