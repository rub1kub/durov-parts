import {createHash, randomUUID} from 'node:crypto';
import {closeSync, fchownSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import config from '../config/release.json' with {type: 'json'};
import {emojiMatches, emojiRoles, mediaPath, roleEmoji} from '../server/bot-media.mjs';
import {root} from '../server/config.mjs';
import {telegram, TelegramError} from '../server/telegram.mjs';

const bot = config.botUsername.toLowerCase();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readAsset(dir, relative) {
  try { return readFileSync(join(dir, relative)); }
  catch { throw new Error('Cannot read assets/telegram/' + relative); }
}

function assets(dir) {
  const stickers = emojiRoles.map(role => {
    const bytes = readAsset(dir, 'emoji/' + role + '.tgs');
    try {
      const anim = JSON.parse(gunzipSync(bytes, {maxOutputLength: 8 * 1024 * 1024}));
      if (bytes.length > 65536 || anim.w !== 512 || anim.h !== 512 || anim.fr !== 60 ||
          !Number.isFinite(anim.ip) || !Number.isFinite(anim.op) || anim.op <= anim.ip ||
          anim.op - anim.ip > 3 * anim.fr || !Array.isArray(anim.layers) || !anim.layers.length) throw Error();
    } catch { throw new Error('Invalid animated TGS for ' + role); }
    return {role, bytes, sha256: digest(bytes)};
  });
  const avatar = readAsset(dir, 'avatar.jpg');
  if (avatar[0] !== 0xff || avatar[1] !== 0xd8 || avatar.at(-2) !== 0xff || avatar.at(-1) !== 0xd9) {
    throw new Error('Invalid JPEG avatar');
  }
  const content = stickers.map(({role, sha256}) => [role, roleEmoji[role], sha256]);
  const name = 'dp_' + digest(JSON.stringify(content)).slice(0, 20) + '_by_' + bot;
  return {stickers, name, avatar, avatarHash: digest(avatar)};
}

function loadState(file) {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.version !== 1 || state.bot !== bot ||
        (state.avatar && (!/^[0-9a-f]{64}$/.test(state.avatar.sha256) || !['applied', 'pending'].includes(state.avatar.status)))) throw Error();
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return {version: 1, bot};
    throw new Error('Cannot use the existing Telegram media state');
  }
}

function saveState(file, state) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      // A coordinator running as root must still leave the file readable by the service user.
      if (process.getuid?.() === 0) {
        const directory = statSync(dirname(file));
        fchownSync(fd, directory.uid, directory.gid);
      }
      writeFileSync(fd, JSON.stringify(state, null, 2) + '\n');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(tmp, file);
    const directory = openSync(dirname(file), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally {
    rmSync(tmp, {force: true});
  }
}

function packUpload({name, stickers}, owner, previous) {
  const form = new FormData();
  form.set('user_id', String(owner));
  form.set('name', name);
  form.set('title', 'Durov Parts');
  form.set('sticker_type', 'custom_emoji');
  const inputs = stickers.map(({role, bytes, sha256}) => {
    const known = previous?.format === 'animated' && previous.roles?.[role];
    let sticker = known?.sha256 === sha256 && known.fileId;
    if (!sticker) {
      sticker = 'attach://' + role;
      form.set(role, new Blob([bytes], {type: 'application/x-tgsticker'}), role + '.tgs');
    }
    return {sticker, format: 'animated', emoji_list: [roleEmoji[role]]};
  });
  form.set('stickers', JSON.stringify(inputs));
  return form;
}

async function findPack(send, name) {
  try { return await send('getStickerSet', {name}); }
  catch (error) {
    if (error instanceof TelegramError && error.code === 400 && error.kind === 'set-missing') return null;
    throw error;
  }
}

async function ensurePack(send, files, ownerId, me, previous) {
  let pack = await findPack(send, files.name);
  if (!pack) {
    const supplied = ownerId !== undefined && ownerId !== null && ownerId !== '';
    const owner = supplied ? ownerId : me.id;
    if (!/^[1-9][0-9]*$/.test(String(owner)) || !Number.isSafeInteger(Number(owner))) throw Error('A valid sticker set owner user ID is required');
    try {
      if (await send('createNewStickerSet', packUpload(files, owner, previous)) !== true) throw Error('Unconfirmed sticker set creation');
    } catch (error) {
      if (error instanceof TelegramError && error.code < 500 && error.kind !== 'set-exists') {
        if (!supplied && (error.kind === 'owner' || error.code === 403)) {
          throw Error('Telegram declined bot ownership. Set BOT_STICKER_OWNER_ID to the consenting owner’s numeric user ID.');
        }
        if (!supplied && error.code === 400 && !error.kind) {
          throw Error('Telegram rejected sticker set creation. Check the TGS files and use BOT_STICKER_OWNER_ID if bot ownership is unavailable.');
        }
        throw error;
      }
      // A lost result or a concurrent creator may already have installed the named set.
      pack = await findPack(send, files.name);
      if (!pack) throw error;
    }
    if (!pack) pack = await findPack(send, files.name);
  }
  if (pack?.name !== files.name || pack.sticker_type !== 'custom_emoji' ||
      !Array.isArray(pack.stickers) || pack.stickers.length !== emojiRoles.length) throw Error('Telegram did not confirm the expected custom emoji set');

  const ids = pack.stickers.map(sticker => sticker?.custom_emoji_id);
  if (new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string' && id.length > 0)) {
    throw Error('Telegram returned invalid or duplicate emoji IDs');
  }
  const detailed = await send('getCustomEmojiStickers', {custom_emoji_ids: ids});
  if (!Array.isArray(detailed) || detailed.length !== ids.length) throw Error('Incomplete custom emoji readback');
  const confirmed = new Map(detailed.map(sticker => [sticker?.custom_emoji_id, sticker]));
  const roles = {};
  // A reused Telegram file can retain the name of its original set. Membership comes from the named pack above.
  const isAnimated = s => s?.type === 'custom_emoji' && s.is_animated === true && s.is_video === false &&
    (!s.set_name || s.set_name.endsWith('_by_' + bot));
  for (const sticker of pack.stickers) {
    const detail = confirmed.get(sticker.custom_emoji_id);
    const role = emojiRoles.find(key => emojiMatches(sticker.emoji ?? detail?.emoji, key));
    if (!role || roles[role] || !isAnimated(sticker) || !isAnimated(detail) || !sticker.file_unique_id ||
        detail.file_unique_id !== sticker.file_unique_id || (detail.emoji != null && !emojiMatches(detail.emoji, role))) {
      throw Error('Telegram did not confirm all three animated emoji roles');
    }
    const fileId = detail.file_id ?? sticker.file_id;
    if (typeof fileId !== 'string' || !fileId) throw Error('Telegram did not confirm an emoji file ID');
    const {sha256} = files.stickers.find(input => input.role === role);
    roles[role] = {id: sticker.custom_emoji_id, emoji: detail.emoji ?? sticker.emoji, fileId, sha256};
  }
  return {name: files.name, format: 'animated', roles};
}

async function ensureAvatar(send, files, state, file, pendingAvatar) {
  const {avatar, avatarHash} = files;
  const previous = state.avatar;
  const same = previous?.sha256 === avatarHash;
  if (same && previous.status === 'applied') return 'already applied';
  if (pendingAvatar && !(same && previous.status === 'pending')) throw Error('No matching pending avatar');
  if (same && previous.status === 'pending') {
    if (!pendingAvatar) throw Error('Avatar result is unknown. Check the bot profile before confirming or retrying.');
    if (pendingAvatar === 'confirm') {
      state.avatar.status = 'applied';
      saveState(file, state);
      return 'confirmed by operator';
    }
  }
  const form = new FormData();
  form.set('photo', JSON.stringify({type: 'static', photo: 'attach://avatar'}));
  form.set('avatar', new Blob([avatar], {type: 'image/jpeg'}), 'avatar.jpg');
  // Telegram requires a fresh upload. Record the attempt before it can reach Telegram.
  state.avatar = {sha256: avatarHash, status: 'pending'};
  saveState(file, state);
  try {
    if (await send('setMyProfilePhoto', form) !== true) throw Error('Unconfirmed avatar upload');
  } catch (error) {
    if (error instanceof TelegramError && error.code >= 400 && error.code < 500) {
      if (previous) state.avatar = previous;
      else delete state.avatar;
      saveState(file, state);
    }
    throw error;
  }
  state.avatar.status = 'applied';
  saveState(file, state);
  return 'applied';
}

export async function installBotMedia({
  dir = join(root, 'assets', 'telegram'), file = mediaPath(), ownerId = process.env.BOT_STICKER_OWNER_ID,
  apply = false, pendingAvatar, send = telegram
} = {}) {
  if (pendingAvatar && (!apply || !['confirm', 'retry'].includes(pendingAvatar))) throw Error('Invalid pending avatar action');
  const files = assets(dir);
  if (!apply) return {assets: 'valid', animatedRoles: emojiRoles.length};
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  // SQLite releases this cross-process lock on exit, including after an interrupted upload.
  const lock = new DatabaseSync(file + '.lock');
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch { throw Error('Another bot media installer holds the lock'); }
    const state = loadState(file);
    const me = await send('getMe');
    if (me?.username?.toLowerCase() !== bot) throw Error('The bot does not match the release configuration');
    const avatar = await ensureAvatar(send, files, state, file, pendingAvatar);
    const pack = await ensurePack(send, files, ownerId, me, state.pack);
    if (JSON.stringify(state.pack) !== JSON.stringify(pack)) {
      state.pack = pack;
      saveState(file, state);
    }
    return {animatedRoles: emojiRoles.length, avatar};
  } finally { lock.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => !['--apply', '--confirm-avatar', '--retry-avatar'].includes(arg)) ||
        (args.includes('--confirm-avatar') && args.includes('--retry-avatar'))) throw Error('Invalid installer arguments');
    const pendingAvatar = args.includes('--confirm-avatar') ? 'confirm' : args.includes('--retry-avatar') ? 'retry' : undefined;
    console.log(JSON.stringify(await installBotMedia({apply: args.includes('--apply'), pendingAvatar})));
  } catch (error) {
    console.error(error.code && !(error instanceof TelegramError) ? 'Could not access the local media state' : error.message);
    process.exitCode = 1;
  }
}
