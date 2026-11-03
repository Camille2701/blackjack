import { Component, computed, input } from '@angular/core';
import type { VisibleOrHiddenCard } from '@blackjack/shared';
import { isRedSuit, SUIT_SYMBOLS } from '../../core/format';

/** Une carte, ou son dos si le serveur l'a envoyée cachée (`{ hidden: true }`). */
@Component({
  selector: 'app-playing-card',
  template: `
    @if (face(); as f) {
      <span class="card" [class.red]="f.red" [attr.aria-label]="f.rank + ' ' + f.symbol">
        <span class="rank">{{ f.rank }}</span><span class="suit">{{ f.symbol }}</span>
      </span>
    } @else {
      <span class="card back" aria-label="carte cachée"></span>
    }
  `,
})
export class PlayingCard {
  readonly card = input.required<VisibleOrHiddenCard>();

  protected readonly face = computed(() => {
    const card = this.card();
    if ('hidden' in card) return null;
    return { rank: card.rank, symbol: SUIT_SYMBOLS[card.suit], red: isRedSuit(card.suit) };
  });
}
