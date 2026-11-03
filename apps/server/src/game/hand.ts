import type { Card, Rank } from '@blackjack/shared';

export interface HandValue {
  total: number;
  /** Vrai si un as compte encore pour 11 (main « souple »). */
  soft: boolean;
}

function rankValue(rank: Rank): number {
  if (rank === 'A') return 11;
  if (rank === 'J' || rank === 'Q' || rank === 'K') return 10;
  return Number(rank);
}

/** Valeur d'une main : chaque as vaut 11, puis 1 tant que la main dépasse 21. */
export function handValue(cards: readonly Card[]): HandValue {
  let total = 0;
  let acesAsEleven = 0;
  for (const card of cards) {
    total += rankValue(card.rank);
    if (card.rank === 'A') acesAsEleven++;
  }
  while (total > 21 && acesAsEleven > 0) {
    total -= 10;
    acesAsEleven--;
  }
  return { total, soft: acesAsEleven > 0 };
}

/** Blackjack naturel : 21 avec les deux premières cartes. */
export function isBlackjack(cards: readonly Card[]): boolean {
  return cards.length === 2 && handValue(cards).total === 21;
}

export function isBust(cards: readonly Card[]): boolean {
  return handValue(cards).total > 21;
}
