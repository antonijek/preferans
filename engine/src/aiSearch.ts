// Monte Carlo determinizacija ("Perfect Information Monte Carlo") pretraga
// za AI odluke — vidi plan "toasty-rolling-sparkle" (2026-09-05).
//
// Umesto da AI direktno bira potez po fiksnoj heuristici (ai.ts), za svaki
// kandidat-potez se uzorkuje N moguxih (ali VEROVATNIH, u skladu sa javnim
// znanjem) rasporeda tudjih karata, ceo ostatak ruke se odigra heuristicki
// (aiAutoplay.ts) do kraja, i bira se kandidat sa najboljim prosecnim
// stvarnim rezultatom (racuna ga sam engine — endHand() — ne izmisljena
// "procena pozicije").
import { Game } from './game.js';
import { makeDeck, shuffle } from './deck.js';
import { applyHeuristicTurn } from './aiAutoplay.js';
import { choosePlayCard } from './aiDiscardPlay.js';
import { betlPlay } from './aiBetl.js';
import {
  sansDefenderLead, defenderTrumpGameLead, waitsForDeclarer, twoHandedQueenSuit, weakTrumpLeadAllowed,
  type LeadContext,
} from './aiLeads.js';
import { activePlayerCount, nextActivePlayer } from './turnOrder.js';
import { followAfterPartner, secondHandLow, withoutHonorGuards, discardFromDeclarerVoid } from './aiDefenderFollow.js';
import {
  declarerDrawnChoices, declarerRuffedFourChoices, declarerCoveredTrumps, declarerBareTopTrump, declarerAceOnce,
  withoutLowTrumpLead, declarerKeepLastTrump,
} from './aiDeclarerPlay.js';
import { chooseKontra, chooseFollow, chooseCallOrAlone } from './aiFollowKontra.js';
import { chooseDeclareGame, chooseBidAction, igraAllowed, otherIgraOf, bidCeiling } from './aiBidding.js';
import { DECLARE_SAMPLES, declarableGames, pickDeclaration } from './aiDeclareSim.js';
import { STANDARD_GAMES, IGRA_GAMES, RANK_VALUE } from './constants.js';
import type { Card, GameState, LegalAction, Position, Suit } from './types.js';

export type Rng = () => number;

// === Void-boja inferencija ===
// Za svako sedište, koje boje (ukljucujuci adut-po-inferenciji) je TA osoba
// dokazano prazna, na osnovu odigranih stihova OVE ruke (nije pratila boju
// -> prazna u toj boji; ako ni adutom nije udarila -> prazna i u adutu).
export function computeVoidSuits(state: GameState): [Set<Suit>, Set<Suit>, Set<Suit>] {
  const voidSuits: [Set<Suit>, Set<Suit>, Set<Suit>] = [new Set(), new Set(), new Set()];
  const tricks = state.currentTrick.length > 0 ? [...state.tricks, state.currentTrick] : state.tricks;
  for (const trick of tricks) {
    if (trick.length === 0) continue;
    const leadSuit = trick[0]!.card.suit;
    for (const { player, card } of trick) {
      if (card.suit !== leadSuit) {
        voidSuits[player].add(leadSuit);
        if (state.trump !== null && card.suit !== state.trump) {
          voidSuits[player].add(state.trump);
        }
      }
    }
  }
  return voidSuits;
}

type Bucket = { seat: Position | null; capacity: number; cards: Card[]; voidSuits: Set<Suit> };

/**
 * Uzorkuje JEDAN potpun, plauzibilan raspored skrivenih karata sa tacke
 * gledista `perspective`, konzistentan sa svim javno poznatim (licitacija,
 * odigrani stihovi, uzet talon) — vraca NOVI GameState (original se ne
 * dira). Nikad ne cita STVARNI identitet `state.discard` kad
 * `perspective` nije nosilac (to bi bio "cheat" — pravi pratilac to nikad
 * ne bi znao) — koristi se samo duzina kao kapacitet "mrtve" kutije.
 */
export function determinize(state: GameState, perspective: Position, rng: Rng): GameState {
  const clone: GameState = structuredClone(state);
  const myHandIds = new Set(clone.players[perspective]!.hand.map((c) => c.id));
  const playedIds = new Set<string>();
  for (const trick of clone.tricks) for (const tc of trick) playedIds.add(tc.card.id);
  for (const tc of clone.currentTrick) playedIds.add(tc.card.id);

  const isDeclarer = clone.winner !== null && perspective === clone.winner;
  // Talon se sme citati po identitetu SAMO dok jos nije uzet (state.talon
  // popunjen) — u tom trenutku niko (ni buduci nosilac) jos nije video te
  // karte, pa to nije "cheat", vec zajednicko nepoznato. lastTalon (VEC
  // uzet) je javno vidljivo svima (renderovano u UI), pa se i ono sme citati
  // po identitetu — ali NE ide u opsti pool, vec se "pribada" (videti nize).
  const discardKnownToMe = isDeclarer; // sopstveni odbacaj — nosilac ga zna

  const excludeIds = new Set<string>([...myHandIds, ...playedIds]);
  if (discardKnownToMe) {
    for (const c of clone.discard) excludeIds.add(c.id);
  }
  const pool = makeDeck().filter((c) => !excludeIds.has(c.id));

  // --- Kofe (buckets) — kapacitet izveden iz STVARNIH (javno vidljivih)
  // velicina ruku/talona/odbacaja, ne iz pretpostavki o fazi. ---
  const buckets: Bucket[] = [];
  const voidSuits = computeVoidSuits(clone);
  const otherSeats = ([0, 1, 2] as Position[]).filter((p) => p !== perspective);
  for (const seat of otherSeats) {
    buckets.push({
      seat,
      capacity: clone.players[seat]!.hand.length,
      cards: [],
      voidSuits: voidSuits[seat],
    });
  }
  let talonBucket: Bucket | null = null;
  if (clone.talon.length > 0) {
    // Talon jos nije uzet — niko (ni ja) ga nije video, ide u pool ravnopravno
    // (vec je u pool-u preko makeDeck() filtera iznad), samo mu treba kofa.
    talonBucket = { seat: null, capacity: clone.talon.length, cards: [], voidSuits: new Set() };
    buckets.push(talonBucket);
  }
  let deadBucket: Bucket | null = null;
  if (!discardKnownToMe && clone.discard.length > 0) {
    deadBucket = { seat: null, capacity: clone.discard.length, cards: [], voidSuits: new Set() };
    buckets.push(deadBucket);
  }

  const totalCapacity = buckets.reduce((sum, b) => sum + b.capacity, 0);
  if (totalCapacity !== pool.length) {
    throw new Error(
      `aiSearch.determinize: kapacitet kofa (${totalCapacity}) != velicina pool-a (${pool.length}) — ` +
      `neocekivano stanje igre za determinizaciju (phase=${clone.phase})`
    );
  }

  // --- lastTalon "pribadanje" — te 2 karte SMEJU ici SAMO kod nosioca ili
  // u mrtvu gomilu (nikad kod drugog pratioca), ali i dalje moraju postovati
  // void-ogranicenja tog nosiocevog sedista. KRITICNO: ovo se NE sme resiti
  // kao poseban korak PRE glavne raspodele — uzivo prijavljen bag
  // (2026-09-05) je bio TACNO to: nasumican izbor izmedju nosioca/mrtve
  // gomile za pribodenu kartu, bez ikakve void-svesti i bez mogucnosti da
  // se backtracking-om vrati ako se ispostavi pogresnim, moze da "zakuca"
  // pravu nemogucnost pre nego sto glavna pretraga uopste pocne (npr.
  // pribodena karta ode u mrtvu gomilu, a ustvari JEDINO ona moze da
  // popuni nosiocevu jako void-ogranicenu kofu). Zato je pribadanje ovde
  // samo suzavanje DOZVOLJENIH kofa po karti — sama dodela ide kroz ISTI
  // backtracking kao sve ostalo, pa se i ono vraca unazad ako zatreba.
  const declarerBucket = buckets.find((b) => b.seat === clone.winner) ?? null;
  const pinTargets = [declarerBucket, deadBucket].filter((b): b is Bucket => b !== null);
  const shouldPinTalon = !isDeclarer && clone.lastTalon.length > 0 && clone.winner !== null && pinTargets.length > 0;
  const pinnedIds = shouldPinTalon ? new Set(clone.lastTalon.map((t) => t.id)) : new Set<string>();

  function allowedBuckets(card: Card): Bucket[] {
    const base = pinnedIds.has(card.id) ? pinTargets : buckets;
    return base.filter((b) => b.capacity > b.cards.length && !b.voidSuits.has(card.suit));
  }

  // --- Konstruktivna raspodela preko BACKTRACKING-a — GARANTOVANO uspeva
  // (za razliku od ranije verzije koja je pohlepno nasumicno pokusavala
  // iznova bez garancije): stvarni (nama nepoznat) raspored je uvek
  // validan svedok da resenje postoji, pa "probaj, i ako kasnija karta
  // ostane bez kofe, vrati se i probaj DRUGU kofu za prethodnu" mora naci
  // ga — UKLJUCUJUCI izbor izmedju nosioca/mrtve gomile za pribodene karte.
  // Najpre najogranicenije karte (najmanje dozvoljenih kofa) kao heuristika
  // redosleda — drastično smanjuje koliko se puta backtracking mora vratiti
  // unazad, iako garancija ispravnosti dolazi iskljucivo od backtracking-a.
  const remaining = shuffle(pool, rng).sort(
    (a, b) => allowedBuckets(a).length - allowedBuckets(b).length,
  );

  function backtrack(idx: number): boolean {
    if (idx === remaining.length) return true;
    const card = remaining[idx]!;
    const eligible = shuffle(allowedBuckets(card), rng);
    for (const bucket of eligible) {
      bucket.cards.push(card);
      if (backtrack(idx + 1)) return true;
      bucket.cards.pop();
    }
    return false;
  }

  if (!backtrack(0)) {
    throw new Error(
      `aiSearch.determinize: backtracking nije nasao raspodelu — ` +
      `stanje je verovatno nekonzistentno (phase=${clone.phase})`
    );
  }

  for (const b of buckets) {
    if (b.seat !== null) clone.players[b.seat]!.hand = b.cards;
  }
  if (talonBucket) clone.talon = talonBucket.cards;
  // deadBucket (pretpostavljeni odbacaj) se namerno nigde ne upisuje — te
  // karte su prosto "van igre" iz perspektive ovog uzorka.

  return clone;
}

/**
 * Vozi `game` kroz applyHeuristicTurn() dok ne stigne do stvarnog,
 * OBRACUNATOG kraja ruke (GAME_OVER/MATCH_OVER sa lastHandResult) — vraca
 * true — ili se detektuje da je ruka u medjuvremenu PONISTENA
 * (handleRefe/handleUnplayedHand interno pozvali newHand(), ili je
 * zavrsila bez ikakvog bodovanja jer je neko vec bio u seširu) — vraca
 * false, sto scoreCandidate tretira kao nagradu 0 (RULES-potvrdjeno: te
 * grane ne menjaju bule/supe).
 *
 * Detekcija ponistene ruke koristi ISTI trik kao app.js-ov handGeneration:
 * monkey-patch na `game.newHand` (interni pozivi iz handleRefe()/
 * handleUnplayedHand() koriste this.newHand(...), sto JS razresava na OWN
 * property override pre prototype metode).
 */
export function autoPlayToHandEnd(game: Game, rng: Rng, maxSteps = 60): boolean {
  let dealGeneration = 0;
  const originalNewHand = game.newHand.bind(game);
  (game as unknown as { newHand: typeof game.newHand }).newHand = ((...args: Parameters<Game['newHand']>) => {
    dealGeneration++;
    return originalNewHand(...args);
  }) as Game['newHand'];
  void rng; // rezervisano za buduce koriscenje (npr. seedovanje scratch-a), vidi plan §8.4

  let steps = 0;
  while (steps++ < maxSteps) {
    const phase = game.state.phase;
    if (phase === 'GAME_OVER' || phase === 'MATCH_OVER') {
      return game.state.lastHandResult !== null;
    }
    const startGen = dealGeneration;
    const result = applyHeuristicTurn(game);
    if (dealGeneration !== startGen) return false; // ruka ponistena usred poteza
    if (result === 'no_actor') return false; // neocekivano zaglavljivanje — tretiraj kao neobracunato
  }
  return false; // maxSteps probijen — bezbednosna kocnica, ne veruj rezultatu
}

// Nagrada za ruku = promena rezultata partije (calculateMatchScores): bula
// vredi 10, pratilac upisuje svoje supe, a nosilac ih duguje — i kad prodje.
// Ranije je bula vredela 1, a nosilac nije marilo koliko stihova da
// pratiocima (partija #15, ruka 11: posle sigurnog prolaza dao D herc).
const BULA_POINTS = 10;
// Prednost potezu iz pravila: ista tezina u bulama kao ranije (3 bule), da
// pretraga i dalje ne pregazi pravila kad razlika nije jasna (korisnikovi
// potezi iz partija #12-#15 ostaju isti).
const RULES_BONUS = 3 * BULA_POINTS;

function handScore(r: NonNullable<GameState['lastHandResult']>, perspective: Position, preHandBula: number): number {
  const bula = -BULA_POINTS * (r.bulas[perspective] - preHandBula);
  const supe = ([0, 1, 2] as Position[]).map((p) => Math.max(0, r.supeDelta[p]));
  if (perspective !== r.winner) return bula + supe[perspective]!;
  return bula - supe.reduce((sum, v, p) => (p === perspective ? sum : sum + v), 0);
}

/**
 * Jezgro pretrage: za DATOG kandidata (primenjuje se preko `applyCandidate`
 * na svaki uzorak), pokreni `samples` determinizovanih rollout-a i vrati
 * prosecnu nagradu za `perspective` (vise je bolje) — vidi handScore.
 */
export function scoreCandidate(args: {
  realState: GameState;
  perspective: Position;
  applyCandidate: (g: Game) => boolean;
  samples: number;
  rng: Rng;
}): number {
  const { realState, perspective, applyCandidate, samples, rng } = args;
  const preHandBula = realState.bulas[perspective];
  let total = 0;
  let counted = 0;
  for (let i = 0; i < samples; i++) {
    const sampledState = determinize(realState, perspective, rng);
    const g = new Game();
    g.state = sampledState;
    if (!applyCandidate(g)) continue; // kandidat bi trebalo da je uvek legalan; preskoci ako nije
    counted++;
    const ended = autoPlayToHandEnd(g, rng);
    if (ended && g.state.lastHandResult) {
      const r = g.state.lastHandResult;
      total += handScore(r, perspective, preHandBula);
    }
    // else: ponistena/neobracunata ruka -> doprinos 0, ali JOS UVEK broji se
    // u `counted` (uzorak je "ispitan", samo je ishod bio neutralan).
  }
  if (counted === 0) return 0;
  return total / counted;
}

// Pratilac: karte koje pretraga uopste ne razmatra. Vazi i za racunare na
// serveru (searchChooseAction) i za igru u pregledacu (searchChoosePlayCard)
// — do 2026-10-21 su ova ogranicenja imali samo racunari na serveru.
//  - Partija #10 (2026-10-20): pretraga je 19 puta odbacila asa/kralja kad
//    nije imala trazenu boju i 8 puta vodila adut kroz partnera — pravila
//    nijednom (ne bacaju A/K dok ima nize karte i ne vode adut).
//  - Partije #9/#10 (2026-10-21): protiv Sansa korisnik otvara najduzu boju
//    sa vrha (K iz K,D, A iz A,D,J,8) i nastavlja je — pravila (aiLeads.ts)
//    se sa njim slazu, pretraga je otvarala nasumicne male karte.
//  - Partija #14 (2026-10-24): kad stih drzi partner, ne preticem ga; kad posle
//    mene igra nosilac, igram najjacu preostalu kartu boje; skart ne ostavlja
//    kralja samog — vidi aiDefenderFollow.ts.
//  - Partije #12/#13 (2026-10-24): otvaranje po korisnikovim pravilima
//    (partnerova boja, A,K, K,D, as najduze boje; ne otvara K,x / D,x ni
//    makaze) — vidi aiLeads.ts.
function defenderPlayFilter(state: GameState, seat: Position, legal: Card[]): Card[] {
  // u Betlu pratiocu jake karte ne trebaju (a skart je signal partneru)
  const betl = state.declaredGame === 'Betl' || state.declaredGame === 'Igra-Betl';
  if (seat === state.winner || betl) return legal;
  const keep = (cards: Card[]) => (cards.length > 0 ? cards : legal);
  if (state.currentTrick.length === 0) {
    const partner = ([0, 1, 2] as Position[]).find((p) => p !== seat && p !== state.winner)!;
    const ctx: LeadContext = {
      legal,
      hand: state.players[seat]!.hand,
      trump: state.trump,
      myPosition: seat,
      declarer: state.winner!,
      tricks: state.tricks,
      twoHanded: activePlayerCount(state) === 2,
      nextToAct: nextActivePlayer(state, seat),
      partnerBidLevel: state.players[partner]!.bidLevel,
      partnerKontra: state.kontraPlayer === partner,
    };
    if (state.trump) {
      const lead = defenderTrumpGameLead(ctx);
      if (lead) return [lead];
      const sideSuits = legal.filter((c) => c.suit !== state.trump);
      const open = sideSuits.filter((c) => !waitsForDeclarer(sideSuits.filter((x) => x.suit === c.suit)));
      const queenSuit = ctx.twoHanded && open.length === 0 ? twoHandedQueenSuit(sideSuits, state.trump) : null;
      const pool = open.length > 0 ? open : keep(sideSuits.filter((c) => !queenSuit || c.suit === queenSuit));
      // Udvoje nema partnera da uzme stih, pa se iz boje vodi najjaca karta (korisnik 2026-11-02, #21 ruka 36:
      // Milan 9 pik iz D,J,9 — "uvek najjacu, ovde D pik, ne malu").
      if (!ctx.twoHanded) return pool;
      return pool.filter((c) => !pool.some((x) => x.suit === c.suit && RANK_VALUE[x.rank]! > RANK_VALUE[c.rank]!));
    }
    if (state.declaredGame === 'Sans' || state.declaredGame === 'Igra-Sans') {
      const lead = sansDefenderLead(ctx);
      return lead ? [lead] : legal;
    }
    return legal;
  }
  const led = state.currentTrick[0]!.card.suit;
  const hand = state.players[seat]!.hand;
  if (legal.some((c) => c.suit === led)) {
    const followCtx = {
      hand, legal, currentTrick: state.currentTrick, trump: state.trump, declarer: state.winner!, tricks: state.tricks,
    };
    const pick = secondHandLow(followCtx, activePlayerCount(state) === 3) ?? followAfterPartner(followCtx);
    return pick ? [pick] : legal;
  }
  const discards = legal.filter((c) => c.suit === state.trump || (c.rank !== 'A' && c.rank !== 'K'));
  const pool = withoutHonorGuards(hand, keep(discards));
  const { currentTrick, trump, tricks } = state;
  const ctx = { hand, legal, currentTrick, trump, declarer: state.winner!, tricks };
  const fromVoid = discardFromDeclarerVoid(ctx, pool);
  return fromVoid ? [fromVoid] : pool;
}

// Nosilac: sa 4 aduta bez K i D ne krece iz aduta (aiLeads weakTrumpLeadAllowed,
// partija #14 ruka 8) — pretraga je i posle ispravke pravila vodila J herc.
// Partija #18: kad pratioci nemaju adut, i sa 4 aduta posle secenja u 1. stihu, pravila
// (aiDeclarerPlay.ts) biraju vrstu karte; pretraga bira samo medju njima.
function declarerPlayFilter(state: GameState, seat: Position, legal: Card[]): Card[] {
  if (seat !== state.winner || state.currentTrick.length > 0 || !state.trump) return legal;
  const ctx: LeadContext = {
    legal, hand: state.players[seat]!.hand, trump: state.trump, myPosition: seat, declarer: seat, tricks: state.tricks,
  };
  const drawn = declarerDrawnChoices(ctx) ?? declarerKeepLastTrump(ctx) ?? declarerAceOnce(ctx);
  if (drawn) return drawn;
  // Partija #19 ("As jednom" je obavezan, gore): adut koji pravila sad traze (pokriveni aduti, suv as) ne sme da zabrani "sporedna boja posle
  // secenja" — pretraga tu bira slobodno, a pravilo dobija prednost. Manji adut uz najjaci se ne vodi nikad.
  const trumpNow = declarerCoveredTrumps(ctx) ?? declarerBareTopTrump(ctx);
  const choices = trumpNow ? null : declarerRuffedFourChoices(ctx);
  if (choices) return choices;
  const allowed = withoutLowTrumpLead(ctx);
  if (weakTrumpLeadAllowed(ctx)) return allowed;
  const side = allowed.filter((c) => c.suit !== state.trump);
  return side.length > 0 ? side : allowed;
}

/**
 * Faza 1: bira koju kartu da odigra `seat` pretragom umesto fiksne
 * heuristike. Ako postoji samo 1 legalna karta (cest slucaj kasnije u
 * ruci), vraca je odmah bez ikakve simulacije (nema odluke da se pretrazi).
 */
export function searchChoosePlayCard(
  state: GameState,
  seat: Position,
  samples: number,
  rng: Rng = Math.random,
): Card {
  const probe = new Game();
  probe.state = structuredClone(state);
  const allLegal = probe.getLegalCards(seat);
  if (allLegal.length === 0) {
    throw new Error('aiSearch.searchChoosePlayCard: nema legalnih karata za dato sedište');
  }
  const legal = declarerPlayFilter(state, seat, defenderPlayFilter(state, seat, allLegal));
  if (legal.length === 1) return legal[0]!;

  // Betl pravila (aiBetl.ts, korisnik 2026-10-26) su obavezna — simulacija ih ne preskace
  if ((state.declaredGame === 'Betl' || state.declaredGame === 'Igra-Betl') && state.winner !== null) {
    const forced = betlPlay({
      hand: state.players[seat]!.hand, legal, currentTrick: state.currentTrick, tricks: state.tricks,
      myPosition: seat, declarer: state.winner, discard: seat === state.winner ? state.discard : [],
    });
    if (forced) return forced;
  }

  // Uzivo prijavljen bag (2026-09-22, korisnik: "sve pravilo koje smo
  // pominjali... trebalo je da implementiras i da ga naucis da igra... a ti
  // to uopste nisi koristio"): sve konvencije u choosePlayCard() (vodi
  // JAKO kroz partnera / SLABO kroz nosioca, napad na poznato-prazan adut
  // nosioca, cuvanje stopera, itd. — svaka uzivo kalibrisana kroz stvarne
  // odigrane ruke) su se koristile SAMO posredno, kao rollout politika za
  // OSTATAK simulirane ruke — NIKAD kao direktan uticaj na koren-odluku
  // ovde. Sa ogranicenim brojem uzoraka, statisticki sum povremeno
  // "pregласi" cak i dobro utemeljenu konvenciju kad je razlika u proseku
  // mala. Ispravka: heuristikin PREDLOG dobija eksplicitnu prednost (bonus)
  // pre poredjenja — search i dalje MOZE da ga pregласi, ali samo ako
  // pronadje STVARNO bolji rezultat, ne samo sumnji marginalnu razliku.
  let heuristicPick: string | null = null;
  try {
    const isDeclarer = seat === state.winner;
    const avoidTricks = isDeclarer && (state.declaredGame === 'Betl' || state.declaredGame === 'Igra-Betl');
    const heuristicCard = choosePlayCard({
      hand: state.players[seat]!.hand,
      currentTrick: state.currentTrick,
      trump: state.trump,
      declaredGame: state.declaredGame!,
      winnerTricks: state.players[state.winner!]!.tricksWon,
      avoidTricks,
      isDeclarer,
      kontraLevel: state.kontraLevel,
      trickCount: state.trickCount,
      myPosition: seat,
      declarer: state.winner,
      tricks: state.tricks,
      nextActivePosition: probe.nextActivePlayer(seat),
      twoHanded: [0, 1, 2].filter((p) => probe.isPlayerActive(p as Position)).length === 2,
      bidLevels: [state.players[0]!.bidLevel, state.players[1]!.bidLevel, state.players[2]!.bidLevel],
      kontraPlayer: state.kontraPlayer,
      discard: state.discard,
    });
    heuristicPick = heuristicCard?.id ?? null;
  } catch {
    heuristicPick = null; // heuristika ne uspe da odluci (npr. nepotpun kontekst) — search bira bez prednosti
  }
  // Bonus kalibrisan na tipicnu skalu nagrade vidjenu u bench-ai-strength.ts
  // (pojedinacne ruke cesto vrede desetine poena) — dovoljno da nadjaca
  // sum od par uzoraka koji slucajno padnu drugacije, ali NE dovoljno da
  // preglasa search kad stvarno nadje jasno bolju alternativu.
  const HEURISTIC_BONUS = RULES_BONUS;

  let best = legal[0]!;
  let bestScore = -Infinity;
  for (const card of legal) {
    const score = scoreCandidate({
      realState: state,
      perspective: seat,
      samples,
      rng,
      applyCandidate: (g) => g.playCard(seat, card.id),
    }) + (card.id === heuristicPick ? HEURISTIC_BONUS : 0);
    if (score > bestScore) {
      bestScore = score;
      best = card;
    }
  }
  return best;
}

/**
 * Primenjuje JEDNU `LegalAction` (kako je vraca Game.getLegalActions()) na
 * `g` pozivom odgovarajuceg mutatora. Namerno GENERICKO — pokriva
 * BIDDING/DECLARING/FOLLOW_DECLARING/KONTRA_DECLARING/PLAYING istim kodom
 * koji koristi aiAutoplay.ts (heuristicki rollout), samo ovde akcija dolazi
 * spolja (kandidat koji se ocenjuje) umesto iz fiksne heuristike.
 */
export function applyLegalAction(g: Game, action: LegalAction): boolean {
  switch (action.type) {
    case 'pass': return g.pass(action.player);
    case 'bid': return g.bid(action.player, action.value);
    // "Mogu X" je i dalje samo bid() na trenutnu vrednost — bid() sam
    // prepoznaje MOGU granu (value === currentBid) i validira je ispravno.
    case 'mogu': return g.bid(action.player, action.value);
    case 'igra': return g.sayIgra(action.player);
    case 'declare':
      return g.state.igraPlayer !== null
        ? g.declareIgra(action.player, action.game)
        : g.declareGame(action.player, action.game);
    case 'follow': return g.follow(action.player, action.choice);
    case 'call': return g.call(action.player, action.callee);
    case 'continueWithoutCall': return g.continueWithoutCall();
    case 'kontra': return g.kontra(action.player, action.level);
    case 'moze': return g.moze(action.player);
    case 'playCard': return g.playCard(action.player, action.cardId);
    case 'discard-info': return false; // nije prava akcija — vidi searchChooseAction
    default: return false;
  }
}

/**
 * Faza 3/4: generička pretraga za SVAKU fazu licitacije/deklarisanja/
 * praćenja/kontre (sve OSIM DISCARDING, koje getLegalActions() ne
 * enumeriše kao prave kandidate — ostaje na heuristici, vidi ai.ts).
 *
 * Zamenjuje fiksne pragove (npr. "4+ karte u boji = licitiraj") stvarnom
 * simulacijom: za svaku kandidat-akciju (npr. BID 2 vs. DALJE), odigraj
 * `samples` puta ceo ostatak ruke sa uzorkovanim tudjim rukama i pogledaj
 * stvarni ishod (bule/supe) — ovo JE odgovor na "koliko štihova realno
 * mogu da uzmem", racunato simulacijom umesto pogadjanjem.
 */
export function searchChooseAction(
  state: GameState,
  seat: Position,
  samples: number,
  rng: Rng = Math.random,
): LegalAction {
  // igranje karte: isti put (ogranicenja + prednost potezu iz pravila) kao
  // igra u pregledacu, da racunari na serveru i lokalno igraju jednako
  if (state.phase === 'PLAYING') {
    const card = searchChoosePlayCard(state, seat, samples, rng);
    return { type: 'playCard', player: seat, cardId: card.id, label: `${card.rank}${card.suit}` };
  }
  const probe = new Game();
  probe.state = structuredClone(state);
  let candidates = probe.getLegalActions().filter((a) => a.player === seat);
  if (candidates.length === 0) {
    throw new Error('aiSearch.searchChooseAction: nema legalnih akcija za dato sedište u ovoj fazi');
  }
  // Uzivo prijavljen bag (2026-09-22): search AI je (preko obicnog
  // simulacionog scora, bez ikakvog cvrstog pravila) licitirao do 5 (Tref)
  // sa samo 3 sigurna stiha (rucno provereno preko countDeclarerTricks — vec
  // kalibrisano UZIVO 2026-09-06, prag MIN_TRICKS_TO_BID=5) — daleko ispod
  // praga koji isti kodbaza vec koristi za heuristicki AI (aiChooseBidAction
  // preko estimatedMaxLevel). 200 uzoraka za licitaciju je ocigledno
  // nedovoljno da pouzdano kazni ovakvu preslabu ruku (visestruke naredne
  // faze/grananja unose previse suma). Umesto da se search prepusti da
  // "otkrije" isti prag simulacijom, kandidat-akcije koje bi digle licitaciju
  // IZNAD onoga sto ruka realno opravdava se ovde UOPSTE ne nude searchu —
  // ne razmatra ih, ne trosi uzorke na njih.
  //
  // DRUGI bag, isti koren (uzivo prijavljen 2026-10-03, "Istok proglasio Sans
  // sa samo 3 stiha umesto Pik sa 5"): originalni komentar ovde je tvrdio
  // "'Mogu' NIKAD ne prelazi trenutni currentBid, pa se ne filtrira" — TACNO
  // da mogu ne DIZE licitaciju iznad currentBid, ali POTPUNO nebitno za
  // pitanje da li je TA vrednost (currentBid) uopste u okviru onoga sto OVA
  // ruka realno nosi. 'Mogu' je i dalje bio potpuno nefiltriran, pa je
  // search mogao da potvrdi (umesto da pasira) vrednost vecu od maxLevel —
  // i kad se to desi, DECLARING kasnije bira izmedju samo jos gorih opcija
  // (sve boje ispod licitirane vrednosti postaju NELEGALNE, vidi
  // chooseDeclareGame-ov GAME_VALUES[g] < contractValue filter u
  // aiBidding.ts), pa ispadne "najbolja od losih" umesto realno dobre igre.
  // aiChooseBidAction (heuristicki put) ovo vec ispravno cuva — vidi njegov
  // "Mogu SME da potvrdi SAMO ako..." komentar ispod. Sad isto i ovde.
  if (state.phase === 'BIDDING') {
    const hand = state.players[seat]!.hand;
    const maxLevel = bidCeiling(hand, state.bidStartPlayer === seat, state.currentBid, state.players[seat]!.bidLevel);
    const filtered = candidates.filter((a) => (a.type !== 'bid' && a.type !== 'mogu') || a.value <= maxLevel);
    if (filtered.length > 0) candidates = filtered;
    // Proaktivno pronadjeno (2026-09-22, audit posle korisnikovog "pogledaj
    // dobro"): ISTA rupa vazi za 'igra' kandidat — getLegalActions() ga nudi
    // cim je igrac igraEligible, bez ikakve provere snage ruke. Heuristicki
    // put (aiChooseBidAction) vec uslovljava IGRA sa isIgraWorthy() (puna
    // REQUIRED_TRICKS=6 BEZ pomoci talona, uzivo kalibrisano 2026-09-07) —
    // search ovo nikad nije koristio, pa je mogao da "kaze Igra" (obavezujuca
    // deklaracija BEZ talona, RULES 3.4) na osnovu same simulacije, bez ikakvog
    // proverenog praga.
    const others = ([0, 1, 2] as Position[]).filter((p) => p !== seat);
    const othersPassed = others.every((p) => state.players[p]!.hasPassedBid);
    if (!igraAllowed(hand, othersPassed, state.bidStartPlayer === seat, otherIgraOf(state, seat))) {
      const filteredIgra = candidates.filter((a) => a.type !== 'igra');
      if (filteredIgra.length > 0) candidates = filteredIgra;
    }
    // Korisnikov zahtev (2026-09-25): "Preferans je dzentlmenska igra, nije
    // fer ko ima igru da je ne prijavi ili da ne licitira." — ne sme se
    // pasirati SAMO zato sto simulacija nanjusi da bi odbrana (kontra na
    // tudju igru) mogla ispasti profitabilnija. Ovo NIJE meki nagovestaj
    // (kao DECLARE_HEURISTIC_BONUS ispod) vec tvrdo pravilo, isto kao
    // bid-cap/igra-prag iznad: cim posle gornjih filtera OSTANE bilo koji
    // opravdan bid/mogu/igra kandidat, 'pass' se uopste ne nudi searchu —
    // heuristicki put (chooseBidAction) ovo vec radi (nikad ne vraca PASS
    // dok god maxLevel>0), search je jedina putanja koja je ovo mogla
    // izbeci.
    const hasJustifiedAction = candidates.some((a) => a.type === 'bid' || a.type === 'mogu' || a.type === 'igra');
    if (hasJustifiedAction) {
      const withoutPass = candidates.filter((a) => a.type !== 'pass');
      if (withoutPass.length > 0) candidates = withoutPass;
    }
  }
  // Uzivo prijavljen bag (2026-09-24): Istok drzao 3 asa + K + 3 J
  // (isIgraWorthy===true, estimatedMaxLevel===4) na SVOJ PRVI potez, a
  // search je ipak izabrao 'pass'. Filteri iznad SAMO uklanjaju ocigledno
  // presnazne kandidate (bid preko maxLevel, igra bez isIgraWorthy) — ali
  // nista nije sprecavalo search da IPAK odabere 'pass' cistim
  // simulacionim sumom, cak i kad je jaca licitacija/Igra medju preostalim
  // kandidatima. Ista rupa kao DECLARING/PLAYING (heuristika samo rollout
  // politika, nikad direktan uticaj na koren) — ovde se manifestovala kao
  // "prejako pasiranje" umesto "preslabo licitiranje". Isti bonus-obrazac:
  // racunaj sta bi chooseBidAction() (uzivo kalibrisana, vec interno
  // koristi estimatedMaxLevel/isIgraWorthy) preporucila, i daj TOJ
  // konkretnoj akciji prednost.
  let bidHeuristicMatch: ((a: LegalAction) => boolean) | null = null;
  if (state.phase === 'BIDDING') {
    const hand = state.players[seat]!.hand;
    const passedPlayers = new Set(([0, 1, 2] as Position[]).filter((p) => state.players[p]!.hasPassedBid));
    const rec = chooseBidAction({
      hand,
      currentBid: state.currentBid,
      bidStartPlayer: state.bidStartPlayer,
      currentBidder: state.currentBidder,
      passedPlayers,
      playerBidLevel: state.players[seat]!.bidLevel,
      bids: state.bids,
    });
    bidHeuristicMatch = (a: LegalAction) => {
      if (rec.type === 'PASS') return a.type === 'pass';
      if (rec.type === 'IGRA') return a.type === 'igra';
      if (rec.type === 'BID') return a.type === 'bid' && a.value === rec.value;
      if (rec.type === 'MOGU') return a.type === 'mogu' && a.value === rec.value;
      return false;
    };
  }
  const BID_HEURISTIC_BONUS = RULES_BONUS;
  // Uzivo prijavljen bag (2026-09-22, isti dan, isti uzrok): search AI je
  // eskalirao KONTRU sve do MORTKONTRE (16x!) drzeci samo 2 najslabija aduta
  // (9,10 — bez ijedne casne karte), protiv nosioca koji je ispao da drzi
  // SVA CETIRI casna aduta. Postojeca, uzivo kalibrisana chooseKontra()
  // pravilo (4+ aduta, ili 3 aduta + 2 visoke) bi ovo ODMAH odbilo (MOZE) —
  // kao i kod licitacije, search ovo pravilo NIKAD nije direktno koristio.
  // Isti "hard filter" pristup: ako heuristika kaze MOZE, kontra kandidat
  // se uopste ne nudi searchu na OVOM nivou eskalacije.
  if (state.phase === 'KONTRA_DECLARING') {
    const hand = state.players[seat]!.hand;
    const levelNum = ({ KONTRA: 1, REKONTRA: 2, SUBKONTRA: 3, MORTKONTRA: 4 } as Record<string, number>)[
      state.kontraLevel ?? ''
    ] ?? 0;
    const kontraPartner = ([0, 1, 2] as Position[]).find((p) => p !== seat && p !== state.winner)!;
    const partnerCame = state.followChoices[kontraPartner] === 'DODJEM';
    const heuristicSaysKontra =
      chooseKontra({
        hand, trump: state.trump, currentLevel: levelNum, partnerCame,
        isDeclarer: seat === state.winner, called: state.caller === seat,
      }) === 'KONTRA';
    if (!heuristicSaysKontra) {
      const filtered = candidates.filter((a) => a.type !== 'kontra');
      if (filtered.length > 0) candidates = filtered;
    }
  }
  // Uzivo prijavljen bag (2026-09-22, korisnik: "Pa mozes li vec jednom ga
  // nauciti kako da igra a ne sve parcijalno kad ti ja kazem") — ISTA rupa
  // kao BIDDING/KONTRA_DECLARING gore, samo u FOLLOW_DECLARING fazi:
  // chooseFollow() (Dodjem/Ne dodjem, uzivo kalibrisano 2026-09-06) i
  // chooseCallOrAlone() (Zovem/Sam) su binarne konvencije koje search NIKAD
  // nije direktno koristio za koren-odluku — isti hard-filter pristup.
  if (state.phase === 'FOLLOW_DECLARING') {
    const hasFollowChoice = candidates.some((a) => a.type === 'follow');
    if (hasFollowChoice) {
      const hand = state.players[seat]!.hand;
      const recommended = chooseFollow({ hand, declaredGame: state.declaredGame! });
      const filtered = candidates.filter((a) => a.type !== 'follow' || a.choice === recommended);
      if (filtered.length > 0) candidates = filtered;
    }
    const hasCallChoice = candidates.some((a) => a.type === 'call' || a.type === 'continueWithoutCall');
    if (hasCallChoice) {
      const followers = ([0, 1, 2] as Position[]).filter((p) => p !== state.winner);
      const neDodjem = followers.find((p) => state.followChoices[p] === 'NE_DODJEM');
      if (neDodjem !== undefined && state.declaredGame) {
        const recommended = chooseCallOrAlone({
          callerHand: state.players[seat]!.hand,
          partnerBidLevel: state.players[neDodjem]!.bidLevel,
          declaredGame: state.declaredGame,
        });
        const filtered = candidates.filter((a) =>
          recommended === 'CALL' ? a.type !== 'continueWithoutCall' : a.type !== 'call'
        );
        if (filtered.length > 0) candidates = filtered;
      }
    }
  }

  // Uzivo prijavljen bag (2026-09-22, isti dan): nosilac je proglasio Pik
  // drzeci SAMO 1 kartu umesto Tref sa 5 karata ukljucujuci Asa — istog
  // korena kao BIDDING/KONTRA gore. RAZLIKA: DECLARING nije prag/da-ne
  // konvencija, vec izbor IZMEDJU vise kvalifikovanih opcija — prvo resen
  // mekim bonusom, od 2026-10-21 tvrdim pravilom (vidi dole). DRUGI put uzivo
  // prijavljen, isti dan: ruka bez ijednog asa je proglasila Pik umesto
  // Betl (isBetlSafe) — otkrilo da PRVA verzija ovog bloka nije uopste
  // poredila Betl/Sans sa adutskim bojama. Ispravka koristi
  // chooseDeclareGame() (aiBidding.ts) — ISTU funkciju koju vec koristi
  // heuristicki rollout (aiAutoplay.ts) za ovu odluku, umesto duplirane
  // logike ovde koja bi mogla vremenom da se razidje od nje. Radi i za
  // Igra-declare (IGRA_GAMES) — vidi audit-nalaz u istoj funkciji o zasebnom
  // bagu koji je tamo ispravljen (chooseIgraGame ranije birala najduzu boju,
  // ne najsigurniju).
  //
  // Partija #11 (2026-10-21, ruka 8): u takmicenju dvojice koji su rekli Igra
  // igraPlayer jos nije postavljen, pa se predlog trazio medju obicnim igrama
  // i nikad nije bio medju kandidatima — pretraga je sama izabrala Igra-Karo
  // sa A,J,7 karo umesto Igra-Tref sa A,K,D,10 (korisnik: "jedino tref mogu.
  // Imam najvise stihova tu i najveca je vrednost"). Sad se igra uvek bira po
  // pravilima (najvise stihova, pa veca vrednost); pretraga samo kad pravilo
  // ne nudi dozvoljenu igru.
  // Izbor obicne igre (ne Igra) po simulaciji, ne po pravilima: na pravim rukama ljudi +20 poena po ruci (aiDeclareSim.ts).
  if (state.phase === 'DECLARING' && state.igraPlayer === null && state.igraCompetitors === null) {
    const games = declarableGames(state.players[seat]!.hand, candidates);
    const pick = pickDeclaration(games, (a) => scoreCandidate({
      realState: state, perspective: seat, samples: Math.min(samples, DECLARE_SAMPLES), rng,
      applyCandidate: (g) => applyLegalAction(g, a),
    }));
    if (pick) return pick;
  }
  if (state.phase === 'DECLARING') {
    const hand = state.players[seat]!.hand;
    const isIgra = state.igraPlayer !== null || state.igraCompetitors !== null;
    const games = isIgra ? IGRA_GAMES : STANDARD_GAMES;
    const recommended = chooseDeclareGame(hand, state.currentBid, games, state.bidStartPlayer === seat, otherIgraOf(state, seat));
    const pick = candidates.find((a) => a.type === 'declare' && a.game === recommended);
    if (pick) return pick;
  }

  // Partija #10 (2026-10-20, korisnik: "sans katastrofa igraju"): SVIH 19
  // Sans/Igra-Sans racunara je izabrala pretraga, pravila ni jedan — u
  // simulaciji se pratioci (pravila) u Sansu lose brane, pa Sans izgleda
  // isplativo; protiv coveka su pali 9 puta. Sans samo kad ga i pravila
  // biraju (a pravila ga ne biraju sa praznom bojom, vidi chooseDeclareGame).
  if (state.phase === 'DECLARING') {
    const noSans = candidates.filter((a) => a.type !== 'declare' || (a.game !== 'Sans' && a.game !== 'Igra-Sans'));
    if (noSans.length > 0) candidates = noSans;
  }
  if (candidates.length === 1) return candidates[0]!;

  let best = candidates[0]!;
  let bestScore = -Infinity;
  for (const action of candidates) {
    const score = scoreCandidate({
      realState: state,
      perspective: seat,
      samples,
      rng,
      applyCandidate: (g) => applyLegalAction(g, action),
    })
      + (bidHeuristicMatch?.(action) ? BID_HEURISTIC_BONUS : 0);
    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }
  return best;
}
