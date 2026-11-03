import { Component, computed, inject } from '@angular/core';
import { Clock } from '../../core/clock';
import { MAX_RECONNECT_ATTEMPTS, WebSocketService } from '../../core/websocket.service';

/** Bandeau affiché pendant la reconnexion automatique, avec le compte à rebours de la prochaine tentative. */
@Component({
  selector: 'app-connection-banner',
  template: `
    @if (ws.reconnecting()) {
      <div class="connection-banner" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        <span>
          Connexion perdue.
          @if (seconds() !== null) {
            Nouvelle tentative dans {{ seconds() }} s
          } @else {
            Tentative de reconnexion en cours…
          }
          (essai {{ ws.reconnectAttempt() + (seconds() !== null ? 1 : 0) }}/{{ max }}).
          Votre place est gardée 60 s.
        </span>
        <button type="button" class="secondary small" (click)="ws.retry()" [disabled]="seconds() === null">
          Réessayer maintenant
        </button>
      </div>
    }
  `,
})
export class ConnectionBanner {
  protected readonly ws = inject(WebSocketService);
  private readonly clock = inject(Clock);
  protected readonly max = MAX_RECONNECT_ATTEMPTS;
  protected readonly seconds = computed(() => {
    const at = this.ws.nextRetryAt();
    return at === null ? null : this.clock.secondsUntil(at);
  });
}
