import { pilot } from './environment.js';

const memory = new Map();
function read(key, fallback) {
  try { return localStorage.getItem(key) ?? memory.get(key) ?? fallback; }
  catch { return memory.get(key) ?? fallback; }
}
function write(key, value) {
  memory.set(key, value);
  try { localStorage.setItem(key, value); } catch {}
}
const scope = pilot ? 'dp.test.' : 'dp.';
export function forget(key) {
  memory.delete(scope + key);
  try { localStorage.removeItem(scope + key); } catch {}
}
export const stored = (key, fallback) => read(scope + key, fallback);
export const remember = (key, value) => write(scope + key, value);
export const preference = (key, fallback) => read('dp.preference.' + key, fallback);
export const setPreference = (key, value) => write('dp.preference.' + key, value);
