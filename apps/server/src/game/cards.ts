import { randomInt } from 'node:crypto';
import { RankSchema, SuitSchema, type Card } from '@blackjack/shared';

/** Nombre de jeux de 52 cartes dans le sabot. */
export const DECKS_IN_SHOE = 6;
/** On remélange au début d'une manche quand il reste moins de cette part du sabot. */
export const RESHUFFLE_THRESHOLD = 0.25;

/** Entier aléatoire dans [0, max[. Par défaut, le générateur cryptographique de Node. */
export type RandomInt = (max: number) => number;

export function createDeck(): Card[] {
  return SuitSchema.options.flatMap((suit) => RankSchema.options.map((rank) => ({ suit, rank })));
}

/** Mélange de Fisher-Yates (sur place). */
export function shuffle<T>(items: T[], random: RandomInt = randomInt): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export interface ShoeOptions {
  decks?: number;
  random?: RandomInt;
  /**
   * Pile imposée (pour les tests) : les cartes sont tirées dans cet ordre et
   * le sabot n'est jamais remélangé.
   */
  stacked?: Card[];
}

/** Sabot : seul le serveur mélange et tire les cartes. */
export class Shoe {
  private cards: Card[] = [];
  private readonly decks: number;
  private readonly random: RandomInt;
  private readonly stacked: boolean;

  constructor(options: ShoeOptions = {}) {
    this.decks = options.decks ?? DECKS_IN_SHOE;
    this.random = options.random ?? randomInt;
    this.stacked = options.stacked !== undefined;
    // On tire par la fin (pop) : la pile imposée est inversée pour se lire dans l'ordre.
    if (options.stacked) this.cards = [...options.stacked].reverse();
    else this.refill();
  }

  get remaining(): number {
    return this.cards.length;
  }

  get size(): number {
    return this.decks * 52;
  }

  /** À appeler avant chaque manche : remélange si le sabot est trop entamé. */
  prepareRound(): void {
    if (!this.stacked && this.cards.length < this.size * RESHUFFLE_THRESHOLD) this.refill();
  }

  draw(): Card {
    if (this.cards.length === 0) {
      if (this.stacked) throw new Error('Pile de test épuisée');
      this.refill();
    }
    return this.cards.pop()!;
  }

  private refill(): void {
    const cards = Array.from({ length: this.decks }, createDeck).flat();
    this.cards = shuffle(cards, this.random);
  }
}
