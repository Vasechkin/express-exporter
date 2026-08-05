#!/usr/bin/env node
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(fileURLToPath(import.meta.url));

function loadPlaywright() {
  const candidates = [
    'playwright',
    '/Users/podmarev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'
  ];
  for (const candidate of candidates) {
    try { return require(candidate); } catch {}
  }
  throw new Error('Не найден Playwright. Выполните npm install в папке скрипта.');
}

function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--diagnose') out.diagnose = true;
    else if (a.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

const cli = argsOf(process.argv.slice(2));
if (process.argv.includes('--help')) {
  console.log(`Экспорт eXpress Web

  ./run.command [--url URL] [--days 10] [--max-chats N] [--output ПАПКА]
  ./run.command --diagnose [--url URL]

Параметры:
  --url       адрес вашей Web-версии eXpress
  --days      глубина экспорта в днях (по умолчанию 10)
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
  url: cli.url || fileConfig.url || 'https://corp.express/',
  days: Number(cli.days || fileConfig.days || 10),
  maxChats: Number(cli['max-chats'] || 0),
  headless: cli.headless === 'true' || fileConfig.headless === true,
  selectors: fileConfig.selectors || {}
};
if (!Number.isFinite(cfg.days) || cfg.days < 1) throw new Error('--days должен быть положительным числом');

const cutoff = new Date(Date.now() - cfg.days * 86400000);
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
  await makeDiagnostics();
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
const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);
const safe = value => String(value || 'chat').normalize('NFKC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || 'chat';
const iso = value => {
  const raw = String(value ?? '').trim();
  if (!raw || /^\d{1,2}:\d{2}(?::\d{2})?$/.test(raw)) return null;
  const numeric = Number(raw);
  const d = /^\d{10,13}$/.test(raw)
    ? new Date(raw.length === 10 ? numeric * 1000 : numeric)
    : new Date(raw);
  return Number.isNaN(+d) ? null : d.toISOString();
};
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

function parseRuDate(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'сегодня' || s === 'today') return new Date(new Date().setHours(0, 0, 0, 0));
  if (s === 'вчера' || s === 'yesterday') return new Date(new Date().setHours(0, 0, 0, 0) - 86400000);
  const m = s.match(/\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/);
  if (m) {
    let y = m[3] ? Number(m[3]) : new Date().getFullYear();
    if (y < 100) y += 2000;
    const d = new Date(y, Number(m[2]) - 1, Number(m[1]));
    if (!Number.isNaN(+d)) return d;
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
    const year = Number(named[3] || new Date().getFullYear());
    if (month !== undefined) return new Date(year, month, day);
  }
  return null;
}

function parseMessageTimestamp(rawDate, rawTime) {
  const date = parseRuDate(rawDate);
  const time = String(rawTime || '').trim().match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (date && time) {
    let hours = Number(time[1]);
    const suffix = (time[4] || '').toLowerCase();
    if (suffix === 'pm' && hours < 12) hours += 12;
    if (suffix === 'am' && hours === 12) hours = 0;
    date.setHours(hours, Number(time[2]), Number(time[3] || 0), 0);
    return date.toISOString();
  }
  return iso(rawTime) || date?.toISOString() || null;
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
  const before = await page.locator(messageSelector).first().evaluate(el => ({ id: el.id, top: Math.round(el.getBoundingClientRect().top) })).catch(() => null);
  await list.hover().catch(() => {});
  await page.mouse.wheel(0, -750);
  await sleep(450);
  const after = await page.locator(messageSelector).first().evaluate(el => ({ id: el.id, top: Math.round(el.getBoundingClientRect().top) })).catch(() => null);
  return { before: JSON.stringify(before), after: JSON.stringify(after) };
}

async function extractVisible(chatTitle, chatKey) {
  const messageSelector = await pickSelector('message', 1);
  if (!messageSelector) return [];
  return page.locator(messageSelector).evaluateAll((els, p) => els.map((el, index) => {
    const q = sel => sel ? el.querySelector(sel) : null;
    const row = el.closest('.chat-message-row') || el;
    const timeEl = q(p.sel.messageTime) || el.querySelector('.chat-message__timestamp time,time,[datetime],[data-time],[data-timestamp]');
    const authorEl = q(p.sel.messageAuthor) || el.querySelector('.chat-message__title-text,[data-name],[data-testid*="author" i],[class*="author" i],[class*="sender" i]');
    const textEl = q(p.sel.messageText) || el.querySelector('.chat-message__text,.chat-message__content,[data-testid*="text" i],[class*="text" i],[class*="content" i]');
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
    return {
      index, chat_title: p.chatTitle, chat_id: p.chatKey,
      dom_id: el.getAttribute('data-message-id') || el.getAttribute('data-id') || el.id || null,
      author: (authorEl?.getAttribute?.('data-name') || authorEl?.textContent || '').trim() || null,
      raw_time: rawTime.trim(),
      raw_date: (dateEl?.textContent || '').trim(),
      side: row.classList.contains('chat-message-row--self') ? 'self' : 'opponent',
      text: (textEl?.innerText || el.innerText || '').trim(),
      attachments: links
    };
  }), { chatTitle, chatKey, sel: cfg.selectors });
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

for (let round = 0; round < 500 && chatListStalls < 4; round++) {
  chatItemSelector = await pickSelector('chatItem', 1) || chatItemSelector;
  const items = page.locator(chatItemSelector);
  const count = await items.count();
  let processedThisRound = 0;
  for (let i = 0; i < count; i++) {
    if (cfg.maxChats > 0 && seenChats.size >= cfg.maxChats) break;
    const item = items.nth(i);
    const label = (await item.innerText().catch(() => '')).trim();
    if (!label) continue;
    const title = cfg.selectors.chatTitle
      ? (await item.locator(cfg.selectors.chatTitle).first().innerText().catch(() => label.split('\n')[0]))
      : label.split('\n')[0];
    const stableIdentity = await item.evaluate(el => el.getAttribute('data-chat-id') || el.getAttribute('data-conversation-id') || el.getAttribute('data-id') || el.closest('a')?.getAttribute('href') || '');
    const chatKey = hash(stableIdentity || title);
    if (seenChats.has(chatKey)) continue;
    seenChats.add(chatKey);
    processedThisRound++;
    console.log(`Чат: ${title}`);
    try {
      await item.click();
      await sleep(900);
      const messageSelector = await pickSelector('message', 1);
      const messageListSelector = await pickSelector('messageList', 1);
      const collected = new Map();
      let stalls = 0;
      let oldest = null;
      for (let pass = 0; pass < 250 && stalls < 5; pass++) {
        const batch = await extractVisible(title, chatKey);
        const before = collected.size;
        for (const msg of batch) {
          const parsed = parseMessageTimestamp(msg.raw_date, msg.raw_time);
          msg.timestamp = parsed;
          if (!msg.author && msg.side === 'self') msg.author = 'Я';
          msg.message_id = msg.dom_id || hash(`${chatKey}|${msg.raw_time}|${msg.author}|${msg.text}|${msg.index}`);
          collected.set(msg.message_id, msg);
          if (parsed && (!oldest || parsed < oldest)) oldest = parsed;
        }
        stalls = collected.size === before ? stalls + 1 : 0;
        if (oldest && new Date(oldest) < cutoff) break;
        let state = await scrollMessageHistoryUp(messageListSelector, messageSelector);
        if (!state || state.before === state.after) state = await scrollAncestorOf(messageSelector, 'up');
        if (!state) state = await page.locator(messageListSelector || 'main').first().evaluate(el => {
          const before = el.scrollTop; el.scrollTop = Math.max(0, el.scrollTop - Math.max(600, el.clientHeight * .9));
          return { before, after: el.scrollTop };
        }).catch(() => null);
        if (state && state.before === state.after) stalls++;
        await sleep(700);
      }

      const selected = [...collected.values()].filter(m => !m.timestamp || new Date(m.timestamp) >= cutoff).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
      const lastAuthorBySide = new Map();
      for (const msg of selected) {
        if (msg.author) lastAuthorBySide.set(msg.side, msg.author);
        else if (lastAuthorBySide.has(msg.side)) msg.author = lastAuthorBySide.get(msg.side);
        msg.text = cleanMessageText(msg);
      }
      const md = [`# ${title}`, '', `Период: с ${cutoff.toISOString()} по ${new Date().toISOString()}`, ''];
      let written = 0;
      for (const msg of selected) {
        const globalKey = `${chatKey}:${msg.message_id}`;
        if (seenMessages.has(globalKey)) continue;
        seenMessages.add(globalKey);
        const attachments = [];
        for (const att of msg.attachments) {
          const saved = await downloadAttachment(att, msg.message_id, chatKey);
          if (saved) { attachments.push(saved.path); await append(attachmentsPath, saved); }
        }
        const record = { schema_version: 1, chat_id: chatKey, chat_title: title, message_id: msg.message_id, timestamp: msg.timestamp, raw_date: msg.raw_date, raw_time: msg.raw_time, author: msg.author, text: msg.text, attachments };
        await append(messagesPath, record);
        md.push(`## ${msg.timestamp || msg.raw_time || 'время не распознано'} — ${msg.author || 'автор не распознан'}`, '', msg.text || '_Без текста_', ...attachments.flatMap(f => ['', `Вложение: [${path.basename(f)}](../${f})`]), '');
        written++;
      }
      await fs.writeFile(path.join(chatsDir, `${safe(title)}_${chatKey}.md`), md.join('\n'));
      chatStats.push({ chat_id: chatKey, title, messages: written });
    } catch (error) {
      await append(errorsPath, { type: 'chat', chat_id: chatKey, title, error: String(error.message || error) });
    }
  }
  chatListStalls = processedThisRound ? 0 : chatListStalls + 1;
  let state = await scrollAncestorOf(chatItemSelector, 'down');
  if (!state) state = await scrollContainer(chatListSelector, 'down');
  if (!state || state.before === state.after) chatListStalls++;
  await sleep(600);
  if (cfg.maxChats > 0 && seenChats.size >= cfg.maxChats) break;
}

const manifest = {
  schema_version: 1,
  source: 'eXpress Web',
  source_url: cfg.url,
  exported_at: new Date().toISOString(),
  cutoff: cutoff.toISOString(),
  days: cfg.days,
  chats: chatStats.length,
  messages: seenMessages.size,
  chat_stats: chatStats,
  notes: ['Сообщения без распознанной даты сохранены, чтобы не потерять данные.', 'Применяются ограничения доступа, заданные eXpress и организацией.']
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
