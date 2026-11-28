import { base } from './environment.js';
import { forget, remember, stored } from './storage.js';

export const appVersion = document.documentElement.dataset.appVersion;
const welcomeKey = 'intro.' + appVersion;
export const completedIntro = () => stored(welcomeKey, '') === 'done';
export const completeIntro = () => remember(welcomeKey, 'done');

export async function clearOldAssets() {
  if (stored('static.version', '') === appVersion) return;
  forget('intro-v2');
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      const owned = /^(?:durov-parts(?:$|[-.:/])|dp[.-](?:test[.-])?(?:static|assets|media|shell|cache)(?:$|[-.:/]))/;
      await Promise.all(names.filter(name => owned.test(name) && !name.endsWith(appVersion)).map(name => caches.delete(name)));
    }
    remember('static.version', appVersion);
  } catch { /* The interface also works when persistent browser storage is unavailable. */ }
}

let check, newer = '', reloading = false;
export function applyUpdate(ready) {
  if (!newer || reloading || !ready()) return;
  reloading = true;
  const url = new URL(location.href);
  url.searchParams.set('_dpv', newer);
  location.replace(url.href);
}
export function checkVersion(ready) {
  if (check || reloading) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  check = fetch(base + 'app-version.json', { cache: 'no-store', credentials: 'omit', signal: controller.signal })
    .then(async response => {
      if (!response.ok) return;
      const { version } = await response.json();
      if (/^[a-f0-9]{24}$/.test(version)) newer = version === appVersion ? '' : version;
    }).catch(() => {}).finally(() => {
      clearTimeout(timer);
      check = null;
      applyUpdate(ready);
    });
}
