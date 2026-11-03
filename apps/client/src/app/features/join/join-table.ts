import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import type { Role } from '@blackjack/shared';
import { describeError } from '../../core/error-messages';
import { WebSocketService } from '../../core/websocket.service';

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
      this.error.set(describeError(err));
    } finally {
      this.submitting.set(false);
    }
  }
}
