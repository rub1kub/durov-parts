import {base, botEntry, openTelegramViewport, pilotRedirect, referralEntry, telegramShareURL} from './environment.js';
import {mountLaunchGallery} from './launch-gallery.js';
import {preference} from './storage.js';
import {appVersion, checkVersion, clearOldAssets} from './version.js';

function waitForLaunch() {
  const loader = document.getElementById('launch-entry'), notice = document.getElementById('launch-notice');
  const title = notice.querySelector('h1'), retry = notice.querySelector('#launch-retry');
  const digits = [...notice.querySelectorAll('[role="timer"] b')];
  const share = notice.querySelector('#launch-share'), field = notice.querySelector('#launch-link');
  const toggle = notice.querySelector('#launch-invite-toggle'), details = notice.querySelector('#launch-invite-details');
  const feedback = notice.querySelector('.launch-feedback');
  const appTitle = document.title, tg = window.Telegram?.WebApp;
  const mode = preference('language','auto');
  const locale = mode === 'auto' ? tg?.initDataUnsafe?.user?.language_code || navigator.language : mode;
  const ru = /^ru(?:[-_]|$)/i.test(locale || '');
  document.documentElement.lang = notice.lang = ru ? 'ru' : 'en';
  if (!ru) {
    for (const el of notice.querySelectorAll('[data-en]')) el.textContent = el.dataset.en;
    for (const el of notice.querySelectorAll('[data-en-label]')) el.setAttribute('aria-label',el.dataset.enLabel);
  }
  const username = document.documentElement.dataset.bot;
  share.href = botEntry(username);
  document.title = title.textContent;
  const theme = () => document.documentElement.classList.toggle('dark',tg?.colorScheme === 'dark');
  theme(); tg?.onEvent?.('themeChanged',theme);
  openTelegramViewport();
  const events = new AbortController(), options = {signal:events.signal};
  mountLaunchGallery(notice.querySelector('.launch-gallery'), tg, ru, events.signal);
  function setDetails(expanded) {
    toggle.setAttribute('aria-expanded',String(expanded));
    details.toggleAttribute('inert',!expanded);
    details.setAttribute('aria-hidden',String(!expanded));
  }
  toggle.addEventListener('click',() => setDetails(toggle.getAttribute('aria-expanded') === 'false'),options);
  notice.addEventListener('keydown',event => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      setDetails(false); toggle.focus();
    }
  },options);
  details.addEventListener('transitionend',event => {
    if (event.target === details && event.propertyName === 'grid-template-rows' && !details.hasAttribute('inert'))
      details.scrollIntoView({block:'nearest'});
  },options);

  const storefront = loader.dataset.kind === 'module';
  let opened = false, checking = false, attemptedSignIn = false, waitingSession = '', wakeup, tick;
  let deadline = performance.now() + Math.max(0, Date.parse(notice.dataset.opens) - Date.now());
  function paintClock() {
    clearTimeout(tick);
    if (opened || document.hidden) return;
    const ms = Math.max(0, deadline - performance.now()), seconds = Math.ceil(ms / 1000);
    const values = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
    digits[0].parentElement.hidden = values[0] === 0;
    values.forEach((n,i) => {
      const value = i ? String(n).padStart(2,'0') : String(n);
      if (digits[i].textContent !== value) digits[i].textContent = value;
    });
    if (ms > 0) tick = setTimeout(paintClock,(ms % 1000 || 1000) + 5);
  }
  function applyLaunchInfo(data) {
    const {remainingMs, referralShareBps, invite} = data;
    if (!Number.isFinite(remainingMs) || remainingMs < 0) throw Error('Invalid opening time');
    if (Number.isInteger(referralShareBps) && referralShareBps >= 0 && referralShareBps <= 10000) {
      const rate = new Intl.NumberFormat(notice.lang,{maximumFractionDigits:2}).format(referralShareBps / 100) + '%';
      for (const el of notice.querySelectorAll('[data-reward]')) el.textContent = rate;
    }
    const link = invite && referralEntry('https://t.me/' + username, invite);
    if (link) {
      field.value = link; field.parentElement.hidden = false;
      const text = ru ? 'Приглашаю стать совладельцем фигурки Дурова в Telegram.' : 'Join me as a co-owner of the Durov Figurine on Telegram.';
      share.href = telegramShareURL(link, text);
      share.textContent = ru ? 'Поделиться в Telegram' : 'Share in Telegram';
    }
    deadline = performance.now() + remainingMs;
    paintClock();
    wakeup = setTimeout(check,Math.min(remainingMs + 100,2147483647));
  }
  notice.querySelector('#launch-copy').addEventListener('click',async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      feedback.textContent = ru ? 'Ссылка скопирована.' : 'Link copied.';
    } catch {
      field.focus(); field.select(); field.setSelectionRange(0,field.value.length);
      feedback.textContent = ru ? 'Ссылка выделена. Выберите «Скопировать».' : 'Link selected. Choose Copy.';
    }
  }, options);
  share.addEventListener('click',event => {
    if (tg?.initData && tg.isVersionAtLeast?.('6.1') && tg.openTelegramLink) {
      event.preventDefault(); tg.openTelegramLink(share.href);
    }
  }, options);
  function start(session, opening = false) {
    const content = document.getElementById('launch-content');
    const script = document.createElement('script');
    if (storefront) script.type = 'module';
    script.src = new URL(loader.dataset.entry,location.href).href;
    if (storefront && opening) {
      const home = new URL(location.href);
      home.pathname = base;
      for (const key of ['tab','view','order','section','_dpv']) home.searchParams.delete(key);
      const state = {...history.state};
      delete state.dp; delete state.dpVersion;
      history.replaceState(state,'',home);
      loader.dataset.opening = 'true';
    }
    script.onerror = () => {
      delete loader.verifiedSession;
      document.body.replaceChildren(notice);
      for (const section of notice.querySelectorAll('header,figure,section')) section.hidden = true;
      retry.hidden = false; retry.onclick = () => location.reload();
    };
    opened = true; loader.verifiedSession = session; events.abort(); clearTimeout(tick); clearTimeout(wakeup);
    document.title = appTitle; tg?.offEvent?.('themeChanged',theme);
    content.replaceWith(content.content); notice.remove();
    document.head.append(script);
  }
  async function tryTelegram(request) {
    attemptedSignIn = true;
    const auth = await fetch(base + 'api/session',{...request,method:'POST',
      headers:{'Content-Type':'application/json','Accept-Language':notice.lang},
      body:JSON.stringify({initData:tg.initData,...(storefront && {waitForOpening:true})})});
    const data = await auth.json();
    if (auth.ok && typeof data.session === 'string') { start(data.session,data.remainingMs===0); return true; }
    if (auth.status === 403 && data.code === 'launch_closed') {
      if (typeof data.waitingSession === 'string') waitingSession = data.waitingSession;
      applyLaunchInfo(data);
      return true;
    }
    if (auth.status !== 401) throw Error('Session unavailable');
    return false;
  }
  function reopenInTelegram() {
    opened = true; clearTimeout(tick);
    title.textContent = document.title = ru ? 'Продажи открыты' : 'Sales are open';
    notice.querySelector('.launch-countdown').hidden = true;
    share.href = loader.dataset.kind === 'classic' ? 'https://t.me/' + username +
      (location.pathname === '/admin.html' ? '?startapp=admin' : '?startapp=issue') : botEntry(username);
    share.textContent = ru ? 'Открыть приложение в Telegram' : 'Open the app in Telegram';
    const panel = notice.querySelector('.launch-referrals');
    panel.removeAttribute('aria-labelledby'); panel.replaceChildren(share);
  }
  async function check() {
    if (opened || checking || document.hidden) return;
    checking = true; clearTimeout(wakeup); retry.hidden = true;
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(),10000);
    const request = {cache:'no-store',credentials:'same-origin',signal:controller.signal};
    try {
      if (tg?.initData && !attemptedSignIn && await tryTelegram(request)) return;
      const response = await fetch(base + 'api/launch',request);
      if (!response.ok) throw Error('Launch time unavailable');
      const data = await response.json();
      if (data.remainingMs !== 0) return applyLaunchInfo(data);
      if (storefront) start(waitingSession,true);
      else if (!tg?.initData || !await tryTelegram(request)) reopenInTelegram();
    } catch {
      if (!waitingSession) attemptedSignIn = false;
      retry.hidden = false;
      wakeup = setTimeout(check,deadline<=performance.now()?2000:30000);
    } finally { clearTimeout(timeout); checking = false; }
  }
  function resume() {
    paintClock();
    if (document.hidden) return;
    if (appVersion) checkVersion(() => !opened);
    void check();
  }
  retry.onclick = check;
  document.addEventListener('visibilitychange',resume,options);
  window.addEventListener('pageshow',event => { if (event.persisted) resume(); },options);
  if (tg?.isVersionAtLeast?.('8.0')) {
    tg.onEvent('activated',resume);
    events.signal.addEventListener('abort',()=>tg.offEvent('activated',resume),{once:true});
  }
  if (appVersion) void clearOldAssets();
  resume();
}
if (!pilotRedirect()) waitForLaunch();
