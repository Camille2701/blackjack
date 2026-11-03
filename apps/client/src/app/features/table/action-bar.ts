import { Component, computed, input, output } from '@angular/core';
import type { Move, PlayerPublic, TableState } from '@blackjack/shared';

/**
 * Boutons de jeu, actifs seulement pendant mon tour. Ce ne sont que des
 * indications : le serveur vérifie la phase, le tour et le solde.
 */
@Component({
  selector: 'app-action-bar',
  template: `
    <div class="controls action-bar">
      <button type="button" class="primary" [disabled]="!myTurn() || busy()" (click)="move.emit('hit')">Tirer</button>
      <button type="button" class="primary" [disabled]="!myTurn() || busy()" (click)="move.emit('stand')">Rester</button>
      <button type="button" class="primary" [disabled]="!canDouble() || busy()" (click)="move.emit('double')">Doubler</button>
      <span class="hint">{{ myTurn() ? 'À vous de jouer !' : 'En attente de votre tour…' }}</span>
    </div>
  `,
})
export class ActionBar {
  readonly table = input.required<TableState>();
  readonly seat = input.required<PlayerPublic | null>();
  readonly busy = input(false);
  readonly move = output<Move>();

  protected readonly myTurn = computed(() => {
    const seat = this.seat();
    const table = this.table();
    return seat !== null && table.phase === 'player_turns' && table.currentPlayerId === seat.id;
  });
  /** Indication seulement : doubler sur deux cartes avec un solde suffisant. */
  protected readonly canDouble = computed(() => {
    const seat = this.seat();
    return this.myTurn() && seat !== null && seat.hand.length === 2 && seat.balance >= seat.bet;
  });
}
