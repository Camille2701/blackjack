import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { GAME_RULES, parseServerMessage, type ServerMessage } from '@blackjack/shared';
import { AppModule } from './../src/app.module.js';
import { createWsAdapter } from './../src/network/client-message-parser.js';

type Msg<E extends ServerMessage['event']> = Extract<ServerMessage, { event: E }>;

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

  let counter = 0;
  const client = {
    ws,
    inbox,
    send: (msg: unknown) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
    /** Envoie une demande et renvoie son requestId. */
    request(event: string, data: Record<string, unknown> = {}): string {
      const requestId = `r${++counter}`;
      client.send({ event, data: { ...data, requestId } });
      return requestId;
    },
    async next(): Promise<ServerMessage> {
      while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
      return inbox.shift()!;
    },
    /** Consomme les messages jusqu'au premier `event` qui satisfait `match`. */
    async until<E extends ServerMessage['event']>(event: E, match: (m: Msg<E>) => boolean = () => true): Promise<Msg<E>> {
      for (;;) {
        const m = await client.next();
        if (m.event === event && match(m as Msg<E>)) return m as Msg<E>;
      }
    },
    /** Rejoint une table et renvoie le `welcome` reçu. */
    async join(tableId: string, playerName: string, role = 'player', playerToken?: string) {
      const requestId = client.request('join_table', { tableId, playerName, role, playerToken });
      const welcome = await client.until('welcome');
      await client.until('ack', (m) => m.data.requestId === requestId);
      return welcome.data;
    },
  };
  return client;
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
    c.request('join_table', { tableId: 't1', playerName: 'Alice', role: 'player' });

    const welcome = await c.next();
    expect(welcome).toMatchObject({ event: 'welcome', data: { role: 'player' } });
    const state = await c.next();
    // Le premier joueur assis ouvre les mises.
    expect(state).toMatchObject({ event: 'table_state', data: { tableId: 't1', phase: 'betting' } });
    expect(await c.next()).toEqual({ event: 'ack', data: { requestId: 'r1' } });
    c.ws.close();
  });

  it('renvoie INVALID_MESSAGE pour du JSON invalide ou un message hors schéma', async () => {
    const c = await connect(url);
    c.send('{oops');
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });
    c.send({ event: 'place_bet', data: { requestId: 'r9', amount: 1 } });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE', requestId: 'r9' } });
    c.send({ event: 'unknown_event', data: {} });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'INVALID_MESSAGE' } });
    c.ws.close();
  });

  it('refuse les actions hors table, d’un spectateur, ou hors tour', async () => {
    const c = await connect(url);
    const r1 = c.request('place_bet', { amount: 50 });
    expect(await c.next()).toMatchObject({ event: 'error', data: { code: 'NOT_IN_TABLE', requestId: r1 } });

    const watcher = await connect(url);
    await watcher.join('t1', 'Watcher', 'spectator');
    const r2 = watcher.request('place_bet', { amount: 50 });
    expect(await watcher.until('error')).toMatchObject({ data: { code: 'SPECTATOR_FORBIDDEN', requestId: r2 } });

    await c.join('t1', 'Alice');
    const r3 = c.request('player_action', { move: 'hit' });
    expect(await c.until('error')).toMatchObject({ data: { code: 'INVALID_PHASE', requestId: r3 } });
    for (const x of [c, watcher]) x.ws.close();
  });

  it('isole les tables et diffuse arrivées, déconnexions et départs', async () => {
    const alice = await connect(url);
    const zoe = await connect(url);
    const { playerId: aliceId } = await alice.join('t1', 'Alice');
    await zoe.join('t2', 'Zoe');

    const bob = await connect(url);
    const { playerId: bobId } = await bob.join('t1', 'Bob');
    expect(await alice.until('player_joined')).toMatchObject({ data: { player: { id: bobId, name: 'Bob' } } });

    // Bob perd la connexion : il garde sa place, marqué déconnecté.
    bob.ws.close();
    expect(await alice.until('player_connection')).toEqual({
      event: 'player_connection',
      data: { playerId: bobId, connected: false },
    });

    // Zoe (table t2) n'a rien reçu : son prochain message est la réponse à sa propre demande.
    const r = zoe.request('leave_table');
    expect(await zoe.next()).toEqual({ event: 'ack', data: { requestId: r } });

    // Départ volontaire : player_left.
    const watcher = await connect(url);
    await watcher.join('t1', 'Watcher', 'spectator');
    alice.request('leave_table');
    expect(await watcher.until('player_left')).toEqual({ event: 'player_left', data: { playerId: aliceId } });

    for (const c of [alice, zoe, watcher]) c.ws.close();
  });

  it('joue une manche complète à deux joueurs', async () => {
    const alice = await connect(url);
    const bob = await connect(url);
    const a = await alice.join('main', 'Alice');
    const b = await bob.join('main', 'Bob');
    const bets: Record<string, number> = { [a.playerId]: 50, [b.playerId]: 100 };

    alice.request('place_bet', { amount: 50 });
    bob.request('place_bet', { amount: 100 });

    // Chacun reste quand c'est son tour (sauf blackjack naturel : pas de tour).
    const playUntilResult = async (c: Awaited<ReturnType<typeof connect>>, me: string) => {
      const seen: ServerMessage[] = [];
      for (;;) {
        const m = await c.next();
        seen.push(m);
        if (m.event === 'turn_changed' && m.data.playerId === me) c.request('player_action', { move: 'stand' });
        if (m.event === 'round_result') return { result: m, seen };
      }
    };
    const [ra, rb] = await Promise.all([playUntilResult(alice, a.playerId), playUntilResult(bob, b.playerId)]);

    // La carte cachée n'apparaît qu'avec dealer_reveal.
    const dealerCards = ra.seen.filter((m): m is Msg<'card_dealt'> => m.event === 'card_dealt' && m.data.target === 'dealer');
    expect(dealerCards[1].data.card).toEqual({ hidden: true });
    const revealIndex = ra.seen.findIndex((m) => m.event === 'dealer_reveal');
    expect(revealIndex).toBeGreaterThan(-1);

    // Les deux joueurs reçoivent le même résultat, cohérent avec les mises.
    expect(rb.result).toEqual(ra.result);
    expect(ra.result.data.results).toHaveLength(2);
    for (const r of ra.result.data.results) {
      expect(r.balance).toBe(GAME_RULES.STARTING_BALANCE + r.payout);
      if (r.outcome === 'push') expect(r.payout).toBe(0);
      if (r.outcome === 'lose') expect(r.payout).toBe(-bets[r.playerId]);
    }
    for (const c of [alice, bob]) c.ws.close();
  });

  it('reconnexion par playerToken : même place, même solde', async () => {
    const alice = await connect(url);
    const bob = await connect(url);
    const first = await alice.join('main', 'Alice');
    await bob.join('main', 'Bob');
    alice.request('place_bet', { amount: 100 });
    await alice.until('bet_placed');

    alice.ws.close();
    await bob.until('player_connection', (m) => !m.data.connected);

    const back = await connect(url);
    const second = await back.join('main', 'nimporte', 'player', first.playerToken);
    expect(second).toEqual(first);
    const state = (await bob.until('player_connection', (m) => m.data.connected)).data;
    expect(state.playerId).toBe(first.playerId);

    // Le jeton ne vaut que pour sa table.
    const other = await connect(url);
    other.request('join_table', { tableId: 'autre', playerName: 'Alice', role: 'player', playerToken: first.playerToken });
    expect(await other.until('error')).toMatchObject({ data: { code: 'INVALID_TOKEN' } });

    for (const c of [back, bob, other]) c.ws.close();
  });

  it('chat : diffusé à la table, spectateur compris, avec historique pour qui arrive', async () => {
    const alice = await connect(url);
    const watcher = await connect(url);
    await alice.join('main', 'Alice');
    await watcher.join('main', 'Watcher', 'spectator');

    const r = watcher.request('send_chat', { text: '  Bonne chance !  ' });
    const received = await alice.until('chat_message');
    expect(received.data).toMatchObject({ from: { name: 'Watcher', role: 'spectator' }, text: 'Bonne chance !' });
    expect(await watcher.until('ack')).toEqual({ event: 'ack', data: { requestId: r } });

    const bob = await connect(url);
    bob.request('join_table', { tableId: 'main', playerName: 'Bob', role: 'player' });
    expect((await bob.until('chat_message')).data.text).toBe('Bonne chance !');

    const tooLong = 'x'.repeat(GAME_RULES.CHAT_MAX_LENGTH + 1);
    alice.request('send_chat', { text: tooLong });
    expect(await alice.until('error')).toMatchObject({ data: { code: 'INVALID_MESSAGE' } });
    for (const c of [alice, watcher, bob]) c.ws.close();
  });

  it('une seconde connexion avec le même jeton remplace la première', async () => {
    const first = await connect(url);
    const welcome = await first.join('main', 'Alice');
    const closed = new Promise<number>((resolve) => first.ws.addEventListener('close', (e) => resolve(e.code)));

    const second = await connect(url);
    expect(await second.join('main', 'Alice', 'player', welcome.playerToken)).toEqual(welcome);
    expect(await closed).toBe(4000);
    second.ws.close();
  });
});
