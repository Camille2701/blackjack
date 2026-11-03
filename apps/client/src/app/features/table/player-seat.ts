import { Component, computed, input } from '@angular/core';
import { GAME_RULES, type Outcome, type PlayerPublic } from '@blackjack/shared';
import { OUTCOME_LABELS, signed, STATUS_LABELS } from '../../core/format';
import { Countdown } from './countdown';
import { PlayingCard } from './playing-card';

export interface SeatResult {
  outcome: Outcome;
  payout: number;
}

/** Siège d'un joueur : tout ce qui est affiché vient de l'état envoyé par le serveur. */
@Component({
  selector: 'app-player-seat',
  imports: [PlayingCard, Countdown],
  template: `
    @let p = player();
    <article class="seat" [class.me]="isMe()" [class.turn]="isTurn()" [class.offline]="!p.connected">
      <header class="seat-head">
        <span class="presence" [class.online]="p.connected" [attr.title]="p.connected ? 'connecté' : 'déconnecté'"></span>
        <span class="seat-name">{{ p.name }}@if (isMe()) { <em> (vous)</em> }</span>
        @if (!p.connected) { <span class="badge muted">déconnecté</span> }
      </header>

      <div class="hand">
        @for (card of p.hand; track $index) {
          <app-playing-card [card]="card" />
        } @empty {
          <span class="hand-empty">—</span>
        }
      </div>

      <div class="seat-info">
        @if (p.hand.length > 0) { <span class="hand-value">{{ p.handValue }}</span> }
        <span class="badge" [class]="'badge status-' + p.status">{{ statusLabel() }}</span>
      </div>

      <div class="seat-money">
        <span>Mise <strong>{{ p.bet }}</strong></span>
        <span>Solde <strong>{{ p.balance }}</strong></span>
      </div>

      @if (isTurn()) {
        <app-countdown [endsAt]="endsAt()" [duration]="turnDuration" />
      }
      @if (result(); as r) {
        <div class="seat-result" [class]="'seat-result outcome-' + r.outcome">
          {{ outcomeLabel(r.outcome) }} {{ signedAmount(r.payout) }}
        </div>
      }
    </article>
  `,
})
export class PlayerSeat {
  readonly player = input.required<PlayerPublic>();
  readonly isMe = input(false);
  readonly isTurn = input(false);
  readonly endsAt = input<number | null>(null);
  readonly result = input<SeatResult | null>(null);

  protected readonly turnDuration = GAME_RULES.TURN_DURATION_MS;
  protected readonly statusLabel = computed(() => STATUS_LABELS[this.player().status]);
  protected outcomeLabel(outcome: Outcome): string {
    return OUTCOME_LABELS[outcome];
  }
  protected signedAmount(amount: number): string {
    return signed(amount);
  }
}
