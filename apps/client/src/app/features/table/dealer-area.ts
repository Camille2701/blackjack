import { Component, input } from '@angular/core';
import type { VisibleOrHiddenCard } from '@blackjack/shared';
import { PlayingCard } from './playing-card';

/** Main du croupier : la carte cachée reste un dos de carte tant que le serveur ne l'a pas révélée. */
@Component({
  selector: 'app-dealer-area',
  imports: [PlayingCard],
  template: `
    <div class="dealer">
      <div class="seat-name">Croupier</div>
      <div class="hand">
        @for (card of cards(); track $index) {
          <app-playing-card [card]="card" />
        } @empty {
          <span class="hand-empty">—</span>
        }
      </div>
      @if (cards().length > 0) {
        <div class="hand-value">{{ value() }}{{ hasHidden() ? ' + ?' : '' }}</div>
      }
    </div>
  `,
})
export class DealerArea {
  readonly cards = input.required<VisibleOrHiddenCard[]>();
  /** Valeur des cartes visibles, calculée par le serveur. */
  readonly value = input.required<number>();

  protected hasHidden(): boolean {
    return this.cards().some((c) => 'hidden' in c);
  }
}
