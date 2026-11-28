// Compare two real dist directories on one origin. Set DUROV_QA_PREVIOUS_DIST to the earlier release.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rename, rm, symlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {checkoutBuyer, openLocalMounts} from './fixtures/pilot-site.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const previous = process.env.DUROV_QA_PREVIOUS_DIST;
const current = process.env.DUROV_QA_DIST || fileURLToPath(new URL('../dist/',import.meta.url));

async function passIntro(page) {
  for (let n = 0; n < 3; n++) {
    await page.locator('.intro[data-intro="' + n + '"]').waitFor();
    await page.locator('[data-action="continue"]').click();
  }
  await page.locator('#tabs:visible').waitFor();
}
async function settings(page) {
  if (await page.locator('#language').isVisible()) return;
  await page.locator('#tabs [data-tab="profile"]').click();
  await page.locator('main [data-page="settings"]').click();
  await page.locator('#public-name').waitFor();
}

test('an actual release upgrade resets onboarding and reloads assets, preserving preferences and the linked wallet',
  {skip:!previous && 'Set DUROV_QA_PREVIOUS_DIST to a previous build'}, async t => {
    const files = await mkdtemp(join(tmpdir(),'durov-build-switch-'));
    const active = join(files,'current');
    await symlink(resolve(previous),active,'dir');
    const service = await openLocalMounts({checkout:true,staticDir:active});
    const buyer = checkoutBuyer(service.pilot.db,'en');
    const browser = await chromium.launch({channel:process.env.DUROV_QA_CHROME});
    t.after(async () => {await browser.close(); await service.close(); await rm(files,{recursive:true,force:true});});
    const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
      locale:'en-US',reducedMotion:'reduce'});
    const page = await context.newPage(), cdp = await context.newCDPSession(page);
    // Keep Chromium's HTTP cache enabled across both releases. The app and API are served over local HTTP.
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs',{urls:['https://*']});
    page.setDefaultTimeout(7500);
    async function entry() {
      return page.locator('script[type="module"][src]').evaluate(el => el.src);
    }
    await page.goto(service.origin + '/' + buyer.hash);
    await passIntro(page);
    const first = await entry();
    const previousVersion = await page.locator('html').getAttribute('data-app-version');
    await settings(page);
    assert.equal(await page.locator('#public-name').isChecked(),true);
    await page.locator('#language').selectOption('ru');
    await page.locator('#vibration').uncheck();
    const [saved] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/test/api/public-name'),
      page.locator('#public-name').uncheck()]);
    assert.equal(saved.status(),200);
    await page.evaluate(() => localStorage.setItem('ton-connect-ui_preferred-wallet','local-test-wallet'));
    await page.reload();
    await page.locator('#tabs:visible').waitFor();
    assert.equal(await page.locator('.intro').count(),0);
    assert.equal(await entry(),first);
    await page.evaluate(async () => {
      await caches.open('dp.test.assets.replaced-build');
      await caches.open('unrelated-application-cache');
    });

    await symlink(resolve(current),join(files,'new'),'dir');
    await rename(join(files,'new'),active);
    const script = page.waitForResponse(r => /\/bundles\/app-[\w-]+\.js$/.test(new URL(r.url()).pathname));
    if (previousVersion) {
      // An already-open versioned Mini App checks the descriptor when it becomes visible again.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    } else {
      await page.reload();
    }
    const changed = await script;
    await page.waitForFunction(last => {
      const version = document.documentElement.dataset.appVersion;
      return Boolean(version && version !== last);
    },previousVersion);
    const next = await entry();
    if (!previousVersion) assert.notEqual(next,first);
    assert.equal(changed.url(),next);
    const bundleBytes = await readFile(join(current,'bundles',basename(new URL(next).pathname)));
    assert.ok((await changed.body()).equals(bundleBytes),'Chromium must load the new release bundle');
    const version = await page.locator('html').getAttribute('data-app-version');
    assert.match(version,/^[a-f\d]{24}$/);
    assert.notEqual(version,previousVersion);
    const descriptor = await (await context.request.get(service.origin+'/test/app-version.json')).json();
    assert.equal(descriptor.version,version);
    assert.equal(await page.locator('html').getAttribute('data-media-revision'),descriptor.media);
    const poster = page.locator('main img.poster').first();
    const posterURL = new URL(await poster.evaluate(img => img.src));
    assert.ok(posterURL.pathname.includes('/' + descriptor.media + '/') || posterURL.searchParams.get('v') === descriptor.media);
    const image = await context.request.get(posterURL.href);
    assert.equal(image.status(),200);
    const posterPath = posterURL.pathname.split('/media/').at(-1);
    const posterBytes = await readFile(join(current,'media',posterPath));
    assert.ok((await image.body()).equals(posterBytes),'The poster bytes must match the new release');
    const fragment = new URL(page.url()).hash;
    assert.ok(fragment === buyer.hash,'The Telegram launch fragment must survive the update');
    await passIntro(page);
    const cachesAfter = await page.evaluate(() => caches.keys());
    assert.ok(!cachesAfter.includes('dp.test.assets.replaced-build'));
    assert.ok(cachesAfter.includes('unrelated-application-cache'));
    await settings(page);
    assert.equal(await page.locator('html').getAttribute('lang'),'ru');
    assert.equal(await page.locator('#language').inputValue(),'ru');
    assert.equal(await page.locator('#vibration').isChecked(),false);
    assert.equal(await page.locator('#public-name').isChecked(),false);
    const profile = await (await context.request.get(service.origin + '/test/api/profile')).json();
    assert.equal(profile.wallet,buyer.address);
    assert.equal(profile.publicName,false);
    assert.equal(await page.evaluate(() => localStorage.getItem('ton-connect-ui_preferred-wallet')),'local-test-wallet');
    await page.evaluate(async version => {await caches.open('dp.test.assets.' + version);},version);
    await page.reload();
    await page.locator('#tabs:visible').waitFor();
    assert.equal(await page.locator('.intro').count(),0);
    assert.equal(await entry(),next);
    assert.ok(await page.evaluate(async version => (await caches.keys()).includes('dp.test.assets.' + version),version));
});
