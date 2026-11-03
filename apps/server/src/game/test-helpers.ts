import type { Card, Rank } from '@blackjack/shared';

/** Raccourci de test : `cards('A', 'K')` → as et roi (couleur sans importance). */
export function cards(...ranks: Rank[]): Card[] {
  return ranks.map((rank, i) => ({ rank, suit: (['hearts', 'spades', 'clubs', 'diamonds'] as const)[i % 4] }));
}
