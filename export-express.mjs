#!/usr/bin/env node
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  argsOf,
  chatIdentityMatches,
  chatMessagesAreOlderThanCutoff,
  hash,
  iso,
  isChatPreviewOlderThanCutoff,
  parseMessageTimestamp
} from './export-utils.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(fileURLToPath(import.meta.url));

function loadPlaywright() {
  for (const candidate of ['playwright', process.env.EXPRESS_EXPORTER_PLAYWRIGHT].filter(Boolean)) {
    try { return require(candidate); } catch {}
  }
  throw new Error('Не найден Playwright. Выполните npm install в папке скрипта.');
}

const cli = argsOf(process.argv.slice(2));
if (process.argv.includes('--help')) {
  console.log(`Экспорт eXpress Web

  ./run.command [--url URL] [--days 10] [--max-chats N] [--output ПАПКА]
  ./run.command --chat-id ID --all-history [--url URL] [--output ПАПКА]
  ./run.command --diagnose [--url URL]

Параметры:
  --url       адрес Web-версии eXpress; переопределяет config.json
  --days      глубина экспорта в днях (по умолчанию 10)
  --chat-id   экспортировать только указанный chat ID (исходный или ID из manifest.json)
  --all-history загрузить всю доступную историю; обычно используется с --chat-id
  --max-chats ограничить число чатов для быстрой проверки
  --output    папка результата
  --diagnose  создать карту интерфейса для настройки селекторов
  --headless  true только для уже авторизованного технического запуска`);
  process.exit(0);
}
const configPath = path.join(ROOT, 'config.json');
let fileConfig = {};
try { fileConfig = JSON.parse(await fs.readFile(configPath, 'utf8')); } catch {}
const cfg = {
  url: cli.url || fileConfig.url || '',
  days: Number(cli.days || fileConfig.days || 10),
  chatId: String(cli['chat-id'] || fileConfig.chatId || '').trim() || null,
  allHistory: cli['all-history'] === true || cli['all-history'] === 'true' || fileConfig.allHistory === true,
  maxChats: Number(cli['max-chats'] || 0),
  headless: cli.headless === undefined ? fileConfig.headless === true : cli.headless === 'true',
  selectors: fileConfig.selectors || {}
};
if (!cfg.url) throw new Error('Укажите URL eXpress в локальном config.json (см. config.example.json).');
if (!Number.isFinite(cfg.days) || cfg.days < 1) throw new Error('--days должен быть положительным числом');
if (cfg.allHistory && !cfg.chatId) throw new Error('--all-history требует --chat-id, чтобы случайно не выгрузить всю переписку');
if (!cfg.headless && !input.isTTY) {
  throw new Error('Ручной вход требует интерактивного терминала. Для автоматического запуска используйте --headless true; сначала сохраните авторизацию через --headless false в терминале.');
}

const cutoff = cfg.allHistory ? null : new Date(Date.now() - cfg.days * 86400000);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const exportDir = path.resolve(cli.output || path.join(ROOT, 'exports', `express-${stamp}`));
const profileDir = path.join(ROOT, '.browser-profile');
await fs.mkdir(exportDir, { recursive: true });

const { chromium } = loadPlaywright();
const executableCandidates = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium-Gost.app/Contents/MacOS/Chromium-Gost'
];
const executablePath = executableCandidates.find(fssync.existsSync);
const bundledExecutablePath = chromium.executablePath();
const context = await chromium.launchPersistentContext(profileDir, {
  headless: cfg.headless,
  chromiumSandbox: true,
  executablePath: cfg.headless && fssync.existsSync(bundledExecutablePath) ? bundledExecutablePath : executablePath,
  acceptDownloads: true,
  viewport: { width: 1440, height: 1000 }
});
let page = context.pages()[0] || await context.newPage();
page.setDefaultTimeout(8000);
page.setDefaultNavigationTimeout(60000);
try {
  await page.goto(cfg.url, { waitUntil: 'commit', timeout: 60000 });
} catch (error) {
  await page.waitForTimeout(3000).catch(() => {});
  let current = page.url();
  if (!current || current === 'about:blank') {
    await page.evaluate(url => { window.location.href = url; }, cfg.url).catch(() => {});
    await page.waitForTimeout(3000).catch(() => {});
    current = page.url();
  }
  console.warn(`Переход был прерван корпоративным редиректом (${error.message}). Продолжаю с открытой вкладкой: ${current || 'about:blank'}`);
}
await page.waitForTimeout(2500);
const redirectedPage = context.pages().findLast(tab => tab.url() && tab.url() !== 'about:blank');
if (redirectedPage) page = redirectedPage;

if (!cfg.headless) {
  const rl = readline.createInterface({ input, output });
  console.log(`\nВойдите в eXpress и дождитесь появления списка чатов. Если страница не открылась автоматически, введите в адресной строке: ${cfg.url}`);
  await rl.question('После этого нажмите Enter здесь… ');
  rl.close();
}

async function dismissBlockingModal() {
  const overlay = page.locator('.ReactModal__Overlay,[aria-modal="true"]').first();
  if (!await overlay.isVisible().catch(() => false)) return;
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(300);
  if (await overlay.isVisible().catch(() => false)) {
    await overlay.locator('button,[aria-label*="close" i],[title*="close" i]').last().click().catch(() => {});
    await page.waitForTimeout(300);
  }
}

await dismissBlockingModal();

const candidateSelectors = {
  chatItem: [
    '[data-testid*="chat-item" i]', '[data-testid*="conversation" i]',
    '[class*="chatItem"]', '[class*="chat-item"]', '[class*="conversationItem"]',
    '[role="listitem"]'
  ],
  message: [
    '.chat-message',
    '[data-testid*="message" i]', '[data-qa*="message" i]',
    '[class*="messageItem"]', '[class*="message-item"]', '[class*="Message"]',
    'article'
  ],
  systemEvent: [
    '[data-message-type]:not(.chat-message__text):not(.chat-reply)',
    '[data-testid*="system" i]', '[data-testid*="event" i]',
    '[data-message-type="system"]', '[data-message-type*="call" i]',
    '[class*="system-message" i]', '[class*="service-message" i]',
    '[class*="chat-event" i]', '[class*="call-message" i]',
    '[class*="info-message" i]', '[class*="notification-message" i]'
  ],
  chatList: [
    '[data-testid*="chat-list" i]', '[class*="chatList"]', '[class*="chat-list"]',
    '[class*="conversationList"]', '[role="list"]'
  ],
  messageList: [
    '.chat__infinite-scroll', '.infinite-scroll--chat',
    '[data-testid*="message-list" i]', '[class*="messageList"]', '[class*="message-list"]',
    '[class*="history"]', 'main'
  ]
};

async function markGeometricCandidates(kind) {
  const attr = kind === 'chatItem' ? 'data-codex-export-chat-item' : 'data-codex-export-message';
  const count = await page.evaluate(({ kind, attr }) => {
    document.querySelectorAll(`[${attr}]`).forEach(el => el.removeAttribute(attr));
    const visible = el => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const all = [...document.querySelectorAll('div,li,button,a,article,section')].filter(visible);

    if (kind === 'chatItem') {
      const candidates = all.filter(el => {
        const r = el.getBoundingClientRect();
        const text = (el.innerText || '').trim();
        return r.left >= 45 && r.left < Math.min(260, innerWidth * .3) &&
          r.right <= Math.min(620, innerWidth * .52) && r.width >= 260 && r.width <= 500 &&
          r.height >= 42 && r.height <= 115 && r.top >= 115 && text.length >= 3;
      });
      const groups = new Map();
      for (const el of candidates) {
        const classKey = `${el.tagName}|${[...el.classList].sort().join('.')}`;
        const parentKey = `parent:${all.indexOf(el.parentElement)}`;
        for (const key of [classKey, parentKey]) {
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(el);
        }
      }
      const ranked = [...groups.values()].filter(g => g.length >= 2).map(g => {
        const unique = [...new Set(g)];
        const widths = unique.map(el => el.getBoundingClientRect().width);
        const heights = unique.map(el => el.getBoundingClientRect().height);
        const avgW = widths.reduce((a, b) => a + b, 0) / widths.length;
        const avgH = heights.reduce((a, b) => a + b, 0) / heights.length;
        const variance = heights.reduce((a, b) => a + Math.abs(b - avgH), 0) / heights.length;
        return { items: unique, score: unique.length * 1000 + avgW + avgH * 2 - variance * 20 };
      }).sort((a, b) => b.score - a.score);
      const chosen = ranked[0]?.items || [];
      chosen.forEach(el => el.setAttribute(attr, '1'));
      return chosen.length;
    }

    const timeLeaves = [...document.querySelectorAll('time,[datetime],[data-time],[data-timestamp],span,div')].filter(el => {
      if (!visible(el)) return false;
      const r = el.getBoundingClientRect();
      const own = (el.innerText || el.textContent || '').trim();
      return r.left > Math.min(420, innerWidth * .32) && r.height <= 60 &&
        (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(own) || el.hasAttribute('datetime') || el.hasAttribute('data-time') || el.hasAttribute('data-timestamp'));
    });
    const picked = [];
    for (const leaf of timeLeaves) {
      let el = leaf;
      let best = null;
      for (let level = 0; level < 8 && el && el !== document.body; level++, el = el.parentElement) {
        const r = el.getBoundingClientRect();
        const text = (el.innerText || '').trim();
        if (r.left > Math.min(410, innerWidth * .31) && r.width >= 140 && r.height >= 24 && r.height <= 550 && text.length > 0) {
          best = el;
          const siblings = el.parentElement ? [...el.parentElement.children] : [];
          if (siblings.length >= 2 || /message|bubble|post|event/i.test(el.className || '')) break;
        }
      }
      if (best && !picked.some(other => other === best || other.contains(best))) picked.push(best);
    }
    picked.forEach(el => el.setAttribute(attr, '1'));
    return picked.length;
  }, { kind, attr }).catch(() => 0);
  return count ? `[${attr}="1"]` : null;
}

async function pickSelector(kind, min = 1) {
  const explicit = cfg.selectors[kind];
  if (explicit && await page.locator(explicit).count() >= min) return explicit;
  let best = null;
  for (const selector of candidateSelectors[kind] || []) {
    const count = await page.locator(selector).count().catch(() => 0);
    if (count >= min && (!best || count > best.count)) best = { selector, count };
  }
  if (best?.selector) return best.selector;
  if (kind === 'chatItem' || kind === 'message') return markGeometricCandidates(kind);
  return null;
}

async function makeDiagnostics() {
  const dir = path.join(ROOT, 'diagnostics');
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, 'screen.png'), fullPage: false });
  const map = await page.evaluate(() => [...document.querySelectorAll('main,aside,section,article,[role],[data-testid],[data-qa],[class*="chat" i],[class*="message" i],[class*="dialog" i],[class*="virtual" i],[class*="scroll" i]')]
    .slice(0, 2000).map((el) => ({
      tag: el.tagName.toLowerCase(), role: el.getAttribute('role'),
      testid: el.getAttribute('data-testid'), qa: el.getAttribute('data-qa'),
      classes: [...el.classList].slice(0, 5), children: el.childElementCount,
      box: (() => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()
    })));
  await fs.writeFile(path.join(dir, 'element-map.json'), JSON.stringify(map, null, 2));
  const structuralMap = await page.evaluate(() => [...document.querySelectorAll('div,li,button,a,article,section,span,time')]
    .filter(el => {
      const r = el.getBoundingClientRect();
      return r.left > Math.min(400, innerWidth * .3) && r.width > 0 && r.height > 0 &&
        r.bottom > 0 && r.top < innerHeight;
    }).slice(0, 5000).map(el => {
      const r = el.getBoundingClientRect();
      const text = (el.innerText || el.textContent || '').trim();
      return {
        tag: el.tagName.toLowerCase(),
        classes: [...el.classList].slice(0, 8),
        id: el.id || null,
        role: el.getAttribute('role'),
        attrs: [...el.attributes].filter(a => /^(data-|date|time|aria-)/i.test(a.name)).slice(0, 12).map(a => [a.name, a.value.length > 80 ? `${a.value.slice(0, 80)}…` : a.value]),
        children: el.childElementCount,
        text_length: text.length,
        looks_like_time: /\b\d{1,2}:\d{2}(?::\d{2})?\b/.test(text),
        box: [r.x, r.y, r.width, r.height].map(Math.round)
      };
    }));
  await fs.writeFile(path.join(dir, 'message-structure.json'), JSON.stringify(structuralMap, null, 2));
  console.log(`Диагностика сохранена: ${dir}`);
}

if (cli.diagnose) {
  const diagChatSelector = await pickSelector('chatItem', 1);
  if (diagChatSelector) {
    await page.locator(diagChatSelector).first().click().catch(() => {});
    await page.waitForTimeout(2500);
    await markGeometricCandidates('message');
  }
  await makeDiagnostics();
  await context.close();
  process.exit(0);
}

let chatItemSelector = await pickSelector('chatItem', 2);
let chatListSelector = await pickSelector('chatList', 1);
if (!chatItemSelector) {
  const loginRequired = /Select login method|QR code login|Выберите способ входа|Вход по QR/i.test(
    await page.locator('body').innerText().catch(() => ''));
  await makeDiagnostics();
  await context.close();
  if (loginRequired) {
    throw new Error('Сессия eXpress не авторизована. Запустите --headless false в терминале, войдите и дождитесь списка чатов.');
  }
  throw new Error('Не удалось найти элементы чатов. Создана папка diagnostics.');
}

const messagesPath = path.join(exportDir, 'messages.jsonl');
const attachmentsPath = path.join(exportDir, 'attachments.jsonl');
const errorsPath = path.join(exportDir, 'errors.jsonl');
const chatsDir = path.join(exportDir, 'chats');
const filesDir = path.join(exportDir, 'attachments');
await Promise.all([fs.mkdir(chatsDir, { recursive: true }), fs.mkdir(filesDir, { recursive: true })]);

const append = (file, value) => fs.appendFile(file, `${JSON.stringify(value)}\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const safe = value => String(value || 'chat').normalize('NFKC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || 'chat';
const safeUrl = value => {
  if (String(value || '').startsWith('blob:')) return String(value).slice(5).split('?')[0];
  try { const u = new URL(value); return `${u.origin}${u.pathname}`; } catch { return String(value || '').split('?')[0]; }
};

function cleanMessageText(message) {
  let lines = String(message.text || '').split('\n').map(s => s.trim()).filter(Boolean);
  if (message.author) {
    const authorAt = lines.findIndex((line, index) => index < 3 && line === message.author);
    if (authorAt >= 0) {
      lines.splice(authorAt, 1);
      if (authorAt > 0 && lines[authorAt - 1]?.length <= 4) lines.splice(authorAt - 1, 1);
    }
  }
  const escapedTime = String(message.raw_time || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escapedTime) {
    const timeAtEnd = new RegExp(`(?:edited\\s*)?${escapedTime}\\s*$`, 'i');
    lines = lines.map(line => line.replace(timeAtEnd, '').trim()).filter(Boolean);
  }
  return lines.join('\n').trim();
}

async function scrollContainer(selector, direction) {
  if (selector) return page.locator(selector).first().evaluate((el, dir) => {
    const before = el.scrollTop;
    el.scrollTop = dir === 'top' ? 0 : Math.min(el.scrollHeight, el.scrollTop + Math.max(500, el.clientHeight * .85));
    return { before, after: el.scrollTop, height: el.scrollHeight };
  }, direction).catch(() => null);
  return null;
}

async function scrollAncestorOf(itemSelector, direction) {
  if (!itemSelector) return null;
  return page.locator(itemSelector).first().evaluate((item, dir) => {
    let el = item.parentElement;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 20 && /(auto|scroll)/.test(style.overflowY)) break;
      el = el.parentElement;
    }
    if (!el || el === document.body) return null;
    const before = el.scrollTop;
    const amount = Math.max(600, el.clientHeight * .88);
    el.scrollTop = dir === 'up' ? Math.max(0, before - amount) : Math.min(el.scrollHeight, before + amount);
    return { before, after: el.scrollTop, height: el.scrollHeight };
  }, direction).catch(() => null);
}

async function scrollMessageHistoryUp(messageListSelector, messageSelector) {
  const list = page.locator(messageListSelector || '.chat__infinite-scroll').first();
  const fingerprint = async () => page.locator(messageSelector).first().evaluate(el => ({
    id: el.getAttribute('data-message-id') || el.getAttribute('data-id') || el.id || '',
    text: (el.innerText || '').slice(0, 160),
    top: Math.round(el.getBoundingClientRect().top)
  })).catch(() => null);
  const before = await fingerprint();
  const metrics = await page.locator(messageSelector).first().evaluate(item => {
    const candidates = [];
    for (let el = item.parentElement; el && el !== document.body; el = el.parentElement) candidates.push(el);
    document.querySelectorAll('.infinite-scroll--chat,.infinite-scroll__wrapper--chat,.chat__infinite-scroll').forEach(el => candidates.push(el));
    const unique = [...new Set(candidates)];
    const scrollable = unique.filter(el => el.scrollHeight > el.clientHeight + 5)
      .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
    if (!scrollable) return { found: false, atTop: false };
    scrollable.setAttribute('data-codex-history-scroller', '1');
    const beforeTop = scrollable.scrollTop;
    if (beforeTop <= 1) scrollable.scrollTop = Math.min(120, scrollable.scrollHeight - scrollable.clientHeight);
    scrollable.dispatchEvent(new Event('scroll', { bubbles: true }));
    scrollable.scrollTop = Math.max(0, scrollable.scrollTop - Math.max(800, scrollable.clientHeight * .95));
    scrollable.dispatchEvent(new WheelEvent('wheel', { deltaY: -1600, bubbles: true, cancelable: true }));
    scrollable.dispatchEvent(new Event('scroll', { bubbles: true }));
    return { found: true, beforeTop, afterTop: scrollable.scrollTop, atTop: scrollable.scrollTop <= 1 };
  }).catch(() => ({ found: false, atTop: false }));
  const scroller = page.locator('[data-codex-history-scroller="1"]').first();
  await scroller.hover({ position: { x: 30, y: 30 } }).catch(() => list.hover().catch(() => {}));
  await page.mouse.wheel(0, -2400).catch(() => {});
  await page.keyboard.press('PageUp').catch(() => {});
  const thumb = page.locator('.infinite-scroll__thumb-y').first();
  const track = page.locator('.infinite-scroll__track-y').first();
  const [thumbBox, trackBox] = await Promise.all([thumb.boundingBox().catch(() => null), track.boundingBox().catch(() => null)]);
  if (thumbBox && trackBox && thumbBox.y > trackBox.y + 3) {
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, trackBox.y + 3, { steps: 8 });
    await page.mouse.up();
  }
  await page.waitForFunction(({ selector, previous }) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const current = {
      id: el.getAttribute('data-message-id') || el.getAttribute('data-id') || el.id || '',
      text: (el.innerText || '').slice(0, 160)
    };
    return current.id !== previous?.id || current.text !== previous?.text;
  }, { selector: messageSelector, previous: before }, { timeout: 5000 }).catch(() => {});
  const after = await fingerprint();
  const finalMetrics = await page.locator(messageSelector).first().evaluate(item => {
    const scroller = document.querySelector('[data-codex-history-scroller="1"]');
    const thumb = document.querySelector('.infinite-scroll__thumb-y');
    const track = document.querySelector('.infinite-scroll__track-y');
    const thumbTop = thumb?.getBoundingClientRect().top;
    const trackTop = track?.getBoundingClientRect().top;
    return {
      scrollTop: scroller?.scrollTop ?? null,
      atTop: Boolean(scroller && scroller.scrollTop <= 1) || (Number.isFinite(thumbTop) && Number.isFinite(trackTop) && thumbTop <= trackTop + 4)
    };
  }).catch(() => ({ scrollTop: null, atTop: false }));
  return { before: JSON.stringify(before), after: JSON.stringify(after), ...metrics, ...finalMetrics };
}

async function extractVisible(chatTitle, chatKey) {
  const messageSelector = await pickSelector('message', 1);
  if (!messageSelector) return [];
  const systemSelectors = cfg.selectors.systemEvent
    ? [cfg.selectors.systemEvent]
    : (await Promise.all(candidateSelectors.systemEvent.map(async selector => await page.locator(selector).count().catch(() => 0) ? selector : null))).filter(Boolean);
  const eventSelector = [messageSelector, ...systemSelectors].join(',');
  return page.locator(eventSelector).evaluateAll((all, p) => {
    const selected = new Set(all);
    const els = all.filter(el => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) if (selected.has(parent)) return false;
      return true;
    });
    return els.map((el, index) => {
    const q = sel => sel ? el.querySelector(sel) : null;
    const row = el.closest('.chat-message-row') || el;
    const timeEl = q(p.sel.messageTime) || el.querySelector('.chat-message__timestamp time,time,[datetime],[data-time],[data-timestamp]');
    const authorEl = q(p.sel.messageAuthor) || el.querySelector('.chat-message__title-text,[data-name],[data-testid*="author" i],[class*="author" i],[class*="sender" i]');
    const textEl = q(p.sel.messageText) || el.querySelector('.chat-message__text,.chat-message__content,[data-testid*="text" i],[class*="text" i],[class*="content" i]');
    const timeAttrs = ['datetime', 'data-timestamp', 'data-time', 'data-created-at', 'data-created', 'data-ts'];
    let machineTime = '';
    for (const node of [timeEl, el, row, ...el.querySelectorAll('[datetime],[data-timestamp],[data-time],[data-created-at],[data-created],[data-ts]')]) {
      if (!node) continue;
      machineTime = timeAttrs.map(name => node.getAttribute?.(name)).find(value => value && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(value)) || '';
      if (machineTime) break;
    }
    if (!machineTime) {
      const fiberKey = Object.keys(el).find(key => key.startsWith('__reactFiber$'));
      let fiber = fiberKey ? el[fiberKey] : null;
      const timestampKeys = /^(timestamp|createdat|created_at|sentat|sent_at|sendtime|send_time)$/i;
      const validTimestamp = value => {
        const raw = String(value ?? '').trim();
        return /^\d{10,13}$/.test(raw) || /^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:z|[+-]\d{2}:?\d{2})$/i.test(raw);
      };
      for (let level = 0; fiber && level < 12 && !machineTime; level++, fiber = fiber.return) {
        const queue = [[fiber.memoizedProps, 0]];
        const seen = new Set();
        while (queue.length && !machineTime && seen.size < 250) {
          const [value, depth] = queue.shift();
          if (!value || typeof value !== 'object' || seen.has(value)) continue;
          seen.add(value);
          for (const [key, child] of Object.entries(value)) {
            if (timestampKeys.test(key) && validTimestamp(child)) { machineTime = String(child); break; }
            if (depth < 3 && child && typeof child === 'object') queue.push([child, depth + 1]);
          }
        }
      }
    }
    const rawTime = timeEl?.getAttribute('datetime') || timeEl?.getAttribute('data-time') || timeEl?.getAttribute('data-timestamp') || timeEl?.textContent || '';
    let dateEl = null;
    let previous = row.previousElementSibling;
    for (let n = 0; previous && n < 200; n++, previous = previous.previousElementSibling) {
      dateEl = previous.matches?.('.date-splitter,.chat-message__date-chip--top') ? previous : previous.querySelector?.('.date-splitter,.date-splitter__content');
      if (dateEl) break;
    }
    dateEl ||= document.querySelector('.chat-message__date-chip--top .date-splitter__content,.chat-message__date-chip--top');
    const links = [...el.querySelectorAll(p.sel.attachment || 'a[href],img[src],video[src],audio[src],source[src]')].filter(a => {
      if (a.matches('[class*="avatar" i],[class*="emoji" i],[class*="reaction" i]')) return false;
      if (a.tagName === 'IMG' && a.width > 0 && a.width <= 48 && a.height <= 48) return false;
      if (a.tagName === 'A') {
        const href = a.getAttribute('href') || '';
        const isFileLink = a.hasAttribute('download') || /attachment|file|document|media|download/i.test(a.className || '') ||
          a.querySelector('img,video,audio,source') || /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|jpe?g|png|gif|webp|mp4|mov|mp3|wav|ogg)(?:[?#]|$)/i.test(href);
        if (!isFileLink) return false;
      }
      return true;
    }).map(a => ({
      url: a.href || a.src || a.getAttribute('src'),
      name: a.getAttribute('download') || a.getAttribute('alt') || a.getAttribute('title') || (a.textContent || '').trim(),
      tag: a.tagName.toLowerCase()
    })).filter(x => x.url && !/^data:image\/svg/i.test(x.url));
    const eventType = el.getAttribute('data-message-type') || el.querySelector('[data-message-type]')?.getAttribute('data-message-type') ||
      (/call|звон|conference|конференц/i.test(el.className + ' ' + el.innerText) ? 'call' : 'system');
    const isSystemEvent = !el.matches('.chat-message,[data-testid*="message" i],[data-qa*="message" i],[class*="messageItem"],[class*="message-item"]') ||
      /system|service|event|call/i.test(eventType) || /system|service|event|call/i.test(el.className || '');
    return {
      index, chat_title: p.chatTitle, chat_id: p.chatKey,
      dom_id: el.getAttribute('data-message-id') || el.getAttribute('data-id') || el.id || null,
      author: (authorEl?.getAttribute?.('data-name') || authorEl?.textContent || '').trim() || null,
      raw_time: rawTime.trim(),
      machine_time: machineTime,
      raw_date: (dateEl?.textContent || '').trim(),
      record_type: isSystemEvent ? 'system_event' : 'message',
      event_type: isSystemEvent ? eventType : null,
      side: row.classList.contains('chat-message-row--self') ? 'self' : 'opponent',
      text: (textEl?.innerText || el.innerText || '').trim(),
      attachments: links
    };
  });
  }, { chatTitle, chatKey, sel: cfg.selectors });
}

async function downloadAttachment(att, messageId, chatKey) {
  const url = att.url;
  if (!url || url.startsWith('data:')) return null;
  let bytes;
  let contentType = '';
  try {
    if (url.startsWith('blob:')) {
      const b64 = await page.evaluate(async u => {
        const b = await (await fetch(u)).blob();
        return await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1]); r.onerror = reject; r.readAsDataURL(b); });
      }, url);
      bytes = Buffer.from(b64, 'base64');
    } else {
      const res = await context.request.get(url, { timeout: 30000 });
      if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
      contentType = res.headers()['content-type'] || '';
      bytes = await res.body();
    }
    if (!bytes?.length) throw new Error('пустой файл');
    const fromUrl = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file').split('?')[0];
    const original = safe(att.name || fromUrl || 'file');
    const filename = `${safe(chatKey).slice(0, 30)}_${messageId}_${hash(url)}_${original}`;
    const rel = path.join('attachments', filename);
    await fs.writeFile(path.join(exportDir, rel), bytes);
    return { message_id: messageId, chat_id: chatKey, original_name: att.name || fromUrl, path: rel, source_url: safeUrl(url), size: bytes.length, content_type: contentType };
  } catch (error) {
    await append(errorsPath, { type: 'attachment', message_id: messageId, url: safeUrl(url), error: String(error.message || error) });
    return null;
  }
}

const seenChats = new Set();
const seenMessages = new Set();
const chatStats = [];
let chatListStalls = 0;
let requestedChatFound = false;
let requestedChatComplete = false;
let stoppedAtCutoff = false;
let cutoffBoundary = null;

for (let round = 0; round < 500 && chatListStalls < 4; round++) {
  chatItemSelector = await pickSelector('chatItem', 1) || chatItemSelector;
  const items = page.locator(chatItemSelector);
  const count = await items.count();
  let processedThisRound = 0;
  chatItems: for (let i = 0; i < count; i++) {
    if (cfg.maxChats > 0 && seenChats.size >= cfg.maxChats) break;
    const item = items.nth(i);
    const label = (await item.innerText().catch(() => '')).trim();
    if (!label) continue;
    const title = cfg.selectors.chatTitle
      ? (await item.locator(cfg.selectors.chatTitle).first().innerText().catch(() => label.split('\n')[0]))
      : label.split('\n')[0];
    const stableIdentity = await item.evaluate(el => el.getAttribute('data-chat-id') || el.getAttribute('data-conversation-id') || el.getAttribute('data-id') || el.closest('a')?.getAttribute('href') || '');
    const identitySource = stableIdentity || title;
    const chatKey = hash(identitySource);
    if (seenChats.has(chatKey)) continue;
    const previewTime = await item.locator('.chat-list-entry__time,[data-testid*="time" i],[class*="chat" i][class*="time" i]').first().innerText().catch(() => '');
    const isPinned = await item.evaluate(el => {
      const attributes = [el, ...el.querySelectorAll('*')].flatMap(node => [
        node.getAttribute?.('class'),
        node.getAttribute?.('aria-label'),
        node.getAttribute?.('title'),
        node.getAttribute?.('data-testid'),
        node.getAttribute?.('data-qa'),
        node.getAttribute?.('href')
      ]).filter(value => typeof value === 'string').join(' ');
      return /(?:^|[-_\s])pin(?:ned)?(?:$|[-_\s])/i.test(attributes) || /закреп/i.test(attributes);
    }).catch(() => false);
    if (!cfg.chatId && cutoff && !isPinned && isChatPreviewOlderThanCutoff(previewTime, cutoff)) {
      stoppedAtCutoff = true;
      cutoffBoundary = { chat_id: chatKey, title, source: 'chat_preview', preview_time: previewTime.trim() || null };
      console.log(`Граница периода достигнута: ${title}, последнее сообщение ${previewTime.trim()}. Остальные чаты не проверяются.`);
      break chatItems;
    }
    seenChats.add(chatKey);
    processedThisRound++;
    if (!chatIdentityMatches(cfg.chatId, identitySource, chatKey)) continue;
    requestedChatFound = true;
    console.log(`Чат: ${title} (${chatKey})`);
    try {
      await dismissBlockingModal();
      await item.click();
      await sleep(900);
      const messageSelector = await pickSelector('message', 1);
      const messageListSelector = await pickSelector('messageList', 1);
      const collected = new Map();
      let stalls = 0;
      let topStalls = 0;
      let oldest = null;
      const maxPasses = cfg.allHistory ? 5000 : 250;
      const maxStalls = cfg.allHistory ? 40 : 5;
      for (let pass = 0; pass < maxPasses && stalls < maxStalls; pass++) {
        const batch = await extractVisible(title, chatKey);
        const before = collected.size;
        for (const msg of batch) {
          const parsed = parseMessageTimestamp(msg.raw_date, msg.raw_time, msg.machine_time);
          msg.timestamp = parsed.timestamp;
          msg.timestamp_precision = parsed.precision;
          msg.timestamp_source = parsed.source;
          if (!msg.author && msg.side === 'self') msg.author = 'Я';
          msg.message_id = msg.dom_id || hash(`${chatKey}|${msg.record_type}|${msg.machine_time}|${msg.raw_time}|${msg.author}|${msg.text}|${msg.index}`);
          collected.set(msg.message_id, msg);
          if (msg.timestamp && (!oldest || msg.timestamp < oldest)) oldest = msg.timestamp;
        }
        const noNewRecords = collected.size === before;
        stalls = noNewRecords ? stalls + 1 : 0;
        if (cutoff && oldest && new Date(oldest) < cutoff) break;
        let state = await scrollMessageHistoryUp(messageListSelector, messageSelector);
        if (!state) state = await scrollAncestorOf(messageSelector, 'up');
        if (!state) state = await page.locator(messageListSelector || 'main').first().evaluate(el => {
          const before = el.scrollTop; el.scrollTop = Math.max(0, el.scrollTop - Math.max(600, el.clientHeight * .9));
          return { before, after: el.scrollTop };
        }).catch(() => null);
        if (noNewRecords && state?.atTop) topStalls++;
        else if (!noNewRecords) topStalls = 0;
        if (cfg.allHistory && topStalls >= 3) break;
        if (cfg.allHistory && pass > 0 && pass % 10 === 0) console.log(`  загружено событий: ${collected.size}; самая ранняя дата: ${oldest || 'не распознана'}`);
        await sleep(cfg.allHistory ? 1200 : 700);
      }
      requestedChatComplete = !cfg.allHistory || topStalls >= 3;

      const collectedRecords = [...collected.values()];
      if (!cfg.chatId && cutoff && !isPinned && chatMessagesAreOlderThanCutoff(collectedRecords, cutoff)) {
        const latestTimestamp = collectedRecords.map(message => message.timestamp).sort().at(-1);
        stoppedAtCutoff = true;
        cutoffBoundary = { chat_id: chatKey, title, source: 'messages', latest_timestamp: latestTimestamp };
        console.log(`Граница периода достигнута: ${title}, последнее сообщение ${latestTimestamp}. Остальные чаты не проверяются.`);
        break chatItems;
      }

      const selected = collectedRecords.filter(m => !cutoff || !m.timestamp || new Date(m.timestamp) >= cutoff).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
      if (selected.length === 0) {
        console.log(`  Пропущен: нет сообщений за последние ${cfg.days} дн.`);
        continue;
      }
      const lastAuthorBySide = new Map();
      for (const msg of selected) {
        if (msg.author) lastAuthorBySide.set(msg.side, msg.author);
        else if (lastAuthorBySide.has(msg.side)) msg.author = lastAuthorBySide.get(msg.side);
        msg.text = cleanMessageText(msg);
      }
      const period = cutoff ? `с ${cutoff.toISOString()} по ${new Date().toISOString()}` : 'вся доступная история';
      const md = [`# ${title}`, '', `Период: ${period}`, ''];
      let written = 0;
      let systemEvents = 0;
      for (const msg of selected) {
        const globalKey = `${chatKey}:${msg.message_id}`;
        if (seenMessages.has(globalKey)) continue;
        seenMessages.add(globalKey);
        const attachments = [];
        for (const att of msg.attachments) {
          const saved = await downloadAttachment(att, msg.message_id, chatKey);
          if (saved) { attachments.push(saved.path); await append(attachmentsPath, saved); }
        }
        const record = { schema_version: 2, record_type: msg.record_type, event_type: msg.event_type, chat_id: chatKey, source_chat_id: stableIdentity || null, chat_title: title, message_id: msg.message_id, timestamp: msg.timestamp, timestamp_precision: msg.timestamp_precision, timestamp_source: msg.timestamp_source, raw_date: msg.raw_date, raw_time: msg.raw_time, author: msg.author, text: msg.text, attachments };
        await append(messagesPath, record);
        if (msg.record_type === 'system_event') systemEvents++;
        const kind = msg.record_type === 'system_event' ? `системное событие: ${msg.event_type || 'system'}` : (msg.author || 'автор не распознан');
        md.push(`## ${msg.timestamp || msg.raw_time || 'время не распознано'} — ${kind}`, '', msg.text || '_Без текста_', ...attachments.flatMap(f => ['', `Вложение: [${path.basename(f)}](../${f})`]), '');
        written++;
      }
      await fs.writeFile(path.join(chatsDir, `${safe(title)}_${chatKey}.md`), md.join('\n'));
      chatStats.push({ chat_id: chatKey, source_chat_id: stableIdentity || null, title, records: written, messages: written - systemEvents, system_events: systemEvents, history_complete: requestedChatComplete });
    } catch (error) {
      await append(errorsPath, { type: 'chat', chat_id: chatKey, title, error: String(error.message || error) });
    }
  }
  if (stoppedAtCutoff) break;
  if (cfg.chatId && requestedChatFound) break;
  chatListStalls = processedThisRound ? 0 : chatListStalls + 1;
  let state = await scrollAncestorOf(chatItemSelector, 'down');
  if (!state) state = await scrollContainer(chatListSelector, 'down');
  if (!state || state.before === state.after) chatListStalls++;
  await sleep(600);
  if (cfg.maxChats > 0 && seenChats.size >= cfg.maxChats) break;
}

if (cfg.chatId && !requestedChatFound) {
  await makeDiagnostics();
  await context.close();
  throw new Error(`Чат ${cfg.chatId} не найден. Проверьте ID; диагностика сохранена.`);
}

const manifest = {
  schema_version: 2,
  source: 'eXpress Web',
  source_url: cfg.url,
  exported_at: new Date().toISOString(),
  cutoff: cutoff?.toISOString() || null,
  days: cutoff ? cfg.days : null,
  requested_chat_id: cfg.chatId,
  all_history: cfg.allHistory,
  stopped_at_cutoff: stoppedAtCutoff,
  cutoff_boundary: cutoffBoundary,
  chats: chatStats.length,
  messages: seenMessages.size,
  chat_stats: chatStats,
  notes: ['Чаты без сообщений в заданном периоде и сообщения без распознанной даты не экспортируются.', 'Применяются ограничения доступа, заданные eXpress и организацией.']
};
await fs.writeFile(path.join(exportDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
if (manifest.messages === 0) {
  await makeDiagnostics();
  await context.close();
  throw new Error('Экспорт остановлен: сообщения не распознаны. ZIP не создан; диагностика сохранена.');
}
try {
  execFileSync('/usr/bin/zip', ['-qr', `${exportDir}.zip`, path.basename(exportDir)], { cwd: path.dirname(exportDir) });
} catch {}
await context.close();
console.log(`\nГотово. Чатов: ${manifest.chats}, сообщений: ${manifest.messages}`);
console.log(`Папка: ${exportDir}`);
if (fssync.existsSync(`${exportDir}.zip`)) console.log(`Архив: ${exportDir}.zip`);
