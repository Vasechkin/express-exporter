import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function exportDirectoryHasData(directory) {
  // Проверяем только файлы и каталоги самого экспортёра; почтовые данные не затрагиваем.
  for (const name of ['messages.jsonl', 'manifest.json', 'attachments.jsonl', 'errors.jsonl']) {
    try { await fs.access(path.join(directory, name)); return true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const name of ['chats', 'attachments']) {
    try {
      const entries = await fs.readdir(path.join(directory, name));
      if (entries.length) return true;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return false;
}

export function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}

export const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 20);

export function chatIdentityMatches(requestedId, stableIdentity, exportedId = hash(stableIdentity)) {
  if (!requestedId) return true;
  const requested = String(requestedId).trim();
  const stable = String(stableIdentity || '').trim();
  return requested === exportedId || requested === stable || (stable && stable.includes(requested));
}

export const iso = value => {
  const raw = String(value ?? '').trim();
  if (!raw || /^\d{1,2}:\d{2}(?::\d{2})?$/.test(raw)) return null;
  const numeric = Number(raw);
  const d = /^\d{10,13}$/.test(raw)
    ? new Date(raw.length === 10 ? numeric * 1000 : numeric)
    : new Date(raw);
  return Number.isNaN(+d) ? null : d.toISOString();
};

export function parseRuDate(text, now = new Date(), monthFirst = false) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return null;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (s === 'сегодня' || s === 'today') return midnight;
  if (s === 'вчера' || s === 'yesterday') return new Date(+midnight - 86400000);
  const m = s.match(/\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/);
  if (m) {
    let y = m[3] ? Number(m[3]) : now.getFullYear();
    if (y < 100) y += 2000;
    const first = Number(m[1]);
    const second = Number(m[2]);
    const useMonthFirst = second > 12 || (monthFirst && first <= 12);
    const month = useMonthFirst ? first : second;
    const day = useMonthFirst ? second : first;
    const d = new Date(y, month - 1, day);
    if (d.getFullYear() === y && d.getMonth() === month - 1 && d.getDate() === day) return d;
  }
  const months = {
    january: 0, jan: 0, январь: 0, января: 0,
    february: 1, feb: 1, февраль: 1, февраля: 1,
    march: 2, mar: 2, март: 2, марта: 2,
    april: 3, apr: 3, апрель: 3, апреля: 3,
    may: 4, май: 4, мая: 4,
    june: 5, jun: 5, июнь: 5, июня: 5,
    july: 6, jul: 6, июль: 6, июля: 6,
    august: 7, aug: 7, август: 7, августа: 7,
    september: 8, sep: 8, сентябрь: 8, сентября: 8,
    october: 9, oct: 9, октябрь: 9, октября: 9,
    november: 10, nov: 10, ноябрь: 10, ноября: 10,
    december: 11, dec: 11, декабрь: 11, декабря: 11
  };
  const named = s.match(/\b(\d{1,2})\s+([a-zа-яё]+)(?:\s+(\d{4}))?\b/) || s.match(/\b([a-zа-яё]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/);
  if (named) {
    const firstIsDay = /^\d/.test(named[1]);
    const day = Number(firstIsDay ? named[1] : named[2]);
    const month = months[firstIsDay ? named[2] : named[1]];
    const year = Number(named[3] || now.getFullYear());
    if (month !== undefined) return new Date(year, month, day);
  }
  return null;
}

export function parseMessageTimestamp(rawDate, rawTime, machineTime = null, now = new Date()) {
  const exact = iso(machineTime);
  if (exact) return { timestamp: exact, precision: /\.\d{1,3}Z$/.test(exact) ? 'millisecond' : 'second', source: 'machine' };
  const date = parseRuDate(rawDate, now, /\b(?:am|pm)\b/i.test(String(rawTime || '')));
  const time = String(rawTime || '').trim().match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (date && time) {
    let hours = Number(time[1]);
    const suffix = (time[4] || '').toLowerCase();
    if (suffix === 'pm' && hours < 12) hours += 12;
    if (suffix === 'am' && hours === 12) hours = 0;
    date.setHours(hours, Number(time[2]), Number(time[3] || 0), 0);
    return { timestamp: date.toISOString(), precision: time[3] ? 'second' : 'minute', source: 'visible' };
  }
  const fallback = iso(rawTime) || date?.toISOString() || null;
  return { timestamp: fallback, precision: fallback ? 'day' : null, source: fallback ? 'visible' : null };
}

export function isChatPreviewOlderThanCutoff(rawPreview, cutoff, now = new Date()) {
  const boundary = cutoff instanceof Date ? cutoff : new Date(cutoff);
  if (Number.isNaN(+boundary)) return false;
  const preview = String(rawPreview || '').trim();
  if (!preview || /^\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?$/i.test(preview)) return false;
  const candidates = [
    parseRuDate(preview, now, false),
    parseRuDate(preview, now, true)
  ].filter((date, index, dates) => date && dates.findIndex(other => +other === +date) === index);
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  // Неоднозначная дата может быть в формате ДД/ММ или ММ/ДД. Выбираем
  // ближайший вариант, который не относится к будущему.
  const date = candidates.filter(candidate => candidate <= endOfToday).sort((a, b) => b - a)[0];
  if (!date) return false;
  // В списке чатов обычно указана только дата. Считаем её старой,
  // только если весь календарный день находится до границы периода.
  date.setHours(23, 59, 59, 999);
  return date < boundary;
}

export function chatMessagesAreOlderThanCutoff(messages, cutoff) {
  const boundary = cutoff instanceof Date ? cutoff : new Date(cutoff);
  if (Number.isNaN(+boundary) || !Array.isArray(messages) || messages.length === 0) return false;
  const timestamps = messages.map(message => message?.timestamp);
  if (timestamps.some(timestamp => !timestamp || Number.isNaN(+new Date(timestamp)))) return false;
  return timestamps.every(timestamp => new Date(timestamp) < boundary);
}
