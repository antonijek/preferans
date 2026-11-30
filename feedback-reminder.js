// Povremeni podsetnik za primedbe i predloge (korisnik 2026-11-30: "treba pitati nekad korisnika da da
// sugestije, greske, treba ga napomenuti"). Posle 2. zavrsene partije, pa najvise jednom u dve nedelje,
// tek kad se igrac vrati na pocetni ekran — nikad usred partije. Ko je poslao poruku, mesec dana mir.

import { askConfirm } from './dialog.js';
import { openFeedback } from './feedback-ui.js';

const KEY = 'feedbackReminder';
const MIN_FINISHED = 2;
const ASK_EVERY_DAYS = 14;
const QUIET_AFTER_SENT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return null; // bez pamcenja bi pitao pri svakom povratku, zato tada ne pitamo
  }
}

function save(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* pun ili zabranjen localStorage: podsetnik se tada ne pamti i ne prikazuje */
  }
}

const olderThan = (iso, days) => !iso || Date.now() - Date.parse(iso) > days * DAY_MS;

/** Partija je stigla do kraja; key je isti za ponovna iscrtavanja iste partije. */
export function noteMatchFinished(key) {
  const data = load();
  if (!data || data.lastKey === key) return;
  save({ ...data, lastKey: key, finished: (data.finished ?? 0) + 1, pending: true });
}

/** Pozvati kad se igrac vrati na pocetni ekran. */
export function maybeAskFeedback() {
  if (navigator.webdriver) return;
  const data = load();
  if (!data?.pending || (data.finished ?? 0) < MIN_FINISHED) return;
  if (!olderThan(data.lastAsked, ASK_EVERY_DAYS) || !olderThan(data.lastSent, QUIET_AFTER_SENT_DAYS)) return;
  setTimeout(() => {
    if (document.querySelector('dialog[open]')) return;
    save({ ...data, pending: false, lastAsked: new Date().toISOString() });
    askConfirm({
      title: 'Kako ti se igra?',
      text: 'Odigrao si već nekoliko partija. Ako si primetio grešku, nešto ti smeta ili imaš predlog, javi nam — sve poruke čitamo i po njima popravljamo igru.',
      ok: 'Napiši',
      cancel: 'Ne sada',
    }).then((write) => { if (write) openFeedback(); });
  }, 800);
}

document.addEventListener('feedback-sent', () => {
  const data = load();
  if (data) save({ ...data, pending: false, lastSent: new Date().toISOString() });
});
