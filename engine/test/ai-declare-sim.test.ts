// Izbor igre simulacijom (aiDeclareSim.ts): Sans dobija kaznu zbog boljih ljudskih branilaca, i nikad sa praznom bojom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { declarableGames, pickDeclaration, SANS_VS_HUMAN_PENALTY, PIK_VS_HUMAN_PENALTY } from '../src/aiDeclareSim.js';
import { STANDARD_GAMES } from '../src/constants.js';
import type { Card, LegalAction } from '../src/types.js';

const card = (rank: string, suit: string): Card => ({ id: `${rank}${suit}`, rank, suit }) as Card;
const actions = (): LegalAction[] => STANDARD_GAMES.map((game) => ({ type: 'declare', player: 0, game, label: game }));
const games = () => declarableGames([card('A', '♠'), card('K', '♥'), card('Q', '♦'), card('J', '♣')], actions());

test('Sans nikad sa praznom bojom', () => {
  const withVoid = [card('A', '♠'), card('K', '♠'), card('Q', '♥'), card('J', '♥'), card('9', '♦')];
  assert.ok(!declarableGames(withVoid, actions()).some((a) => a.game === 'Sans'));
  assert.ok(games().some((a) => a.game === 'Sans'));
});

test('Sans se bira samo kad je bolji od boje za vise od kazne', () => {
  const score = (sans: number) => (a: { game: string }) => (a.game === 'Sans' ? sans : a.game === 'Tref' ? 10 : -100);
  assert.equal(pickDeclaration(games(), score(10 + SANS_VS_HUMAN_PENALTY - 1))?.game, 'Tref');
  assert.equal(pickDeclaration(games(), score(10 + SANS_VS_HUMAN_PENALTY + 1))?.game, 'Sans');
});

test('Pik se bira samo kad je bolji od boje za vise od kazne', () => {
  const score = (pik: number) => (a: { game: string }) => (a.game === 'Pik' ? pik : a.game === 'Karo' ? -20 : -100);
  assert.equal(pickDeclaration(games(), score(-20 + PIK_VS_HUMAN_PENALTY - 1))?.game, 'Karo');
  assert.equal(pickDeclaration(games(), score(-20 + PIK_VS_HUMAN_PENALTY + 1))?.game, 'Pik');
});

test('izjednaceno bira vredniju igru; bez igre vraca null', () => {
  assert.equal(pickDeclaration(games().filter((a) => a.game === 'Karo' || a.game === 'Herc'), () => 5)?.game, 'Herc');
  assert.equal(pickDeclaration([], () => 0), null);
});
