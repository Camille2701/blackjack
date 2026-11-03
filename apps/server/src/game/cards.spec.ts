import { RankSchema } from '@blackjack/shared';
import { createDeck, Shoe, shuffle } from './cards.js';
import { cards } from './test-helpers.js';

describe('cartes et sabot', () => {
  it('un jeu contient 52 cartes distinctes', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size).toBe(52);
  });

  it('le sabot contient 6 jeux : 312 cartes, 24 de chaque rang', () => {
    const shoe = new Shoe();
    expect(shoe.remaining).toBe(312);
    const drawn = Array.from({ length: 312 }, () => shoe.draw());
    for (const rank of RankSchema.options) {
      expect(drawn.filter((c) => c.rank === rank)).toHaveLength(24);
    }
  });

  it('le mélange de Fisher-Yates permute les cartes sans en perdre', () => {
    const items = [1, 2, 3, 4, 5];
    shuffle(items, () => 0);
    expect([...items].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5]);
    expect(items).not.toEqual([1, 2, 3, 4, 5]);
  });

  it('remélange avant une manche quand il reste moins de 25 %', () => {
    const shoe = new Shoe({ decks: 1 });
    for (let i = 0; i < 39; i++) shoe.draw();
    shoe.prepareRound();
    expect(shoe.remaining).toBe(13); // 13/52 = 25 % → pas encore de remélange
    shoe.draw(); // 12 restantes
    shoe.prepareRound();
    expect(shoe.remaining).toBe(52);
  });

  it('une pile imposée est tirée dans l’ordre', () => {
    const shoe = new Shoe({ stacked: cards('A', '2', '3') });
    expect([shoe.draw(), shoe.draw(), shoe.draw()].map((c) => c.rank)).toEqual(['A', '2', '3']);
    expect(() => shoe.draw()).toThrow();
  });
});
