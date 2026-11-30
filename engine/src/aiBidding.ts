// AI heuristike za Preferans — licitacija, proglašavanje igre, Igra-confirm,
// refe. Koriste se iz app.js za AI igrače.

import { RANK_VALUE, GAME_VALUES, STANDARD_GAMES, REQUIRED_TRICKS } from './constants.js';
import type { Card, Game, Position, Suit } from './types.js';
import {
  evaluateHand,
  estimatedMaxLevel,
  isIgraWorthy,
  isBetlSafe,
  countSansTricks,
  countDeclarerTricks,
  hasVoidSuit,
  certainTricks,
  isIgraCertain,
  igraTrumpsOk,
  sansGuardedAfterIgra,
  hasTrumpLength,
  sequentialRunFromAce,
  MIN_TRICKS_TO_OPEN,
} from './aiHandEval.js';
import type { OtherIgra } from './aiHandEval.js';

// === BIDDING STRATEGIJA ===
//
// "Bid-uj ako imaš 5+ u jednoj boji sa bar 3 visoke karte (A/K/Q)"
// "IGRA samo ako imaš 6+ u boji sa 4+ visoke karte"
// "Pass ako ruka nema koncentracije"

export type BidAction =
  | { type: 'PASS' }
  | { type: 'IGRA' }
  | { type: 'BID'; value: number }
  | { type: 'MOGU'; value: number };

export interface BidContext {
  hand: Card[];
  currentBid: number;
  bidStartPlayer: Position;
  currentBidder: Position;
  passedPlayers: Set<Position>;
  playerBidLevel: number; // 0 ako igrač još nije biddovao, inače vrednost
  bids: { player: Position; type: string; value?: number; game?: string }[]; // istorija bidding-a
}

const SUIT_FOR_GAME: Partial<Record<Game, Suit>> = {
  'Pik': '♠', 'Karo': '♦', 'Herc': '♥', 'Tref': '♣',
  'Igra-Pik': '♠', 'Igra-Karo': '♦', 'Igra-Herc': '♥', 'Igra-Tref': '♣',
};

// Bira KOJU igru proglasiti posle pobede u licitaciji — koristi ISTE
// kalibrisane procene kao licitacija (countDeclarerTricks/countSansTricks/
// isBetlSafe), umesto slepog "prvi iz liste cija vrednost >= ugovor"
// (uzivo prijavljen bag: aukcija moze legitimno eskalirati do nivoa 6 na
// osnovu NECIJEG DRUGOG Betl-sposobnog uloga u toku Mogu/BID razmene, ali
// pobednik na kraju moze biti igrac ciji hand UOPSTE nije Betl-bezbedan —
// stara verzija bi ga svejedno naterala u Betl samo zato sto je vrednost
// >= ugovor, garantovan pad).
//
// `games` podrazumevano STANDARD_GAMES (obicno proglasavanje) — pozvati sa
// IGRA_GAMES za Igra-declare (RULES 3.4). Uzivo prijavljen bag (2026-09-22,
// audit posle korisnikovog "pogledaj dobro"): Igra-declare je RANIJE isla
// kroz POSEBNU, mnogo grublju funkciju (chooseIgraGame u aiAutoplay.ts,
// istovetno aiChooseIgraGame u app.js) koja je birala PROSTO najduzu boju,
// bez ikakve provere da li ta boja stvarno ima 6 sigurnih stihova (razlicito
// od isIgraWorthy(), koje je opravdalo sam Igra-poziv preko
// countDeclarerTricks) — I nikad nije ni razmatrala Igra-Betl/Igra-Sans kao
// opcije uopste, iako su legalne (IGRA_GAMES ih sadrzi). Npr: ruka sa
// A,K,Q herca (3 karte, sigurno 6+ stihova) ALI 6 slabih pikova (bez ijedne
// casne karte) bi Igra-pozvala na osnovu herca, a onda proglasila Igra-Pik
// (duzi) umesto Igra-Herc (jedini koji stvarno opravdava poziv) — garantovan
// pad. Ista funkcija ovde sad pokriva OBA slucaja jednom, konzistentnom
// logikom.
//
// Siguran prolaz (certainTricks, #12 ruka 5) ide pre svake procene stihova: Igra-Karo
// sa A,K,D,J karo kad nosilac prvi igra, ne Igra-Pik sa A,10,9,8,7 pik.
const CERTAIN_GAME_SCORE = 11; // vise od bilo kog broja stihova, manje od sigurnog Betla (100)
// boja sa 3 karte (hasTrumpLength) samo kad nijedna druga igra nije dozvoljena, i tad pre nesigurnog Betla
const SHORT_TRUMP_PENALTY = 50;

// Igra sa A,K,D i jos jednim adutom gubi najvise jedan adutski stih; sigurna je samo uz drugu boju koja je i
// sama sigurna igra (korisnik 2026-11-05, #22 ruka 18: Bora ♠A,K,D,J,10,9 ♣A,K,D,10 proglasio Igra-Pik —
// "Tref", "vazi samo kad ima ovako jake 2 boje").
function safeLosingOneTrump(hand: Card[], trump: Suit, declarerLeads: boolean, required: number): boolean {
  const trumps = hand.filter((c) => c.suit === trump).length;
  if (trumps !== 4 || sequentialRunFromAce(hand, trump) !== 3) return false;
  const sides = (['♠', '♥', '♦', '♣'] as Suit[]).filter((s) => s !== trump);
  const tricks = trumps - 1 + sides.reduce((n, s) => n + sequentialRunFromAce(hand, s), 0);
  return tricks >= required && sides.some((s) => certainTricks(hand, s, declarerLeads) >= required);
}

/** Da li je neko drugi u ovoj ruci vec rekao "igra" (i da li on prvi baca kartu). */
export function otherIgraOf(s: { bids: { player: Position; type: string }[]; bidStartPlayer: Position }, seat: Position): OtherIgra {
  const sayers = s.bids.filter((b) => b.type.toUpperCase() === 'IGRA' && b.player !== seat).map((b) => b.player);
  return sayers.length > 0 ? { sayerLeads: sayers.includes(s.bidStartPlayer) } : null;
}

export function chooseDeclareGame(
  hand: Card[], contractValue: number, games: readonly Game[] = STANDARD_GAMES, declarerLeads = false,
  otherIgra: OtherIgra = null,
): Game {
  let best: Game | null = null;
  let bestScore = -Infinity;
  for (const g of games) {
    if (GAME_VALUES[g] < contractValue) continue;
    let score: number;
    if (g === 'Betl' || g === 'Igra-Betl') {
      score = isBetlSafe(hand) ? 100 : -100; // sve-ili-nista, ne "broj stihova"
    } else if (g === 'Sans' || g === 'Igra-Sans') {
      // Korisnik 2026-10-20: "ne moze da se igra ni bez jedne [boje]" — Sans
      // nikad sa praznom bojom (racunari su ga igrali i bez dve, i padali).
      if (hasVoidSuit(hand)) continue;
      if (otherIgra && !sansGuardedAfterIgra(hand, otherIgra.sayerLeads)) continue;
      // Sans broji samo sigurne stihove (niz od asa), pa je 6+ siguran prolaz
      // i vredniji od svake boje (#15 ruka 12: "Milan ima sans iz ruke, sigurnih
      // 6, a mozda i 8" — proglasio je Igra-Herc).
      const sans = countSansTricks(hand);
      score = sans >= REQUIRED_TRICKS[g] ? CERTAIN_GAME_SCORE : sans;
    } else {
      const trump = SUIT_FOR_GAME[g] ?? null;
      const certain = trump !== null && (certainTricks(hand, trump, declarerLeads) >= REQUIRED_TRICKS[g]
        || (g.startsWith('Igra-') && safeLosingOneTrump(hand, trump, declarerLeads, REQUIRED_TRICKS[g])));
      // posle "igra" ne bira se boja koju bi isto pravilo odbilo za sam poziv (igraTrumpsOk)
      if (g.startsWith('Igra-') && trump !== null && !certain && !igraTrumpsOk(hand, trump, declarerLeads)) continue;
      score = certain ? CERTAIN_GAME_SCORE : countDeclarerTricks(hand, trump);
      if (trump !== null && !hasTrumpLength(hand, trump)) score -= SHORT_TRUMP_PENALTY;
    }
    // Izjednaceno: vrednija igra (korisnik u partiji #9, 2026-10-20: Herc pre
    // Kara, Tref pre Kara kod iste procene) — isti rizik, vise bula. Ranije
    // je pobedjivala prva u nizu, tj. NAJNIZA. Proba: ~0,3 poena po ruci bolje.
    if (score > bestScore || (score === bestScore && best !== null && GAME_VALUES[g] > GAME_VALUES[best])) {
      bestScore = score;
      best = g;
    }
  }
  return best ?? games[0] ?? 'Pik';
}

// Kad su svi pre mene rekli dalje, igra mi pripada i za 2 — Igra samo ako je
// potpuno sigurna (korisnik 2026-10-24, #12 ruka 12, Milan A,K,10,9,7 tref i
// A pik rekao Igra: "bolje je bilo da je rekao 2, pa uzeo talon jer mu ovo
// nije skroz sigurna igra").
export function igraAllowed(hand: Card[], othersPassed: boolean, declarerLeads: boolean, otherIgra: OtherIgra = null): boolean {
  return isIgraWorthy(hand, declarerLeads, otherIgra) && (!othersPassed || isIgraCertain(hand));
}

/** Najvisa licitacija koju ruka opravdava; prva licitacija u ruci trazi manje stihova (MIN_TRICKS_TO_OPEN). */
export function bidCeiling(hand: Card[], declarerLeads: boolean, currentBid: number, playerBidLevel: number): number {
  const opening = currentBid === 0 && playerBidLevel === 0;
  return estimatedMaxLevel(hand, declarerLeads, opening ? MIN_TRICKS_TO_OPEN : undefined);
}

export function chooseBidAction(ctx: BidContext): BidAction {
  // Ako je igrač već biddovao nešto, može:
  //   - PASS (odustajanje)
  //   - MOGU X (potvrda iste vrednosti)
  //   - BID Y (veca vrednost od trenutne)
  const evalRes = evaluateHand(ctx.hand);
  const best = evalRes.bestSuit;
  const leads = ctx.bidStartPlayer === ctx.currentBidder;
  const maxLevel = bidCeiling(ctx.hand, leads, ctx.currentBid, ctx.playerBidLevel);

  if (ctx.playerBidLevel > 0) {
    // Mogu-eligible: vec licitirao I trenutno nadmasen (currentBid >
    // playerBidLevel). Prvi izbor je MOGU (potvrda), ali SAMO JEDAN igrac
    // sme potvrditi datu vrednost — ako je BILO KO VEC potvrdio, ta opcija
    // nestaje za sve ostale (potvrdjeno direktno, vise puta od korisnika).
    // KRITICNO (uzivo prijavljen bag — vidi estimatedMaxLevel): Mogu SME
    // da potvrdi SAMO ako trenutna vrednost jos uvek NIJE prosla iznad
    // najviseg nivoa koji ruka realno moze odbraniti — inace je potvrda
    // "napamet" i skoro sigurno vodi u pad.
    const moguEligible = ctx.currentBid > ctx.playerBidLevel;
    const alreadyConfirmedByAnyone = ctx.bids.some(
      b => b.type === 'MOGU' && b.value === ctx.currentBid,
    );
    if (moguEligible && ctx.currentBid >= 2 && ctx.currentBid <= maxLevel && !alreadyConfirmedByAnyone) {
      return { type: 'MOGU', value: ctx.currentBid };
    }
    // Ili trenutno drzim vrh (playerBidLevel === currentBid), ili sam
    // Mogu-eligible ali je Mogu vec zauzet od DRUGOG igraca — u oba slucaja
    // smem da PODIGNEM, ali SAMO do maxLevel (ista provera kao gore).
    // Uzivo prijavljen bag: igrac Mogu-eligible ostajao zaglavljen samo na
    // "dalje" kad Mogu vise nije bio dostupan, iako je imao dovoljno jaku
    // ruku da legitimno podigne na sledecu vrednost.
    const nextBid = Math.max(2, ctx.currentBid + 1);
    if (nextBid >= 2 && nextBid <= maxLevel) {
      return { type: 'BID', value: nextBid };
    }
    return { type: 'PASS' };
  }

  if (!best) return { type: 'PASS' };
  if (maxLevel === 0) return { type: 'PASS' };

  // IGRA (RULES 3.4) — igra se BEZ talona (odmah, sa poznatih 10 karata), u
  // zamenu za vecu vrednost igre kasnije. Ima smisla SAMO ako ruka VEC
  // dostize pun REQUIRED_TRICKS (6) BEZ pretpostavljenog +1 iz talona (za
  // razliku od obicne licitacije, koja na to racuna) — korisnikov zahtev,
  // uzivo potvrdjeno 2026-09-07: "Ako je ukupno 6 zasto ne kazes igru karo,
  // ako ti ne treba talon?". Stara provera (duzina>=6 karata) je bila
  // nekalibrisana i nije pogadjala ovaj slucaj (Karo K,D,9,8,7 = 5 karata).
  const othersPassed = ctx.passedPlayers.size >= 2 && !ctx.passedPlayers.has(ctx.currentBidder);
  if (ctx.playerBidLevel === 0 && igraAllowed(ctx.hand, othersPassed, leads, otherIgraOf(ctx, ctx.currentBidder))) {
    return { type: 'IGRA' };
  }

  // BID postepeno: uvek +1 u odnosu na trenutnu vrednost, ali NIKAD iznad
  // maxLevel — najviseg nivoa koji ruka realno moze odbraniti (vidi
  // estimatedMaxLevel: countSafeTricks po svakoj boji + duzina, ili 3+ asa
  // za Sans). Ovo je zamena za staru proveru "duzina najbolje boje", koja
  // nije razlikovala "duga ali slaba boja" od "kratka ali jaka" i, jos
  // bitnije, nije uopste proveravala da li JOS SME da se proglasi ta boja
  // na tom nivou (declareGame trazi gameValue >= konacna licitacija).
  const nextBid = Math.max(2, ctx.currentBid + 1);
  if (nextBid >= 2 && nextBid <= maxLevel) {
    return { type: 'BID', value: nextBid };
  }

  return { type: 'PASS' };
}

// === USE REFE STRATEGIJA ===
//
// "Koristiti refe kad ima dovoljno jaku ruku (>=5 u boji sa bar 1 jakom)"

export interface UseRefeContext {
  hand: Card[];
  refeCount: number;
  refePerPlayer: number;
}

export function chooseUseRefe(ctx: UseRefeContext): boolean {
  if (ctx.refeCount >= ctx.refePerPlayer) return false;
  const ev = evaluateHand(ctx.hand);
  const best = ev.bestSuit;
  if (!best) return false;
  // Koristiti ako ima 5+ u boji sa visokim kartama
  if (best.count >= 5 && best.highCards >= 1 && best.topCard) {
    return RANK_VALUE[best.topCard.rank] >= 4;
  }
  return false;
}
