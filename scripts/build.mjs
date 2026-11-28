import {buildV5Metadata} from './v5-metadata.mjs';
import { brotliCompress, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { writeContestMedia } from './contest-media.mjs';
import { cardFaces } from '../web/card-stage.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
const work = join(root, 'var');
await mkdir(work, { recursive: true });
const previewOnly = process.argv.includes('--preview');
if (!previewOnly) await buildV5Metadata(join(work,'mainnet-nft'));
const stage = await mkdtemp(join(work, 'web-build-'));
const compress = promisify(brotliCompress);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const release = JSON.parse(await readFile(join(root, 'config/release.json'), 'utf8'));
const {notice, opensAt} = JSON.parse(await readFile(join(root,'config/launch.json'),'utf8'));
if (!/^[a-z0-9_]+$/i.test(release.botUsername)) throw new Error('Check the bot username in release.json');

async function members(directory, prefix = '') {
  const list = [];
  for (const item of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const name = prefix + item.name;
    if (item.isDirectory()) list.push(...await members(directory, name + '/'));
    else if (item.isFile()) list.push(name);
  }
  return list.sort();
}
const inputMedia = join(stage, 'media');
const generated = join(work, 'media');
await cp(generated, inputMedia, {
  recursive: true, dereference: true, filter: file => file !== join(generated, 'contest'),
});
const cardSource=join(root,'assets/nft/cards');
const cardNames=await readdir(cardSource);
const cardSet=new Set(cardNames);
for(let n=1;n<=release.limit;n++){
  const file='part-'+String(n).padStart(4,'0')+'.webp';
  if(!cardSet.has(file)) throw Error('Missing NFT card preview '+file);
}
await cp(cardSource,join(inputMedia,'cards'),{recursive:true,filter:file=>file===cardSource||file.endsWith('.webp')});
const catalog = await writeContestMedia(join(inputMedia, 'contest'), { previewOnly });
const digests = {};
for (const name of await members(inputMedia)) {
  if (name !== 'sha256.json') digests[name] = sha(await readFile(join(inputMedia, name)));
}
const expected = JSON.parse(await readFile(join(inputMedia, 'sha256.json'), 'utf8'));
for (const name of ['sticker-puzzle.webp','puzzle-ui.webp','gift-animation.json','sticker-layout.json']) {
  if (!expected[name]) throw new Error('Missing media manifest entry ' + name);
}
for (const [name, hash] of Object.entries(expected)) {
  if (!name.startsWith('contest/') && digests[name] !== hash) throw new Error('Media manifest mismatch for ' + name);
}
const manifest = JSON.stringify(digests, null, 2) + '\n';
await writeFile(join(inputMedia, 'sha256.json'), manifest);
const selection = sha(await readFile(join(root, 'assets/contest/selection.json')));
const mediaRevision = sha(selection + manifest).slice(0, 24);
const models = new Map(catalog.models.map(model => [model.id, model]));
const introModels = catalog.onboarding.map(id => {
  const { poster, animation, author, entry, kind, palette, stand, placement } = models.get(id);
  return { id, poster, animation, author, entry, kind, palette, stand, placement };
});
const { animation } = JSON.parse(await readFile(join(inputMedia, 'sticker-layout.json'), 'utf8'));
const position = ['x','y','width','height'].map(key => {
  const value = animation[key];
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid sticker layout field ' + key);
  return '--sticker-' + key + ':' + value * 100 + '%';
}).join(';');

const browserBuild = {
  absWorkingDir: root,
  preserveSymlinks: true,
  outdir: join(stage, 'bundles'), entryNames: '[name]-[hash]',
  chunkNames: 'chunks/[name]-[hash]', assetNames: 'fonts/[name]-[hash]',
  loader: { '.woff2': 'file' }, bundle: true,
  target: ['es2020'], minify: true, metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'tonconnect-wallet-list-locale',
    setup(bundler) {
      // TON Connect UI 5.0.3 hard-codes these two lines outside its translation dictionary.
      bundler.onLoad({filter: /@tonconnect[\\/]ui[\\/]lib[\\/]index\.mjs$/}, async ({path}) => ({
        contents: (await readFile(path, 'utf8')).replace(/labelLine1: "View all",(\s*)labelLine2: "wallets"/g,
          'labelLine1: document.documentElement.lang === "ru" ? "Все" : "View all",$1labelLine2: document.documentElement.lang === "ru" ? "кошельки" : "wallets"'),
        loader: 'js',
      }));
    },
  }],
};
// The owner page must be able to open the wallet even if a release changes while it is open.
const [storefront, owner] = await Promise.all([
  build({...browserBuild, entryPoints:{app:'web/app.js',style:'web/style.css','issue-style':'web/issue.css'}, splitting:true, format:'esm'}),
  build({...browserBuild, entryPoints:{issue:'web/issue.js',launch:'web/launch.js'}, format:'iife'}),
]);
const files = Object.entries({...storefront.metafile.outputs,...owner.metafile.outputs});
const urlFor = file => './' + relative(stage, resolve(root, file)).split('\\').join('/');
function entry(source) {
  const match = files.find(([, info]) => info.entryPoint === source);
  if (!match) throw new Error('Missing entry point ' + source);
  return match;
}
const mediaPath = 'assets/' + mediaRevision + '/media';
const media = join(stage, mediaPath);
const bridgeBytes = await readFile(join(root, 'web/vendor/telegram-web-app.js'));
const bridgePath = 'bundles/telegram-web-app-' + sha(bridgeBytes).slice(0, 24) + '.js';
const bridge = join(stage, bridgePath);
await mkdir(join(stage, 'assets', mediaRevision), { recursive: true });
await Promise.all([
  rename(inputMedia, media), writeFile(bridge, bridgeBytes),
  ...['DMSans-OFL.txt','Inter-OFL.txt'].map(name => cp(join(root, 'assets/fonts', name), join(stage, 'bundles/fonts', name))),
]);
await symlink(mediaPath, join(stage, 'media'), 'dir');
await symlink(bridgePath, join(stage, 'telegram-web-app.js'));
const compressible = files.map(([file]) => resolve(root, file)).filter(file => ['.css','.js'].includes(extname(file)));
compressible.push(bridge, join(media, 'gift-animation.json'));
for (const name of Object.keys(digests)) if (name.startsWith('contest/') && /\.(json|svg)$/.test(name)) compressible.push(join(media, name));
for (let i = 0; i < compressible.length; i += 4) {
  await Promise.all(compressible.slice(i, i + 4).map(async file => {
    const data = await readFile(file);
    await writeFile(file + '.br', await compress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }));
  }));
}
const [app, appInfo] = entry('web/app.js');
const preload = appInfo.imports.filter(item => item.kind === 'import-statement' && storefront.metafile.outputs[item.path]?.bytes <= 65536)
  .map(item => '<link rel="modulepreload" href="' + urlFor(item.path) + '">').join('\n  ');
const template = await readFile(join(root, 'web/index.html'), 'utf8');
const page = template.replaceAll('__APP__', urlFor(app)).replaceAll('__CSS__', urlFor(entry('web/style.css')[0]))
  .replaceAll('__BOT_USERNAME__', release.botUsername).replaceAll('__MEDIA_REV__', mediaRevision)
  .replace('__ORIGINAL_PALETTE__', catalog.originalPalette.join(','))
  .replace('__CONTEST_SOURCE__', encodeURIComponent(catalog.source)).replace('__INTRO_MODELS__', encodeURIComponent(JSON.stringify(introModels))).replace('__BRIDGE__', './' + bridgePath).replace('__STICKER_POSITION__', position).replace('__MODULE_PRELOAD__', preload);
const ownerTemplate = (await readFile(join(root, 'web/issue.html'), 'utf8'))
  .replace('__BOT_USERNAME__',release.botUsername).replace('__BRIDGE__','./'+bridgePath)
  .replace('__ISSUE__',urlFor(entry('web/issue.js')[0])).replace('__CSS__',urlFor(entry('web/style.css')[0]))
  .replace('__ISSUE_CSS__',urlFor(entry('web/issue.css')[0]));
const ownerPage=ownerTemplate.replace('__OWNER_PAGE__','issue').replace('__OWNER_TITLE__','Collection');
const adminPage=ownerTemplate.replace('__OWNER_PAGE__','admin').replace('__OWNER_TITLE__','Admin');
const featuredPrints = [749, 417, 328, 414, 311];
const cardRoot = './' + mediaPath + '/cards/';
const printURL = n => cardRoot + 'part-' + String(n).padStart(4,'0') + '.webp';
const firstPrint = featuredPrints[0];
const frontPrint = '<img src="' + printURL(firstPrint) + '" width="576" height="576" draggable="false" alt="" fetchpriority="high">';
const noticeHtml = (await readFile(join(root,'web/launch.html'),'utf8'))
  .replace('__NOTICE_RU__',notice.ru).replace('__NOTICE_EN__',notice.en).replace('__OPENS__',new Date(opensAt).toISOString())
  .replace('__PRINTS__',featuredPrints.join(',')).replace('__CARD_ROOT__',cardRoot)
  .replaceAll('__FIRST_PRINT__',String(firstPrint)).replace('__CARD_FACES__',cardFaces(frontPrint,'Part #' + firstPrint))
  .replaceAll('__REWARD__',String(release.referralShareBps / 100)).replace('__BOT_USERNAME__',release.botUsername);
function launchPage(html,script,kind) {
  const loader='<script defer id="launch-entry" data-kind="'+kind+'" data-entry="'+script+'" src="'+urlFor(entry('web/launch.js')[0])+'"></script>';
  const original=kind==='module'?'<script type="module" src="'+script+'"></script>':'<script defer src="'+script+'"></script>';
  if(!html.includes(original))throw Error('Launch page is missing its application script');
  return html.replace(original,loader).replace(/<link rel="modulepreload"[^>]+>/g,'')
    .replace(/(<body[^>]*>)([\s\S]*?)<\/body>/,(_,body,contents)=>
      body+noticeHtml+'<template id="launch-content">'+contents+'</template></body>');
}
const fingerprint = createHash('sha256').update(page).update(ownerPage).update(adminPage).update(noticeHtml);
for (const name of files.map(([file]) => file).sort()) fingerprint.update(urlFor(name)).update(sha(await readFile(resolve(root, name))));
const version = fingerprint.digest('hex').slice(0, 24);
const html = page.replaceAll('__APP_VERSION__', version);
const issueHtml=ownerPage.replace('__APP_VERSION__',version),adminHtml=adminPage.replace('__APP_VERSION__',version);
const descriptor = JSON.stringify({ version, media: mediaRevision }) + '\n';
await mkdir(join(stage, 'test'));
await Promise.all([
  writeFile(join(stage,'issue.html'),issueHtml),
  writeFile(join(stage,'admin.html'),adminHtml),
  writeFile(join(stage,'launch-admin.page'),launchPage(adminHtml,urlFor(entry('web/issue.js')[0]),'classic')),
  writeFile(join(stage,'launch-index.page'),launchPage(html,urlFor(app),'module')),
  writeFile(join(stage,'launch-issue.page'),launchPage(issueHtml,urlFor(entry('web/issue.js')[0]),'classic')),
]);
await Promise.all(['','test'].flatMap(mount => [
  writeFile(join(stage, mount, 'index.html'), html), writeFile(join(stage, mount, 'app-version.json'), descriptor),
]));
for (const name of ['bundles','media','assets']) await symlink('../' + name, join(stage, 'test', name), 'dir');

// Switch only after all content and its version descriptor are ready.
const previous = stage + '-previous';
let hadPrevious = false;
try { await rename(dist, previous); hadPrevious = true; }
catch (error) { if (error.code !== 'ENOENT') throw error; }
try { await rename(stage, dist); }
catch (error) { if (hadPrevious) await rename(previous, dist); throw error; }
console.log('Mini App built in dist/ · ' + version);
