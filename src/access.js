// Кто допущен. Подписчики канала допускаются сразу (см. bot.js). Если подписку проверить
// нельзя — доступ по запросу: человек написал боту → владельцу приходит карточка
// с кнопками «Разрешить»/«Отклонить» → решение сохраняется на диске (переживает рестарт).
// Отказ и отзыв запоминаются (blocked), чтобы подписка на канал их не отменяла.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const DATA_DIR = path.resolve(config.tmpDir, '..', 'data');
const FILE = path.join(DATA_DIR, 'allowed.json');

function load() {
  try {
    return { allowed: [], pending: {}, blocked: [], ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return { allowed: [], pending: {}, blocked: [] };
  }
}
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

const state = load();

export function isAllowed(id) {
  return String(id) === config.ownerId || state.allowed.includes(String(id));
}
export function isPending(id) {
  return Boolean(state.pending[String(id)]);
}
export function isBlocked(id) {
  return state.blocked.includes(String(id));
}
function block(id) {
  if (!isBlocked(id)) state.blocked.push(String(id));
}
export function addPending(id, meta) {
  state.pending[String(id)] = { ...meta, at: Date.now() };
  save();
}
export function approve(id) {
  const s = String(id);
  if (!state.allowed.includes(s)) state.allowed.push(s);
  state.blocked = state.blocked.filter((x) => x !== s);
  delete state.pending[s];
  save();
}
export function deny(id) {
  delete state.pending[String(id)];
  block(id);
  save();
}
export function revoke(id) {
  state.allowed = state.allowed.filter((x) => x !== String(id));
  block(id);
  save();
}
export function listAllowed() {
  return state.allowed;
}
