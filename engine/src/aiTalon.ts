// Skart posle uzetog talona: Betl ako dve karte mogu da se odbace tako da je ruka sigurna za Betl,
// inace obican skart za najbolju boju (chooseDiscard).
//
// Igre ljudi protiv racunara (2026-11-30): ljudi su Betl igrali 54 puta, svaki put odluceno tek posle
// talona, i prosli 78%; racunar Betl nije igrao nijednom, jer je skart uvek pravio za boju, a Betl
// proveravao samo na 10 karata posle tog skarta. Sigurnost je i dalje korisnikovo pravilo (isBetlSafe).

import { GAME_VALUES } from './constants.js';
import type { Card } from './types.js';
import { evaluateHand, isBetlSafe } from './aiHandEval.js';
import { chooseDiscard } from './aiDiscardPlay.js';

/** Dve karte posle kojih je ruka sigurna za Betl (najvise karte prvo), ili null ako takvih nema. */
export function betlDiscard(hand: Card[]): [Card, Card] | null {
  let best: [Card, Card] | null = null;
  let bestValue = -1;
  for (let i = 0; i < hand.length; i++) {
    for (let j = i + 1; j < hand.length; j++) {
      const out: [Card, Card] = [hand[i]!, hand[j]!];
      if (!isBetlSafe(hand.filter((c) => c !== out[0] && c !== out[1]))) continue;
      const value = evaluateHand(out).total;
      if (value > bestValue) {
        bestValue = value;
        best = out;
      }
    }
  }
  return best;
}

/** Skart nosioca od 12 karata; contract je licitirana vrednost (Betl samo ako je dozvoljen tom licitacijom). */
export function chooseTalonDiscard(hand: Card[], contract: number): [Card, Card] {
  if (GAME_VALUES['Betl'] >= contract) {
    const betl = betlDiscard(hand);
    if (betl) return betl;
  }
  const best = evaluateHand(hand).bestSuit;
  return chooseDiscard(hand, best ? best.suit : null);
}
