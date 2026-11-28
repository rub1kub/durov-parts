import assert from 'node:assert/strict';
import test from 'node:test';

test('Telegram pilot links preserve the launch fragment, query and network on reload', async t => {
  const origin = 'http://mini.localhost';
  const data = new URLSearchParams({start_param: 'test', query_id: 'local QA +/&='}).toString();
  const fragment = new URLSearchParams({
    tgWebAppVersion: '8.0', tgWebAppPlatform: 'tdesktop', tgWebAppData: data
  }).toString();
  const globals = ['location', 'window'];
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => {
    globals.forEach((key, i) => {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    });
  });

  let navigation = 0;
  async function open(path, initData = '') {
    const url = new URL(path, origin);
    let destination;
    globalThis.location = Object.assign(url, {replace: target => { destination = target; }});
    globalThis.window = {Telegram: {WebApp: {initData}}};
    const moduleURL = new URL('../web/environment.js', import.meta.url);
    // A new page evaluates its path-dependent exports again.
    moduleURL.searchParams.set('navigation', String(++navigation));
    const env = await import(moduleURL);
    return {env, redirected: env.pilotRedirect(), destination: destination && new URL(destination)};
  }

  const storefront = await open('/?tab=profile#tgWebAppVersion=8.0');
  assert.equal(storefront.redirected, false);
  assert.equal(storefront.env.base, '/');
  assert.equal(storefront.env.expectedNetwork, '-239');

  const adminData = new URLSearchParams({start_param:'admin',query_id:'QA +/&='}).toString();
  const adminHash = '#'+new URLSearchParams({tgWebAppData:adminData,tgWebAppVersion:'8.0'});
  const admin = await open('/'+adminHash);
  assert.equal(admin.destination.pathname,'/admin.html');
  assert.equal(admin.destination.hash,adminHash);
  assert.equal((await open(admin.destination.href)).redirected,false);
  assert.equal((await open('/?tab=market&section=mine'+adminHash)).redirected,false);
  assert.equal((await open('/?tab=profile'+adminHash)).redirected,false);

  // Telegram can provide the start parameter in the bridge, nested launch data,
  // or an outer hint. These fixtures describe presentation, not authentication.
  for (const [entry, bridge] of [
    ['/?tab=profile#' + fragment, ''],
    ['/?tab=profile#tgWebAppStartParam=test&tgWebAppVersion=8.0', ''],
    ['/?tgWebAppStartParam=test#tgWebAppVersion=8.0', ''],
    ['/?tab=profile#tgWebAppVersion=8.0', data],
    ['/test?tab=profile#' + fragment, ''],
  ]) {
    const before = new URL(entry, origin);
    const first = await open(entry, bridge);
    assert.equal(first.redirected, true);
    assert.equal(first.destination.origin, origin);
    assert.equal(first.destination.pathname, '/test/');
    assert.equal(first.destination.search, before.search);
    assert.equal(first.destination.hash, before.hash);

    const pilot = await open(first.destination.href, bridge);
    assert.equal(pilot.redirected, false);
    assert.equal(pilot.env.base, '/test/');
    assert.equal(pilot.env.expectedNetwork, '-3');
    assert.equal(pilot.env.botEntry('durovparts_app'), 'https://t.me/durovparts_app?startapp=test');
  }
});
