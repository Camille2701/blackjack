import { Component, computed, inject, input } from '@angular/core';
import { Clock } from '../../core/clock';

/** Compte à rebours jusqu'à `endsAt` (échéance fixée par le serveur ; affichage seulement). */
@Component({
  selector: 'app-countdown',
  template: `
    @if (endsAt() !== null) {
      <span class="countdown" [class.urgent]="seconds() <= 5" role="timer" [attr.aria-label]="seconds() + ' secondes'">
        <span class="countdown-bar" [style.width.%]="percent()"></span>
        <span class="countdown-text">{{ seconds() }} s</span>
      </span>
    }
  `,
})
export class Countdown {
  private readonly clock = inject(Clock);
  readonly endsAt = input.required<number | null>();
  /** Durée totale de la phase, pour la largeur de la barre. */
  readonly duration = input.required<number>();

  protected readonly seconds = computed(() => this.clock.secondsUntil(this.endsAt()));
  protected readonly percent = computed(() => {
    const endsAt = this.endsAt();
    if (endsAt === null) return 0;
    return Math.min(100, Math.max(0, ((endsAt - this.clock.now()) / this.duration()) * 100));
  });
}
