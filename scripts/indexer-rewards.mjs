import { root, loadRelease, dataDirectory } from '../server/config.mjs';
import { openStore } from '../server/store.mjs';
import { configured, releaseScanner } from '../server/indexing.mjs';

const settings=loadRelease();
const db=configured(settings)?openStore(dataDirectory(settings),settings.network):null;
try {
  console.log(JSON.stringify(await releaseScanner(db,settings,root)()));
} finally { db?.close(); }
