import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  argsOf,
  chatIdentityMatches,
  exportDirectoryHasData,
  chatMessagesAreOlderThanCutoff,
  hash,
  isChatPreviewOlderThanCutoff,
  parseMessageTimestamp,
  parseRuDate
} from './export-utils.mjs';

test('повторный экспорт не смешивается с прежними данными', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'express-output-'));
  try {
    await fs.mkdir(path.join(directory, 'yandex-mail'));
    await fs.writeFile(path.join(directory, 'yandex-mail', 'messages.jsonl'), '{}');
    assert.equal(await exportDirectoryHasData(directory), false);
    await fs.writeFile(path.join(directory, 'messages.jsonl'), '');
    assert.equal(await exportDirectoryHasData(directory), true);
    await fs.unlink(path.join(directory, 'messages.jsonl'));
    await fs.mkdir(path.join(directory, 'chats'));
    await fs.writeFile(path.join(directory, 'chats', 'old.md'), 'x');
    assert.equal(await exportDirectoryHasData(directory), true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('boolean and valued CLI options are parsed', () => {
  assert.deepEqual(argsOf(['--chat-id', 'abc', '--all-history', '--headless', 'true']), {
    'chat-id': 'abc', 'all-history': true, headless: 'true'
  });
});

test('unattended interactive export fails before opening a browser', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./export-express.mjs', import.meta.url)),
    '--url', 'https://example.invalid', '--headless', 'false'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Ручной вход требует интерактивного терминала/);
});

test('exported chat ID remains compatible with title-based IDs', () => {
  const title = 'инцидент ИБ 28.07.2026';
  assert.equal(hash(title), '39f4ef6dd34fd3ce22d0');
  assert.equal(chatIdentityMatches('39f4ef6dd34fd3ce22d0', title), true);
  assert.equal(chatIdentityMatches('another', title), false);
});

test('Russian and US-style dates are parsed without rolling into another year', () => {
  const now = new Date(2026, 7, 7);
  assert.equal(parseRuDate('28.07.2026', now).toLocaleDateString('sv-SE'), '2026-07-28');
  assert.equal(parseRuDate('07/28/2026', now).toLocaleDateString('sv-SE'), '2026-07-28');
});

test('machine timestamps preserve seconds and take precedence', () => {
  assert.deepEqual(parseMessageTimestamp('28.07.2026', '01:41 PM', '2026-07-28T10:41:37.456Z'), {
    timestamp: '2026-07-28T10:41:37.456Z', precision: 'millisecond', source: 'machine'
  });
});

test('visible minute timestamp is labelled as minute precision', () => {
  const parsed = parseMessageTimestamp('28.07.2026', '01:41 PM', null);
  assert.equal(parsed.timestamp.endsWith('10:41:00.000Z') || parsed.timestamp.endsWith('13:41:00.000Z'), true);
  assert.equal(parsed.precision, 'minute');
});

test('AM/PM UI makes ambiguous slash dates month-first', () => {
  const parsed = parseMessageTimestamp('08/03/2026', '09:12 AM', null);
  assert.equal(parsed.timestamp.includes('2026-08-03T'), true);
});

test('chat preview stops only after the complete preview day is before cutoff', () => {
  const cutoff = new Date('2026-08-12T07:24:28.987Z');
  const now = new Date('2026-08-22T08:00:00.000Z');
  assert.equal(isChatPreviewOlderThanCutoff('08/11/2026', cutoff, now), true);
  assert.equal(isChatPreviewOlderThanCutoff('08/12/2026', cutoff, now), false);
  assert.equal(isChatPreviewOlderThanCutoff('10:15 AM', cutoff, now), false);
  assert.equal(isChatPreviewOlderThanCutoff('вчера', cutoff, now), false);
});

test('message fallback stops only when every message has a known old timestamp', () => {
  const cutoff = new Date('2026-08-12T07:24:28.987Z');
  assert.equal(chatMessagesAreOlderThanCutoff([
    { timestamp: '2026-08-10T12:00:00.000Z' },
    { timestamp: '2026-08-11T18:00:00.000Z' }
  ], cutoff), true);
  assert.equal(chatMessagesAreOlderThanCutoff([
    { timestamp: '2026-08-11T18:00:00.000Z' },
    { timestamp: '2026-08-12T08:00:00.000Z' }
  ], cutoff), false);
  assert.equal(chatMessagesAreOlderThanCutoff([
    { timestamp: '2026-08-11T18:00:00.000Z' },
    { timestamp: null }
  ], cutoff), false);
  assert.equal(chatMessagesAreOlderThanCutoff([], cutoff), false);
});
