import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import config from '../config/release.json' with {type: 'json'};
import {botCopy, commandsFor} from '../server/bot.mjs';
import {telegram, TelegramError} from '../server/telegram.mjs';

const locales = [{}, {language_code: 'en'}, {language_code: 'ru'}];

export async function configureBot({
  origin = process.env.ORIGIN, secret = process.env.WEBHOOK_SECRET,
  apply = false, send = telegram, request = fetch
} = {}) {
  let url;
  try { url = new URL(origin); } catch { /* handled below */ }
  if (!url || url.protocol !== 'https:' || url.href !== url.origin + '/') {
    throw new Error('The Mini App needs an HTTPS site origin');
  }
  const appOrigin = url.origin;
  const target = appOrigin + '/telegram/webhook';
  async function read(method, data) {
    try {
      return await send(method, data);
    } catch (error) {
      if (error instanceof TelegramError && (error.code < 500 || error.code >= 600)) throw error;
      await delay(250);
      return send(method, data);
    }
  }
  const me = await read('getMe');
  if (me.username?.toLowerCase() !== config.botUsername.toLowerCase()) {
    throw new Error('The bot username does not match the release configuration');
  }
  const previous = await read('getWebhookInfo');
  if (apply) {
    if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
      throw new Error('Set a valid WEBHOOK_SECRET');
    }
    if (previous.url && previous.url !== target) throw new Error('The bot already uses another webhook');
    const health = await request(appOrigin + '/healthz', {signal: AbortSignal.timeout(8000)});
    if (!health.ok || (await health.json()).service !== 'durov-parts') throw new Error('The Durov Parts service is unavailable');

    for (const locale of locales) {
      const language = locale.language_code ?? 'en';
      const copy = botCopy[language];
      await send('setMyName', {...locale, name: 'Durov Parts'});
      await send('setMyDescription', {...locale, description: copy.description});
      await send('setMyShortDescription', {...locale, short_description: copy.shortDescription});
      await send('setMyCommands', {...locale, commands: commandsFor(language)});
    }
    await send('setChatMenuButton', {menu_button: {type: 'web_app', text: botCopy.en.open, web_app: {url: appOrigin}}});
    await send('setWebhook', {url: target, secret_token: secret, allowed_updates: ['message', 'chat_join_request'], max_connections: 8});
  }
  const menu = await read('getChatMenuButton');
  const menuUrl = menu.web_app?.url;
  const webhook = apply ? await read('getWebhookInfo') : previous;
  const translations = {};
  for (const locale of locales) {
    const language = locale.language_code ?? 'en';
    const current = await read('getMyCommands', locale);
    const description = await read('getMyDescription', locale);
    const short = await read('getMyShortDescription', locale);
    const expected = commandsFor(language);
    translations[locale.language_code ?? 'default'] = {
      commands: current.map(c => c.command),
      commandsMatch: expected.length === current.length && expected.every(
        (c, i) => c.command === current[i].command && c.description === current[i].description
      ),
      description: description.description === botCopy[language].description,
      shortDescription: short.short_description === botCopy[language].shortDescription
    };
  }
  const report = {
    username: me.username, mainMiniApp: !!me.has_main_web_app,
    otherWebhook: !!webhook.url && webhook.url !== target, webhook: webhook.url === target,
    menu: menu.type === 'web_app' && menu.text === botCopy.en.open &&
      URL.canParse(menuUrl) && new URL(menuUrl).href === url.href,
    commands: translations.default.commands, locales: translations, pending: webhook.pending_update_count
  };
  if (apply && (!report.menu || !report.webhook || !Object.values(translations).every(
    profile => profile.commandsMatch && profile.description && profile.shortDescription
  ))) throw new Error('Telegram did not confirm the bot configuration');
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {username, ...report} = await configureBot({apply: process.argv.includes('--apply')});
  console.log(JSON.stringify(report));
  for (const [provider,url,headers] of [
    ['TonAPI','https://tonapi.io/v2/blockchain/masterchain-head',{Authorization:`Bearer ${process.env.TONAPI_KEY}`}],
    ['TON Center','https://toncenter.com/api/v2/getMasterchainInfo',{'X-API-Key':process.env.TONCENTER_API_KEY}]
  ]) {
    try { const r=await fetch(url,{headers,signal:AbortSignal.timeout(8000)}); const j=await r.json(); console.log(`${provider} HTTP ${r.status}, masterchain ${!!(j.seqno || j.result?.last?.seqno)}`); }
    catch { console.log(`${provider} unavailable`); }
  }
}
