import { Component, inject } from '@angular/core';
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
}
