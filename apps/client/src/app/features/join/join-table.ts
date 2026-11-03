import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import type { Role } from '@blackjack/shared';
import { ServerError, WebSocketService } from '../../core/websocket.service';

/** Messages lisibles pour les refus du serveur les plus courants. */
const ERROR_LABELS: Partial<Record<string, string>> = {
  NAME_TAKEN: 'Ce pseudo est déjà pris à cette table.',
  TABLE_FULL: 'La table est complète : rejoignez-la en spectateur ou choisissez-en une autre.',
  ALREADY_IN_TABLE: 'Vous êtes déjà à une table.',
};

@Component({
  selector: 'app-join-table',
  imports: [ReactiveFormsModule],
  templateUrl: './join-table.html',
})
export class JoinTable {
  private readonly ws = inject(WebSocketService);

  protected readonly form = inject(NonNullableFormBuilder).group({
    // Mêmes bornes que PlayerNameSchema (2 à 20 caractères) : le serveur revalide de toute façon.
    playerName: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(20)]],
    tableId: ['main', [Validators.required, Validators.maxLength(32)]],
    role: ['player' as Role],
  });

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.form.invalid || this.submitting()) return;
    this.submitting.set(true);
    this.error.set(null);

    const { playerName, tableId, role } = this.form.getRawValue();
    try {
      await this.ws.connect();
      await this.ws.joinTable({ playerName: playerName.trim(), tableId: tableId.trim(), role });
    } catch (err) {
      this.error.set(
        err instanceof ServerError
          ? (ERROR_LABELS[err.code] ?? err.message)
          : err instanceof Error
            ? err.message
            : 'Erreur inconnue.',
      );
    } finally {
      this.submitting.set(false);
    }
  }
}
