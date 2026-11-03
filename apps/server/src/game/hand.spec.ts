import { handValue, isBlackjack, isBust } from './hand.js';
import { cards } from './test-helpers.js';

describe('handValue', () => {
  it.each([
    [['2', '3'], 5, false],
    [['K', 'Q'], 20, false],
    [['A', 'K'], 21, true],
    [['A', '6'], 17, true],
    [['A', 'A'], 12, true],
    [['A', 'A', '9'], 21, true],
    [['A', '6', 'K'], 17, false],
    [['A', 'A', 'A', 'A', '7'], 21, true],
    [['A', '9', 'A', 'K'], 21, false],
    [['K', '6', '9'], 25, false],
  ] as const)('%j vaut %i (souple : %s)', (ranks, total, soft) => {
    expect(handValue(cards(...ranks))).toEqual({ total, soft });
  });
});

describe('isBlackjack / isBust', () => {
  it('un blackjack exige 21 avec deux cartes', () => {
    expect(isBlackjack(cards('A', 'J'))).toBe(true);
    expect(isBlackjack(cards('10', 'A'))).toBe(true);
    expect(isBlackjack(cards('7', '7', '7'))).toBe(false);
    expect(isBlackjack(cards('A', '9'))).toBe(false);
  });

  it('une main saute au-delà de 21, jamais à cause d’un as', () => {
    expect(isBust(cards('K', 'Q', '2'))).toBe(true);
    expect(isBust(cards('K', 'Q', 'A'))).toBe(false);
  });
});
