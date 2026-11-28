import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {sha,fail} from './auth.mjs';
import {networkAddress,networkId} from './ton.mjs';
import {isGiftRelease,giftConfigured,giftOwnershipConfigured} from './config.mjs';
import {migrateTestIndex,ownedParts,releaseIndex} from './release-cache.mjs';
import {listOrders} from './purchase-data.mjs';
import {languageTag} from './errors.mjs';
export const random=()=>randomBytes(32).toString('base64url');
export const unix=()=>Math.floor(Date.now()/1000);
export function openStore(directory,network='-239') {
  network=networkId(network);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(directory,'durov.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  try { transact(db, () => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', code TEXT UNIQUE NOT NULL, referred_by INTEGER REFERENCES users(id), wallet TEXT UNIQUE, notify INTEGER NOT NULL DEFAULT 0, public_name INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL, challenge TEXT, challenge_expires INTEGER);
    CREATE INDEX IF NOT EXISTS idx_user_referrer ON users(referred_by);
    CREATE INDEX IF NOT EXISTS idx_session_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS snapshot(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS holdings(idx INTEGER PRIMARY KEY CHECK(idx BETWEEN 0 AND 999), address TEXT NOT NULL UNIQUE, owner TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_holding_owner ON holdings(owner);
    CREATE TABLE IF NOT EXISTS release_snapshots(collection TEXT PRIMARY KEY,data TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS release_holdings(collection TEXT NOT NULL REFERENCES release_snapshots(collection),
      idx INTEGER NOT NULL CHECK(idx BETWEEN 0 AND 999),address TEXT NOT NULL,owner TEXT NOT NULL,PRIMARY KEY(collection,idx),UNIQUE(collection,address));
    CREATE INDEX IF NOT EXISTS idx_release_holding_owner ON release_holdings(collection,owner);
    CREATE TABLE IF NOT EXISTS wallet_links(
      id INTEGER PRIMARY KEY, wallet TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
      linked_at INTEGER NOT NULL, unlinked_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_active_wallet ON wallet_links(wallet) WHERE unlinked_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_active_user_wallet ON wallet_links(user_id) WHERE unlinked_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_wallet_history ON wallet_links(wallet,linked_at);
    CREATE TRIGGER IF NOT EXISTS record_wallet_link AFTER UPDATE OF wallet ON users
    WHEN OLD.wallet IS NOT NEW.wallet BEGIN
      UPDATE wallet_links SET unlinked_at=unixepoch() WHERE user_id=NEW.id AND unlinked_at IS NULL;
      INSERT INTO wallet_links(wallet,user_id,linked_at) SELECT NEW.wallet,NEW.id,unixepoch() WHERE NEW.wallet IS NOT NULL;
    END;
    CREATE TABLE IF NOT EXISTS service_realm(id INTEGER PRIMARY KEY CHECK(id=1),network TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_orders(
      id TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),request_id TEXT NOT NULL,network TEXT NOT NULL,
      collection TEXT NOT NULL,wallet TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 1000),
      unit_price TEXT NOT NULL,price_revision INTEGER,valid_until INTEGER NOT NULL,created INTEGER NOT NULL,UNIQUE(user_id,request_id)
    );
    CREATE TABLE IF NOT EXISTS order_batches(
      purchase TEXT NOT NULL REFERENCES purchase_orders(id),position INTEGER NOT NULL,collection TEXT NOT NULL,wallet TEXT NOT NULL,
      nonce TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 16),body_hash TEXT NOT NULL,
      accepted_lt TEXT,accepted_tx TEXT,failed_tx TEXT,PRIMARY KEY(purchase,position),UNIQUE(collection,wallet,nonce)
    );
    CREATE INDEX IF NOT EXISTS idx_order_body ON order_batches(body_hash);
    CREATE TABLE IF NOT EXISTS referral_bindings(collection TEXT NOT NULL,buyer TEXT NOT NULL,inviter INTEGER NOT NULL REFERENCES users(id),referrer TEXT NOT NULL,
      attempted INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'queued',retry_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(collection,buyer));
    CREATE TABLE IF NOT EXISTS gift_events(collection TEXT NOT NULL,kind TEXT NOT NULL,round INTEGER NOT NULL,idx INTEGER NOT NULL,
      choice INTEGER,actor TEXT NOT NULL,commitment TEXT,gross TEXT,cost TEXT,amount TEXT,at INTEGER NOT NULL,tx_hash TEXT NOT NULL,PRIMARY KEY(collection,tx_hash));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_ballot_event ON gift_events(collection,kind,round,idx) WHERE kind NOT IN ('confirm','attest');
    CREATE INDEX IF NOT EXISTS idx_gift_role_event ON gift_events(collection,kind,round,idx);
    CREATE TABLE IF NOT EXISTS chain_reward_cursor(
      collection TEXT PRIMARY KEY, code_hash TEXT NOT NULL, lt TEXT NOT NULL, tx_hash TEXT NOT NULL, deposit_tx TEXT
    );
    CREATE TABLE IF NOT EXISTS referral_withdrawals(
      collection TEXT NOT NULL, message TEXT PRIMARY KEY, tx_hash TEXT NOT NULL, body_hash TEXT NOT NULL,
      beneficiary TEXT NOT NULL, reward_nano TEXT NOT NULL, total_nano TEXT NOT NULL,
      receipt_tx TEXT UNIQUE, received_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS reward_requests(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),
      request_id TEXT,collection TEXT NOT NULL,wallet TEXT NOT NULL,credit TEXT NOT NULL,valid_until INTEGER NOT NULL,
      wallet_lt TEXT NOT NULL,wallet_hash TEXT NOT NULL,expired INTEGER NOT NULL DEFAULT 0,
      payout_message TEXT REFERENCES referral_withdrawals(message),UNIQUE(user_id,request_id));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_open_reward_request ON reward_requests(collection,wallet) WHERE expired=0 AND payout_message IS NULL;
    CREATE TABLE IF NOT EXISTS referral_trades(
      collection TEXT NOT NULL, kind INTEGER NOT NULL, idx INTEGER NOT NULL CHECK(idx BETWEEN 0 AND 999),
      nonce TEXT NOT NULL, buyer TEXT NOT NULL, beneficiary TEXT, user_id INTEGER REFERENCES users(id),
      previous_gross TEXT NOT NULL, gross TEXT NOT NULL, fee_nano TEXT NOT NULL, reward_nano TEXT NOT NULL,
      message TEXT NOT NULL UNIQUE, tx_hash TEXT NOT NULL, withdrawal TEXT REFERENCES referral_withdrawals(message),
      PRIMARY KEY(collection,kind,idx,nonce)
    );
    CREATE INDEX IF NOT EXISTS idx_order_settlements ON referral_trades(collection,buyer,nonce) WHERE kind=0;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_confirmed_primary ON referral_trades(collection,idx) WHERE kind=0;
    CREATE INDEX IF NOT EXISTS idx_referrer_wallet ON referral_trades(collection,beneficiary,withdrawal);
    CREATE INDEX IF NOT EXISTS idx_referrer_user ON referral_trades(collection,user_id);
    CREATE INDEX IF NOT EXISTS idx_unreceived_withdrawals ON referral_withdrawals(collection) WHERE receipt_tx IS NULL;
    CREATE INDEX IF NOT EXISTS idx_wallet_payouts ON referral_withdrawals(collection,beneficiary);
    `);
    const previous=db.prepare('SELECT network FROM service_realm WHERE id=1').get();
    const legacy=!previous && db.prepare('SELECT 1 FROM users UNION ALL SELECT 1 FROM snapshot LIMIT 1').get();
    if ((previous && previous.network!==network) || (legacy && network!=='-239')) throw Error('DATA_DIR belongs to another TON network.');
    db.prepare('INSERT OR IGNORE INTO service_realm VALUES(1,?)').run(network);
    if (network==='-3') migrateTestIndex(db);
    if (!db.prepare('PRAGMA table_info(purchase_orders)').all().some(c=>c.name==='price_revision'))
      db.exec('ALTER TABLE purchase_orders ADD COLUMN price_revision INTEGER');
    const bindings=new Set(db.prepare('PRAGMA table_info(referral_bindings)').all().map(c=>c.name));
    if (!bindings.has('state')) db.exec("ALTER TABLE referral_bindings ADD COLUMN state TEXT NOT NULL DEFAULT 'queued'");
    if (!bindings.has('retry_at')) db.exec("ALTER TABLE referral_bindings ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0");
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
    if (!columns.has('locale')) db.exec("ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'en' CHECK(locale IN ('ru','en'))");
    if (!columns.has('photo_url')) {
      db.exec('ALTER TABLE users ADD COLUMN photo_url TEXT');
    }
    // Existing links were verified before this migration. Their historical start is unknown.
    db.exec(`INSERT INTO wallet_links(wallet,user_id,linked_at)
      SELECT u.wallet,u.id,unixepoch() FROM users u WHERE u.wallet IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM wallet_links l WHERE l.wallet=u.wallet AND l.unlinked_at IS NULL)`);
  }); } catch (error) { db.close(); throw error; }
  return db;
}
export function transact(db,fn){db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
export function getUser(db,id){return db.prepare('SELECT * FROM users WHERE id=?').get(id);}
export function inviteLink(release, code) {
  return `https://t.me/${release.botUsername}?${release.network==='-3'?'startapp=test_r_':'start=r_'}${code}`;
}
export function register(db,{id,name,start,languageCode,photoUrl}) {
  const locale = typeof languageCode === 'string' && languageCode.trim() ? languageTag(languageCode) ?? 'en' : null;
  const code=typeof start==='string' && /^r_[a-zA-Z0-9_-]{16}$/.test(start)?start.slice(2):'';
  // Older databases default public_name to zero. Set the new default only on the INSERT path.
  return db.prepare(`INSERT INTO users(id,name,code,referred_by,created,photo_url,locale,public_name)
    VALUES(?,?,?,(SELECT id FROM users WHERE code=? AND id<>?),?,?,COALESCE(?,'en'),1)
    ON CONFLICT(id) DO UPDATE SET
      name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE users.name END,
      photo_url=CASE WHEN ? THEN excluded.photo_url ELSE users.photo_url END,
      locale=COALESCE(?,users.locale)
    RETURNING *`).get(id,String(name||'').slice(0,80),randomBytes(12).toString('base64url'),code,id,unix(),photoUrl??null,locale,Number(photoUrl!==undefined),locale);
}
export function createSession(db,user){
  const key=random(),now=unix();db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
  db.prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)').run(sha(key).toString('hex'),user.id,now+6*3600);return key;
}
export function session(db,request){
  const header=request.headers.authorization;
  const key=header?.startsWith('Bearer ')?header.slice(7):(request.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('dp_session='))?.slice(11);
  if(!key || key.length!==43)return null;
  return db.prepare('SELECT * FROM sessions WHERE hash=? AND expires>?').get(sha(key).toString('hex'),unix()) || null;
}
export function linkWallet(db,s,address,challenge){
  transact(db,()=>{
    const now = unix();
    if(!db.prepare('UPDATE sessions SET challenge=NULL,challenge_expires=NULL WHERE hash=? AND challenge=? AND challenge_expires>? AND expires>?').run(s.hash,challenge,now,now).changes)fail('This wallet confirmation has expired or has already been used.',409);
    if(db.prepare('SELECT 1 FROM users WHERE wallet=? AND id<>?').get(address,s.user_id))fail('This wallet is already linked to another profile.',409);
    db.prepare('UPDATE users SET wallet=? WHERE id=?').run(address,s.user_id);
    db.prepare('UPDATE sessions SET challenge=NULL,challenge_expires=NULL WHERE user_id=? AND challenge IS NOT NULL').run(s.user_id);
  });
}
export function confirmedSnapshot(db,settings) {
  return snapshotFor(db,settings,giftConfigured(settings));
}
export function confirmedOwnership(db,settings) {
  return snapshotFor(db,settings,giftOwnershipConfigured(settings));
}
function snapshotFor(db,settings,giftReady) {
  const row=releaseIndex(db,settings.network,settings.partsCollection);
  const gift=isGiftRelease(settings);
  if (row && (gift?giftReady:(settings.original && settings.originalCollection && settings.partsCollection && settings.depositedAt))) {
    const snapshot=JSON.parse(row.data);
    const pins=gift?['partsCollection']:['original','originalCollection','partsCollection'];
    const sameRelease=pins.every(key=>snapshot[key] && networkAddress(snapshot[key],settings.network).equals(networkAddress(settings[key],settings.network)));
    const c=snapshot.custody,tx=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
    const evidence=gift?c && snapshot.headLt===db.prepare('SELECT lt FROM chain_reward_cursor WHERE collection=?').get(snapshot.partsCollection)?.lt && c.giftCommitment===settings.giftCommitment &&
      c.custodian===networkAddress(settings.custodian,settings.network).toRawString() && snapshot.registrar===networkAddress(settings.registrar,settings.network).toRawString() &&
      c.custodianReady===tx(c.custodianTxHash) && c.registrarReady===tx(c.registrarTxHash) &&
      (!settings.proof?.custodianReady || c.custodianTxHash===settings.proof.custodianReady.txHash) &&
      (!settings.proof?.registrarReady || c.registrarTxHash===settings.proof.registrarReady.txHash) &&
      (!settings.proof?.executionReport || snapshot.governance?.execution?.reportTxHash===settings.proof.executionReport.txHash) &&
      (!settings.proof?.proceedsDeposit || snapshot.governance?.execution?.fundingTxHash===settings.proof.proceedsDeposit.txHash) &&
      (snapshot.phase!=='prelaunch')===(c.custodianReady && c.registrarReady):
      tx(snapshot.depositTx) && (!settings.depositTxHash || settings.depositTxHash===snapshot.depositTx);
    if (evidence && sameRelease && (snapshot.network??'-239')===settings.network && (settings.contractVersion==null || (snapshot.contractVersion??2)===settings.contractVersion) &&
        (!settings.partsCollectionCodeHash || settings.partsCollectionCodeHash===snapshot.collectionCodeHash) &&
        (!settings.itemCodeHash || settings.itemCodeHash===snapshot.itemCodeHash) &&
        (gift?['prelaunch','primary','secondary','awaiting-custodian-report','awaiting-proceeds','settled']:
          ['primary','secondary','primary-ended','auction','delivering-original','settled']).includes(snapshot.phase) &&
        (snapshot.phase!=='secondary' || snapshot.sold===1000) &&
        Number.isSafeInteger(snapshot.sold) && snapshot.sold>=0 && snapshot.sold<=1000 &&
        Number.isSafeInteger(row.updated) && row.updated>0) {
      const indexedAt=Object.hasOwn(snapshot,'holdingsAt') ? snapshot.holdingsAt : row.updated;
      return {...snapshot,releaseIndexedAt:row.updated,indexedAt};
    }
  }
  return null;
}
export function unlinkWallet(db,id) {
  transact(db, () => {
    db.prepare('UPDATE users SET wallet=NULL WHERE id=?').run(id);
    db.prepare('UPDATE sessions SET challenge=NULL,challenge_expires=NULL WHERE user_id=? AND challenge IS NOT NULL').run(id);
  });
}
export function walletCredit(db,collection,wallet) {
  let amount=0n;
  for (const t of db.prepare('SELECT reward_nano FROM referral_trades WHERE collection=? AND beneficiary=? AND withdrawal IS NULL').iterate(collection,wallet)) {
    amount+=BigInt(t.reward_nano);
  }
  return amount;
}
export function profile(db,id,release){
  const user=getUser(db,id);const invitees=db.prepare('SELECT COUNT(*) AS n FROM users WHERE referred_by=?').get(id).n;
  const indexed = release.indexedAt != null && !!release.partsCollection && release.phase !== 'prelaunch';
  let pending=0n,available=0n,paid=0n,pendingDeals=0,withdrawableNano=null;
  if (indexed) {
    const collection=networkAddress(release.partsCollection,release.network).toRawString();
    if (user.wallet) withdrawableNano=String(walletCredit(db,collection,user.wallet));
    const rows=db.prepare(`SELECT t.reward_nano,t.withdrawal,w.receipt_tx FROM referral_trades t
      LEFT JOIN referral_withdrawals w ON w.message=t.withdrawal WHERE t.collection=?
      AND (t.user_id=? OR (t.user_id IS NULL AND t.beneficiary=?))`);
    for (const row of rows.iterate(collection,id,user.wallet)) {
      const amount=BigInt(row.reward_nano);
      if (row.receipt_tx) paid+=amount;
      else if (row.withdrawal) { pending+=amount; pendingDeals++; }
      else available+=amount;
    }
  }
  const holdingsAt=indexed ? release.holdingsIndexedAt : null;
  const parts=holdingsAt && user.wallet?ownedParts(db,release,user.wallet):[];
  return {name:user.name,locale:user.locale,photoUrl:user.photo_url,wallet:user.wallet,publicName:!!user.public_name,
    parts,partCount:holdingsAt && user.wallet?parts.length:null,indexedAt:holdingsAt,invited:invitees,
    invite:inviteLink(release,user.code),
    orders:listOrders(db,user,release),
    withdrawableNano,pendingRewardCount:pendingDeals,rewards:{pending:String(pending),available:String(available),paid:String(paid),earned:String(pending+available+paid)}};
}
