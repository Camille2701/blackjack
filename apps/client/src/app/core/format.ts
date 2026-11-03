import type { Outcome, Phase, PlayerStatus, Suit, VisibleOrHiddenCard } from '@blackjack/shared';

/* Libellés d'affichage. Aucune règle du jeu ici : uniquement de la présentation. */

export const SUIT_SYMBOLS: Record<Suit, string> = {
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  spades: '♠',
};

export function isRedSuit(suit: Suit): boolean {
  return suit === 'hearts' || suit === 'diamonds';
}

export function cardLabel(card: VisibleOrHiddenCard): string {
  return 'hidden' in card ? 'carte cachée' : `${card.rank}${SUIT_SYMBOLS[card.suit]}`;
}

export const PHASE_LABELS: Record<Phase, string> = {
  waiting: 'En attente de joueurs',
  betting: 'Mises',
  dealing: 'Distribution',
  player_turns: 'Tour des joueurs',
  dealer_turn: 'Tour du croupier',
  results: 'Résultats',
};

export const STATUS_LABELS: Record<PlayerStatus, string> = {
  waiting: 'attend la prochaine manche',
  betting: 'doit miser',
  ready: 'a misé',
  playing: 'en jeu',
  stood: 'reste',
  busted: 'sauté',
  blackjack: 'blackjack !',
};

export const OUTCOME_LABELS: Record<Outcome, string> = {
  win: 'gagné',
  lose: 'perdu',
  push: 'égalité',
  blackjack: 'blackjack',
};

/** Gain net signé : « +50 », « −100 », « 0 ». */
export function signed(amount: number): string {
  if (amount > 0) return `+${amount}`;
  if (amount < 0) return `−${Math.abs(amount)}`;
  return '0';
}
