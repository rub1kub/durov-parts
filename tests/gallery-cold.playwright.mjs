import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { openLocalMounts } from './fixtures/pilot-site.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

async function coldPage(t) {
  const site = await openLocalMounts();
  let browser;
  t.after(async () => { await browser?.close(); await site.close(); });
  browser = await chromium.launch({ channel: process.env.DUROV_QA_CHROME });
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 }, locale: 'ru-RU', hasTouch: true, isMobile: true
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const cdp = await context.newCDPSession(page);
  // Chromium keeps its normal HTTP cache. Only external destinations are blocked.
  await cdp.send('Network.enable');
  await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] });
  return { page, origin: site.origin };
}

function timings(page) {
  return page.evaluate(() => {
    const navigation = performance.getEntriesByType('navigation')[0];
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    const resources = performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.includes('/media/'));
    return {
      domContentLoadedMs: Math.round(navigation.domContentLoadedEventEnd),
      firstContentfulPaintMs: Math.round(paint.startTime),
      checkedAtMs: Math.round(performance.now()),
      completedMediaRequests: resources.length,
      transferredMediaBytes: resources.reduce((sum, entry) => sum + entry.transferSize, 0)
    };
  });
}

test('cold-start navigation paints and stays usable as the first gallery downloads', async t => {
  const { page, origin } = await coldPage(t);
  const errors = [], badMedia = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400 && path.includes('/media/')) badMedia.push({ path, status: response.status() });
  });
  await page.goto(origin + '/test/', { waitUntil: 'domcontentloaded' });
  const next = page.locator('[data-action="continue"]');
  await next.waitFor();
  assert.ok(await next.isEnabled());
  await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
  const measured = { intro: await timings(page) };
  for (let i = 0; i < 3; i++) await next.click();
  await page.locator('#quantity').waitFor();
  const buy = page.locator('main [data-action="buy"]');
  assert.ok(await buy.isEnabled());
  await page.locator('main img.poster').evaluate(img => img.decode());
  measured.home = await timings(page);
  const box = await buy.boundingBox();
  assert.ok(box.width > 0 && box.x >= 0 && box.x + box.width <= 360);
  assert.deepEqual(errors, []);
  assert.deepEqual(badMedia, []);
  if (process.env.DUROV_QA_TIMINGS) await writeFile(process.env.DUROV_QA_TIMINGS, JSON.stringify(measured, null, 2) + '\n');
});

test('a delayed gallery catalog does not block onboarding, the figurine or quantity entry', async t => {
  const { page, origin } = await coldPage(t);
  const gate = Promise.withResolvers();
  await page.route(url => url.origin === origin && url.pathname.endsWith('/contest/catalog.json'), async route => {
    await gate.promise;
    await route.continue().catch(() => {});
  });
  try {
    const requested = page.waitForRequest(r => new URL(r.url()).pathname.endsWith('/contest/catalog.json'));
    await page.goto(origin + '/test/', { waitUntil: 'domcontentloaded' });
    const next = page.locator('[data-action="continue"]');
    await next.waitFor();
    for (let i = 0; i < 3; i++) await next.click();
    await requested;
    const poster = page.locator('[data-art="home"] img.poster');
    await poster.evaluate(img => img.decode());
    assert.ok(await poster.evaluate(img => img.naturalWidth > 0));
    await page.getByRole('textbox', { name: 'Количество долей' }).fill('6');
    assert.match(await page.locator('#estimate').innerText(), /0,6%/);
    assert.ok(await page.locator('[data-action="buy"]').isEnabled());
    const delivered = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/contest/catalog.json'));
    gate.resolve();
    assert.equal((await delivered).status(), 200);
  } finally {
    gate.resolve();
  }
});

test('the first tap on a visible figurine survives a delayed visibility notification', async t => {
  const { page, origin } = await coldPage(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const BrowserObserver = window.IntersectionObserver;
    let release;
    let holding = true;
    window.IntersectionObserver = class extends BrowserObserver {
      constructor(callback, options) {
        super((entries, observer) => {
          if (holding && entries.some(entry => entry.isIntersecting && entry.target.dataset.art === 'home')) {
            release = () => callback(entries, observer);
            return;
          }
          callback(entries, observer);
        }, options);
      }
    };
    window.qaHomeObservation = {
      received: () => Boolean(release),
      deliver() { holding = false; release(); }
    };
  });
  await page.goto(origin + '/test/');
  for (let i = 0; i < 3; i++) await page.locator('[data-action="continue"]').click();
  const home = page.getByRole('button', { name: /следующий конкурсный эскиз/i });
  await page.waitForFunction(() => window.qaHomeObservation.received());
  assert.equal(await home.getAttribute('data-model'), 'original');
  await home.tap();
  await page.evaluate(() => window.qaHomeObservation.deliver());
  await page.waitForFunction(() => {
    const model = document.querySelector('[data-art="home"]')?.dataset.model;
    return Boolean(model && model !== 'original');
  }, undefined, { timeout: 3500 });
});
