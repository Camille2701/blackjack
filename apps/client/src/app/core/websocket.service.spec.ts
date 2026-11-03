import { TestBed } from '@angular/core/testing';
import type { ServerMessage, TableState } from '@blackjack/shared';
import { defaultSocketUrl, SOCKET_FACTORY, ServerError, WebSocketService, type SocketLike } from './websocket.service';

/** Faux WebSocket : enregistre les envois et permet de simuler le serveur. */
class FakeSocket implements SocketLike {
  readyState = 0;
  readonly sent: Array<{ event: string; data: { requestId: string } & Record<string, unknown> }> = [];
  private readonly listeners = new Map<string, Array<(event: { data: unknown }) => void>>();

  addEventListener(type: string, listener: (event: { data: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
  open(): void {
    this.readyState = 1;
    this.emit('open');
  }
  receive(message: ServerMessage | string): void {
    this.emit('message', typeof message === 'string' ? message : JSON.stringify(message));
  }
  private emit(type: string, data?: unknown): void {
    for (const l of this.listeners.get(type) ?? []) l({ data });
  }
}

const table = (players: TableState['players']): TableState => ({
  tableId: 'main',
  phase: 'waiting',
  players,
  spectatorCount: 0,
  dealerHand: [],
  dealerVisibleValue: 0,
  currentPlayerId: null,
  endsAt: null,
});
const player = (id: string, name: string) => ({
  id,
  name,
  balance: 1000,
  bet: 0,
  hand: [],
  handValue: 0,
  status: 'waiting' as const,
  connected: true,
});

describe('WebSocketService', () => {
  let socket: FakeSocket;
  let service: WebSocketService;

  beforeEach(async () => {
    socket = new FakeSocket();
    TestBed.configureTestingModule({ providers: [{ provide: SOCKET_FACTORY, useValue: () => socket }] });
    service = TestBed.inject(WebSocketService);
    const connected = service.connect('ws://test/ws');
    expect(service.status()).toBe('connecting');
    socket.open();
    await connected;
  });

  it('déduit l’URL /ws de la page', () => {
    expect(defaultSocketUrl({ protocol: 'http:', host: 'localhost:8080' })).toBe('ws://localhost:8080/ws');
    expect(defaultSocketUrl({ protocol: 'https:', host: 'example.org' })).toBe('wss://example.org/ws');
  });

  it('rejoint une table : requestId ajouté, état mis à jour, promesse résolue sur ack', async () => {
    const joined = service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' });
    const sent = socket.sent[0];
    expect(sent.event).toBe('join_table');
    expect(sent.data.requestId).toEqual(expect.any(String));

    socket.receive({ event: 'welcome', data: { playerId: 'a', playerToken: 'tok', role: 'player' } });
    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')]) });
    socket.receive({ event: 'ack', data: { requestId: sent.data.requestId } });
    await joined;

    expect(service.me()).toEqual({ playerId: 'a', role: 'player' });
    expect(service.joined()).toBe(true);
  });

  it('mémorise le playerToken par table et le renvoie au join suivant', async () => {
    localStorage.clear();
    const first = service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' });
    expect(socket.sent[0].data['playerToken']).toBeUndefined();
    socket.receive({ event: 'welcome', data: { playerId: 'a', playerToken: 'tok-1', role: 'player' } });
    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')]) });
    socket.receive({ event: 'ack', data: { requestId: socket.sent[0].data.requestId } });
    await first;

    void service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' }).catch(() => undefined);
    expect(socket.sent[1].data['playerToken']).toBe('tok-1');
    void service.joinTable({ tableId: 'autre', playerName: 'Alice', role: 'player' }).catch(() => undefined);
    expect(socket.sent[2].data['playerToken']).toBeUndefined();
    localStorage.clear();
  });

  it('rejette avec ServerError sur une erreur portant le même requestId', async () => {
    const joined = service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' });
    const { requestId } = socket.sent[0].data;
    socket.receive({ event: 'error', data: { code: 'NAME_TAKEN', message: 'pris', requestId } });
    await expect(joined).rejects.toBeInstanceOf(ServerError);
    await expect(joined).rejects.toMatchObject({ code: 'NAME_TAKEN' });
  });

  it('applique player_joined / player_left et ignore les messages mal formés', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')]) });
    socket.receive({ event: 'player_joined', data: { player: player('b', 'Bob') } });
    socket.receive({ event: 'player_joined', data: { player: player('b', 'Bob') } }); // doublon ignoré
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Alice', 'Bob']);

    socket.receive({ event: 'player_left', data: { playerId: 'a' } });
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Bob']);

    socket.receive('pas du json');
    socket.receive('{"data":{"tableId":"main"}}'); // sans champ event
    socket.receive('{"event":42}');
    socket.receive('{"event":"evenement_inconnu","data":{}}'); // ignoré par le switch
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Bob']);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('remet l’état à zéro et rejette les demandes en cours à la fermeture', async () => {
    socket.receive({ event: 'table_state', data: table([]) });
    const pending = service.send('leave_table', {});
    socket.close();
    await expect(pending).rejects.toThrow();
    expect(service.status()).toBe('disconnected');
    expect(service.table()).toBeNull();
  });
});
