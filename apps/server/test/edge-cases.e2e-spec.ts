import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { GAME_RULES, type Rank } from '@blackjack/shared';
import { AppModule } from './../src/app.module.js';
import { Shoe } from './../src/game/cards.js';
import { TableGame } from './../src/game/table-game.js';
import { TABLE_GAME_FACTORY } from './../src/game/table-game.factory.js';
import { cards } from './../src/game/test-helpers.js';
import { MAX_PAYLOAD_BYTES } from './../src/gateway/game.gateway.js';
import { createWsAdapter } from './../src/network/client-message-parser.js';
import { connect, type TestClient } from './ws-test-client.js';

/*
 * Cas limites, joués de bout en bout avec de vrais WebSocket.
 * Quand le scénario dépend des cartes, la pile est imposée via TABLE_GAME_FACTORY.
 */

let app: INestApplication;
let url: string;
const clients: TestClient[] = [];

async function start(stack?: Rank[]) {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (stack) {
    builder = builder
      .overrideProvider(TABLE_GAME_FACTORY)
      .useValue((id: string) => new TableGame(id, { shoe: new Shoe({ stacked: cards(...stack) }) }));
  }
  app = (await builder.compile()).createNestApplication();
  app.useWebSocketAdapter(createWsAdapter(app));
  await app.listen(0);
  url = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/ws`;
}

async function client(): Promise<TestClient> {
  const c = await connect(url);
  clients.push(c);
  return c;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.close();
  await app.close();
});

describe('Cas limite 1 — déconnexion pendant son tour', () => {
  // Alice 10 + 8, Bob 10 + 7, croupier 9 + 8 : personne ne tire.
  const stack: Rank[] = ['10', '10', '9', '8', '7', '8'];

  it('le siège et le tour sont conservés ; revenu avant la fin du chrono, le joueur reprend la main', async () => {
    await start(stack);
    const alice = await client();
    const bob = await client();
    const a = await alice.join('main', 'Alice');
    await bob.join('main', 'Bob');
    alice.request('place_bet', { amount: 50 });
    bob.request('place_bet', { amount: 50 });
    await bob.until('turn_changed', (m) => m.data.playerId === a.playerId);

    // Alice perd la connexion pendant son tour.
    alice.ws.close();
    expect(await bob.until('player_connection')).toMatchObject({ data: { playerId: a.playerId, connected: false } });
    const during = await bob.until('table_state');
    expect(during.data.currentPlayerId).toBe(a.playerId); // toujours son tour
    expect(during.data.players[0]).toMatchObject({ connected: false, bet: 50, handValue: 18, status: 'playing' });

    // Bob ne peut pas jouer à sa place.
    const r = bob.request('player_action', { move: 'stand' });
    expect(await bob.until('error')).toMatchObject({ data: { code: 'NOT_YOUR_TURN', requestId: r } });

    // Alice revient avec son jeton : même place, son tour, sa main.
    const back = await client();
    back.request('join_table', { tableId: 'main', playerName: 'Alice', role: 'player', playerToken: a.playerToken });
    const state = await back.until('table_state');
    expect(state.data.currentPlayerId).toBe(a.playerId);
    expect(state.data.players[0]).toMatchObject({ id: a.playerId, connected: true, handValue: 18, balance: 950 });

    back.request('player_action', { move: 'stand' });
    expect(await bob.until('turn_changed')).toMatchObject({ data: { playerId: expect.not.stringMatching(a.playerId) } });
  });
  // Sans retour avant la fin du chrono (20 s), le joueur reste automatiquement :
  // vérifié avec de faux timers dans table-manager.spec.ts.
});

describe('Cas limite 2 — table pleine', () => {
  it(`refuse un ${GAME_RULES.MAX_PLAYERS_PER_TABLE + 1}ᵉ joueur avec son requestId, accepte un spectateur`, async () => {
    await start();
    for (let i = 1; i <= GAME_RULES.MAX_PLAYERS_PER_TABLE; i++) await (await client()).join('main', `Joueur${i}`);

    const late = await client();
    const r = late.request('join_table', { tableId: 'main', playerName: 'Retard', role: 'player' });
    expect(await late.until('error')).toMatchObject({ data: { code: 'TABLE_FULL', requestId: r } });

    // La même connexion peut encore entrer en spectateur.
    const welcome = await late.join('main', 'Retard', 'spectator');
    expect(welcome.role).toBe('spectator');
  });
});

describe('Cas limite 3 — mise supérieure au solde', () => {
  // Alice 6 + 5, double et tire un 2 (13) ; croupier 10 + 9 (19) : elle perd 1 000.
  const stack: Rank[] = ['6', '10', '5', '9', '2'];

  it('après avoir tout perdu, une mise de 10 est refusée (INSUFFICIENT_BALANCE)', { timeout: 15_000 }, async () => {
    await start(stack);
    const alice = await client();
    await alice.join('main', 'Alice');
    alice.request('place_bet', { amount: 500 });
    await alice.until('turn_changed');
    alice.request('player_action', { move: 'double' });
    const result = await alice.until('round_result');
    expect(result.data.results[0]).toMatchObject({ outcome: 'lose', payout: -1000, balance: 0 });

    // Nouvelle phase de mise après l'affichage des résultats.
    await alice.until('phase_changed', (m) => m.data.phase === 'betting');
    const r = alice.request('place_bet', { amount: GAME_RULES.MIN_BET });
    expect(await alice.until('error')).toMatchObject({ data: { code: 'INSUFFICIENT_BALANCE', requestId: r } });
  });
});

describe('Cas limite 4 — message JSON invalide', () => {
  it('répond INVALID_MESSAGE sans couper la connexion, qui reste utilisable', async () => {
    await start();
    const c = await client();

    c.send('{"event": "join_table", "data": ');
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });

    c.send({ event: 'place_bet', data: { requestId: 'r1', amount: 'beaucoup' } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE', requestId: 'r1' } });

    c.send({ event: 'tricher', data: { requestId: 'r2' } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE', requestId: 'r2' } });

    // L'événement interne de la gateway ne peut pas être usurpé.
    c.send({ event: '__invalid_message__', data: { reason: 'faux' } });
    const spoof = await c.next();
    expect(spoof).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });
    expect(spoof.event === 'error' && spoof.data.message).not.toContain('faux');

    // Toujours connecté : une demande valide passe.
    expect((await c.join('main', 'Alice')).role).toBe('player');
  });

  it(`ferme la connexion (1009) sur un message de plus de ${MAX_PAYLOAD_BYTES / 1024} Ko`, async () => {
    await start();
    const c = await client();
    const closed = new Promise<number>((resolve) => c.ws.addEventListener('close', (e) => resolve(e.code)));
    c.send('x'.repeat(MAX_PAYLOAD_BYTES + 1));
    expect(await closed).toBe(1009);
  });
});

describe('Cas limite 5 — action d’un spectateur', () => {
  it('mise et coups refusés (SPECTATOR_FORBIDDEN), chat autorisé', async () => {
    await start();
    const alice = await client();
    const eve = await client();
    await alice.join('main', 'Alice');
    await eve.join('main', 'Eve', 'spectator');

    const r1 = eve.request('place_bet', { amount: 10 });
    expect(await eve.until('error')).toMatchObject({ data: { code: 'SPECTATOR_FORBIDDEN', requestId: r1 } });
    const r2 = eve.request('player_action', { move: 'hit' });
    expect(await eve.until('error')).toMatchObject({ data: { code: 'SPECTATOR_FORBIDDEN', requestId: r2 } });

    const r3 = eve.request('send_chat', { text: 'Je ne fais que regarder' });
    expect(await eve.until('ack')).toEqual({ event: 'ack', data: { requestId: r3 } });
    expect((await alice.until('chat_message')).data.from).toMatchObject({ name: 'Eve', role: 'spectator' });

    // L'état de la table n'a pas bougé : vu par un nouvel arrivant, un seul siège, aucune mise.
    const late = await client();
    late.request('join_table', { tableId: 'main', playerName: 'Zoe', role: 'spectator' });
    const state = await late.until('table_state');
    expect(state.data.players.map((p) => [p.name, p.bet])).toEqual([['Alice', 0]]);
    expect(state.data.spectatorCount).toBe(2);
  });
});
