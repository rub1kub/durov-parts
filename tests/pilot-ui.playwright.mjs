// After npm run build, run with Playwright available: node --test tests/pilot-ui.playwright.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Address, Cell } from '@ton/core';
import { loadRelease } from '../server/config.mjs';
import {primaryPriceRequest} from '../server/primary-pricing.mjs';
import { checkoutBuyer, openLocalMounts, seedMarketListing, seedReferralHistory } from './fixtures/pilot-site.mjs';
import { listedPart } from './fixtures/referral-ledger.mjs';
import launchConfig from '../config/launch.json' with {type:'json'};
const launchPlan={...launchConfig,storefrontClosed:false};

const { chromium } = createRequire(import.meta.url)('playwright');
let site, mounts;
const shots = process.env.DUROV_QA_SCREENSHOTS;
let browser;

before(async () => {
  mounts = await openLocalMounts();
  site = new URL(mounts.origin);
  if (shots) await mkdir(shots, { recursive: true });
  browser = await chromium.launch({ channel: process.env.DUROV_QA_CHROME });
});
after(async () => { await browser?.close(); await mounts?.close(); });

async function mobile(t, width, locale, reducedMotion = 'no-preference', origin = site.origin) {
  const context = await browser.newContext({
    viewport: { width, height: width === 360 ? 740 : 844 }, locale, reducedMotion,
    hasTouch: true, isMobile: true, deviceScaleFactor: 1, serviceWorkers: 'block'
  });
  t.after(() => context.close());
  await context.route(url => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin,
    route => route.abort('blockedbyclient'));
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  return { page, cdp: await context.newCDPSession(page) };
}

async function installLocalWallet(page, address, network='-3') {
  const prompts = [], manifests = [];
  await page.exposeFunction('captureWallet', (manifest, returnUrl) => manifests.push({manifest, returnUrl}));
  await page.exposeFunction('capturePrompt', (transaction, ui) => prompts.push({transaction, ui}));
  await page.addInitScript(({address,network}) => {
    window.durovTestWallet = {
      account: {chain: network, address},
      opened: (...args) => window.captureWallet(...args),
      async prompt(transaction, ui) {
        await window.capturePrompt(transaction, ui);
        return window.confirm('Local test wallet') ? 'approve' : 'decline';
      }
    };
  }, {address,network});
  // Only TON Connect is replaced. The Telegram bridge, app, wallet adapter and HTTP APIs run locally.
  const walletModule = await build({
    entryPoints: [fileURLToPath(new URL('../web/wallet.js', import.meta.url))],
    alias: {'@tonconnect/ui': fileURLToPath(new URL('./fixtures/tonconnect-dialog.mjs', import.meta.url))},
    bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent'
  });
  await page.route(/\/bundles\/chunks\/wallet-[^/?]+\.js(?:\?.*)?$/, route =>
    route.fulfill({contentType: 'text/javascript', body: walletModule.outputFiles[0].text}));
  return {prompts, manifests};
}

async function walletDecision(page, button, approve) {
  const decision = page.waitForEvent('dialog').then(async dialog => {
    assert.equal(dialog.type(), 'confirm');
    if (approve) await dialog.accept(); else await dialog.dismiss();
  });
  await Promise.all([decision, button.click()]);
}

async function screenshot(page, name) {
  if (!shots) return;
  await new Promise(resolve => setTimeout(resolve, 220));
  await page.screenshot({ path: join(shots, name + '.png') });
}

async function cleanPage(page, cdp, width) {
  const text = await page.locator('body').innerText();
  assert.doesNotMatch(text, /^Durov Parts$/m);
  assert.doesNotMatch(text, /notify me|release alerts|launch notifications|уведомить о старте|подписаться на уведомления/i);
  assert.equal(await page.locator('[data-action="notify"], a[href*="start=notify"]').count(), 0);
  const { cssContentSize } = await cdp.send('Page.getLayoutMetrics');
  assert.equal(cssContentSize.width, width);
}

async function step(page, n) {
  await page.locator('.intro[data-intro="' + n + '"]').waitFor();
  const nav = page.locator('#intro-nav');
  assert.match(await nav.getAttribute('aria-label'), new RegExp(String(n + 1)));
  assert.equal(await nav.locator('.intro-position, .intro-track, i').count(), 0);
  assert.doesNotMatch(await nav.innerText(), /\d/);
}

async function finishIntro(page) {
  await page.locator('.intro, #tabs:visible').first().waitFor();
  const advance = page.locator('[data-action="continue"]');
  for (let i = 0; i < 3 && await advance.isVisible(); i++) await advance.click();
  await page.locator('#tabs [data-tab="profile"]').waitFor();
}

function assertTelegramShare(href, invite, text) {
  const url = new URL(href, 'https://t.me');
  assert.equal(url.origin + url.pathname, 'https://t.me/share/url');
  assert.doesNotMatch(url.search, /\+/, 'Telegram can display a raw + literally');
  assert.deepEqual(Object.fromEntries(url.searchParams), {url:invite, text});
}

async function readVotingIntro(page) {
  for (let n = 0; n < 2; n++) {
    await step(page, n);
    await page.locator('[data-action="continue"]').click();
  }
  await step(page, 2);
  return page.locator('.intro[data-intro="2"] .lead').innerText();
}

for (const width of [360, 390]) {
  for (const locale of ['ru-RU', 'en-US']) {
    for (const mount of ['/', '/test/']) {
      test('animated onboarding, gallery and four tabs on ' + mount + ' at ' + width + ' in ' + locale, async t => {
        const { page, cdp } = await mobile(t, width, locale);
        const pilot = mount === '/test/';
        const lang = locale.slice(0, 2);
        const name = (pilot ? 'pilot' : 'storefront') + '-' + lang + '-' + width;
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const [response] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === mount + 'api/release'),
          page.goto(new URL(mount, site).href)
        ]);
        assert.equal(response.status(), 200);
        const release = await response.json();
        assert.equal(release.network, pilot ? '-3' : '-239');
        await step(page, 0);
        assert.equal(await page.locator('html').getAttribute('lang'), lang);
        assert.equal(await page.locator('#network').isVisible(), pilot);
        if (pilot) assert.equal((await page.locator('#network').innerText()).trim(), lang === 'ru' ? 'Тестовая сеть' : 'Testnet');
        else {
          assert.equal(release.phase, 'prelaunch');
          assert.equal(release.primaryPriceNano, null);
          assert.equal(release.original, null);
        }
        await cleanPage(page, cdp, width);
        const advance = page.locator('[data-action="continue"]');
        for (let current = 0; current < 3; current++) {
          await step(page, current);
          const intro = page.locator('.intro');
          await intro.locator('[role="img"], img, video, canvas, [data-art], [data-intro-art]').first().waitFor();
          assert.equal(await intro.locator('#quantity').count(), 0);
          assert.ok((await intro.locator('h1').innerText()).trim());
          assert.ok((await intro.locator('p').first().innerText()).length < 250);
          assert.ok(await page.locator('[data-action="back"]:visible').count() <= 1);
          if (current === 1 || (pilot && ((lang === 'ru' && width === 360) || (lang === 'en' && width === 390))))
            await screenshot(page, name + '-intro-' + (current + 1));
          await advance.click();
        }
        await page.locator('#tabs [data-tab="home"]').waitFor();
        assert.deepEqual((await page.locator('#tabs [data-tab]').evaluateAll(nodes => nodes.map(n => n.dataset.tab))).sort(),
          ['holders', 'home', 'market', 'profile']);
        assert.equal(await page.locator('main [data-page="market"], main .link-list').count(), 0);
        await page.locator('main img, main [data-gallery], main [data-art]').first().waitFor();
        assert.equal(await page.locator('main .primary').count(), 1);
        const buy = page.locator('main [data-action="buy"]');
        const price = Number(release.offerPriceNano) / 1e9;
        const priceLabel = price.toLocaleString(lang,{minimumFractionDigits:2,maximumFractionDigits:2});
        assert.equal(await buy.innerText(), (lang === 'ru' ? 'Купить' : 'Buy') + (price ? ' · ' + priceLabel + ' TON' : ''));
        const help = page.locator('#gift-help');
        const helpBox = await help.boundingBox();
        assert.equal((await help.innerText()).trim(), '?');
        assert.ok(helpBox.x > width / 2 && helpBox.y >= 0 && helpBox.y < 65);
        if (!pilot) {
          assert.equal(await page.locator('.purchase-stock strong').innerText(), release.limit.toLocaleString(lang));
          assert.match(await page.locator('.purchase-stock').innerText(), lang === 'ru' ? /Тираж коллекции/ : /Collection size/);
        }
        const input = page.locator('#quantity');
        await input.fill('7');
        const percent = digit => '0' + (lang === 'ru' ? ',' : '.') + digit + '%';
        assert.ok((await page.locator('#estimate').innerText()).includes(percent(7)));
        await page.locator('[data-step="1"]').click();
        assert.equal(await input.inputValue(), '8');
        assert.ok((await page.locator('#estimate').innerText()).includes(percent(8)));
        assert.equal(await page.locator('[data-action="back"]:visible').count(), 0);
        await cleanPage(page, cdp, width);
        await screenshot(page, name + '-home');
        if (!pilot) {
          await buy.click();
          await page.getByRole('heading', {name:lang==='ru'?'Кошелёк':'Wallet',exact:true}).waitFor();
          assert.equal(await page.locator('.payment-notice').count(), 0);
          assert.equal(await page.locator('.checkout-designs img').evaluateAll(async images => {
            await Promise.all(images.map(image => image.decode()));
            return images.filter(image => image.naturalWidth === 576).length;
          }), 3);
          assert.match(await page.locator('.payment-selection').innerText(), /8 NFT/);
          await screenshot(page,name+'-payment');
          assert.equal(await page.locator('[data-action="create-order"]:enabled, [data-action="sign-order"]:enabled').count(), 0);
          await page.locator('main [data-action="back"]').click();
          assert.equal(await input.inputValue(), '8');
        }
        await help.click();
        await page.locator('main .art').waitFor();
        await page.locator('[data-action="back"]').click();
        const [market] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === mount + 'api/market'),
          page.locator('[data-tab="market"]').click()
        ]);
        assert.equal(market.status(), 200);
        const book = await market.json();
        assert.equal(book.open, false);
        assert.deepEqual(book.lots, []);
        await page.getByRole('heading', {name: lang === 'ru' ? 'Маркет' : 'Market', exact:true}).waitFor();
        assert.equal(await help.isVisible(), false);
        await page.locator('[data-tab="holders"]').click();
        await page.getByRole('heading', {name: lang === 'ru' ? 'Держатели' : 'Holders', exact:true}).waitFor();
        assert.equal(await help.isVisible(), false);
        if (!pilot) {
          await page.locator('.holders-empty').waitFor();
          await screenshot(page,name+'-holders');
        }
        const [ballot] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === mount + 'api/voting'),
          page.locator('[data-tab="profile"]').click()
        ]);
        assert.equal((await ballot.json()).supported, false);
        assert.equal(await page.locator('main [data-page="voting"]').count(), 0);
        assert.equal(await page.locator('main [data-page="terms"]').isVisible(), true);
        assert.equal(await help.isVisible(), false);
        await page.locator('main [data-page="settings"]').click();
        await cleanPage(page, cdp, width);
        await page.goBack();
        await page.locator('main [data-page="settings"]').waitFor();
        await page.locator('[data-tab="home"]').click();
        await page.reload();
        await input.waitFor();
        assert.equal(await input.inputValue(), '8');
        assert.deepEqual(errors, []);
      });
    }
  }
}

test('mainnet chat permission is contextual and never submits a purchase', async t => {
  const app = await openLocalMounts();
  t.after(() => app.close());
  const buyer = checkoutBuyer(app.main.db, 'ru', { start: 'main', linked: false });
  const { page } = await mobile(t, 360, 'ru', 'reduce', app.origin);
  const requests = [];
  page.on('request', req => { if (req.method() === 'POST') requests.push(new URL(req.url()).pathname); });
  await page.addInitScript(() => {
    window.writePrompts = 0;
    window.TelegramWebviewProxy = {postEvent(type) { if (type === 'web_app_request_write_access') window.writePrompts++; }};
  });
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  await page.locator('[data-action="buy"]').click();
  const messages = page.locator('[data-action="allow-messages"]');
  const connect = page.locator('[data-action="connect-wallet"]');
  await messages.waitFor();
  assert.equal(await page.evaluate(() => window.writePrompts), 0);
  assert.match(await connect.innerText(), /TON Connect/);
  await messages.click();
  assert.equal(await messages.isDisabled(), true);
  assert.equal(await connect.isEnabled(), true);
  await page.evaluate(() => window.Telegram.WebView.receiveEvent('write_access_requested', {status:'cancelled'}));
  assert.equal(await messages.isEnabled(), true);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await page.evaluate(() => window.writePrompts), 1);
  await messages.click();
  await page.evaluate(() => window.Telegram.WebView.receiveEvent('write_access_requested', {status:'allowed'}));
  await messages.waitFor({state:'detached'});
  await page.locator('#tabs [data-tab="profile"]').click();
  await page.locator('main [data-page="chat"]').click();
  assert.equal(await messages.count(), 0);
  assert.equal(requests.some(path => /\/(?:orders|chat)$/.test(path)), false);
});

test('profile keeps the same shortcuts and menu positions while voting loads, fails and recovers', async t => {
  const app = await openLocalMounts();
  const buyer = checkoutBuyer(app.main.db, 'ru', { start: 'home' });
  const {page} = await mobile(t, 390, 'ru-RU', 'reduce', app.origin);
  t.after(() => app.close());
  const releaseUrl = app.origin + '/api/release', votingUrl = app.origin + '/api/voting';
  const release = await (await page.request.get(releaseUrl)).json();
  await page.route(releaseUrl, route => route.fulfill({json: {
    ...release, partsCollection: 'local-collection', contractVersion: 4, phase: 'primary', sold: 0, indexedAt: Math.floor(Date.now() / 1000)
  }}));
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  let status = 200;
  const pending = Promise.withResolvers();
  const ballot = {version:4, supported:true, state:'idle', round:0, total:1000, threshold:501, keepVotes:0,
    sellVotes:0, upgradeSellVotes:0, eligibleIndices:[], eligibleOpenIndices:[], indexedAt:Math.floor(Date.now() / 1000)};
  await page.route(votingUrl, async route => {
    await pending.promise;
    return route.fulfill({status, json: status === 200 ? ballot : {}});
  });
  const invite = page.locator('.profile-shortcuts [data-page="invite"]');
  const pagesIn = group => page.locator(group + ' [data-page]').evaluateAll(items => items.map(el => el.dataset.page));
  async function checkMenu() {
    assert.deepEqual(await pagesIn('.profile-shortcuts'), ['parts','invite']);
    assert.deepEqual(await pagesIn('.profile-menu'), ['orders','chat','terms','settings','voting']);
  }
  const profileTab = page.locator('#tabs [data-tab="profile"]');
  await Promise.all([page.waitForRequest(votingUrl), profileTab.click()]);
  await page.locator('.profile-card').waitFor();
  await checkMenu();
  const position = await invite.boundingBox();
  const fetched = page.waitForResponse(votingUrl);
  pending.resolve();
  await (await fetched).finished();
  await checkMenu();
  assert.deepEqual(await invite.boundingBox(), position);
  await screenshot(page, 'profile-fixed-menu-ru');

  status = 503;
  await page.locator('#tabs [data-tab="home"]').click();
  await Promise.all([page.waitForResponse(votingUrl), profileTab.click()]);
  await checkMenu();
  await page.locator('.profile-menu [data-page="voting"]').click();
  const retry = page.locator('[data-action="reload-voting"]');
  await retry.waitFor();
  status = 200;
  await retry.click();
  await page.getByText('Оригинал на хранении.', {exact:true}).waitFor();
});

for (const [locale, motion, dark] of [['ru-RU','no-preference',false], ['en-US','reduce',true]]) {
  test('holders skeleton follows the rows, cache, empty and failure states in ' + locale, async t => {
    const app = await openLocalMounts();
    const buyer = checkoutBuyer(app.main.db, locale.slice(0,2), { start: 'home' });
    const {page} = await mobile(t, 360, locale, motion, app.origin);
    t.after(() => app.close());
    const launch = new URLSearchParams(buyer.hash.slice(1));
    launch.set('tgWebAppThemeParams', JSON.stringify({bg_color:dark ? '#151619' : '#ffffff'}));
    await page.goto(app.origin + '/#' + launch);
    await finishIntro(page);
    const listUrl = app.origin + '/api/holders?page=0';
    const pending = Promise.withResolvers();
    const indexedAt = Math.floor(Date.now() / 1000);
    await page.route(listUrl, async route => {
      await pending.promise;
      return route.fulfill({json:{indexedAt, holders:[{owner:'local-wallet', name:'Alex', count:5}], more:true}});
    });
    const holdersTab = page.locator('#tabs [data-tab="holders"]');
    await Promise.all([page.waitForRequest(listUrl), holdersTab.click()]);
    const skeleton = page.locator('.ranking-skeleton');
    await skeleton.waitFor();
    assert.equal(await skeleton.getAttribute('role'), 'status');
    assert.equal(await skeleton.locator('.skeleton-rows .holder').count(), 5);
    assert.match(await skeleton.ariaSnapshot(), locale === 'ru-RU' ? /Загружаем рейтинг/ : /Loading holders/);
    assert.equal(await skeleton.locator('button, a, ol').count(), 0);
    assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), dark);
    const animation = await skeleton.locator('.skeleton-rows').evaluate(el => getComputedStyle(el,'::after').animationName);
    assert.equal(animation, motion === 'reduce' ? 'none' : 'ranking-shimmer');
    await skeleton.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)).then(() => {}));
    const firstRow = await skeleton.locator('.holder').first().boundingBox();
    await screenshot(page, dark ? 'holders-skeleton-dark' : 'holders-skeleton-light');
    pending.resolve();
    const confirmed = page.locator('.ranking .holder');
    await confirmed.getByText('Alex').waitFor();
    assert.deepEqual(await confirmed.boundingBox(), firstRow);
    assert.equal(await skeleton.count(), 0);
    await page.locator('#tabs [data-tab="profile"]').click();
    await holdersTab.click();
    assert.ok(await confirmed.isVisible());
    assert.equal(await skeleton.count(), 0);

    const nextUrl = app.origin + '/api/holders?page=1';
    let status = 503;
    await page.route(nextUrl, route => route.fulfill({status, json:status === 200 ? {indexedAt, holders:[], more:false} : {}}));
    await page.locator('[data-action="next-page"]').click();
    const retry = page.locator('[data-action="reload-holders"]');
    await retry.waitFor();
    assert.equal(await skeleton.count(), 0);
    status = 200;
    await retry.click();
    await page.locator('.holders-empty').waitFor();
    assert.equal(await skeleton.count(), 0);
    assert.equal(await retry.count(), 0);
  });
}

test('pilot holders use the indexed ownership, privacy and pagination', async t => {
  const app = await openLocalMounts({checkout:true});
  t.after(() => app.close());
  const db = app.pilot.db, buyer = checkoutBuyer(db,'ru');
  db.prepare('UPDATE users SET public_name=0 WHERE wallet=?').run(buyer.address);
  const address = index => '0:' + index.toString(16).padStart(64,'0');
  const insert = db.prepare('INSERT INTO holdings(idx,address,owner) VALUES(?,?,?)');
  for (let i=0;i<28;i++) insert.run(i,address(1000+i),i<3 ? buyer.address : address(i));
  const current = JSON.parse(db.prepare('SELECT data FROM snapshot WHERE id=1').get().data);
  Object.assign(current, {sold:28,nextIndex:28,holdingsAt:Math.floor(Date.now()/1000)});
  db.prepare('UPDATE snapshot SET data=?,updated=? WHERE id=1').run(JSON.stringify(current),Math.floor(Date.now()/1000));
  const { page } = await mobile(t,360,'ru','reduce',app.origin);
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  await page.locator('#tabs [data-tab="holders"]').click();
  const mine = page.locator('.ranking .mine');
  await mine.waitFor();
  assert.match(await mine.innerText(), /3 NFT/);
  assert.match(await mine.innerText(), /0,3%/);
  assert.match(await mine.locator('bdi').innerText(), /^UQ[\w-]+…[\w-]+$/);
  assert.notEqual(await mine.locator('bdi').innerText(), 'QA');
  assert.equal(await page.locator('.holder').count(),25);
  await screenshot(page,'holders-pilot-360');
  await page.locator('[data-action="next-page"]').click();
  await page.locator('ol[start="26"]').waitFor();
  assert.equal(await page.locator('.holder').count(),1);
  await page.locator('[data-action="my-rank"]').click();await mine.waitFor();
  await page.locator('[data-tab="profile"]').click();
  assert.equal(await page.locator('main [data-page="chat"]').count(),0);
});

test('home stock follows confirmed primary sales and refreshes without replacing the active purchase', async t => {
  const {page} = await mobile(t, 360, 'en-US', 'reduce');
  const url = new URL('/test/api/release', site).href;
  const release = await (await page.request.get(url)).json();
  const confirmed = { ...release, phase: 'primary', partsCollection: 'local-fixture', indexedAt: 1700000000, sold: 2 };
  let snapshot = confirmed;
  await page.route(url, route => snapshot ? route.fulfill({json:snapshot}) : route.fulfill({status:503,json:{}}));
  await page.clock.install();
  await page.goto(new URL('/test/', site).href);
  await finishIntro(page);
  const stock = page.locator('.purchase-stock');
  const input = page.locator('#quantity');
  await stock.getByText('998', {exact:true}).waitFor();
  await input.fill('7');
  await input.focus();
  await input.evaluate(el => { window.qaQuantity = el; });
  assert.equal(await stock.locator('strong').innerText(), '998');
  async function refresh(next, text) {
    snapshot = next;
    await Promise.all([page.waitForResponse(url), page.clock.fastForward(30001)]);
    await stock.getByText(text, {exact:true}).waitFor();
  }
  await refresh({...confirmed, sold:999}, 'Last part');
  assert.equal(await stock.locator('strong').innerText(), '1');
  assert.equal(await input.inputValue(), '7');
  assert.ok(await input.evaluate(el => document.activeElement === el && el === window.qaQuantity));
  assert.equal(await page.locator('[data-action="buy"]').isDisabled(), true);
  await input.fill('1');
  assert.equal(await page.locator('[data-action="buy"]').isEnabled(), true);
  await refresh({...confirmed, sold:1000, phase:'secondary'}, '0');
  assert.ok(await page.getByRole('button', {name:'Sold out', exact:true}).isDisabled());
  await refresh({...confirmed, phase:'prelaunch', sold:null, indexedAt:null}, 'Checking stock…');
  assert.equal(await stock.locator('strong').count(), 0);
  await refresh(null, 'Stock unavailable');
  assert.equal(await stock.locator('strong').count(), 0);
  await refresh({...confirmed, sold:900}, 'Final parts');
  assert.equal(await stock.locator('strong').innerText(), '100');
});

test('settings replays all three slides in both languages and preserves Telegram Back history', async t => {
  const app = await openLocalMounts({checkout:true});
  t.after(() => app.close());
  const buyer = checkoutBuyer(app.pilot.db, 'ru');
  const {page} = await mobile(t, 320, 'ru-RU', 'reduce', app.origin);
  await page.setViewportSize({width:320, height:568});
  await page.addInitScript(() => { window.TelegramWebviewProxy = {postEvent() {}}; });
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  await page.locator('#quantity').fill('4');
  await page.locator('[data-tab="profile"]').click();
  await page.locator('main [data-page="settings"]').click();
  const next = page.locator('[data-action="continue"]');
  const nativeBack = () => page.evaluate(() => window.Telegram.WebView.receiveEvent('back_button_pressed', {}));
  const fits = await page.locator('#language').evaluate(el => {
    const style = getComputedStyle(el);
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const space = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return canvas.measureText(el.selectedOptions[0].text).width <= space + 1;
  });
  assert.ok(fits, 'The automatic language choice fits in the closed picker');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.locator('#vibration').uncheck();
  for (const [lang, label] of [['ru','Пройти знакомство ещё раз'], ['en','Replay introduction']]) {
    await page.locator('#language').selectOption(lang);
    const replay = page.getByRole('button',{name:label});
    await replay.click();
    await step(page, 0);
    assert.equal(await page.locator('#gift-help').isVisible(), false);
    await nativeBack();
    await replay.waitFor();
    await replay.click();
    for (let i = 0; i < 3; i++) {
      await step(page, i);
      await next.click();
    }
    await replay.waitFor();
    assert.equal(await page.locator('#vibration').isChecked(), false);
    assert.equal(await page.locator('#language').inputValue(), lang);
  }
  await nativeBack();
  await page.locator('main [data-page="settings"]').waitFor();
  await page.locator('[data-tab="home"]').click();
  assert.equal(await page.locator('#quantity').inputValue(), '4');
  assert.equal(await page.locator('#gift-help').isVisible(), true);
});

async function swipe(cdp, x1, x2, y) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y }] });
  for (let i = 1; i <= 4; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: x1 + (x2 - x1) * i / 4, y }]
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const [locale, choices] of [
  ['ru-RU', [/сохранить подарок/i, /продать целиком/i, /улучшить и продать/i]],
  ['en-US', [/keep the gift/i, /sell it whole/i, /upgrade and sell it/i]]
]) {
  test('V4 onboarding shows three decisions with an empty voting index in ' + locale, async t => {
    const settings = loadRelease(fileURLToPath(new URL('../chain/v4/public/pilot-plan.json', import.meta.url)));
    const app = await openLocalMounts({ pilotSettings: settings });
    t.after(() => app.close());
    const { page } = await mobile(t, 390, locale, 'reduce', app.origin);
    const [release, voting] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/release'),
      page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/voting'),
      page.goto(app.origin + '/test/')
    ]);
    assert.equal(release.status(), 200);
    assert.equal((await release.json()).contractVersion, 4);
    assert.equal(voting.status(), 200);
    const index = await voting.json();
    assert.equal(index.supported, false);
    assert.equal(index.indexedAt, null);
    const rules = await readVotingIntro(page);
    assert.match(rules, /501/);
    for (const choice of choices) assert.match(rules, choice);
    assert.doesNotMatch(rules, /\bV3\b/i);
    await screenshot(page, 'v4-empty-index-' + locale.slice(0, 2) + '-intro-3');
  });
}

test('Telegram launch hash, native Back and onboarding swipe use the bundled bridge', async t => {
  const { page, cdp } = await mobile(t, 390, 'en-US', 'reduce');
  // This local host captures presentation events only. No identity or wallet is supplied.
  const backEvents = [];
  await page.exposeFunction('recordBackVisibility', visible => backEvents.push(visible));
  await page.addInitScript(() => {
    window.TelegramWebviewProxy = { postEvent(name, data) {
      if (name === 'web_app_setup_back_button') window.recordBackVisibility(JSON.parse(data).is_visible);
    } };
    window.addEventListener('qaNativeBack', () => window.Telegram.WebView.receiveEvent('back_button_pressed', {}));
  });
  const hash = '#tgWebAppStartParam=test&tgWebAppVersion=8.0&tgWebAppPlatform=tdesktop';
  const releasePaths = [];
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (path.endsWith('/api/release')) releasePaths.push(path);
  });
  await page.goto(new URL('/' + hash, site).href);
  await page.waitForURL(url => url.pathname === '/test/');
  await step(page, 0);
  assert.equal(new URL(page.url()).hash, hash);
  const heading = await page.locator('main h1').boundingBox();
  await swipe(cdp, 285, 85, Math.round(heading.y + heading.height / 2));
  await step(page, 1);
  assert.equal(await page.locator('[data-action="back"]:visible').count(), 0);
  await page.locator('body').dispatchEvent('qaNativeBack');
  await step(page, 0);
  assert.ok(backEvents.includes(true));
  assert.equal(backEvents.at(-1), false);
  assert.equal(await page.locator('.art.playing').count(), 0);
  await page.locator('.intro [role="img"], .intro img, .intro video, .intro [data-art], .intro [data-intro-art]').first().waitFor();
  await page.reload();
  await step(page, 0);
  assert.equal(new URL(page.url()).hash, hash);
  assert.ok(releasePaths.length > 0 && releasePaths.every(path => path === '/test/api/release'));
});

test('scheduled launch covers deep links and admits a signed Telegram member on either entry',async t=>{
  const launch={...launchPlan,opensAt:new Date(Date.now()+3600000).toISOString(),telegramIds:[11]};
  const app=await openLocalMounts({launch});
  t.after(()=>app.close());
  const {page}=await mobile(t,390,'ru-RU','reduce',app.origin);
  const sessions=[],releases=[];
  page.on('request',r=>{
    if(new URL(r.url()).pathname==='/api/session')sessions.push(1);
    if(new URL(r.url()).pathname==='/api/release')releases.push(!!r.headers().authorization);
  });
  for(const path of ['/?tab=market','/test/','/issue.html','/admin.html']){
    await page.goto(app.origin+path);
    await page.getByRole('heading',{name:launch.notice.ru,exact:true}).waitFor();
    assert.equal(await page.locator('#tabs,#view,#action').count(),0);
  }
  const member=checkoutBuyer(app.main.db,'ru',{start:'profile',id:11,linked:false});
  await page.goto(app.origin+'/'+member.hash);
  await page.locator('.intro').waitFor();
  await finishIntro(page);
  await page.locator('#tabs [data-tab="profile"]').click();
  await page.locator('.profile-card').waitFor();
  assert.equal(sessions.length,1);
  assert.ok(releases.length && releases.every(Boolean));
  const owner=checkoutBuyer(app.main.db,'ru',{start:'issue',id:11,linked:false});
  await page.goto(app.origin+'/issue.html'+owner.hash);
  await page.locator('#action:enabled').waitFor();
  assert.equal(sessions.length,2);
  const visitor=checkoutBuyer(app.main.db,'en',{start:'profile',id:12,linked:false});
  const denied=page.waitForResponse(r=>r.status()===403 && new URL(r.url()).pathname==='/api/session');
  await page.goto(app.origin+'/'+visitor.hash);
  await denied;
  await page.getByRole('heading',{name:launch.notice.en,exact:true}).waitFor();
  assert.equal(await page.locator('#view,#tabs').count(),0);
});

test('waiting guests and signed Telegram visitors land on the purchase home at opening',async t=>{
  const launch={...launchPlan,opensAt:new Date(Date.now()+5000).toISOString(),telegramIds:[]};
  const app=await openLocalMounts({launch});
  t.after(()=>app.close());
  const {page}=await mobile(t,360,'ru-RU','reduce',app.origin);
  const signed=await mobile(t,390,'ru-RU','reduce',app.origin);
  const visitor=checkoutBuyer(app.main.db,'ru',{start:'home',id:31,linked:false});
  let signIns=0;
  signed.page.on('request',req=>{ if(new URL(req.url()).pathname==='/api/session') signIns++; });
  const profile=signed.page.waitForResponse(res=>new URL(res.url()).pathname==='/api/profile' && res.status()===200,{timeout:15000});
  const visitors=[[page,''],[signed.page,visitor.hash]];
  await Promise.all(visitors.map(async ([tab,hash])=>{
    await tab.goto(app.origin+'/?tab=market'+hash);
    await tab.locator('#launch-notice').waitFor();
    await tab.locator('main [data-action="buy"]').waitFor({timeout:12000});
    assert.equal(await tab.locator('#launch-notice,.intro').count(),0);
    assert.equal(new URL(tab.url()).searchParams.get('tab'),null);
    assert.equal(new URL(tab.url()).hash,hash);
  }));
  await profile;
  assert.equal(signIns,1);
});

test('waiting room counts down, turns real cards and shares only the signed visitor’s referral',async t=>{
  const launch={...launchPlan,opensAt:new Date(Date.now()+180000).toISOString(),telegramIds:[]};
  const app=await openLocalMounts({launch});
  const {page}=await mobile(t,390,'ru-RU','reduce',app.origin);
  t.after(()=>app.close());
  await page.addInitScript(()=>{
    window.qaEvents=[];
    window.TelegramWebviewProxy={postEvent:(name,data)=>window.qaEvents.push({name,data})};
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.qaCopy=text;}}});
  });
  await page.goto(app.origin+'/');
  const share=page.locator('#launch-share'), field=page.locator('#launch-link');
  const invites=page.locator('#launch-invite-toggle');
  await page.getByRole('heading',{name:launch.notice.ru}).waitFor();
  const viewportEvents=()=>page.evaluate(()=>window.qaEvents.map(e=>e.name).filter(name=>['web_app_ready','web_app_expand'].includes(name)));
  assert.deepEqual(await viewportEvents(),['web_app_ready']);
  assert.equal(await page.locator('.launch-deck img').count(),1);
  assert.equal(await invites.getAttribute('aria-expanded'),'false');
  assert.equal(await share.isVisible(),false);
  assert.equal(await share.getAttribute('href'),'https://t.me/durovparts_app?startapp');
  assert.equal(await field.isVisible(),false);
  const timer=page.getByRole('timer'), seconds=timer.locator('b').last();
  await page.waitForFunction(()=>/^\d{2}$/.test(document.querySelector('[role="timer"] span:last-child b')?.textContent));
  const before=await seconds.textContent();
  await page.waitForFunction(prev=>document.querySelector('[role="timer"] span:last-child b').textContent!==prev,before);
  const visitor=checkoutBuyer(app.main.db,'ru',{start:'home',id:32,linked:false});
  await page.goto(app.origin+'/?tab=home'+visitor.hash);
  assert.deepEqual(await viewportEvents(),['web_app_ready','web_app_expand']);
  const expandedHeight=await page.evaluate(()=>{
    window.Telegram.WebView.receiveEvent('viewport_changed',{height:812,is_state_stable:true,is_expanded:true});
    return getComputedStyle(document.querySelector('#launch-notice')).minHeight;
  });
  assert.equal(expandedHeight,'812px');
  await invites.click();
  await field.waitFor();
  const own=await field.inputValue();
  assert.match(own,/^https:\/\/t\.me\/durovparts_app\?startapp=r_[\w-]{16}$/);
  async function verifyDraft(invite, text) {
    assertTelegramShare(await share.getAttribute('href'),invite,text);
    await share.click();
    const path=await page.evaluate(()=>{
      const event=window.qaEvents.findLast(e=>e.name==='web_app_open_tg_link');
      return event && JSON.parse(event.data).path_full;
    });
    assertTelegramShare(path,invite,text);
  }
  await page.locator('#launch-copy').click(); assert.equal(await page.evaluate(()=>window.qaCopy),own);
  await verifyDraft(own,'Приглашаю стать совладельцем фигурки Дурова в Telegram.');
  await field.press('Escape');
  assert.equal(await invites.getAttribute('aria-expanded'),'false');
  assert.ok(await invites.evaluate(el=>document.activeElement===el));
  assert.equal(await page.locator('#tabs,#view').count(),0);
  assert.equal((await page.request.get(app.origin+'/api/profile')).status(),403);
  const stage=page.locator('.launch-deck .card-stage');
  const title=page.locator('[data-print-title]'), first=await title.textContent();
  await page.getByRole('button',{name:'Следующая NFT',exact:true}).click();
  await page.waitForFunction(n=>document.querySelector('[data-print-title]').textContent!==n,first);
  assert.ok(await stage.locator('.card-print img').last().evaluate(img=>img.complete && img.naturalWidth>0));
  await stage.focus(); await stage.press('ArrowRight');
  assert.notEqual(await stage.evaluate(el=>el.style.getPropertyValue('--yaw')),'');
  const box=await stage.boundingBox(), cx=box.x+box.width/2,cy=box.y+box.height/2;
  const selected=await title.textContent();
  await page.mouse.move(cx,cy); await page.mouse.down(); await page.mouse.move(cx+80,cy+20,{steps:8}); await page.mouse.up();
  assert.equal(await title.textContent(),selected);
  assert.ok(await page.evaluate(()=>window.Telegram.WebApp.isVerticalSwipesEnabled===false));
  await page.getByRole('button',{name:'Предыдущая NFT',exact:true}).click();
  await page.waitForFunction(n=>document.querySelector('[data-print-title]').textContent===n,first);
  await screenshot(page,'waiting-room-ru');
  const pilot=checkoutBuyer(app.pilot.db,'en',{start:'test',id:32,linked:false});
  await page.goto(app.origin+'/test/'+pilot.hash);
  await invites.click();
  await field.waitFor();
  assert.match(await field.inputValue(),/\?startapp=test_r_[\w-]{16}$/);
  await verifyDraft(await field.inputValue(),'Join me as a co-owner of the Durov Figurine on Telegram.');
  await page.getByRole('heading',{name:'Invite friends'}).waitFor();
});

test('an expired Telegram sign-in still lands on purchase home when sales open',async t=>{
  const launch={...launchPlan,opensAt:new Date(Date.now()+4000).toISOString(),telegramIds:[]};
  const app=await openLocalMounts({launch});
  const {page}=await mobile(t,360,'en','reduce',app.origin);
  t.after(()=>app.close());
  const visitor=checkoutBuyer(app.main.db,'en',{start:'home',id:33,linked:false});
  await page.route(app.origin+'/api/session',r=>r.fulfill({status:401,json:{}}));
  await page.goto(app.origin+'/?view=terms'+visitor.hash);
  await page.locator('#launch-notice').waitFor();
  await page.locator('main [data-action="buy"]').waitFor({timeout:12000});
  assert.equal(await page.locator('#launch-notice,.intro').count(),0);
  assert.equal(new URL(page.url()).searchParams.get('view'),null);
});

async function mockOwnerWallet(page) {
  const module = await build({
    entryPoints:[fileURLToPath(new URL('../web/issue.js',import.meta.url))],
    bundle:true,write:false,format:'iife',plugins:[{name:'test-owner-wallet',setup(builder) {
      builder.onResolve({filter:/^\.\/wallet\.js$/},()=>({path:'wallet',namespace:'test'}));
      builder.onLoad({filter:/^wallet$/,namespace:'test'},()=>({contents:`
        export async function linkWallet(){return {wallet:window.qaSigner};}
        export function walletMessageCapacity(){return 1;}
        export async function signTransaction(tx){(window.qaSigningPrompts??=[]).push(tx);return window.qaSignatureResult || 'declined';}
      `}));
    }}]
  });
  await page.route(/\/bundles\/issue-[^/?]+\.js(?:\?.*)?$/,route=>
    route.fulfill({contentType:'text/javascript',body:module.outputFiles[0].text}));
}

test('the owner can request each release signature without entering Telegram message details', async t => {
  const app = await openLocalMounts();
  t.after(() => app.close());
  const buyer = checkoutBuyer(app.main.db,'ru',{start:'issue'});
  const {page} = await mobile(t,360,'ru-RU','reduce',app.origin);
  await page.addInitScript(address => {
    window.qaSigner=address;
    // Older pages recorded ambiguous results against the step alone.
    sessionStorage.setItem('dp.issue.'+address+'.attest',String(Math.floor(Date.now()/1000)+900));
  },buyer.address);
  await mockOwnerWallet(page);
  let step,role;
  const requests=[];
  await page.route('**/api/activation',route=>{
    const data=route.request().postDataJSON();
    requests.push(data);
    return route.fulfill({json:{role,step,collection:buyer.address,priceNano:'3490000000',
      primaryFeeBps:500,secondaryFeeBps:250,settlementFeeBps:0,
      ...(data.action==='sign' && {transaction:{from:buyer.address,validUntil:Math.floor(Date.now()/1000)+900}})}});
  });
  for(const [stage,signer,title] of [['deploy','custodian','Развернуть коллекцию'],
    ['confirm','custodian','Подтвердить хранение'],['attest','registrar','Подтвердить выпуск']]) {
    step=stage;role=signer;
    await page.goto(app.origin+'/'+buyer.hash);
    await page.waitForURL(url=>url.pathname==='/issue.html');
    const signatures=requests.filter(r=>r.action==='sign').length;
    await page.getByRole('button',{name:'Подключить кошелёк',exact:true}).click();
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.equal(requests.filter(r=>r.action==='sign').length,signatures);
    assert.equal(await page.locator('input:visible,textarea:visible').count(),0);
    assert.equal(await page.locator('#price-form').isVisible(),false);
    await page.getByRole('button',{name:'Подписать в кошельке',exact:true}).click();
    await page.getByText('Подпись отклонена.',{exact:true}).waitFor();
  }
  assert.deepEqual(requests.filter(r=>r.action!=='status'),['deploy','confirm','attest'].map(step=>({action:'sign',step})));
  const sign=page.getByRole('button',{name:'Подписать в кошельке',exact:true});
  await page.evaluate(()=>{window.qaSignatureResult='unknown';});
  await sign.click();
  await page.getByText(/Кошелёк не подтвердил отправку/).waitFor();
  assert.equal(await sign.isEnabled(),true);
  await page.evaluate(()=>{window.qaSignatureResult='submitted';});
  await sign.click();
  const sent=page.getByRole('button',{name:'Отправлено · ожидаем TON',exact:true});
  await sent.waitFor();
  assert.equal(await sent.isDisabled(),true);
  await page.reload();
  await page.getByRole('button',{name:'Подключить кошелёк',exact:true}).click();
  await sent.waitFor();
  assert.equal(await sent.isDisabled(),true);
  assert.equal(requests.filter(r=>r.action==='sign').length,5);
});

test('the price admin panel requires treasury proof, signs only the entered price and waits for TON', async t=>{
  const launch={...launchPlan,opensAt:new Date(Date.now()+86400000).toISOString(),telegramIds:[39]};
  const app=await openLocalMounts({launch});
  t.after(()=>app.close());
  const buyer=checkoutBuyer(app.main.db,'ru',{start:'admin',id:39});
  const {page}=await mobile(t,360,'ru-RU','reduce',app.origin);
  await page.addInitScript(address=>{window.qaSigner=address;},buyer.address);
  await mockOwnerWallet(page);
  const settings={...loadRelease('config/release.json'),treasury:buyer.address,partsCollection:'0:'+'aa'.repeat(32)};
  let authorized=false,revision=0,rate=3490000000n;
  const edits=[];
  await page.route('**/api/activation',route=>{
    const data=route.request().postDataJSON();
    if(!authorized)return route.fulfill({status:403,json:{error:'Connect the designated signing wallet again.'}});
    if(data.action==='admin-status')return route.fulfill({json:{role:'custodian',step:'complete',collection:settings.partsCollection,
      priceNano:String(rate),primaryPricing:{address:settings.partsCollection,revision,unitPriceNano:String(rate)},
      sales:{issued:20,remaining:979,pending:1,treasuryCreditNano:'2100000000'}}});
    assert.equal(data.action,'set-price');edits.push(data);
    return route.fulfill({json:{transaction:primaryPriceRequest(settings,{revision,unitPrice:rate},data.price,data.revision,Math.floor(Date.now()/1000))}});
  });
  await page.goto(app.origin+'/'+buyer.hash);
  await page.waitForURL(url=>url.pathname==='/admin.html');
  const connect=page.getByRole('button',{name:'Подключить кошелёк казны',exact:true});
  await connect.click();await page.getByText('Подключите кошелёк казны и подтвердите владение.').waitFor();
  assert.equal(await page.locator('#price-form').isVisible(),false);
  authorized=true;await connect.click();await page.locator('#admin-summary:visible').waitFor();
  assert.equal(await page.locator('#remaining-count').innerText(),'979');
  assert.equal(await page.locator('#pending-count').innerText(),'1');
  assert.equal(await page.locator('#funds-amount').innerText(),'2,10 TON');
  const field=page.getByLabel('Новая цена доли'),sign=page.getByRole('button',{name:'Подписать изменение цены'});
  for(const invalid of ['0','3,49','4.999']){
    await field.fill(invalid);assert.equal(await sign.isDisabled(),true);
  }
  await field.fill('3,95');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(shots)await page.screenshot({path:join(shots,'admin-price-ru.png')});
  await sign.click();await page.getByText('Подпись отклонена.',{exact:true}).waitFor();
  assert.equal(await page.locator('#current-price').innerText(),'3,49');
  await page.evaluate(()=>{window.qaSignatureResult='submitted';});
  await sign.click();
  await page.getByRole('button',{name:'Ждём подтверждения в TON'}).waitFor();
  assert.equal(await page.locator('#set-price').isDisabled(),true);
  assert.equal(await page.locator('#current-price').innerText(),'3,49');
  assert.equal(await page.evaluate(()=>window.qaSigningPrompts.length),2);
  assert.deepEqual(edits,Array(2).fill({action:'set-price',price:'3,95',revision:0}));
  await page.reload();await connect.click();
  assert.equal(await page.getByRole('button',{name:'Ждём подтверждения в TON'}).isDisabled(),true);
  revision=1;rate=3950000000n;
  await page.locator('#current-price').getByText('3,95',{exact:true}).waitFor({timeout:12000});
  assert.equal(edits.length,2);
  const withdraw=page.getByRole('link',{name:'Вывести в Market'});
  assert.equal(await withdraw.getAttribute('href'),'/?tab=market&section=mine');
  await withdraw.click();
  await page.waitForURL(url=>url.pathname==='/' && url.searchParams.get('section')==='mine');
  await finishIntro(page);
  assert.equal(await page.locator('[data-action="market-mine"]').getAttribute('aria-pressed'),'true');
  const profileLink=page.getByRole('link',{name:'Админ-панель'});
  await page.locator('#tabs [data-tab="profile"]').click();await page.locator('.profile-card').waitFor();
  assert.equal(await profileLink.count(),0);
  await page.route('**/api/profile',async route=>{
    const real=await route.fetch();return route.fulfill({response:real,json:{...await real.json(),canManagePrice:true}});
  });
  await page.goto(app.origin+'/?tab=profile'+buyer.hash);
  assert.equal(await profileLink.getAttribute('href'),'/admin.html');
  await profileLink.click();await page.waitForURL(url=>url.pathname==='/admin.html');
  await connect.waitFor();
  assert.equal((await page.context().request.get(app.origin+'/test/admin.html')).status(),404);
});

test('the issued owner page opens real TON Connect without fetching JavaScript after the tap', async t => {
  const app=await openLocalMounts();
  t.after(()=>app.close());
  const owner=checkoutBuyer(app.main.db,'ru',{start:'issue',linked:false});
  const {page}=await mobile(t,360,'ru-RU','reduce',app.origin);
  await page.goto(app.origin+'/'+owner.hash);
  const connect=page.locator('#action:enabled');
  await connect.waitFor();
  const lateScripts=[];
  await page.route(url=>url.origin===app.origin && url.pathname.endsWith('.js'),route=>{
    lateScripts.push(new URL(route.request().url()).pathname);return route.abort();
  });
  const [challenge]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/wallet/challenge'),
    connect.click()
  ]);
  assert.equal(challenge.status(),200);
  await page.locator('[data-tc-modal]').first().waitFor();
  assert.deepEqual(lateScripts,[]);
});

test('the original sticker plays on the alpha puzzle and stops under reduced motion', async t => {
  const { page } = await mobile(t, 390, 'en-US');
  await page.goto(site.href);
  await finishIntro(page);
  await page.locator('#tabs [data-tab="profile"]').click();
  await page.locator('main [data-page="terms"]').click();
  const puzzleURL = await page.locator('main [data-art] .puzzle[src]').evaluate(el => el.src);
  const http = page.context().request;
  const [animation, puzzle] = await Promise.all([http.get(new URL('gift-animation.json',puzzleURL).href),http.get(puzzleURL)]);
  assert.equal(animation.status(),200);
  assert.equal(puzzle.status(),200);
  const source = gunzipSync(await readFile(new URL('../assets/original/durov-figurine.tgs', import.meta.url)));
  assert.deepEqual(await animation.json(), JSON.parse(source.toString()));
  const bytes = await puzzle.body();
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  let alpha = false;
  for (let i = 12; i + 8 < bytes.length;) {
    const tag = bytes.toString('ascii', i, i + 4);
    const size = bytes.readUInt32LE(i + 4);
    if (tag === 'VP8X') alpha ||= Boolean(bytes[i + 8] & 0x10);
    if (tag === 'VP8L') alpha ||= Boolean(bytes.readUInt32LE(i + 9) & 0x10000000);
    i += 8 + size + (size % 2);
  }
  assert.ok(alpha, 'The delivered puzzle must contain an alpha channel');
  const art = page.locator('main .art');
  await art.locator('.motion svg').waitFor();
  await page.locator('main .art.playing').waitFor();
  const frame = await art.screenshot();
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.equal(frame.equals(await art.screenshot()), false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('main .art.playing').waitFor({ state: 'detached' });
  const still = await art.screenshot({ animations: 'disabled' });
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.ok(still.equals(await art.screenshot({ animations: 'disabled' })));
  await screenshot(page, 'storefront-en-390-reduced');
});

test('onboarding shows contest figurines and real numbered NFT cards, then the home figurine rotates automatically and by tap', async t => {
  const {page} = await mobile(t,390,'ru-RU');
  await page.goto(site.origin+'/test/');
  const revision = await page.locator('html').getAttribute('data-media-revision');
  const response = await page.context().request.get(site.origin+'/test/media/contest/catalog.json?v='+revision);
  assert.equal(response.status(),200);
  const catalog = await response.json();
  const models = new Map(catalog.models.map(model => [model.id,model]));
  const manifest = JSON.parse(await readFile(new URL('../assets/contest/selection.json',import.meta.url),'utf8'));
  assert.equal(models.size,catalog.models.length);
  assert.equal(new Set(catalog.models.map(model => model.stand)).size, models.size);
  assert.deepEqual([...models.keys()].sort(),manifest.models.map(model => model.id).sort());
  assert.deepEqual(catalog.onboarding,manifest.onboarding);
  for (const expected of manifest.models) {
    const published = models.get(expected.id);
    assert.ok(published.author === expected.author && published.entry === expected.entry,
      'Each credited artist and entry must match the selected contest work');
  }
  assert.equal(catalog.onboarding.length,3);
  assert.equal(new Set(catalog.onboarding).size,3);
  for (const [n,id] of catalog.onboarding.entries()) {
    await step(page,n);
    if (n === 1) {
      const thumbnails = page.locator('.intro-cards img');
      const urls = await thumbnails.evaluateAll(async images => {
        await Promise.all(images.map(image => image.decode()));
        return images.map(image => new URL(image.currentSrc).pathname);
      });
      assert.equal(new Set(urls).size,3);
      assert.ok(urls.every(url => /\/media\/cards\/part-\d{4}\.webp$/.test(url)));
      assert.ok(urls.at(-1).endsWith('part-0749.webp'));
      await screenshot(page,'onboarding-nft-cards');
      await page.locator('[data-action="continue"]').click();
      continue;
    }
    assert.ok(models.get(id)?.animation,'An onboarding scene needs an animated contest model');
    const art = page.locator('[data-art="intro-' + n + '"]');
    await page.waitForFunction(({n,id}) => document.querySelector('[data-art="intro-' + n + '"]')?.dataset.model === id,{n,id});
    await art.locator('.model-layer.shown svg').waitFor();
    assert.ok((await art.locator('.model-layer.shown .stand').getAttribute('src')).includes(models.get(id).stand));
    assert.deepEqual(await art.locator('.figure-wash').evaluate(wash =>
      ['--wash-a','--wash-b','--wash-c'].map(name => wash.style.getPropertyValue(name))), models.get(id).palette);
    const first = await art.screenshot();
    let moved = false;
    for (let i=0; i<5 && !moved; i++) {
      await page.waitForTimeout(260);
      moved = !first.equals(await art.screenshot());
    }
    assert.ok(moved,'The visible onboarding animation should change frames');
    await screenshot(page,'contest-onboarding-ru-390-' + (n+1));
    await page.locator('[data-action="continue"]').click();
  }
  const art = page.getByRole('button',{name:/следующий конкурсный эскиз/i});
  await art.locator('.model-layer.shown svg').waitFor();
  assert.equal(await art.getAttribute('data-model'),'original');
  const alpha = await art.locator('img.puzzle').evaluate(async img => {
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
    const ctx=canvas.getContext('2d'); ctx.drawImage(img,0,0);
    const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let low=255,high=0;
    for(let i=3;i<bytes.length;i+=4) {low=Math.min(low,bytes[i]);high=Math.max(high,bytes[i]);}
    return [low,high];
  });
  assert.deepEqual(alpha,[0,255]);
  await screenshot(page,'contest-home-original-ru-390');
  // Sample painted layer opacity while moving between two models, rather than relying on a CSS declaration.
  await art.evaluate(node => {
    window.qaCrossfade = {running:true,overlap:false,intermediate:false};
    function sample() {
      const q=window.qaCrossfade;
      if(!q.running) return;
      const values=[...node.querySelectorAll('.model-layer')].map(layer => Number(getComputedStyle(layer).opacity));
      if(values.length>1) {
        q.overlap=true;
        if(values.some(value => value > 0 && value < 1)) q.intermediate=true;
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await art.tap();
  const waitChange = async (previous,timeout) => {
    await page.waitForFunction(id => {
      const displayed=document.querySelector('[data-art="home"]')?.dataset.model;
      return Boolean(displayed && displayed!==id);
    },previous,{timeout});
    return art.getAttribute('data-model');
  };
  const tapped=await waitChange('original',12000);
  assert.ok(models.has(tapped));
  await page.waitForFunction(() => window.qaCrossfade.intermediate,undefined,{timeout:3000});
  await page.evaluate(() => {window.qaCrossfade.running=false;});
  const credit=page.locator('figure[data-preview="home"] figcaption');
  if (models.get(tapped).author) assert.ok((await credit.innerText()).includes(models.get(tapped).author));
  const link = credit.locator('a');
  assert.equal(await link.getAttribute('href'),models.get(tapped).entry);
  assert.equal(await link.evaluate(el => getComputedStyle(el).textDecorationLine),'none');
  assert.ok((await art.locator('.model-layer.shown .stand').getAttribute('src')).includes(models.get(tapped).stand));
  await screenshot(page,'contest-home-tap-ru-390');
  await link.focus();
  await page.waitForTimeout(6300);
  assert.equal(await art.getAttribute('data-model'),tapped);
  assert.ok(await link.evaluate(el => document.activeElement === el));
  await page.locator('[data-action="buy"]').focus();
  const automatic=await waitChange(tapped,14000);
  assert.ok(models.has(automatic));
  await screenshot(page,'contest-home-auto-ru-390');
});

test('reduced motion keeps a still figurine and allows keyboard selection of a contest model', async t => {
  const {page}=await mobile(t,360,'en-US','reduce');
  await page.goto(site.href);
  await finishIntro(page);
  const art=page.getByRole('button',{name:/next contest concept/i});
  await page.locator('[data-art="home"][data-model="original"]').waitFor();
  assert.equal(await art.getAttribute('data-model'),'original');
  assert.equal(await page.locator('.art.playing').count(),0);
  await page.keyboard.press('Tab');
  assert.ok(await art.evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const id=document.querySelector('[data-art="home"]')?.dataset.model;
    return id && id!=='original';
  });
  const selected=await art.getAttribute('data-model');
  const still=await art.screenshot();
  await page.waitForTimeout(6600);
  assert.equal(await art.getAttribute('data-model'),selected);
  assert.equal(await page.locator('.art.playing').count(),0);
  assert.ok(still.equals(await art.screenshot()));
  await screenshot(page,'contest-reduced-en-360');
});

for (const width of [360, 390]) {
  for (const locale of ['ru', 'en']) {
    test('local checkout and SDK dialog at ' + width + ' in ' + locale, async t => {
      const app = await openLocalMounts({checkout: true});
      t.after(() => app.close());
      const buyer = checkoutBuyer(app.pilot.db, locale);
      const { page } = await mobile(t, width, locale, 'reduce', app.origin);
      const {prompts, manifests} = await installLocalWallet(page, buyer.address);
      const quantity = width===390 && locale==='en' ? 17 : 2;
      const posted = [];
      page.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/test/api/orders') posted.push(req.postDataJSON());
      });
      const [profile] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/profile'),
        page.goto(app.origin + '/' + buyer.hash)
      ]);
      assert.equal(profile.status(), 200);
      assert.equal((await profile.json()).wallet, buyer.address);
      assert.equal(new URL(page.url()).hash, buyer.hash);
      await finishIntro(page);
      await page.locator('#quantity').fill(String(quantity));
      await page.locator('main [data-action="buy"]').click();
      await page.getByRole('heading',{name:locale==='ru'?'Кошелёк':'Wallet',exact:true}).waitFor();
      assert.equal(posted.length, 0);
      assert.equal(prompts.length, 0);
      assert.ok((await page.locator('.payment-selection').innerText()).includes(quantity+' NFT'));
      assert.doesNotMatch(await page.locator('.payment-summary').innerText(), /комиссия|commission/i);
      assert.doesNotMatch(await page.locator('main').innerText(), /Резерв на сеть|Основная сеть|Network reserve|Mainnet/i);
      await screenshot(page,'payment-'+locale+'-'+width);
      const [created] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/test/api/orders'),
        walletDecision(page,page.locator('main [data-action="create-order"]'),false)
      ]);
      assert.equal(created.status(), 200);
      const quote = await created.json();
      assert.equal(quote.quantity, quantity);
      assert.equal(quote.confirmed, 0);
      assert.equal(BigInt(quote.totalNano), BigInt(quantity) * BigInt(quote.unitPriceNano));
      assert.equal(posted.length, 1);
      assert.deepEqual(Object.keys(posted[0]).sort(), ['quantity', 'requestId']);
      const tx = quote.batches[0].transaction;
      assert.equal(tx.from, buyer.address);
      assert.equal(tx.network, '-3');
      const attached=quote.batches.reduce((sum,batch)=>sum+BigInt(batch.transaction.messages[0].amount),0n);
      assert.equal(attached, BigInt(quote.totalNano) + BigInt(quote.reserveNano));
      const sign = page.locator('[data-action="sign-order"]');
      await sign.waitFor();
      assert.equal(await sign.isEnabled(), true);
      assert.equal(await page.locator('main input[type="checkbox"],[data-action="leave-order"]').count(), 0);
      assert.equal(prompts.length, 1);
      if (quantity===17) {
        assert.equal(quote.batches.length,2);
        const current=page.locator('main .line').filter({hasText:'This transfer · 16 NFT'});
        assert.equal(await current.locator('span').last().innerText(),(Number(tx.messages[0].amount)/1e9).toFixed(2)+' '+app.pilotSettings.ticker);
      }
      assert.doesNotMatch(await page.locator('main').innerText(), /резерв|network reserve|mainnet/i);
      await screenshot(page, 'checkout-' + locale + '-' + width + '-review');
      await page.getByText(/Signing was cancelled|Подписание отменено/).first().waitFor();
      await walletDecision(page, sign, true);
      await page.getByText(/wallet returned a signed transaction|Кошелёк вернул подписанную транзакцию/i).first().waitFor();
      await sign.waitFor({state:'detached'});
      assert.equal(prompts.length, 2);
      for (const prompt of prompts) {
        assert.deepEqual(prompt.transaction, tx);
        assert.ok(prompt.ui.modals.includes('before'));
      }
      assert.equal(manifests[0].manifest, app.origin + '/test/tonconnect-manifest.json');
      assert.equal(new URL(manifests[0].returnUrl).searchParams.get('startapp'), 'test');
      const http = page.context().request;
      const manifest = await (await http.get(manifests[0].manifest)).json();
      assert.equal(manifest.url, app.origin + '/test');
      assert.equal((await (await http.get(app.origin + '/tonconnect-manifest.json')).json()).url, app.origin);
      const replay = await http.post(app.origin + '/test/api/orders', {data: posted[0], headers: {Origin: app.origin}});
      assert.equal(replay.status(), 200);
      assert.equal((await replay.json()).id, quote.id);
      await page.reload();
      await page.locator('.purchase-wait').waitFor();
      assert.equal(await page.locator('[data-receipt]').count(),0);
      await screenshot(page, 'checkout-' + locale + '-' + width + '-pending');
      const {orders} = await (await http.get(app.origin + '/test/api/orders')).json();
      assert.equal(orders.length, 1);
      assert.equal(orders[0].id, quote.id);
      assert.equal(orders[0].confirmed, 0);
      assert.notEqual(orders[0].status, 'confirmed');
      assert.equal(app.main.db.prepare('SELECT count(*) n FROM purchase_orders').get().n, 0);
    });
  }
}

test('an invited buyer stays on the same order until TON confirms the referral',async t=>{
  const app=await openLocalMounts({checkout:true});t.after(()=>app.close());
  const buyer=checkoutBuyer(app.pilot.db,'en');
  const {page}=await mobile(t,390,'en-US','reduce',app.origin);
  const {prompts}=await installLocalWallet(page,buyer.address);
  await page.goto(app.origin+'/'+buyer.hash);await finishIntro(page);
  await page.locator('main [data-action="buy"]').click();
  const drafts=[];
  await page.route('**/test/api/orders',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    drafts.push(route.request().postDataJSON());
    if(drafts.length>6)return route.continue();
    await route.fulfill({status:409,contentType:'application/json',headers:{'Content-Language':'en'},
      body:JSON.stringify({code:'referral_pending',error:'Referral registration is being confirmed.',retryAfter:4})});
  });
  await page.clock.install();
  const next=()=>page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/test/api/orders');
  let response=next();
  await page.locator('[data-action="create-order"]').click();assert.equal((await response).status(),409);
  for(let i=1;i<=6;i++){
    await page.getByText('Confirming your referral on TON. Your order will open automatically.').waitFor();
    await page.waitForFunction(()=>!document.querySelector('[data-action="create-order"]').disabled);
    response=next();
    await page.clock.fastForward(31000);
    assert.equal((await response).status(),i===6?200:409);
  }
  await page.locator('[data-action="sign-order"]').waitFor();
  assert.equal(prompts.length,1);
  assert.equal(drafts.length,7);assert.equal(new Set(drafts.map(d=>d.requestId)).size,1);
  assert.ok(drafts.every(d=>d.quantity===1));
});

test('Telegram haptics, language and tab switching preserve the same purchase', async t => {
  const app = await openLocalMounts({checkout:true});
  t.after(() => app.close());
  const buyer = checkoutBuyer(app.pilot.db, 'ru');
  const {page} = await mobile(t, 390, 'en-US', 'reduce', app.origin);
  await installLocalWallet(page,buyer.address);
  // Real Telegram JS sends host events. The test host only observes their type and count.
  await page.addInitScript(() => {
    window.qaFeedback = [];
    window.TelegramWebviewProxy = {postEvent(type, detail) {
      if (type === 'web_app_trigger_haptic_feedback') window.qaFeedback.push(JSON.parse(detail));
    }};
  });
  const count = () => page.evaluate(() => window.qaFeedback.length);
  async function tap(locator, expected = 1) {
    const before = await count();
    await locator.tap();
    assert.equal(await count() - before, expected);
  }
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  await page.locator('#quantity').fill('3');
  await tap(page.locator('main [data-action="buy"]'));
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/orders' && r.request().method() === 'POST'),
    tap(page.locator('main [data-action="create-order"]'))
  ]);
  const order = await response.json();
  assert.ok(order.id);
  await page.locator('.order-status').waitFor();
  const tab = id => page.locator('#tabs [data-tab="' + id + '"]');
  await tap(tab('profile'));
  await tap(page.locator('main [data-page="settings"]'));
  const language = page.locator('#language'), enabled = page.locator('#vibration');
  assert.equal(await language.inputValue(), 'auto');
  assert.equal(await enabled.isChecked(), true);
  const baseline = await count();
  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/profile'),
    page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  ]);
  assert.equal(await count(), baseline);
  await language.selectOption('en');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await tap(enabled, 0);
  assert.equal(await enabled.isChecked(), false);
  await tap(tab('market'), 0);
  await page.getByRole('heading', {name:'Market',exact:true}).waitFor();
  await tap(tab('holders'), 0);
  await tap(tab('profile'), 0);
  assert.equal(await language.inputValue(), 'en');
  await page.reload();
  await enabled.waitFor();
  assert.equal(await enabled.isChecked(), false);
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await language.selectOption('ru');
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  await language.selectOption('auto');
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  assert.equal(await count(), 0);
  await tap(enabled);
  await screenshot(page,'settings-ru-390');
  await tap(tab('profile'));
  await tap(page.locator('main [data-page="orders"]'));
  await tap(page.locator('[data-order="' + order.id + '"]'));
  assert.match(await page.locator('.order-status').innerText(), /0 из 3/);
  assert.equal(new URL(page.url()).searchParams.get('order'), order.id);
  const data = await (await page.context().request.get(app.origin + '/test/api/orders')).json();
  assert.deepEqual(data.orders.map(o => o.id), [order.id]);
});

test('desktop browser has working help, Market, history Back and language controls', async t => {
  const context = await browser.newContext({viewport:{width:1280,height:800},locale:'en-US',reducedMotion:'reduce'});
  t.after(() => context.close());
  await context.route(url => ['http:', 'https:'].includes(url.protocol) && url.origin !== site.origin, route => route.abort());
  const page = await context.newPage();
  await page.goto(site.href);
  await finishIntro(page);
  await page.locator('main img, main [data-gallery], main [data-art]').first().waitFor();
  await screenshot(page, 'desktop-en-home');
  await page.locator('#gift-help').click();
  await page.locator('main .art .poster').waitFor();
  assert.equal(await page.locator('.art.playing').count(), 0);
  assert.equal(await page.locator('[data-action="back"]:visible').count(), 1);
  await page.goBack();
  await page.locator('#quantity').waitFor();
  await page.locator('[data-tab="market"]').click();
  await page.getByRole('heading', {name:'Market',exact:true}).waitFor();
  await screenshot(page, 'desktop-en-market');
  await page.locator('[data-tab="profile"]').click();
  await page.locator('main [data-page="settings"]').click();
  await page.locator('#language').selectOption('ru');
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  await page.keyboard.press('Tab');
  assert.ok(await page.evaluate(() => document.activeElement !== document.body));
});

test('quantity entry switches to floating numbered cards and keeps the amount through rotation', async t => {
  const {page,cdp}=await mobile(t,390,'ru-RU');
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(new URL(r.url()).pathname.includes('/media/cards/'))requests.push(r.url());});
  await page.goto(site.href);
  await finishIntro(page);
  assert.equal(await page.locator('.purchase-visual.show-cards').count(),0);
  assert.equal(requests.filter(url => !/part-(0417|0311|0749)\.webp/.test(url)).length,0);
  assert.ok(await page.locator('[data-art="home"]').isVisible());
  const input=page.locator('#quantity');
  await input.fill('3');
  const face=page.locator('.show-cards [data-card-face]');
  await face.waitFor();
  assert.equal(await face.getAttribute('data-number'),'749');
  assert.equal(await input.inputValue(),'3');
  assert.ok(await page.locator('.gift-preview[inert]').count());
  assert.equal(await face.locator('img').last().evaluate(i=>i.naturalWidth),576);
  const expectedTotal = new Intl.NumberFormat('ru-RU',{style:'decimal',minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(loadRelease().primaryPriceNano)*3/1e9);
  assert.ok((await page.locator('[data-action="buy"]').innerText()).includes(expectedTotal+' TON'));
  const stage=page.locator('.card-stage'),bounds=await stage.boundingBox();
  const x=bounds.x+bounds.width*.22,y=bounds.y+bounds.height*.49;
  await page.waitForFunction(({x,y})=>document.elementFromPoint(x,y)?.closest('.card-stage'),{x,y});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+bounds.width*.53,y:y+9}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.ok(await stage.evaluate(s=>Number.parseFloat(s.style.getPropertyValue('--yaw'))>145),await stage.getAttribute('style') || 'No drag');
  assert.equal(await face.getAttribute('data-number'),'749');
  await screenshot(page,'home-ru-card-back');
  await page.mouse.move(x+bounds.width*.53,y+9);await page.mouse.down();
  await page.mouse.move(x,y,{steps:10});await page.mouse.up();
  assert.ok(await stage.evaluate(s=>Math.abs(Number.parseFloat(s.style.getPropertyValue('--yaw')))<30));
  await screenshot(page,'home-ru-floating-card');
  await page.waitForFunction(()=>document.querySelector('.show-cards [data-card-face]')?.dataset.number!=='749',null,{timeout:9000});
  const second=await face.getAttribute('data-number');
  assert.ok(second && second!=='749');
  assert.equal(await input.inputValue(),'3');
  await input.focus();
  await page.evaluate(()=>{
    Object.defineProperty(window.visualViewport,'height',{value:405,configurable:true});
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  assert.ok(await page.locator('html.quantity-keyboard').count());
  assert.ok((await face.boundingBox()).y>=0 && (await input.boundingBox()).y+50<405);
  await page.evaluate(()=>{delete window.visualViewport.height;window.visualViewport.dispatchEvent(new Event('resize'));});
  await page.locator('[data-action="next-card"]').tap();
  await page.waitForFunction(n=>document.querySelector('.show-cards [data-card-face]').dataset.number!==n,second);
  await cleanPage(page,cdp,390);
  await page.locator('[data-action="buy"]').click();
  await page.getByText('3 NFT',{exact:true}).waitFor();
  await page.locator('[data-tab="market"]').click();
  await page.locator('[data-tab="home"]').click();
  // A tab can restore checkout. Return to its root to see the figurine again.
  if (!await input.count()) await page.locator('[data-tab="home"]').click();
  await page.locator('[data-art="home"]').waitFor();
  assert.equal(await page.locator('.show-cards').count(),0);
  assert.deepEqual(errors,[]);
});

test('stepping quantity changes the card, native vertical swipes pause for rotation, and checkout previews the selection', async t => {
  const app = await openLocalMounts();
  const buyer = checkoutBuyer(app.main.db,'ru',{start:'main',linked:false});
  const {page,cdp} = await mobile(t,360,'ru-RU','reduce',app.origin);
  t.after(() => app.close());
  await page.addInitScript(() => {
    window.swipeSettings = [];
    window.TelegramWebviewProxy = {postEvent(type,payload) {
      if (type === 'web_app_setup_swipe_behavior') window.swipeSettings.push(JSON.parse(payload).allow_vertical_swipe);
    }};
  });
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  const plus = page.locator('[data-step="1"]'), minus = page.locator('[data-step="-1"]');
  const card = n => page.locator('.show-cards [data-card-face][data-number="' + n + '"]').waitFor();
  await plus.tap(); await card(749);
  assert.equal(await page.evaluate(() => window.swipeSettings.at(-1)),false);
  const stage = page.locator('.card-stage'), box = await stage.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const scroll = await page.evaluate(() => window.scrollY);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+2,y:y+70}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.ok(await stage.evaluate(el => parseFloat(el.style.getPropertyValue('--pitch')) < -15));
  assert.equal(await page.evaluate(() => window.scrollY),scroll);
  await plus.tap(); await card(362);
  await minus.tap(); await card(975);
  // Several valid taps may arrive before the first card has decoded.
  await plus.evaluate(button => { button.click(); button.click(); button.click(); });
  await card(814);
  assert.equal(await page.locator('#quantity').inputValue(),'5');
  await page.locator('[data-action="buy"]').tap();
  assert.equal(await page.evaluate(() => window.swipeSettings.at(-1)),true);
  const examples = page.locator('[data-action="checkout-cards"]');
  assert.match(await examples.locator('.sample-2').getAttribute('src'),/part-0814\.webp/);
  await screenshot(page,'checkout-nft-examples');
  await examples.tap();
  await page.locator('.gallery-print[data-number="814"]').waitFor();
  await screenshot(page,'checkout-numbered-card');
  const nativeBack = () => page.evaluate(() => window.Telegram.WebView.receiveEvent('back_button_pressed',{}));
  await nativeBack();
  await page.locator('#sheet').waitFor({state:'hidden'});
  await page.locator('[data-action="collection"]').tap();
  await page.waitForFunction(() => document.activeElement?.id === 'sheet-title');
  assert.equal(await page.locator('#sheet-title').evaluate(el => getComputedStyle(el).outlineStyle),'none');
  await screenshot(page,'checkout-collection-sheet');
  await nativeBack();
  await page.locator('#sheet').waitFor({state:'hidden'});
  assert.ok(await page.locator('[data-action="collection"]').evaluate(el => el === document.activeElement));
});

test('home help and Market leave the tab bar fixed, and only the Market panel crossfades', async t => {
  const {page} = await mobile(t,390,'ru-RU');
  await page.goto(site.href);
  await finishIntro(page);
  async function checkBarAcrossClick(selector) {
    const samples = await page.evaluate(async selector => {
      const nav = document.getElementById('tabs'), before = nav.getBoundingClientRect();
      const x = before.left + before.width / 2, y = before.top + before.height / 2;
      const result = [];
      document.querySelector(selector).click();
      for (let i=0; i<12; i++) {
        await new Promise(requestAnimationFrame);
        result.push(nav.getBoundingClientRect().top === before.top && nav.contains(document.elementFromPoint(x,y)));
      }
      return result;
    },selector);
    assert.ok(samples.every(Boolean),'Navigation must stay visible and tappable through every frame');
  }
  await checkBarAcrossClick('#gift-help');
  await page.getByRole('heading',{name:'Оригинал и условия',exact:true}).waitFor();
  await checkBarAcrossClick('#tabs [data-tab="home"]');
  await checkBarAcrossClick('#tabs [data-tab="market"]');
  const mine = page.locator('[data-action="market-mine"]'), browse = page.locator('[data-action="market-browse"]');
  await mine.waitFor();
  const results = await mine.evaluate(async button => {
    const section = button.closest('.market-view'), heading = section.querySelector('h1'), controls = button.parentElement;
    const height = section.querySelector('.market-body').getBoundingClientRect().height;
    button.click();
    await new Promise(requestAnimationFrame);
    const body = section.querySelector('.market-body:not(.market-out)');
    const outgoing = section.querySelector('.market-out');
    return {sameScreen:section.isConnected && heading.isConnected && controls.isConnected && button.isConnected,
      screenAnimations:section.getAnimations().length, cardsAnimating:body?.getAnimations().length,
      exiting:outgoing?.inert, fullFade:outgoing?.getBoundingClientRect().height === height};
  });
  assert.deepEqual(results,{sameScreen:true,screenAnimations:0,cardsAnimating:1,exiting:true,fullFade:true});
  await page.locator('.market-out').waitFor({state:'detached'});
  assert.equal(await mine.getAttribute('aria-pressed'),'true');
  await browse.tap();
  await page.locator('.market-out').waitFor({state:'detached'});
  assert.equal(await browse.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.market-body').count(),1);
});

test('the Market browses exact preview serials and the closed chat leads to primary quantity selection',async t=>{
  const app=await openLocalMounts();t.after(()=>app.close());
  const buyer=checkoutBuyer(app.main.db,'ru',{start:'main',linked:false});
  const {page,cdp}=await mobile(t,320,'ru-RU','reduce',app.origin);
  const errors=[],payments=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST'&&/\/api\/(orders|market|chat)$/.test(new URL(r.url()).pathname))payments.push(r.url());});
  await page.goto(app.origin+'/'+buyer.hash);await finishIntro(page);
  await page.locator('[data-tab="market"]').click();
  await page.locator('[data-action="choose-parts"]').waitFor();
  await page.locator('.market-fan img').evaluateAll(imgs=>Promise.all(imgs.map(i=>i.decode())));
  await cleanPage(page,cdp,320);await screenshot(page,'market-ru-collection');
  await page.locator('[data-action="browse-cards"]').click();
  const print=page.locator('.card-gallery [data-card-face]');
  await page.waitForFunction(()=>document.querySelector('.gallery-print')?.dataset.number==='749');
  const number=page.locator('#gallery-number');
  await number.fill('1000');await number.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.gallery-print')?.dataset.number==='1000');
  await page.locator('[data-action="next-print"]').click();
  await page.waitForFunction(()=>document.querySelector('.gallery-print')?.dataset.number==='1');
  await page.locator('[data-action="previous-print"]').click();
  await page.waitForFunction(()=>document.querySelector('.gallery-print')?.dataset.number==='1000');
  assert.equal(await print.locator('img').last().evaluate(i=>i.naturalWidth),576);
  await page.goBack();
  await page.locator('[data-action="choose-parts"]').click();
  await page.locator('.show-cards').waitFor();
  assert.equal(await page.locator('.cards-moving').count(),0);
  await page.locator('[data-tab="profile"]').click();await page.locator('[data-page="chat"]').click();
  await page.getByRole('button',{name:'Купить долю',exact:true}).waitFor();
  await screenshot(page,'chat-ru-buy');
  await page.getByRole('button',{name:'Купить долю',exact:true}).click();
  await page.locator('#quantity').fill('2');await page.locator('[data-action="buy"]').click();
  await page.getByText('2 NFT',{exact:true}).waitFor();
  assert.deepEqual(payments,[]);assert.deepEqual(errors,[]);
});

test('a failed card download leaves the figurine and quantity controls usable',async t=>{
  const {page}=await mobile(t,360,'en-US','reduce');
  await page.route(/\/media\/cards\/part-0749\.webp/,route=>route.abort());
  await page.goto(site.href);await finishIntro(page);
  const failed=page.waitForEvent('requestfailed',r=>new URL(r.url()).pathname.endsWith('/cards/part-0749.webp'));
  await page.locator('#quantity').focus();await failed;
  await page.locator('[data-art="home"]').waitFor();
  assert.equal(await page.locator('.show-cards').count(),0);
  await page.locator('[data-step="1"]').click();
  await page.locator('.show-cards').waitFor();
  assert.equal(await page.locator('#quantity').inputValue(),'2');
  assert.equal(await page.locator('.card-print img').last().evaluate(i=>i.naturalWidth),576);
});

test('a closed holders chat sends buyers to the Market after primary sell-out',async t=>{
  const {page}=await mobile(t,360,'en-US','reduce');
  await page.route(/\/api\/release$/,async route=>{
    const result=await route.fetch(),release=await result.json();
    await route.fulfill({response:result,json:{...release,sold:release.limit,indexedAt:Math.floor(Date.now()/1000),phase:'secondary',secondaryUnlocked:true}});
  });
  await page.goto(site.origin+'/?view=chat');await finishIntro(page);
  await page.getByRole('button',{name:'View market',exact:true}).click();
  await page.getByRole('heading',{name:'Market',exact:true}).waitFor();
  assert.equal(await page.locator('[data-tab="market"]').getAttribute('aria-current'),'page');
  assert.equal(await page.locator('#quantity').count(),0);
});

test('touch quantity focus stays neutral while keyboard focus and profile controls remain accessible', async t => {
  const app = await openLocalMounts({checkout:true});
  t.after(() => app.close());
  const user = checkoutBuyer(app.pilot.db,'ru');
  const {page} = await mobile(t,360,'en-US','reduce',app.origin);
  await page.goto(app.origin + '/' + user.hash);
  await finishIntro(page);
  const input = page.getByRole('textbox',{name:'Количество долей'});
  await input.waitFor();
  const decoration = () => input.evaluate(el => {
    const style = getComputedStyle(el), box = getComputedStyle(el.parentElement);
    return {outline:style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
      shadow:style.boxShadow,boxShadow:box.boxShadow,border:box.borderColor};
  });
  const idle = await decoration();
  await input.tap();
  const touch = await decoration();
  assert.equal(touch.outline,false);
  assert.equal(touch.shadow,idle.shadow);
  assert.equal(touch.boxShadow,idle.boxShadow);
  assert.equal(touch.border,idle.border);
  await screenshot(page,'quantity-touch-ru-360');
  await input.fill('7');
  await page.locator('[data-step="-1"]').focus();
  await page.keyboard.press('Tab');
  assert.ok(await input.evaluate(el => document.activeElement === el));
  const keyboard = await decoration();
  assert.ok(keyboard.outline || keyboard.shadow !== idle.shadow || keyboard.boxShadow !== idle.boxShadow || keyboard.border !== idle.border);
  await screenshot(page,'quantity-keyboard-ru-360');
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
  assert.ok((await decoration()).outline,'A visible outline remains in system high-contrast mode');
  await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
  assert.match(await page.locator('#estimate').innerText(),/0,7%/);
  await page.locator('#tabs [data-tab="profile"]').click();
  await page.locator('main [data-page="settings"]').click();
  const language = page.getByRole('combobox'), name = page.locator('#public-name');
  await name.waitFor();
  assert.equal(await name.isChecked(),true);
  const lines = await page.locator('main .settings-view .line,main .settings-view .link-list').evaluateAll(nodes =>
    nodes.map(node => {const s=getComputedStyle(node);return [s.borderTopWidth,s.borderBottomWidth];}));
  assert.ok(lines.length > 0 && lines.every(([top,bottom])=>top==='0px' && bottom==='0px'));
  for (const id of ['language','vibration','public-name']) {
    const control = page.locator('#' + id);
    assert.ok(await control.evaluate(el => [...el.labels].some(label => label.textContent.trim().length > 0)));
  }
  assert.equal(await language.inputValue(),'auto');
  assert.ok(await page.getByRole('checkbox',{name:/имя Telegram/i}).isVisible());
  await language.selectOption('en');
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.ok(await page.getByRole('checkbox',{name:/Show my Telegram name/i}).isVisible());
  await screenshot(page,'settings-en-360');
  await language.selectOption('ru');
  await screenshot(page,'settings-ru-360');
});

test('profile and settings rows highlight up to the menu border', async t => {
  const context=await browser.newContext({viewport:{width:390,height:900},reducedMotion:'reduce'});
  t.after(()=>context.close());
  const page=await context.newPage();
  await page.goto(site.href);
  await finishIntro(page);
  await page.locator('#tabs [data-tab="profile"]').click();
  for(const screen of ['profile','settings']){
    if(screen==='settings'){
      await page.locator('main [data-page="settings"]').click();
      await page.locator('main .settings-view').waitFor();
    }
    const menus=page.locator('main .profile-menu');
    await menus.first().waitFor();
    assert.equal(await menus.count(),screen==='settings'?2:1);
    for(const menu of await menus.all()){
      const rows=menu.locator(':scope > .line');
      assert.ok(await rows.count()>=2);
      for(const row of await rows.all()){
        await row.hover({position:{x:3,y:24}});
        const covers=await row.evaluate(el=>{
          const menu=el.parentElement, frame=menu.getBoundingClientRect(), box=el.getBoundingClientRect();
          const x=frame.left+menu.clientLeft, y=box.top+box.height/2;
          const hitsRow=point=>document.elementFromPoint(point,y)?.closest('.line')===el;
          return box.width===menu.clientWidth && hitsRow(x+1) && hitsRow(x+menu.clientWidth-2)
            && (el!==menu.firstElementChild || box.top===frame.top+menu.clientTop)
            && (el!==menu.lastElementChild || box.bottom===frame.top+menu.clientTop+menu.clientHeight)
            && getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)';
        });
        assert.ok(covers,screen+' row should highlight the entire inside width of its card');
      }
    }
  }
});

for (const [width, locale] of [[360, 'ru'], [390, 'en']]) {
  test('ordinary referrer reviews one testnet withdrawal at ' + width + ' in ' + locale, async t => {
    const app = await openLocalMounts({checkout: true});
    t.after(() => app.close());
    const buyer = checkoutBuyer(app.pilot.db, locale);
    const {page} = await mobile(t, width, locale, 'reduce', app.origin);
    const {prompts} = await installLocalWallet(page, buyer.address);
    const http = page.context().request;
    const profile = async () => (await http.get(app.origin + '/test/api/profile')).json();
    const quotePath = '/test/api/rewards/withdraw';
    const requests = [];
    page.on('response', r => {
      if (new URL(r.url()).pathname === quotePath) requests.push(r.status());
    });
    await page.goto(app.origin + '/' + buyer.hash);
    await finishIntro(page);
    await page.locator('#tabs [data-tab="profile"]').click();
    await page.locator('main [data-page="invite"]').click();
    await page.locator('#invite-link').waitFor();
    const share=page.locator('main a[data-telegram][href^="https://t.me/share/url?"]');
    assertTelegramShare(await share.getAttribute('href'),await page.locator('#invite-link').inputValue(),
      locale === 'ru' ? 'Фигурка Дурова по частям' : 'Durov’s figurine in parts');
    const collect = page.locator('[data-action="prepare-reward"]');
    assert.deepEqual((await profile()).rewards, {available: '0', paid: '0', pending: '0', earned: '0'});
    assert.equal(await collect.count(), 0);
    const history = seedReferralHistory(app.pilot.db, buyer.address, app.pilotSettings);
    app.chain.sold = 3;
    app.chain.credit = BigInt(history.rewards.available);
    await page.reload();
    await collect.waitFor();
    assert.deepEqual((await profile()).rewards, history.rewards);
    function displayed(label) { return page.locator('main .line').filter({has: page.getByText(label, {exact:true})}); }
    const paid = displayed(locale === 'ru' ? 'Выплачено' : 'Paid');
    const available = displayed(locale === 'ru' ? 'Доступно' : 'Available');
    const number = new Intl.NumberFormat(locale, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    const amount = nano => number.format(Number(nano) / 1e9) + ' ' + app.pilotSettings.ticker;
    assert.ok((await paid.innerText()).includes(amount(history.rewards.paid)));
    assert.ok((await available.innerText()).includes(amount(history.rewards.available)));
    await screenshot(page, 'withdrawal-' + locale + '-' + width + '-balances');
    const [res] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === quotePath), collect.click()
    ]);
    assert.equal(res.status(), 200);
    const quote = await res.json();
    assert.equal(quote.creditNano, history.rewards.available);
    assert.equal(quote.transaction.network, '-3');
    assert.equal(quote.transaction.from, buyer.address);
    assert.equal(quote.transaction.messages.length, 1);
    const [message] = quote.transaction.messages;
    assert.equal(message.amount, quote.reserveNano);
    assert.equal(Address.parseFriendly(message.address).isTestOnly, true);
    assert.equal(Address.parse(message.address).toRawString(), history.collection);
    const body = Cell.fromBase64(message.payload).beginParse();
    assert.equal(body.loadUint(32), 0x44500108);
    body.endParse();
    const sign = page.locator('[data-action="sign-reward"]');
    await sign.waitFor();
    assert.equal(await sign.isEnabled(), false);
    await sign.scrollIntoViewIfNeeded();
    await screenshot(page, 'withdrawal-' + locale + '-' + width + '-review');
    await page.locator('#reward-consent').check();
    try { await walletDecision(page, sign, true); }
    catch (error) { throw new Error('Withdrawal wallet dialog did not complete. HTTP statuses: ' + requests.join(', '), {cause:error}); }
    await page.getByText(/waiting for the TON receipt|ждём квитанцию сети TON/i).first().waitFor();
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0].transaction.messages, quote.transaction.messages);
    assert.equal(prompts[0].transaction.network, '-3');
    assert.ok(prompts[0].ui.modals.includes('before'));
    assert.deepEqual((await profile()).rewards, history.rewards);
    await page.reload();
    await page.getByText(/waiting for the TON receipt|ждём квитанцию сети TON/i).first().waitFor();
    assert.equal(await collect.count(), 0);
    assert.ok((await paid.innerText()).includes(amount(history.rewards.paid)));
    assert.equal(app.main.db.prepare('SELECT COUNT(*) n FROM reward_requests').get().n, 0);
    await page.getByText(/waiting for the TON receipt|ждём квитанцию сети TON/i).first().scrollIntoViewIfNeeded();
    await screenshot(page, 'withdrawal-' + locale + '-' + width + '-pending');
  });
}

test('recorded V3 release opens the real Market and Voting pages with one sold NFT', async t => {
  const root = new URL('../output/testnet/pilot-03/', import.meta.url);
  const [release, readback] = await Promise.all(['release.readback.json','governance-readback.json']
    .map(async name => JSON.parse(await readFile(new URL(name,root),'utf8'))));
  assert.equal(release.contractVersion, 3);
  assert.equal(release.network, '-3');
  assert.equal(release.proof.soldCount, 1);
  assert.equal(readback.network, release.network);
  assert.equal(readback.partsCollection, release.partsCollection);
  assert.equal(readback.codeHash, release.partsCollectionCodeHash);
  assert.equal(readback.getter, 'get_governance');
  assert.deepEqual(readback.values, [3,0,0,0,0,0,0,501,1000,0,0]);
  // Replay this recorded index at its own time. It represents neither a fresh RPC call nor a live open round.
  const captured = new Date(readback.verifiedAt), at = Math.floor(+captured / 1000);
  t.mock.timers.enable({apis:['Date'],now:+captured});
  const app = await openLocalMounts({pilotSettings:{...release,botUsername:'durovparts_app'}});
  t.after(() => app.close());
  const [version,round,,openedAt,endsAt,keepVotes,sellVotes,threshold,total,canOpen,canStartAuction] = readback.values;
  const governance = {version,round,state:'idle',openedAt,endsAt,keepVotes,sellVotes,threshold,total,
    canOpen:Boolean(canOpen),canStartAuction:Boolean(canStartAuction),keep:[],sell:[],custody:[]};
  const snapshot = {network:release.network,contractVersion:release.contractVersion,phase:'primary',sold:release.proof.soldCount,
    original:release.original,originalCollection:release.originalCollection,partsCollection:release.partsCollection,
    collectionCodeHash:readback.codeHash,itemCodeHash:release.itemCodeHash,depositTx:release.depositTxHash,governance,marketLots:[]};
  app.pilot.db.prepare('INSERT INTO snapshot(id,data,updated) VALUES(1,?,?)').run(JSON.stringify(snapshot),at);
  const buyer = checkoutBuyer(app.pilot.db,'ru');
  const {page} = await mobile(t,390,'ru','reduce',app.origin);
  await page.clock.setFixedTime(captured);
  await page.goto(app.origin + '/' + buyer.hash);
  assert.match(await readVotingIntro(page), /\bV3\b.*хранение и аукцион/i);
  await finishIntro(page);
  const [market] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/market'),
    page.locator('#tabs [data-tab="market"]').click()]);
  const book = await market.json();
  assert.equal(book.sold,1);
  assert.equal(book.open,false);
  assert.deepEqual(book.lots,[]);
  await page.getByText('Лоты появятся, когда будут проданы все доли.').waitFor();
  const progress = page.getByRole('progressbar');
  assert.equal(await progress.getAttribute('value'),'1');
  assert.equal(await progress.getAttribute('max'),'1000');
  await screenshot(page,'v3-ru-390-market');
  const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/voting'),
    page.locator('#tabs [data-tab="profile"]').click()]);
  const state = await response.json();
  assert.equal(state.supported,true);
  assert.equal(state.canVote,false);
  assert.equal(state.canOpen,false);
  assert.equal(state.canStartAuction,false);
  assert.deepEqual(state.eligibleIndices,[]);
  await page.locator('main [data-page="voting"]').click();
  await page.getByText('Оригинал на хранении.',{exact:true}).waitFor();
  assert.match(await page.locator('main').innerText(), /0\s*\/\s*501/);
  assert.equal(await page.locator('[data-action="open-vote"], [data-action="sell-vote"], [data-action="keep-vote"], [data-action="sign-vote"]').count(),0);
  await screenshot(page,'v3-ru-390-voting');
});

test('a mobile seller lists, finds and cancels their own NFT on a later market page and withdraws without referrals',async t=>{
  const app=await openLocalMounts({checkout:true});t.after(()=>app.close());
  const seller=checkoutBuyer(app.pilot.db,'ru'),lot=seedMarketListing(app,416);
  const db=app.pilot.db, snapshot=JSON.parse(db.prepare('SELECT data FROM snapshot').get().data);
  const publish=()=>db.prepare('UPDATE snapshot SET data=?,updated=? WHERE id=1').run(JSON.stringify(snapshot),Math.floor(Date.now()/1000));
  const other=Array.from({length:25},(_,i)=>listedPart(snapshot.partsCollection,i));
  Object.assign(snapshot,{marketLots:other,secondaryFeeBps:app.pilotSettings.secondaryFeeBps,
    walletBalances:{[seller.address]:'4095000001'}});
  app.chain.ownedPart=lot;app.chain.lot=null;app.chain.proceeds=4095000001n;
  db.prepare('INSERT INTO holdings(idx,address,owner) VALUES(?,?,?)').run(lot.index,lot.partAddress,seller.address);publish();
  const {page,cdp}=await mobile(t,360,'ru','reduce',app.origin),{prompts}=await installLocalWallet(page,seller.address);
  await page.goto(app.origin+'/'+seller.hash);await finishIntro(page);
  await page.locator('[data-tab="market"]').click();await page.locator('[data-action="market-mine"]').click();
  await page.locator('[data-sell-part="416"]').click();await page.locator('#market-price').fill('4,200000001');
  const net=4200000001n-4200000001n*BigInt(snapshot.secondaryFeeBps)/10000n;
  assert.match(await page.locator('#market-net').innerText(),/Вы получите/);
  await cleanPage(page,cdp,360);await screenshot(page,'market-ru-seller-price');
  async function approve(action) {
    const next=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/test/api/market' && r.request().postDataJSON().action===action);
    await page.locator('[data-action="quote-list"]').click();const response=await next;
    assert.equal(response.status(),200);return response.json();
  }
  async function signMarket() {
    await page.locator('#market-consent').check();await walletDecision(page,page.locator('[data-action="sign-market"]'),true);
  }
  assert.equal((await approve('enable')).action,'enable');await signMarket();
  app.chain.enabled=true;
  const listing=await approve('list');
  assert.equal(listing.sellerNetNano,String(net));
  await screenshot(page,'market-ru-seller-review');await signMarket();
  const mine={...lot,seller:seller.address,priceNano:listing.priceNano,sequence:listing.nextSequence};
  app.chain.ownedPart=null;app.chain.lot=mine;snapshot.marketLots.push(mine);publish();
  await page.reload();await finishIntro(page);
  await page.locator('[data-action="market-mine"]').click();
  await page.locator('[data-lot="416"]').waitFor();
  assert.equal(await page.locator('[data-sell-part="416"]').count(),0);
  await screenshot(page,'market-ru-my-listings');
  const cancellation=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/test/api/market');
  await page.locator('[data-lot="416"]').click();assert.equal((await (await cancellation).json()).action,'cancel');
  await signMarket();await page.locator('[data-action="prepare-reward"]').click();
  await page.locator('#reward-consent').check();await walletDecision(page,page.locator('[data-action="sign-reward"]'),true);
  assert.deepEqual(prompts.map(p=>Cell.fromBase64(p.transaction.messages[0].payload).beginParse().loadUint(32)),[0x4450020a,0x5fcc3d14,0x44500207,0x44500108]);
});

test('a buyer opens a secondary lot and signs its real local Market quote', async t => {
  const app = await openLocalMounts({checkout:true});
  t.after(() => app.close());
  const buyer = checkoutBuyer(app.pilot.db,'en'), lot = seedMarketListing(app);
  const {page} = await mobile(t,360,'en','reduce',app.origin);
  const {prompts} = await installLocalWallet(page,buyer.address);
  await page.goto(app.origin + '/' + buyer.hash);
  await finishIntro(page);
  const isMarket = response => new URL(response.url()).pathname === '/test/api/market';
  const [book] = await Promise.all([page.waitForResponse(isMarket),page.locator('#tabs [data-tab="market"]').click()]);
  const market = await book.json();
  assert.equal(market.open,true);
  assert.equal(market.sold,1000);
  assert.deepEqual(market.lots,[lot]);
  const entry = page.locator('[data-lot="' + lot.index + '"]');
  await entry.waitFor();
  await screenshot(page,'market-en-360-lot');
  const [response] = await Promise.all([
    page.waitForResponse(r => isMarket(r) && r.request().method() === 'POST'),entry.click()
  ]);
  assert.equal(response.status(),200);
  const q = await response.json(), tx = q.transaction;
  assert.equal(q.action,'buy');
  assert.equal(q.priceNano,lot.priceNano);
  assert.equal(tx.network,'-3');
  assert.equal(tx.from,buyer.address);
  assert.equal(tx.messages.length,1);
  const [message] = tx.messages;
  assert.equal(BigInt(message.amount),BigInt(lot.priceNano) + BigInt(q.reserveNano));
  const payload = Cell.fromBase64(message.payload).beginParse();
  assert.equal(payload.loadUint(32),0x44500208);
  assert.equal(payload.loadUint(16),lot.index);
  assert.equal(payload.loadUintBig(64),BigInt(lot.sequence));
  assert.equal(payload.loadCoins(),BigInt(lot.priceNano));
  assert.equal(payload.loadUint(32),tx.validUntil);
  payload.endParse();
  const sign = page.locator('[data-action="sign-market"]');
  await sign.waitFor();
  assert.equal(await sign.isEnabled(),false);
  const cancel = await page.locator('[data-action="close-market-form"]').innerText();
  await screenshot(page,'market-en-360-review');
  await page.locator('#market-consent').check();
  await walletDecision(page,sign,true);
  await page.getByText(/Waiting for the market to update on TON/i).waitFor();
  assert.equal(prompts.length,1);
  assert.deepEqual(prompts[0].transaction.messages,tx.messages);
  assert.equal(prompts[0].transaction.network,'-3');
  const still = await (await page.context().request.get(app.origin+'/test/api/market')).json();
  assert.deepEqual(still.lots,[lot]);
  assert.doesNotMatch(cancel,/withdraw/i,'English market cancellation must describe the current action');
  const db=app.pilot.db, snapshot=JSON.parse(db.prepare('SELECT data FROM snapshot').get().data);
  const publish=()=>db.prepare('UPDATE snapshot SET data=?,updated=? WHERE id=1').run(JSON.stringify(snapshot),Math.floor(Date.now()/1000));
  snapshot.marketLots=[];publish();
  await page.locator('[data-action="refresh-market"]').click();
  await page.getByText(/Waiting for the market to update on TON/i).waitFor();
  assert.equal(await page.getByText(/Delivery confirmed on TON/i).count(),0);
  snapshot.marketTransfers=[{index:lot.index,sequence:lot.sequence,seller:lot.seller,buyer:buyer.address,status:'sold'}];
  publish();await page.locator('[data-action="refresh-market"]').click();
  await page.getByText(/Part #008 is yours. Delivery confirmed on TON/i).waitFor();
  assert.equal(await page.getByText(/Waiting for the market to update on TON/i).count(),0);
});

test('mobile sheets slide both ways, keep focus and accept a second opening',async t=>{
  const {page}=await mobile(t,360,'ru');
  await page.goto(site.origin+'/?tab=market');await finishIntro(page);
  const browse=page.locator('[data-action="browse-cards"]'),sheet=page.locator('#sheet');
  await browse.click();await sheet.locator('.gallery-print img').first().waitFor();
  await page.waitForFunction(()=>document.querySelector('#sheet').getAnimations().length===0);
  await screenshot(page,'market-ru-gallery');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('#sheet').dataset.visible==='false');
  assert.ok(await sheet.evaluate(el=>el.open && el.getAnimations().some(a=>a.effect?.getKeyframes().some(f=>f.transform?.includes('translateY')))));
  await sheet.waitFor({state:'hidden'});assert.equal(await browse.evaluate(el=>el===document.activeElement),true);
  await browse.click();await sheet.locator('.gallery-print img').first().waitFor();
  await page.goBack();await sheet.waitFor({state:'hidden'});assert.equal(await browse.isVisible(),true);
});

test('checkout rounds once after multiplying the exact nanoton price',async t=>{
  const {page}=await mobile(t,360,'en','reduce');
  await page.route(/\/api\/release$/,async route=>{
    const response=await route.fetch(),release=await response.json();
    await route.fulfill({response,json:{...release,offerPriceNano:'4995000000'}});
  });
  await page.goto(site.href);await finishIntro(page);
  const buy=page.locator('[data-action="buy"]');
  assert.match(await buy.innerText(),/5\.00 TON/);
  await page.locator('#quantity').fill('2');
  assert.match(await buy.innerText(),/9\.99 TON/);
  await buy.click();await page.getByText('9.99 TON',{exact:true}).waitFor();
});

test('V5 checkout shows the price and transfer, respects Telegram Back and signs only the reviewed quote',async t=>{
  const {buyPayload}=await import('../server/purchase-data.mjs');
  const {primaryCollection}=await import('../server/issued-edition.mjs');
  const buyer=checkoutBuyer(mounts.main.db,'ru',{start:'home',id:108});
  const {page}=await mobile(t,390,'ru','no-preference');
  const {prompts}=await installLocalWallet(page,buyer.address,'-239');
  const collection=Address.parse(primaryCollection),now=Math.floor(Date.now()/1000);
  const price='2690000000',nonce='1';
  function makeQuote(validUntil) {
    const payload=buyPayload({unit_price:price,network:'-239',wallet:buyer.address,valid_until:validUntil,price_revision:1},nonce,1);
    return {id:'v5-first',network:'-239',collection:collection.toRawString(),priceRevision:1,archived:false,
      quantity:1,unitPriceNano:price,totalNano:price,reserveNano:'120000000',confirmed:0,issuedParts:[],status:'quoted',
      batches:[{orderId:nonce,quantity:1,confirmed:0,status:'quoted',transaction:{from:buyer.address,network:'-239',validUntil,
        messages:[{address:collection.toString(),amount:'2810000000',payload:payload.toBoc().toString('base64')}]}}]};
  }
  let quote=makeQuote(now+200),holdRequest,ordered=false,soldOut=false;
  await page.route('**/api/release',async route=>{
    const result=await route.fetch(),data=await result.json();
    return route.fulfill({json:{...data,partsCollection:primaryCollection,contractVersion:5,
      phase:soldOut?'secondary':'primary',sold:soldOut?1000:0,secondaryUnlocked:soldOut,limit:1000,
      availablePrimary:soldOut?0:1000,primaryPriceNano:price,offerPriceNano:price,primaryFeeBps:500,priceRevision:1,indexedAt:now}});
  });
  await page.route('**/api/orders',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{orders:ordered?[quote]:[]}});
    if(holdRequest){const gate=holdRequest;holdRequest=null;gate.started.resolve();await gate.resume.promise;}
    assert.equal(route.request().postDataJSON().quantity,1);ordered=true;return route.fulfill({json:quote});
  });
  const launch=new URLSearchParams(buyer.hash.slice(1));
  launch.set('tgWebAppThemeParams',JSON.stringify({bg_color:'#151619',text_color:'#ffffff',button_color:'#32a6f4',button_text_color:'#ffffff'}));
  await page.goto(site.origin+'/#'+launch);await finishIntro(page);
  const buy=page.locator('main [data-action="buy"]');
  assert.match(await buy.innerText(),/2,69 TON/);
  await screenshot(page,'mainnet-home-reconstruction');
  await buy.click();
  const summary=page.locator('.payment-summary');
  await summary.waitFor();
  await screenshot(page,'mainnet-checkout-reconstruction');
  assert.match(await summary.innerText(),/2,69 TON/);assert.doesNotMatch(await summary.innerText(),/5%|комисси/i);
  assert.match(await summary.innerText(),/2,81 TON/);
  await summary.getByRole('button',{name:'Как меняется цена'}).click();
  const terms=page.locator('.terms-view');
  const pricing=terms.locator('.term-rule').filter({hasText:'Как меняется цена'});
  assert.match(await pricing.innerText(),/вручную.*Gates Market.*MRKT.*сохраняют свою цену/s);
  await terms.getByText(/Тираж в 1 000 долей закреплён в контракте/).waitFor();
  await terms.getByText(/Маркет в приложении откроется после выдачи всех 1 000 долей/).waitFor();
  await page.evaluate(()=>window.Telegram.WebView.receiveEvent('back_button_pressed',{}));
  await summary.waitFor();
  const apply=page.locator('[data-action="create-order"]');
  const gate={started:Promise.withResolvers(),resume:Promise.withResolvers()};
  holdRequest=gate;
  await apply.click();await gate.started.promise;
  assert.equal(await page.evaluate(()=>window.Telegram.WebApp.BackButton.isVisible),true);
  try {
    await page.evaluate(()=>window.Telegram.WebView.receiveEvent('back_button_pressed',{}));
    await buy.waitFor();
  } finally {gate.resume.resolve();}
  await buy.click();await page.locator('[data-action="create-order"]:enabled').waitFor();
  assert.equal(prompts.length,0);
  await walletDecision(page,apply,false);
  const retry=page.locator('[data-action="sign-order"]');
  await retry.waitFor();
  quote=makeQuote(now+270);
  await retry.click();await page.getByText(/Заявка изменилась/).waitFor();
  assert.equal(prompts.length,1);
  await walletDecision(page,retry,true);
  await page.locator('.purchase-wait').waitFor();
  assert.deepEqual(prompts.at(-1).transaction,quote.batches[0].transaction);
  assert.equal(await page.locator('[data-receipt],.receipt-confetti').count(),0);

  await page.goto(site.origin+'/#'+launch);
  await page.locator('.purchase-wait').waitFor();
  const txHash='ab'.repeat(32);
  quote={...quote,confirmed:1,issuedParts:[{index:4,transactionHash:txHash}],status:'confirmed',
    batches:quote.batches.map(batch=>({...batch,confirmed:1,status:'confirmed',transaction:null}))};
  await page.locator('[data-action="refresh-orders"]').click();
  await page.getByRole('heading',{name:'Покупка подтверждена'}).waitFor();
  const card=page.locator('[data-receipt-card]');
  assert.ok((await card.locator('img').getAttribute('src')).includes('part-0005.webp'));
  await page.locator('.receipt-confetti').waitFor({state:'attached'});
  await screenshot(page,'v5-purchase-confirmed');
  await card.focus();await page.keyboard.press('ArrowRight');
  assert.equal(await card.evaluate(el=>el.style.getPropertyValue('--yaw')),'18deg');
  await page.reload();
  await page.getByRole('heading',{name:'Покупка подтверждена'}).waitFor();
  assert.equal(await page.locator('.receipt-confetti').count(),0);

  const parts=[4,17,999].map((idx,i)=>({idx,address:new Address(0,Buffer.alloc(32,i+11)).toRawString()}));
  await page.route('**/api/profile',async route=>{
    const reply=await route.fetch(),profile=await reply.json();
    return route.fulfill({json:{...profile,parts,indexedAt:now,partCount:parts.length}});
  });
  await page.locator('[data-action="receipt-parts"]').click();
  const grid=page.locator('.owned-parts');
  await grid.waitFor();
  assert.equal(await grid.locator('button').count(),3);
  assert.equal(await grid.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2);
  await screenshot(page,'v5-owned-parts');
  await grid.locator('button').first().click();
  const detail=page.locator('#sheet');
  await detail.locator('[data-action="next-owned"]').click();
  assert.match(await detail.locator('#sheet-title').innerText(),/#018/);
  await detail.locator('[data-owned-print]').evaluate(el=>{
    for(const [name,x] of [['touchstart',200],['touchend',85]]){
      const point=new Touch({identifier:1,target:el,clientX:x,clientY:250});
      el.dispatchEvent(new TouchEvent(name,{bubbles:true,touches:name==='touchstart'?[point]:[],changedTouches:[point]}));
    }
  });
  assert.match(await detail.locator('#sheet-title').innerText(),/#1000/);
  assert.match(await detail.locator('a[href*="tonscan"]').getAttribute('href'),/^https:\/\/tonscan\.org\/nft\/UQ/);
  assert.equal(await detail.locator('[data-sell-part]').count(),0);
  assert.match(await detail.locator('.line').filter({hasText:/Адрес NFT/}).innerText(),/UQ\w+…[\w-]{6}/);
  await page.evaluate(()=>window.Telegram.WebView.receiveEvent('back_button_pressed',{}));
  await detail.waitFor({state:'hidden'});
  await grid.waitFor();
  assert.equal(prompts.length,2);

  soldOut=true;
  await page.reload();
  await grid.locator('button').first().click();
  const sell=detail.locator('[data-sell-part]'), explorer=detail.locator('a[href*="tonscan"]');
  await sell.waitFor();
  const [a,b]=await Promise.all([sell.boundingBox(),explorer.boundingBox()]);
  assert.ok(b.y-a.y-a.height>=8);
  await screenshot(page,'owned-nft-actions');
});
