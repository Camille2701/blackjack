import type { PlayerPublic, ServerMessage, TableState } from '@blackjack/shared';
import type { SocketLike } from './websocket.service';

/* Outils de test partagés par les specs (non importés par l'application). */

/** Faux WebSocket : enregistre les envois et permet de simuler le serveur. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  readonly sent: Array<{ event: string; data: { requestId: string } & Record<string, unknown> }> = [];
  private readonly listeners = new Map<string, Array<(event: never) => void>>();

  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000): void {
    this.readyState = 3;
    this.emit('close', { code });
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  receive(message: ServerMessage | string): void {
    this.emit('message', { data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
  /** Répond `ack` à la dernière demande envoyée. */
  ackLast(): void {
    this.receive({ event: 'ack', data: { requestId: this.sent.at(-1)!.data.requestId } });
  }
  private emit(type: string, event: object): void {
    for (const l of this.listeners.get(type) ?? []) l(event as never);
  }
}

export const table = (players: PlayerPublic[], patch: Partial<TableState> = {}): TableState => ({
  tableId: 'main',
  phase: 'betting',
  players,
  spectatorCount: 0,
  dealerHand: [],
  dealerVisibleValue: 0,
  currentPlayerId: null,
  endsAt: null,
  ...patch,
});

export const player = (id: string, name: string, patch: Partial<PlayerPublic> = {}): PlayerPublic => ({
  id,
  name,
  balance: 1000,
  bet: 0,
  hand: [],
  handValue: 0,
  status: 'betting',
  connected: true,
  ...patch,
});
