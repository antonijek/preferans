// Licitacija sa 4 stiha i Betl posle talona (igre ljudi protiv racunara, 2026-11-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimatedMaxLevel, evaluateHand, isBetlSafe } from '../src/aiHandEval.ts';
import { chooseBidAction, chooseDeclareGame } from '../src/aiBidding.ts';
import { chooseDiscard } from '../src/aiDiscardPlay.ts';
import { betlDiscard, chooseTalonDiscard } from '../src/aiTalon.ts';
import type { Card, Position } from '../src/types.ts';

const hand = (s: string): Card[] => s.split(' ').map((x) => ({ id: x, rank: x.slice(0, -1), suit: x.slice(-1) } as Card));
const ids = (cards: Card[]) => cards.map((c) => c.id).sort();

// herc K,D,J,9,7 = 4 stiha (K,D bez asa: duzina manje jedan), bez asova sa strane
const fourTricks = hand('K♥ Q♥ J♥ 9♥ 7♥ 8♠ 7♠ 9♦ 8♦ 10♣');

test('4 stiha: procena 0 za dizanje, Herc za prvu licitaciju', () => {
  assert.equal(estimatedMaxLevel(fourTricks, false), 0);
  assert.equal(estimatedMaxLevel(fourTricks, false, 4), 4);
});

test('4 stiha: prvi licitira 2 kad niko jos nije licitirao', () => {
  const action = chooseBidAction({
    hand: fourTricks, currentBid: 0, bidStartPlayer: 0 as Position, currentBidder: 1 as Position,
    passedPlayers: new Set([0 as Position]), playerBidLevel: 0, bids: [{ player: 0 as Position, type: 'PASS' }],
  });
  assert.deepEqual(action, { type: 'BID', value: 2 });
});

test('4 stiha: ne dize kad je neko vec licitirao', () => {
  const action = chooseBidAction({
    hand: fourTricks, currentBid: 2, bidStartPlayer: 0 as Position, currentBidder: 1 as Position,
    passedPlayers: new Set(), playerBidLevel: 0, bids: [{ player: 0 as Position, type: 'BID', value: 2 }],
  });
  assert.equal(action.type, 'PASS');
});

// pik 9,10 nije siguran za Betl; bez njih herc 7,8,9,D, karo 7,9,J i tref 7,8,10 jesu (korisnikovo pravilo)
const betlAfterTalon = hand('9♠ 10♠ 7♥ 8♥ 9♥ Q♥ 7♦ 9♦ J♦ 7♣ 8♣ 10♣');

test('Betl posle talona: odbacuje pik 9 i 10 i proglasava Betl', () => {
  assert.equal(isBetlSafe(betlAfterTalon), false);
  assert.deepEqual(ids(betlDiscard(betlAfterTalon) ?? []), ['10♠', '9♠']);
  const out = chooseTalonDiscard(betlAfterTalon, 2);
  assert.deepEqual(ids(out), ['10♠', '9♠']);
  const ten = betlAfterTalon.filter((c) => !out.includes(c));
  assert.equal(chooseDeclareGame(ten, 2), 'Betl');
});

test('Betl posle talona: licitacija 7 ne dozvoljava Betl, obican skart', () => {
  const best = evaluateHand(betlAfterTalon).bestSuit;
  assert.deepEqual(ids(chooseTalonDiscard(betlAfterTalon, 7)), ids(chooseDiscard(betlAfterTalon, best ? best.suit : null)));
});

test('Betl posle talona: nema sigurnog skarta, obican skart za boju', () => {
  const strong = hand('A♠ K♠ Q♠ J♠ 9♠ A♥ 8♥ 7♦ 9♦ K♣ 8♣ 7♣');
  assert.equal(betlDiscard(strong), null);
  const best = evaluateHand(strong).bestSuit;
  assert.deepEqual(ids(chooseTalonDiscard(strong, 2)), ids(chooseDiscard(strong, best ? best.suit : null)));
});
