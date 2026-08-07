import test from 'node:test';
import assert from 'node:assert/strict';
import { argsOf, chatIdentityMatches, hash, parseMessageTimestamp, parseRuDate } from './export-utils.mjs';

test('boolean and valued CLI options are parsed', () => {
  assert.deepEqual(argsOf(['--chat-id', 'abc', '--all-history', '--headless', 'true']), {
    'chat-id': 'abc', 'all-history': true, headless: 'true'
  });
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
