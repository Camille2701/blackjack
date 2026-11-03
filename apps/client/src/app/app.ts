import { Component, inject, signal } from '@angular/core';
import { type ClientErrorCode, WebSocketService } from './core/websocket.service';
import { JoinTable } from './features/join/join-table';
import { TableView } from './features/table/table-view';

@Component({
  imports: [JoinTable, TableView],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  protected readonly ws = inject(WebSocketService);
  /** Vrai pendant la reprise de la session de l'onglet (après un rechargement). */
  protected readonly resuming = signal(true);

  constructor() {
    this.ws.resumeSession().finally(() => this.resuming.set(false));
  }

  /** « Réessayer » n'a de sens que pour une coupure réseau, avec une place à reprendre. */
  protected canRetry(code: ClientErrorCode): boolean {
    return code === 'RECONNECT_FAILED' || code === 'CONNECTION_LOST';
  }

  protected retry(): void {
    this.resuming.set(true);
    this.ws.retry().finally(() => this.resuming.set(false));
  }
}
