// Pitanje „Zašto odlaziš?“ (feedback-reminder.js askWhyLeaving + feedback-ui.js preset 'left'):
//  1. 🏠 usred partije protiv računara → pitanje → razlog na jedan dodir → poruka vrste 'left' ide serveru
//  2. drugi izlazak odmah posle → bez pitanja (najviše jednom u 3 dana)
//  3. partija prekinuta pre >20 min, stranica otvorena iz početka → pitanje „Prošli put nisi završio partiju“
// Pokretanje: node tools/feedback-leave-test.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['tools/serve.js'], { stdio: 'pipe' });
const fail = (msg) => { throw new Error(msg); };
const dialogTitle = (page) => page.evaluate(() => document.querySelector('dialog[open] #appDialogTitle')?.textContent ?? null);
const feedbackTitle = (page) => page.evaluate(() => document.querySelector('#feedbackDialog[open] #feedbackTitle')?.textContent ?? null);
const closeDialogs = (page) => page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
const errors = [];
let browser;

async function startLocalMatch(page) {
  await page.evaluate(() => { setGameMode('1v2'); startGame(); });
  await page.waitForFunction(() => window.game?.state?.phase && window.game.state.phase !== 'WAITING', null, { timeout: 8000 });
  await page.waitForFunction(() => !!localStorage.getItem('pref_local_match'), null, { timeout: 8000 });
}

try {
  await new Promise((r) => setTimeout(r, 800));
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const sent = [];
  await page.route('**/api/feedback', (route) => {
    sent.push(JSON.parse(route.request().postData() ?? '{}'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto('http://localhost:8000/preferans.html?smoketest=1');
  await page.evaluate(() => localStorage.setItem('feedbackIntroSeen', '1'));
  await page.waitForTimeout(500);

  // 1. izlazak usred partije
  await startLocalMatch(page);
  await page.evaluate(() => window.backToSetup());
  await page.waitForTimeout(1300);
  const t1 = await dialogTitle(page);
  if (t1 !== 'Odlaziš pre kraja partije?') fail(`prvi izlazak, očekivano pitanje, dobijeno: ${t1}`);
  await page.click('#appDialogOk');
  await page.waitForSelector('#feedbackDialog[open]');
  const ft = await feedbackTitle(page);
  const kindsHidden = await page.evaluate(() => document.querySelector('#feedbackDialog .feedback-kinds').hidden);
  const reasonsShown = await page.isVisible('#feedbackReason-0');
  if (ft !== 'Zašto prekidaš partiju?' || !kindsHidden || !reasonsShown) fail(`prozor: ${ft}, kindsHidden=${kindsHidden}, reasons=${reasonsShown}`);
  await page.click('#feedbackReason-1');
  await page.click('#feedbackSend');
  await page.waitForFunction(() => document.querySelector('#feedbackTitle')?.textContent === 'Hvala!');
  const body = sent[0];
  if (!body || body.kind !== 'left' || !body.message.includes('Ne razumem pravila') || body.context !== null) fail(`poslato: ${JSON.stringify(body)}`);
  console.log('1 OK: pitanje, razlog na dodir, poslato kind=left');
  await closeDialogs(page);

  // 2. odmah ponovo: bez pitanja
  await startLocalMatch(page);
  await page.evaluate(() => window.backToSetup());
  await page.waitForTimeout(1300);
  const t2 = await dialogTitle(page);
  if (t2 !== null) fail(`drugi izlazak odmah posle prvog ne sme da pita, dobijeno: ${t2}`);
  console.log('2 OK: bez ponovnog pitanja');

  // 3. prekinuta pre dugo, otvoreno iz početka
  await page.evaluate(() => {
    localStorage.removeItem('feedbackReminder');
    localStorage.setItem('feedbackIntroSeen', '1');
  });
  await startLocalMatch(page);
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('pref_local_match'));
    d.savedAt = Date.now() - 60 * 60 * 1000;
    d.localMatchId = 'stara-partija';
    localStorage.setItem('pref_local_match', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(4800);
  const t3 = await dialogTitle(page);
  if (t3 !== 'Prošli put nisi završio partiju') fail(`povratak posle prekida, očekivano pitanje, dobijeno: ${t3}`);
  console.log('3 OK: pitanje pri povratku posle prekinute partije');
  await closeDialogs(page);

  console.log(errors.length ? 'GRESKE: ' + errors.join('; ') : 'bez gresaka na stranici');
  if (errors.length) process.exitCode = 1;
} finally { await browser?.close(); server.kill(); }
