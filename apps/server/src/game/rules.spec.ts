import { dealerShouldHit, settle } from './rules.js';
import { cards } from './test-helpers.js';

describe('dealerShouldHit', () => {
  it('tire jusqu’à 16 et reste sur tous les 17', () => {
    expect(dealerShouldHit(cards('10', '6'))).toBe(true);
    expect(dealerShouldHit(cards('A', '5'))).toBe(true); // 16 souple
    expect(dealerShouldHit(cards('10', '7'))).toBe(false);
    expect(dealerShouldHit(cards('A', '6'))).toBe(false); // 17 souple
    expect(dealerShouldHit(cards('10', '6', '5'))).toBe(false);
  });
});

describe('settle', () => {
  it('main supérieure : gagne la mise', () => {
    expect(settle(cards('10', '9'), 100, cards('10', '8'))).toEqual({ outcome: 'win', payout: 100 });
  });

  it('main inférieure : perd la mise', () => {
    expect(settle(cards('10', '7'), 100, cards('10', '8'))).toEqual({ outcome: 'lose', payout: -100 });
  });

  it('égalité : mise rendue', () => {
    expect(settle(cards('10', '8'), 100, cards('9', '9'))).toEqual({ outcome: 'push', payout: 0 });
  });

  it('blackjack naturel : 3:2', () => {
    expect(settle(cards('A', 'K'), 100, cards('10', '9'))).toEqual({ outcome: 'blackjack', payout: 150 });
  });

  it('blackjack sur une mise impaire : arrondi à l’unité inférieure', () => {
    expect(settle(cards('A', 'K'), 15, cards('10', '9'))).toEqual({ outcome: 'blackjack', payout: 22 });
  });

  it('blackjack contre 21 en trois cartes : le blackjack gagne', () => {
    expect(settle(cards('A', 'K'), 100, cards('7', '7', '7')).outcome).toBe('blackjack');
    expect(settle(cards('7', '7', '7'), 100, cards('A', 'K'))).toEqual({ outcome: 'lose', payout: -100 });
  });

  it('deux blackjacks : égalité', () => {
    expect(settle(cards('A', 'K'), 100, cards('Q', 'A'))).toEqual({ outcome: 'push', payout: 0 });
  });

  it('joueur sauté : perd même si le croupier saute', () => {
    expect(settle(cards('10', '6', '9'), 100, cards('10', '6', 'K'))).toEqual({ outcome: 'lose', payout: -100 });
  });

  it('croupier sauté : le joueur gagne', () => {
    expect(settle(cards('10', '2'), 100, cards('10', '6', 'K'))).toEqual({ outcome: 'win', payout: 100 });
  });

  it('double : le gain porte sur la mise doublée', () => {
    expect(settle(cards('6', '5', '10'), 200, cards('10', '9'))).toEqual({ outcome: 'win', payout: 200 });
  });
});
