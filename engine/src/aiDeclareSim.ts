// Izbor igre posle talona simulacijom (iz igara ljudi protiv racunara, 2026-12-06): na 914 pravih ruku, igranih
// za sve dozvoljene igre, izbor igre po prosecnom ishodu u nasumicnim rasporedima tudjih karata daje oko +20
// poena po ruci vise od pravila (chooseDeclareGame) i oko +13 vise od coveka. Pravila su najvise gresila izmedju
// Sansa i boje (u oba smera) i kod slabe ruke, gde je Pik (niko ne dodje) bolji od boje koja pada.

import type { Card, LegalAction } from './types.js';
import { GAME_VALUES } from './constants.js';
import { hasVoidSuit } from './aiHandEval.js';

/** Uzoraka po igri; vise od ovoga ne menja izbor mnogo (20 uzoraka +39, 80 uzoraka +43), a trosi vreme na telefonu. */
export const DECLARE_SAMPLES = 60;

/**
 * Sans protiv coveka: simulacija igra obe odbrane racunarom, a covek brani Sans bolje (u pravim igrama nosilac
 * prolazi 71% umesto 86%, a Sans prolaz-pad vredi oko 326 poena). Zato Sans u proceni dobija kaznu; sa 50
 * racunar bira Sans u 31 od 914 ruku, umesto u 132 kao po pravilima.
 */
export const SANS_VS_HUMAN_PENALTY = 50;

/**
 * Pik protiv coveka: u simulaciji racunari retko prate Pik pa ruka cesto ostane 0, a covek Pik prati skoro uvek
 * (u pravim partijama 16 od 23, nosilac tada gubi ~80 i u proseku -43). Probano na 914 ruku: kazna 45-70 daje
 * najstabilniji rezultat (Pik ostaje samo kad je jasno bolji, ~34 od 914 ruku umesto 132).
 */
export const PIK_VS_HUMAN_PENALTY = 60;

type DeclareAction = Extract<LegalAction, { type: 'declare' }>;

const isSans = (game: string): boolean => game === 'Sans';

/** Koliko se oduzima od simulirane procene igre jer se covek protiv nje brani bolje nego racunar. */
const penaltyFor = (game: string): number =>
  isSans(game) ? SANS_VS_HUMAN_PENALTY : game === 'Pik' ? PIK_VS_HUMAN_PENALTY : 0;

/** Igre koje se uopste razmatraju: Sans nikad sa praznom bojom (korisnikovo pravilo, 2026-10-20). */
export function declarableGames(hand: Card[], actions: LegalAction[]): DeclareAction[] {
  const games = actions.filter((a): a is DeclareAction => a.type === 'declare');
  return hasVoidSuit(hand) ? games.filter((a) => !isSans(a.game)) : games;
}

/**
 * Igra sa najboljom procenom (score = prosek simulacija); pri izjednacenju vrednija igra. Vraca null ako nema
 * dozvoljene igre, da pozivalac vrati pravila.
 */
export function pickDeclaration(
  games: DeclareAction[],
  score: (a: DeclareAction) => number,
): DeclareAction | null {
  let best: DeclareAction | null = null;
  let bestScore = -Infinity;
  for (const a of games) {
    const s = score(a) - penaltyFor(a.game);
    if (s > bestScore || (s === bestScore && best !== null && GAME_VALUES[a.game] > GAME_VALUES[best.game])) {
      bestScore = s;
      best = a;
    }
  }
  return best;
}
