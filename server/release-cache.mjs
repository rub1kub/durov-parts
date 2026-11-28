import { networkAddress } from './ton.mjs';

export function releaseIndex(db,network,collection) {
  if (collection) {
    const key=networkAddress(collection,network).toRawString();
    const scoped=db.prepare('SELECT data,updated FROM release_snapshots WHERE collection=?').get(key);
    if (scoped) return scoped;
  }
  return db.prepare('SELECT data,updated FROM snapshot WHERE id=1').get();
}

// Older test installations kept a single snapshot and its complete holdings together.
export function migrateTestIndex(db) {
  const row=db.prepare('SELECT data,updated FROM snapshot WHERE id=1').get();
  if (!row) return;
  const state=JSON.parse(row.data);
  if (state.network!=='-3' || !state.partsCollection) return;
  const key=networkAddress(state.partsCollection,'-3').toRawString();
  const holdingsAt=Object.hasOwn(state,'holdingsAt')?state.holdingsAt:row.updated;
  const data=JSON.stringify({...state,partsCollection:key,holdingsAt});
  const added=db.prepare('INSERT OR IGNORE INTO release_snapshots(collection,data,updated) VALUES(?,?,?)').run(key,data,row.updated);
  if (added.changes && holdingsAt>0) {
    db.prepare('INSERT INTO release_holdings(collection,idx,address,owner) SELECT ?,idx,address,owner FROM holdings').run(key);
  }
}

export function saveReleaseIndex(db,network,collection,snapshot,at,holdings) {
  const data=JSON.stringify(snapshot);
  if (network==='-3' || snapshot.contractVersion===5) {
    db.prepare(`INSERT INTO release_snapshots(collection,data,updated) VALUES(?,?,?)
      ON CONFLICT(collection) DO UPDATE SET data=excluded.data,updated=excluded.updated`).run(collection,data,at);
    if (holdings) {
      db.prepare('DELETE FROM release_holdings WHERE collection=?').run(collection);
      const insert=db.prepare('INSERT INTO release_holdings(collection,idx,address,owner) VALUES(?,?,?,?)');
      for (const row of holdings.rows) insert.run(collection,row.index,row.address,row.owner);
    }
  } else {
    db.prepare('INSERT OR REPLACE INTO snapshot(id,data,updated) VALUES(1,?,?)').run(data,at);
    if (holdings) {
      db.exec('DELETE FROM holdings');
      const insert=db.prepare('INSERT INTO holdings(idx,address,owner) VALUES(?,?,?)');
      for (const row of holdings.rows) insert.run(row.index,row.address,row.owner);
    }
  }
}

function holdingsSource(db,release) {
  if ((release.network==='-3' || release.contractVersion===5) && release.partsCollection) {
    const key=networkAddress(release.partsCollection,release.network).toRawString();
    const scoped=db.prepare('SELECT 1 FROM release_snapshots WHERE collection=?').get(key);
    const legacy=!scoped && db.prepare("SELECT json_extract(data,'$.partsCollection') AS key FROM snapshot WHERE id=1").get()?.key;
    if (!legacy || networkAddress(legacy,release.network).toRawString()!==key) {
      return {table:'release_holdings',filter:'h.collection=?',args:[key]};
    }
  }
  return {table:'holdings',filter:'1=1',args:[]};
}

export function ownedParts(db,release,wallet) {
  const {table,filter,args}=holdingsSource(db,release);
  return db.prepare(`SELECT idx,address FROM ${table} h WHERE ${filter} AND h.owner=? ORDER BY idx`).all(...args,wallet);
}

export function publicHolders(db,release,offset) {
  const {table,filter,args}=holdingsSource(db,release);
  return db.prepare(`SELECT h.owner,count(*) AS count,CASE WHEN u.public_name=1 THEN u.name END AS name
    FROM ${table} h LEFT JOIN users u ON u.wallet=h.owner WHERE ${filter} GROUP BY h.owner ORDER BY count DESC,h.owner LIMIT 26 OFFSET ?`).all(...args,offset);
}
