import { DestroyRef, Injectable, inject, signal } from '@angular/core';

/**
 * Horloge partagée pour les comptes à rebours : `now()` est rafraîchi toutes
 * les 250 ms. Purement visuel : les échéances (`endsAt`) sont décidées et
 * appliquées par le serveur.
 */
@Injectable({ providedIn: 'root' })
export class Clock {
  private readonly _now = signal(Date.now());
  readonly now = this._now.asReadonly();

  constructor() {
    const timer = setInterval(() => this._now.set(Date.now()), 250);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Secondes restantes avant `endsAt` (0 si dépassé ou absent). */
  secondsUntil(endsAt: number | null): number {
    if (endsAt === null) return 0;
    return Math.max(0, Math.ceil((endsAt - this._now()) / 1000));
  }
}
