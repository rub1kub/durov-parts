import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readPrivate } from './wallets.mjs';
import { requireThat } from './model.mjs';

export function atomicJson(path, data, mode) {
  mkdirSync(dirname(path), { recursive: true, mode: mode === 0o600 ? 0o700 : 0o755 });
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode, flag: 'wx' });
  renameSync(temp, path);
}
export function publicDir(out, privatePaths) {
  requireThat(out, 'Pass --out with a separate public output directory.');
  const dir = resolve(out);
  for (const p of privatePaths.filter(Boolean)) {
    const path = relative(dir, resolve(p));
    requireThat(
      path.startsWith('..' + '/') || path === '..',
      'Private data must remain outside the public output directory.',
    );
  }
  return dir;
}
export function journalAt(path) {
  const directory = path + '.pending';
  const file = (id) => join(directory, id + '.json');
  return {
    get(id) {
      return existsSync(file(id)) ? readPrivate(file(id)) : null;
    },
    set(id, record) {
      atomicJson(file(id), record, 0o600);
    },
    clear(id) {
      try {
        unlinkSync(file(id));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    },
  };
}
export function memoryJournal() {
  const m = new Map();
  return { get: (id) => m.get(id), set: (id, value) => m.set(id, value), clear: (id) => m.delete(id) };
}
