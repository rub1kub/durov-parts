export const pilot = /^\/test(?:\/|$)/.test(location.pathname);
export const base = pilot ? '/test/' : '/';
export const expectedNetwork = pilot ? '-3' : '-239';
export const botEntry = name => 'https://t.me/' + name + '?startapp' + (pilot ? '=test' : '');

const webApp = globalThis.Telegram?.WebApp;
export const inTelegram = Boolean(webApp?.initData || (webApp?.platform && webApp.platform !== 'unknown'));

export function openTelegramViewport() {
  webApp?.ready?.();
  if (inTelegram) webApp.expand?.();
}

// Telegram can lose launch data on a full-page navigation when storage is disabled.
// Forward the fragment only during same-window navigation, keeping copied links clean.
export function followMiniAppLink(event,link) {
  if (!inTelegram || !location.hash || event.button!==0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const to=new URL(link.href);
  if (to.origin!==location.origin) return;
  event.preventDefault();
  to.hash=location.hash;
  location.assign(to.href);
}

export function referralEntry(bot, invite) {
  let url;
  try { url = new URL(invite); } catch { return ''; }
  const value = url.searchParams.get('startapp') || url.searchParams.get('start') || '';
  const code = /^(?:test_)?r_([A-Za-z0-9_-]+)$/.exec(value)?.[1];
  return code ? bot + '?startapp=' + (pilot ? 'test_r_' : 'r_') + code : '';
}

export function telegramShareURL(link, text) {
  // Telegram clients can display form-encoded spaces (+) literally in share drafts.
  return 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text);
}

export function pilotRedirect() {
  const url = new URL(location.href);
  const launch = new URLSearchParams(url.hash.slice(1));
  const signed = new URLSearchParams(launch.get('tgWebAppData') || window.Telegram?.WebApp?.initData || '');
  const start = signed.get('start_param') || launch.get('tgWebAppStartParam') || url.searchParams.get('tgWebAppStartParam') || url.searchParams.get('startapp') || url.searchParams.get('start_param') || '';
  // Within the admin panel Telegram retains the original start parameter on reload.
  if (location.pathname === '/admin.html') return false;
  let destination = location.pathname;
  if (start === 'test' || /^test_r_[A-Za-z0-9_-]+$/.test(start) || (location.pathname === '/test' && !start)) destination = '/test/';
  else if (start === 'admin' && !url.searchParams.has('tab') && !url.searchParams.has('view')) destination = '/admin.html';
  else if (start === 'issue') destination = '/issue.html';
  else if (/^r_[A-Za-z0-9_-]+$/.test(start)) destination = '/';
  if (destination === location.pathname) return false;
  url.pathname = destination;
  location.replace(url.href);
  return true;
}
