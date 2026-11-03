import { Component, inject, signal } from '@angular/core';
import { WebSocketService } from './core/websocket.service';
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
}
