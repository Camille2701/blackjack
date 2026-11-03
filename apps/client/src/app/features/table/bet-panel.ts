import { Component, computed, input, output, signal } from '@angular/core';
import { GAME_RULES } from '@blackjack/shared';

/** Choix de la mise. Les bornes et le solde ne sont que des indications : le serveur décide. */
@Component({
  selector: 'app-bet-panel',
  template: `
    <div class="controls bet-panel">
      <div class="chips">
        @for (chip of chips; track chip) {
          <button type="button" class="chip" [class.selected]="amount() === chip" [disabled]="chip > balance() || busy()"
                  (click)="amount.set(chip)">{{ chip }}</button>
        }
      </div>
      <label class="inline">
        Mise
        <input type="number" [min]="min" [max]="max" step="1" [value]="amount()"
               (input)="amount.set(toNumber($event))" [disabled]="busy()" />
      </label>
      <button type="button" class="primary" [disabled]="!valid() || busy()" (click)="bet.emit(amount())">
        Miser {{ amount() }}
      </button>
      <span class="hint">Entre {{ min }} et {{ max }} · solde {{ balance() }}</span>
    </div>
  `,
})
export class BetPanel {
  readonly balance = input.required<number>();
  readonly busy = input(false);
  readonly bet = output<number>();

  protected readonly min = GAME_RULES.MIN_BET;
  protected readonly max = GAME_RULES.MAX_BET;
  protected readonly chips = [10, 25, 50, 100, 500].filter((c) => c >= this.min && c <= this.max);
  protected readonly amount = signal(25);
  protected readonly valid = computed(() => {
    const a = this.amount();
    return Number.isInteger(a) && a >= this.min && a <= this.max && a <= this.balance();
  });

  protected toNumber(event: Event): number {
    return Number((event.target as HTMLInputElement).value);
  }
}
