import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { parseServerMessage, type ServerMessage } from '@blackjack/shared';
import { AppModule } from './../src/app.module.js';
import { createWsAdapter } from './../src/network/client-message-parser.js';

/** Client de test : file des messages serveur reçus, validés avec le schéma partagé. */
async function connect(url: string) {
  const ws = new WebSocket(url);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  ws.addEventListener('message', (ev) => {
    const parsed = parseServerMessage(String(ev.data));
    if (!parsed.success) throw new Error(`Message serveur invalide : ${parsed.error}`);
    inbox.push(parsed.message);
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('connexion impossible')));
  });
  return {
    ws,
    send: (msg: unknown) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
    async next(): Promise<ServerMessage> {
      while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
      return inbox.shift()!;
    },
  };
}

describe('GameGateway (e2e)', () => {
  let app: INestApplication;
  let url: string;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useWebSocketAdapter(createWsAdapter(app));
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `ws://127.0.0.1:${port}/ws`;
  });

  afterEach(async () => {
    await app.close();
  });

  it('répond à join_table par welcome, table_state puis ack', async () => {
    const c = await connect(url);
    c.send({ event: 'join_table', data: { requestId: 'r1', tableId: 't1', playerName: 'Alice', role: 'player' } });

    const welcome = await c.next();
    expect(welcome).toMatchObject({ event: 'welcome', data: { role: 'player' } });
    const state = await c.next();
    expect(state).toMatchObject({ event: 'table_state', data: { tableId: 't1', phase: 'waiting' } });
    if (state.event === 'table_state' && welcome.event === 'welcome') {
      expect(state.data.players.map((p) => p.id)).toEqual([welcome.data.playerId]);
    }
    expect(await c.next()).toEqual({ event: 'ack', data: { requestId: 'r1' } });
    c.ws.close();
  });

  it('renvoie INVALID_MESSAGE pour du JSON invalide', async () => {
    const c = await connect(url);
    c.send('{oops');
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });
    c.ws.close();
  });

  it('renvoie INVALID_MESSAGE avec le requestId pour un message hors schéma', async () => {
    const c = await connect(url);
    c.send({ event: 'place_bet', data: { requestId: 'r9', amount: 1 } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE', requestId: 'r9' } });
    c.send({ event: 'unknown_event', data: {} });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });
    c.ws.close();
  });

  /** Rejoint une table et consomme welcome / table_state / ack ; renvoie l'id attribué. */
  async function join(c: Awaited<ReturnType<typeof connect>>, tableId: string, playerName: string, role = 'player') {
    c.send({ event: 'join_table', data: { requestId: `j-${playerName}`, tableId, playerName, role } });
    const welcome = await c.next();
    await c.next(); // table_state
    await c.next(); // ack
    if (welcome.event !== 'welcome') throw new Error(`welcome attendu, reçu ${welcome.event}`);
    return welcome.data.playerId;
  }

  it('diffuse les arrivées et départs aux seuls membres de la table', async () => {
    const alice = await connect(url);
    const other = await connect(url);
    await join(alice, 't1', 'Alice');
    await join(other, 't2', 'Zoe');

    const bob = await connect(url);
    const bobId = await join(bob, 't1', 'Bob');

    // Alice voit Bob arriver.
    expect(await alice.next()).toMatchObject({ event: 'player_joined', data: { player: { id: bobId, name: 'Bob' } } });
    const state = await alice.next();
    expect(state.event).toBe('table_state');
    if (state.event === 'table_state') expect(state.data.players.map((p) => p.name)).toEqual(['Alice', 'Bob']);

    // Un spectateur ne génère pas de player_joined, mais met à jour spectatorCount.
    const watcher = await connect(url);
    await join(watcher, 't1', 'Watcher', 'spectator');
    expect(await alice.next()).toMatchObject({ event: 'table_state', data: { spectatorCount: 1 } });

    // Bob part : Alice est prévenue.
    bob.ws.close();
    expect(await alice.next()).toEqual({ event: 'player_left', data: { playerId: bobId } });
    expect(await alice.next()).toMatchObject({ event: 'table_state', data: { players: [{ name: 'Alice' }] } });

    // Zoe (table t2) n'a rien reçu : son prochain message est la réponse à sa propre demande.
    other.send({ event: 'leave_table', data: { requestId: 'z1' } });
    expect(await other.next()).toEqual({ event: 'ack', data: { requestId: 'z1' } });

    for (const c of [alice, other, watcher]) c.ws.close();
  });

  it('refuse une action de jeu hors table, puis hors phase', async () => {
    const c = await connect(url);
    c.send({ event: 'place_bet', data: { requestId: 'b1', amount: 50 } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'NOT_IN_TABLE', requestId: 'b1' } });

    c.send({ event: 'join_table', data: { requestId: 'j1', tableId: 't1', playerName: 'Alice', role: 'player' } });
    await c.next(); // welcome
    await c.next(); // table_state
    await c.next(); // ack
    c.send({ event: 'place_bet', data: { requestId: 'b2', amount: 50 } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_PHASE', requestId: 'b2' } });
    c.ws.close();
  });
});
