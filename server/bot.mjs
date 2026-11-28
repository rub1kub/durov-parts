import config from '../config/release.json' with {type: 'json'};
import {readReplyIcons, sendReply} from './bot-media.mjs';
import {languageTag} from './errors.mjs';
import {telegram, TelegramError} from './telegram.mjs';
import {getUser, register, transact, unix} from './store.mjs';

const support = '@rub1kub';
export const botCopy = {
  en: {
    commands: {start: 'Open Durov Parts', profile: 'View your shares and wallet', help: 'How ownership works', support: 'Contact ' + support},
    description: 'We split one Telegram gift, the Durov Figurine, into 1,000 shares and sell each share as an NFT.\n\nBuy one share and you own 0.1% of the gift. Each share gives you one vote. Together, owners decide whether to keep the figurine, sell it, or upgrade it and then sell it. If it sells, owners split the net proceeds according to how many shares they own.\n\nSupport — ' + support + ' or /support.',
    shortDescription: 'We split the Durov Figurine Telegram gift into 1,000 NFT shares. Buy a share to co-own the gift. Support ' + support,
    open: 'Open App', openTest: 'Open test app',
    home: 'We split the Durov Figurine, a collectible Telegram gift, into 1,000 shares.\n\nYou can buy a share as an NFT. It gives you 0.1% ownership of the figurine and one vote.\n\nOwners vote on what happens to the gift. If it sells, you receive your share of the net proceeds.',
    support: 'Questions about a share, a purchase or an invitation? Message ' + support + ' on Telegram.',
    contact: 'Message ' + support,
    closed: 'Durov Parts sales have closed. Your NFTs and purchases are available in your profile. For refunds, message ' + support + '.',
    closedProfile: 'NFTs and purchases',
    test: 'Test version of Durov Parts.',
    help: 'One NFT share represents 0.1% of the figurine and carries one vote. If you own 10 NFTs, you have 10 votes.\n\n' +
      'A holder of 11 or more shares can open a vote to keep the gift, sell it whole, or upgrade it and sell it once Telegram enables upgrades. A decision needs 501 of the 1,000 votes. Without a majority, the custodian keeps the gift. The custodian carries out a sale in Telegram and co-owners split the net proceeds in proportion to their shares.\n\n' +
      '/profile — your wallet, shares and invite link\n/support — contact ' + support,
    profile: (link, share) => 'Open your profile to connect a TON wallet and see your shares.\n\nYour invite link\n' +
      link + '\nYou earn ' + share + ' of the fee the platform receives from each purchase by someone you invite.'
  },
  ru: {
    commands: {start: 'Открыть Durov Parts', profile: 'Мои доли и кошелёк', help: 'Как устроено владение', support: 'Написать ' + support},
    description: 'У нас есть коллекционный подарок Telegram «Фигурка Дурова». Мы разделили его на 1 000 долей и продаём каждую в виде NFT.\n\nКупив одну долю, вы владеете 0,1% фигурки и получаете один голос. Совладельцы решают, оставить фигурку, продать её или сначала улучшить, а затем продать. Если фигурку продадут, чистую выручку разделят пропорционально долям.\n\nПоддержка — ' + support + ' или /support.',
    shortDescription: 'Мы разделили подарок Telegram «Фигурка Дурова» на 1 000 NFT-долей. Купите долю и станьте совладельцем. Связь ' + support,
    open: 'Открыть приложение', openTest: 'Открыть тестовую версию',
    home: 'Мы разделили коллекционный подарок Telegram «Фигурка Дурова» на 1 000 долей.\n\nДолю можно купить в виде NFT. Она даёт вам 0,1% фигурки и один голос.\n\nСовладельцы голосуют, что делать с подарком. Если его продадут, вы получите свою часть чистой выручки.',
    support: 'Есть вопрос о долях, покупке или приглашениях? Напишите ' + support + ' в Telegram.',
    contact: 'Написать ' + support,
    closed: 'Продажи Durov Parts закрыты. Ваши NFT и покупки доступны в профиле. По возвратам пишите ' + support + '.',
    closedProfile: 'NFT и покупки',
    test: 'Тестовая версия Durov Parts.',
    help: 'Одна NFT-доля — это 0,1% фигурки и один голос. У владельца 10 NFT — 10 голосов.\n\n' +
      'Начать голосование можно с 11 долями. Можно сохранить подарок, продать его целиком или улучшить и продать, когда Telegram разрешит улучшение. Для решения нужен 501 голос из 1 000. Без большинства подарок остаётся у хранителя. Хранитель проводит продажу в Telegram, а совладельцы получают чистую выручку пропорционально своим долям.\n\n' +
      '/profile — ваши доли, кошелёк и ссылка для друзей\n/support — написать ' + support,
    profile: (link, share) => 'В профиле можно подключить TON-кошелёк и посмотреть свои доли.\n\nВаша ссылка для друзей\n' +
      link + '\nЗа покупку приглашённого вы получаете ' + share + ' от комиссии, которую платформа получила по этой сделке.'
  }
};

export function commandsFor(language) {
  return Object.entries(botCopy[language].commands).map(([command, description]) => ({command, description}));
}

const commands = new Set(Object.keys(botCopy.en.commands).map(command => '/' + command));
const botUrl = 'https://t.me/' + config.botUsername;
const testStart = /^test(?:_r_[a-zA-Z0-9_-]{16})?$/;
const sharePercent = Object.fromEntries(Object.keys(botCopy).map(language => [
  language, new Intl.NumberFormat(language, {style: 'percent', maximumFractionDigits: 2}).format(config.referralShareBps / 10000)
]));

// Service messages can carry the same private chat and sender as ordinary messages.
const contentFields = [
  'text', 'caption', 'photo', 'animation', 'audio', 'document', 'video', 'video_note', 'voice', 'sticker',
  'contact', 'location', 'venue', 'poll', 'dice', 'game', 'story', 'paid_media', 'checklist', 'live_photo'
];
function isPrivateUserMessage(message) {
  const id = message?.from?.id;
  return message?.chat?.type === 'private' && Number.isSafeInteger(id) && id > 0 &&
    message.chat.id === id && !message.from.is_bot && !message.sender_chat && !message.business_connection_id &&
    contentFields.some(field => message[field] != null);
}

function privateCommand(message) {
  if (message.forward_origin || typeof message.text !== 'string') return null;
  const [word, ...args] = message.text.trim().split(/\s+/);
  const [command, target, ...rest] = word.split('@');
  if (!commands.has(command) || rest.length ||
      (target !== undefined && target.toLowerCase() !== config.botUsername.toLowerCase())) return null;
  return {command, start: command === '/start' && args.length === 1 ? args[0] : null};
}

function reply(origin, user, command, start, test, retired) {
  const copy = botCopy[user.locale];
  if (command === '/support') {
    return ['sendMessage', {chat_id:user.id, text:copy.support, reply_markup:{inline_keyboard:[
      [{text:copy.contact, url:'https://t.me/' + support.slice(1)}]
    ]}}, {roles:['share'], buttonRole:'share', chatType:'private'}];
  }
  if (retired && !test) {
    return ['sendMessage', {chat_id:user.id, text:copy.closed, reply_markup:{inline_keyboard:[
      [{text:copy.closedProfile, web_app:{url:new URL('/?tab=profile',origin).href}}]
    ]}}, {roles:['share'], buttonRole:'share', chatType:'private'}];
  }
  const profile = command === '/profile' || start === 'profile';
  let text = copy.home, label = copy.open, path = '/';
  if (profile) {
    text = copy.profile(botUrl + '?start=r_' + user.code, sharePercent[user.locale]);
    path = '/?tab=profile';
  } else if (test) {
    text = copy.test;
    label = copy.openTest;
    path = '/test/';
  } else if (command === '/help') {
    text = copy.help;
  }
  const button = test && start !== 'test'
    ? {text: label, url: botUrl + '?startapp=' + start}
    : {text: label, web_app: {url: new URL(path, origin).href}};
  const roles = profile ? ['share'] : command === '/help' ? ['share', 'vote'] : test ? ['figurine'] : ['figurine', 'share', 'vote'];
  return ['sendMessage', {
    chat_id: user.id, text, reply_markup: {inline_keyboard: [[button]]},
    ...(profile && {link_preview_options: {is_disabled: true}})
  }, {roles, buttonRole: command === '/help' ? 'vote' : roles[0], chatType: 'private'}];
}

export function botHandler(db, origin, send = telegram, settings = null, readIcons = readReplyIcons, holderChat = null) {
  const running = new Map(), menus = new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS bot_reply_retries (
    update_id INTEGER PRIMARY KEY REFERENCES updates(id) ON DELETE CASCADE, retry_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bot_private_contacts (
    user_id INTEGER PRIMARY KEY, first_message_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bot_chat_menus (
    user_id INTEGER PRIMARY KEY, locale TEXT NOT NULL, applied TEXT NOT NULL DEFAULT 'en'
  )`);
  const recordContact = db.prepare(`INSERT INTO bot_private_contacts(user_id,first_message_at) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET first_message_at=excluded.first_message_at
    WHERE excluded.first_message_at < bot_private_contacts.first_message_at`);
  const recordUpdate = db.prepare('INSERT OR IGNORE INTO updates(id,created) VALUES(?,?)');
  const retry = db.prepare('SELECT retry_at FROM bot_reply_retries WHERE update_id=?');
  const takeRetry = db.prepare('DELETE FROM bot_reply_retries WHERE update_id=?');
  const scheduleRetry = db.prepare('INSERT INTO bot_reply_retries(update_id,retry_at) VALUES(?,?)');

  const desiredMenu = db.prepare(`INSERT INTO bot_chat_menus(user_id, locale) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET locale=excluded.locale WHERE locale<>excluded.locale`);
  const menuFor = db.prepare('SELECT locale,applied FROM bot_chat_menus WHERE user_id=?');
  const appliedMenu = db.prepare('UPDATE bot_chat_menus SET applied=? WHERE user_id=?');

  async function syncMenu(id) {
    if (menus.has(id)) return menus.get(id);
    const work = async () => {
      let menu;
      while ((menu = menuFor.get(id)) && menu.applied !== menu.locale) {
        try {
          const button = menu.locale === 'en' ? {type: 'default'} :
            {type: 'web_app', text: botCopy[menu.locale].open, web_app: {url: new URL('/', origin).href}};
          appliedMenu.run('', id); // A lost acknowledgement leaves the effective menu unknown.
          if (await send('setChatMenuButton', {chat_id: id, menu_button: button}) !== true) return;
        } catch { return; } // A later incoming command can retry the menu without resending the reply.
        appliedMenu.run(menu.locale, id);
      }
    };
    const pending = work().finally(() => menus.delete(id));
    menus.set(id, pending);
    return pending;
  }

  function applyUpdate(update) {
    // Commit the claim and local changes together before calling Telegram.
    const currentTime = unix();
    const fresh = recordUpdate.run(update.update_id, currentTime).changes > 0;
    if (!fresh) {
      const pending = retry.get(update.update_id);
      if (!pending) return;
      if (pending.retry_at > currentTime) throw new TelegramError('Telegram flood wait', 429, pending.retry_at - currentTime);
      takeRetry.run(update.update_id);
    }
    const msg = update.message;
    const privateMessage = isPrivateUserMessage(msg);
    if (fresh && msg?.chat?.type === 'private' && msg.chat.id === msg.from?.id && !msg.from?.is_bot &&
        (privateMessage || msg.write_access_allowed)) holderChat?.resumeDelivery(msg.chat.id);
    if (!privateMessage) return holderChat?.queueJoin(update.chat_join_request, update.update_id) ? ['holder-join'] : null;
    if (fresh) {
      const sentAt = Number.isSafeInteger(msg.date) && msg.date > 0 ? msg.date : currentTime;
      recordContact.run(msg.from.id, sentAt);
    }
    const parsed = privateCommand(msg);
    if (!parsed) return;
    const {command, start} = parsed;
    const {id, first_name: name, language_code: languageCode} = msg.from;
    const test = start !== null && testStart.test(start);
    let user;
    if (test) {
      // The test app owns attribution once Telegram signs the launch payload.
      const locale = typeof languageCode === 'string' && languageCode.trim()
        ? languageTag(languageCode) ?? 'en' : getUser(db, id)?.locale ?? menuFor.get(id)?.locale ?? 'en';
      user = {id, locale};
    } else {
      user = fresh ? register(db, {id, name, start, languageCode}) : getUser(db, id);
    }
    if (!user) return;
    if (fresh) desiredMenu.run(id, user.locale);
    return reply(origin, user, command, start, test, settings?.storefrontClosed);
  }

  async function handle(update) {
    const action = transact(db, () => applyUpdate(update));
    if (!action) return;
    try {
      const [method, data, style] = action;
      if (method === 'holder-join') {
        void holderChat.sync();
      } else if (method === 'sendMessage') {
        await sendReply(send, data, style, readIcons());
        await syncMenu(data.chat_id);
      } else {
        await send(method, data);
      }
    } catch (error) {
      if (error instanceof TelegramError) {
        if (error.code === 403 && action[0] === 'sendMessage') return;
        if ([401, 403, 429].includes(error.code)) {
          // Telegram explicitly rejected this request. A redelivery can safely retry it.
          scheduleRetry.run(update.update_id, unix() + error.retryAfter);
        }
      }
      // A transport failure may occur after delivery. Keep the original claim.
      throw error;
    }
  }

  return async update => {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return;
    if (!running.has(update.update_id)) {
      running.set(update.update_id, handle(update).finally(() => running.delete(update.update_id)));
    }
    return running.get(update.update_id);
  };
}
