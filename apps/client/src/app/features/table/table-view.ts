import { Component, computed, inject } from '@angular/core';
import { WebSocketService } from '../../core/websocket.service';

/** Vue minimale d'une table : qui est là. L'écran de jeu complet arrive à l'étape 8. */
@Component({
  selector: 'app-table-view',
  templateUrl: './table-view.html',
})
export class TableView {
  protected readonly ws = inject(WebSocketService);
  protected readonly table = this.ws.table;
  protected readonly me = this.ws.me;
  protected readonly isSpectator = computed(() => this.me()?.role === 'spectator');

  protected leave(): void {
    // En cas d'échec (connexion perdue), l'état est de toute façon remis à zéro.
    this.ws.leaveTable().catch(() => this.ws.disconnect());
  }
}
