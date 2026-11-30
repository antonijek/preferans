// Podsetnik za primedbe (feedback-reminder.js): posle 2 zavrsene partije povratak na pocetni ekran otvara pitanje,
// sledeci povratak ne. Pokretanje: node tools/feedback-reminder-test.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const server = spawn(process.execPath, ['tools/serve.js'], { stdio: 'pipe' });
let browser; const errors = [];
try {
  await new Promise((r) => setTimeout(r, 800));
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/preferans.html?smoketest=1');
  await page.waitForTimeout(3500); // jednokratni uvod (feedbackIntroSeen) se pojavi posle 2,5 s
  await page.evaluate(() => { localStorage.setItem('feedbackIntroSeen', '1'); document.querySelectorAll('dialog[open]').forEach((d) => d.close()); });
  await page.evaluate(() => localStorage.setItem('feedbackReminder', JSON.stringify({ finished: 2, pending: true, lastKey: 'x' })));
  await page.evaluate(() => window.backToSetup ? window.backToSetup() : document.querySelector('#backToSetupBtn')?.click());
  await page.waitForTimeout(1200);
  const title1 = await page.evaluate(() => document.querySelector('dialog[open] #appDialogTitle')?.textContent ?? null);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  await page.evaluate(() => window.backToSetup());
  await page.waitForTimeout(1200);
  const title2 = await page.evaluate(() => document.querySelector('dialog[open] #appDialogTitle')?.textContent ?? null);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('feedbackReminder')));
  console.log('prvi povratak:', title1, '| drugi povratak:', title2, '| pending:', stored.pending, '| lastAsked:', !!stored.lastAsked);
  if (title1 !== 'Kako ti se igra?' || title2 !== null || stored.pending !== false) throw new Error('podsetnik ne radi kako treba');
  console.log('OK', errors.length ? 'GRESKE: ' + errors.join('; ') : 'bez gresaka na stranici');
} finally { await browser?.close(); server.kill(); }
