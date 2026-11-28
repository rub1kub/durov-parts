import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { puzzleStand } from './puzzle-stand.mjs';

const source = fileURLToPath(new URL('../assets/contest/', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function supportedProperty(key, value) {
  if (key === 'x' && typeof value === 'string') return undefined;
  if (['fPath', 'href', 'cl', 'ln'].includes(key)) return undefined;
  return value;
}

// The caller supplies a fresh directory in its private build stage.
export async function writeContestMedia(destination, { previewOnly = false } = {}) {
  const selected = JSON.parse(await readFile(join(source, 'selection.json'), 'utf8'));
  const palettes = JSON.parse(await readFile(join(source, 'palettes.json'), 'utf8'));
  const footings = JSON.parse(await readFile(join(source, 'footings.json'), 'utf8'));
  function paletteFor(id) {
    const colors = palettes[id];
    if (!Array.isArray(colors) || colors.length !== 3 || !colors.every(color => /^#[0-9a-f]{6}$/.test(color))) {
      throw Error('Invalid sticker palette for ' + id);
    }
    return colors;
  }
  const models = [];
  const ids = new Set();
  if (previewOnly) {
    const catalog = { source: selected.source, onboarding: [], originalPalette: paletteFor('original'), models };
    await mkdir(destination, { recursive: true });
    await writeFile(join(destination, 'catalog.json'), JSON.stringify(catalog) + '\n');
    return catalog;
  }
  for (const name of ['a', 'p', 'stands']) await mkdir(join(destination, name), { recursive: true });
  for (const model of selected.models) {
    if (!/^\d+-[a-f\d]{10}$/.test(model.id) || ids.has(model.id) ||
        model.entry !== 'https://contest.com/artists/entry' + model.entryId) {
      throw Error('Invalid contest model or attribution');
    }
    ids.add(model.id);
    const [original, poster] = await Promise.all([
      readFile(join(source, 'tgs', model.id + '.tgs')),
      readFile(join(source, 'posters', model.id + '.webp')),
    ]);
    if (digest(original) !== model.tgsSha256 || digest(poster) !== model.posterSha256) {
      throw Error('Contest source failed its hash check for ' + model.id);
    }
    const artwork = JSON.parse(gunzipSync(original, { maxOutputLength: 12_000_000 }).toString('utf8'), supportedProperty);
    if (!Array.isArray(artwork.layers) || !artwork.layers.length || !(artwork.fr > 0 && artwork.op > artwork.ip) ||
        artwork.assets?.some(asset => asset.p || asset.u)) throw Error('Invalid vector model ' + model.id);
    const animation = 'a/' + model.id + '.json';
    const preview = 'p/' + model.id + '.webp';
    const palette = paletteFor(model.id);
    const { placement, svg } = puzzleStand(model.id, palette, footings[model.id]);
    const stand = 'stands/' + model.id + '.svg';
    await Promise.all([
      writeFile(join(destination, animation), JSON.stringify(artwork)),
      writeFile(join(destination, preview), poster),
      writeFile(join(destination, stand), svg),
    ]);
    models.push({ id: model.id, author: model.author, entry: model.entry, source: model.entry, kind: 'animation',
      animation, poster: preview, palette, stand, placement });
  }
  if (selected.onboarding.length !== 3 || new Set(selected.onboarding).size !== 3 ||
      selected.onboarding.some(id => !ids.has(id))) throw Error('Invalid contest onboarding selection');
  const catalog = { source: selected.source, onboarding: selected.onboarding, originalPalette: paletteFor('original'), models };
  await writeFile(join(destination, 'catalog.json'), JSON.stringify(catalog) + '\n');
  return catalog;
}
