import { GAME_RULES, type Card, type Outcome } from '@blackjack/shared';
import { handValue, isBlackjack, isBust } from './hand.js';

/** Le croupier tire tant qu'il a moins de 17, et reste sur tous les 17 (y compris souples). */
export function dealerShouldHit(cards: readonly Card[]): boolean {
  return handValue(cards).total < GAME_RULES.DEALER_STANDS_ON;
}

export interface Settlement {
  outcome: Outcome;
  /** Gain net : positif si gagné, négatif si perdu, 0 en cas d'égalité. */
  payout: number;
}

/**
 * Règlement d'une main. `bet` est la mise totale (déjà doublée en cas de double).
 * Le blackjack paie 3:2, arrondi à l'unité inférieure (les soldes sont entiers).
 */
export function settle(playerCards: readonly Card[], bet: number, dealerCards: readonly Card[]): Settlement {
  // Un joueur sauté perd toujours, même si le croupier saute ensuite.
  if (isBust(playerCards)) return { outcome: 'lose', payout: -bet };

  const playerBlackjack = isBlackjack(playerCards);
  const dealerBlackjack = isBlackjack(dealerCards);
  if (playerBlackjack && dealerBlackjack) return { outcome: 'push', payout: 0 };
  if (playerBlackjack) return { outcome: 'blackjack', payout: Math.floor(bet * GAME_RULES.BLACKJACK_PAYOUT) };
  if (dealerBlackjack) return { outcome: 'lose', payout: -bet };

  if (isBust(dealerCards)) return { outcome: 'win', payout: bet };

  const player = handValue(playerCards).total;
  const dealer = handValue(dealerCards).total;
  if (player > dealer) return { outcome: 'win', payout: bet };
  if (player < dealer) return { outcome: 'lose', payout: -bet };
  return { outcome: 'push', payout: 0 };
}
