import {fail} from './auth.mjs';
import {readReplyIcons, sendReply} from './bot-media.mjs';
import {confirmedOwnership, transact, unix} from './store.mjs';
import {telegram} from './telegram.mjs';
import {networkAddress} from './ton.mjs';

export const chatUnavailable = 'Holders’ chat opens after ownership can be verified.';
const requiresPart = 'A confirmed NFT part in your linked wallet is required to join.';
const linkName = 'Durov Parts holder';
const inviteURL = /^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]+$/;

export function holderChatId(settings) {
  const id = String(process.env.HOLDER_CHAT_ID || settings.holderChatId || '');
  return settings.network === '-239' && /^-100[1-9]\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

export function createHolderChat(db, settings, send = telegram, now = unix) {
  const chat = holderChatId(settings);
  if (!chat) return null;
  const collection = settings.partsCollection ? networkAddress(settings.partsCollection, settings.network).toRawString() : null;
  db.exec(`CREATE TABLE IF NOT EXISTS holder_chat_access (
    chat TEXT NOT NULL, user INTEGER NOT NULL REFERENCES users(id), entitled INTEGER NOT NULL DEFAULT 1,
    wallet TEXT, purchases INTEGER NOT NULL DEFAULT 0,
    invite TEXT, expires INTEGER NOT NULL DEFAULT 0, retire INTEGER NOT NULL DEFAULT 0,
    delivered INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(chat,user), UNIQUE(chat,invite));
    CREATE TABLE IF NOT EXISTS holder_chat_requests (
    chat TEXT NOT NULL, user INTEGER NOT NULL, invite TEXT NOT NULL, update_id INTEGER NOT NULL,
    sent_at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat,user));
    CREATE INDEX IF NOT EXISTS idx_holder_chat_purchases ON referral_trades(collection,buyer);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('holder_chat_access') WHERE name='purchases'").get()) {
    transact(db, () => {
      db.exec('ALTER TABLE holder_chat_access ADD COLUMN wallet TEXT; ALTER TABLE holder_chat_access ADD COLUMN purchases INTEGER NOT NULL DEFAULT 0');
      db.prepare(`UPDATE holder_chat_access SET wallet=u.wallet,
        purchases=(SELECT count(*) FROM referral_trades WHERE collection=? AND buyer=u.wallet)
        FROM users u WHERE u.id=holder_chat_access.user AND holder_chat_access.chat=?`).run(collection,chat);
    });
  }
  const scoped=settings.contractVersion===5,keys=scoped?[collection]:[];
  const holdings=scoped?'(SELECT owner FROM release_holdings WHERE collection=?)':'holdings';
  const ownership = `EXISTS (SELECT 1 FROM users u JOIN ${holdings} h ON h.owner=u.wallet WHERE u.id=holder_chat_access.user)`;
  const owns = db.prepare(`SELECT 1 FROM users u JOIN ${holdings} h ON h.owner=u.wallet WHERE u.id=? LIMIT 1`);
  const record = db.prepare('SELECT * FROM holder_chat_access WHERE chat=? AND user=?');
  const byLink = db.prepare('SELECT * FROM holder_chat_access WHERE chat=? AND invite=?');
  const pending = db.prepare('SELECT * FROM holder_chat_requests WHERE chat=? AND user=?');
  const inventory = db.prepare(`SELECT count(*) AS parts FROM ${holdings}`);
  const finished = db.prepare('DELETE FROM holder_chat_requests WHERE chat=? AND user=? AND update_id=?');
  const holders = `INSERT INTO holder_chat_access(chat,user,wallet,purchases)
    SELECT ?,u.id,u.wallet,(SELECT count(*) FROM referral_trades WHERE collection=? AND buyer=u.wallet)
    FROM users u WHERE EXISTS (SELECT 1 FROM ${holdings} h WHERE h.owner=u.wallet)`;
  const grant = ` ON CONFLICT(chat,user) DO UPDATE SET entitled=1, delivered=0, retry_at=0,
    wallet=excluded.wallet,purchases=excluded.purchases,retire=(invite IS NOT NULL)
    WHERE entitled=0 OR wallet IS NOT excluded.wallet OR excluded.purchases>purchases`;
  const discover = db.prepare(holders + grant);
  const grantOne = db.prepare(holders + ' AND u.id=?' + grant);
  const expire = db.prepare(`UPDATE holder_chat_access SET entitled=0,delivered=0,retire=(invite IS NOT NULL),retry_at=0
    WHERE chat=? AND entitled=1 AND NOT ` + ownership);
  const clearLink = db.prepare('UPDATE holder_chat_access SET invite=NULL,expires=0,retire=0 WHERE chat=? AND user=? AND invite=?');
  const locks = new Map();
  let active, again = false, stopped = false, floodUntil = 0;
  function indexed() {
    const state = confirmedOwnership(db, settings), time = now();
    if (!state || state.phase === 'prelaunch') return false;
    if ((!Object.hasOwn(state, 'holdingsAt') || ['primary','secondary'].includes(state.phase)) && inventory.get(...keys).parts !== state.sold) return false;
    return [state.indexedAt, state.releaseIndexedAt].every(
      at => Number.isSafeInteger(at) && at > 0 && at <= time && time - at <= 120);
  }
  const eligible = id => indexed() ? !!owns.get(...keys,id) : null;
  function requireHolder(id) {
    const owned = eligible(id);
    if (owned !== true) fail(owned === null ? chatUnavailable : requiresPart, owned === null ? 409 : 403);
  }
  function oneAtATime(id, run) {
    const next = (locks.get(id) || Promise.resolve()).catch(() => {}).then(run);
    locks.set(id, next);
    const clean = () => { if (locks.get(id) === next) locks.delete(id); };
    next.then(clean, clean);
    return next;
  }
  async function revoke(row) {
    if (!row?.invite) return;
    if (row.expires > now()) {
      try { await send('revokeChatInviteLink', {chat_id:chat, invite_link:row.invite}); }
      catch (error) { if (error.kind !== 'invite-closed') throw error; }
    }
    clearLink.run(chat, row.user, row.invite);
  }
  async function personalLink(id) {
    requireHolder(id);
    grantOne.run(chat,collection,...keys,id);
    const old = record.get(chat, id);
    if (old.invite && !old.retire && old.expires > now() + 10) return old.invite;
    await revoke(old);
    requireHolder(id);
    const expires = now() + 86400;
    const link = await send('createChatInviteLink', {chat_id:chat, name:linkName, creates_join_request:true, expire_date:expires});
    if (!inviteURL.test(link?.invite_link) || link.creates_join_request !== true || link.is_revoked) throw Error('Unexpected Telegram invitation');
    db.prepare('UPDATE holder_chat_access SET invite=?,expires=?,retire=0 WHERE chat=? AND user=?').run(link.invite_link, expires, chat, id);
    requireHolder(id);
    return link.invite_link;
  }
  function queueJoin(req, updateId) {
    const id = req?.from?.id, url = req?.invite_link?.invite_link;
    if (String(req?.chat?.id) !== chat || !Number.isSafeInteger(id) || id < 1 || req.from.is_bot ||
        !Number.isSafeInteger(req.date) || !inviteURL.test(url)) return false;
    const ours = req.invite_link.name === linkName && req.invite_link.creator?.username?.toLowerCase() === settings.botUsername.toLowerCase();
    if (!ours && !byLink.get(chat, url)) return false;
    db.prepare(`INSERT INTO holder_chat_requests(chat,user,invite,update_id,sent_at) VALUES(?,?,?,?,?)
      ON CONFLICT(chat,user) DO UPDATE SET invite=excluded.invite,update_id=excluded.update_id,sent_at=excluded.sent_at,retry_at=0
      WHERE excluded.sent_at>sent_at OR (excluded.sent_at=sent_at AND excluded.update_id>update_id)`).run(chat, id, url, updateId, req.date);
    return true;
  }
  async function answer(req) {
    const binding = byLink.get(chat, req.invite);
    const personal = binding?.user === req.user && binding.entitled && !binding.retire && binding.expires > now();
    const allow = personal ? eligible(req.user) : false;
    if (allow === null) return;
    try { await send(allow ? 'approveChatJoinRequest' : 'declineChatJoinRequest', {chat_id:chat, user_id:req.user}); }
    catch (error) {
      if (error.kind === 'join-missing') { finished.run(chat,req.user,req.update_id); return; }
      if (error.kind !== 'already-member') throw error;
    }
    transact(db, () => {
      finished.run(chat, req.user, req.update_id);
      if (allow) db.prepare('UPDATE holder_chat_access SET retire=1,delivered=1,retry_at=0 WHERE chat=? AND user=? AND invite=?')
        .run(chat, req.user, req.invite);
    });
  }
  async function updateAccess(id) {
    const row = record.get(chat, id);
    if (!row || row.retry_at > now()) return;
    const owned = eligible(id);
    if (owned === null) return;
    if (!owned) {
      await revoke(row);
      if (eligible(id) !== false) return;
      const member = await send('getChatMember', {chat_id:chat, user_id:id});
      if ((member.status === 'member' || (member.status === 'restricted' && member.is_member)) && eligible(id) === false) {
        // This Bot API operation removes a current member and permits a future verified return.
        await send('unbanChatMember', {chat_id:chat, user_id:id, only_if_banned:false});
      }
      if (eligible(id) === false) db.prepare('DELETE FROM holder_chat_access WHERE chat=? AND user=?').run(chat, id);
      return;
    }
    if (row.retire) await revoke(row);
    if (row.delivered) return;
    const link = await personalLink(id);
    const ru = db.prepare('SELECT locale FROM users WHERE id=?').get(id).locale === 'ru';
    const text = ru ? 'Ваша NFT-доля подтверждена. По этой ссылке войти в чат держателей можете только вы.'
      : 'Your NFT part is confirmed. Only your Telegram account can use this link to join the holders’ chat.';
    const label = ru ? 'Войти в чат' : 'Join the chat';
    await sendReply(send, {chat_id:id, text, reply_markup:{inline_keyboard:[[{text:label, url:link}]]}},
      {roles:['share'], buttonRole:'share', chatType:'private'}, readReplyIcons());
    db.prepare('UPDATE holder_chat_access SET delivered=1,retry_at=0 WHERE chat=? AND user=?').run(chat,id);
  }
  function retry(error) {
    const wait = Math.max(5, error.retryAfter || (error.code === 403 || error.kind === 'dm-unavailable' ? 3600 : 20));
    if (error.code === 429) floodUntil = Math.max(floodUntil, now() + wait);
    return now() + wait;
  }
  async function pass() {
    if (floodUntil > now()) return;
    if (indexed()) transact(db, () => { expire.run(chat,...keys); discover.run(chat,collection,...keys); });
    const rows = db.prepare(`SELECT user FROM holder_chat_requests WHERE chat=? AND retry_at<=?
      UNION SELECT user FROM holder_chat_access WHERE chat=? AND retry_at<=? AND (entitled=0 OR delivered=0 OR retire=1)`).all(chat,now(),chat,now());
    const jobs = rows.values();
    async function consume() {
      for (const {user} of jobs) {
        if (stopped || floodUntil > now()) return;
        await oneAtATime(user, async () => {
          const req = pending.get(chat,user);
          if (req && req.retry_at <= now()) {
            try { await answer(req); }
            catch (error) { db.prepare('UPDATE holder_chat_requests SET retry_at=? WHERE chat=? AND user=? AND update_id=?')
              .run(retry(error),chat,user,req.update_id); }
          }
          if (floodUntil > now()) return;
          try { await updateAccess(user); }
          catch (error) { db.prepare('UPDATE holder_chat_access SET retry_at=? WHERE chat=? AND user=?').run(retry(error),chat,user); }
        });
      }
    }
    await Promise.all(Array.from({length:Math.min(4, rows.length)}, consume));
  }
  function sync() {
    if (stopped) return Promise.resolve();
    if (active) { again = true; return active; }
    active = Promise.resolve().then(async () => {
      do { again = false; await pass(); } while (again && !stopped);
    }).catch(() => console.error('Holder chat reconciliation could not finish.')).finally(() => { active = null; });
    return active;
  }
  return {
    sync, queueJoin,
    resumeDelivery(id) {
      if (db.prepare('UPDATE holder_chat_access SET retry_at=0 WHERE chat=? AND user=? AND delivered=0 AND retry_at>0').run(chat,id).changes) void sync();
    },
    link(id) { return oneAtATime(id, () => personalLink(id)); },
    async stop() { stopped = true; await active; await Promise.allSettled([...locks.values()]); },
  };
}
