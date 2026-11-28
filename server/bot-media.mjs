import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import config from '../config/release.json' with {type: 'json'};
import {dataDirectory} from './config.mjs';
import {TelegramError} from './telegram.mjs';

export const roleEmoji = Object.freeze({figurine: '🗿', share: '🧩', vote: '🗳️'});
export const emojiRoles = Object.keys(roleEmoji);
const directChats = new Set(['private', 'group', 'supergroup']);

export function mediaPath() {
  return resolve(process.env.BOT_MEDIA_CONFIG || resolve(dataDirectory(config), 'telegram-media.json'));
}

export function emojiMatches(emoji, role) {
  const base = roleEmoji[role].replace('\uFE0F', '');
  return emoji === base || emoji === base + '\uFE0F';
}

export function readReplyIcons(file = mediaPath()) {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.version !== 1 || state.bot !== config.botUsername.toLowerCase() || state.pack?.format !== 'animated') return null;
    const roles = state.pack.roles;
    const ids = new Set();
    for (const role of emojiRoles) {
      const entry = roles?.[role];
      if (typeof entry?.id !== 'string' || !entry.id || ids.has(entry.id) || !emojiMatches(entry.emoji, role)) return null;
      ids.add(entry.id);
    }
    return roles;
  } catch {
    return null;
  }
}

export function decorateReply(payload, {roles, buttonRole, chatType}, icons) {
  if (!directChats.has(chatType) || !icons) return payload;
  let text = '';
  const entities = [];
  for (const [i, paragraph] of payload.text.split('\n\n').entries()) {
    if (i) text += '\n\n';
    const icon = icons[roles[i]];
    if (icon) {
      // Telegram and JS strings both count UTF-16 code units, including variation selectors.
      entities.push({type: 'custom_emoji', offset: text.length, length: icon.emoji.length, custom_emoji_id: icon.id});
      text += icon.emoji + ' ';
    }
    text += paragraph;
  }
  const keyboard = payload.reply_markup.inline_keyboard.map(row => row.map(button => ({
    ...button, icon_custom_emoji_id: icons[buttonRole].id
  })));
  return {...payload, text, entities, reply_markup: {...payload.reply_markup, inline_keyboard: keyboard}};
}

export async function sendReply(send, plain, style, icons) {
  const decorated = decorateReply(plain, style, icons);
  try {
    return await send('sendMessage', decorated);
  } catch (error) {
    // Only a definite rejection can be followed by another send of the same reply.
    if (plain === decorated || !(error instanceof TelegramError) ||
        !(error.code === 400 || (error.code === 403 && error.kind === 'emoji'))) throw error;
    return send('sendMessage', plain);
  }
}
