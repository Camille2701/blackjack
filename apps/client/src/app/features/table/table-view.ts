import { Component, computed, inject, signal } from '@angular/core';
import { GAME_RULES, type Move } from '@blackjack/shared';
import { describeError } from '../../core/error-messages';
import { PHASE_LABELS } from '../../core/format';
import { WebSocketService } from '../../core/websocket.service';
import { ActionBar } from './action-bar';
import { BetPanel } from './bet-panel';
import { ChatPanel } from './chat-panel';
import { ConnectionBanner } from './connection-banner';
import { Countdown } from './countdown';
import { DealerArea } from './dealer-area';
import { PlayerSeat, type SeatResult } from './player-seat';

/**
 * Table de jeu. Tout ce qui est affiché vient du serveur (`table_state`,
 * `round_result`, journal) ; les actions ne sont que des demandes que le
 * serveur accepte (`ack`) ou refuse (`error`).
 */
@Component({
  selector: 'app-table-view',
  imports: [ActionBar, BetPanel, ChatPanel, ConnectionBanner, Countdown, DealerArea, PlayerSeat],
  templateUrl: './table-view.html',
})
export class TableView {
  protected readonly ws = inject(WebSocketService);
  protected readonly table = this.ws.table;
  protected readonly me = this.ws.me;
  protected readonly seat = this.ws.mySeat;
  protected readonly isSpectator = computed(() => this.me()?.role === 'spectator');
  protected readonly phaseLabel = computed(() => PHASE_LABELS[this.table()?.phase ?? 'waiting']);

  /** Durée de la phase en cours, pour la barre du chrono de phase. */
  protected readonly phaseDuration = computed(() =>
    this.table()?.phase === 'results' ? GAME_RULES.RESULTS_DURATION_MS : GAME_RULES.BETTING_DURATION_MS,
  );
  protected readonly showPhaseTimer = computed(() => {
    const phase = this.table()?.phase;
    return phase === 'betting' || phase === 'results';
  });

  /** Résultats de la dernière manche, indexés par joueur (affichés pendant `results`). */
  protected readonly results = computed(() => {
    const round = this.ws.lastRound();
    const map = new Map<string, SeatResult>();
    for (const r of round?.results ?? []) map.set(r.playerId, { outcome: r.outcome, payout: r.payout });
    return map;
  });

  protected readonly sending = signal(false);
  /** Contrôles bloqués pendant une demande en cours ou une reconnexion. */
  protected readonly busy = computed(() => this.sending() || this.ws.reconnecting());
  protected readonly actionError = signal<string | null>(null);

  protected placeBet(amount: number): void {
    void this.request(() => this.ws.send('place_bet', { amount }));
  }

  protected play(move: Move): void {
    void this.request(() => this.ws.send('player_action', { move }));
  }

  protected leave(): void {
    // En cas d'échec (connexion perdue), l'état est de toute façon remis à zéro.
    this.ws.leaveTable().catch(() => this.ws.disconnect());
  }

  private async request(send: () => Promise<void>): Promise<void> {
    this.sending.set(true);
    this.actionError.set(null);
    try {
      await send();
    } catch (error) {
      this.actionError.set(describeError(error));
    } finally {
      this.sending.set(false);
    }
  }
}
