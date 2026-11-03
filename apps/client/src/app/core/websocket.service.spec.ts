import { TestBed } from '@angular/core/testing';
import { readSession, writeSession } from './tab-session';
import { FakeSocket, player, table } from './testing';
import { defaultSocketUrl, SOCKET_FACTORY, ServerError, WebSocketService } from './websocket.service';

describe('WebSocketService', () => {
  let socket: FakeSocket;
  let service: WebSocketService;

  /** Rejoint « main » en tant qu'Alice et répond comme le serveur. */
  async function joinAsAlice(token = 'tok-1') {
    const joined = service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' });
    socket.receive({ event: 'welcome', data: { playerId: 'a', playerToken: token, role: 'player' } });
    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')]) });
    socket.ackLast();
    await joined;
  }

  beforeEach(async () => {
    sessionStorage.clear();
    socket = new FakeSocket();
    TestBed.configureTestingModule({ providers: [{ provide: SOCKET_FACTORY, useValue: () => socket }] });
    service = TestBed.inject(WebSocketService);
    const connected = service.connect('ws://test/ws');
    expect(service.status()).toBe('connecting');
    socket.open();
    await connected;
  });

  afterEach(() => sessionStorage.clear());

  it('déduit l’URL /ws de la page', () => {
    expect(defaultSocketUrl({ protocol: 'http:', host: 'localhost:8080' })).toBe('ws://localhost:8080/ws');
    expect(defaultSocketUrl({ protocol: 'https:', host: 'example.org' })).toBe('wss://example.org/ws');
  });

  it('rejoint une table : requestId ajouté, état mis à jour, promesse résolue sur ack', async () => {
    await joinAsAlice();
    expect(socket.sent[0]).toMatchObject({ event: 'join_table', data: { requestId: expect.any(String) } });
    expect(service.me()).toEqual({ playerId: 'a', role: 'player' });
    expect(service.joined()).toBe(true);
    expect(service.mySeat()?.name).toBe('Alice');
  });

  it('rejette avec ServerError sur une erreur portant le même requestId, et oublie la session', async () => {
    const joined = service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' });
    const { requestId } = socket.sent[0].data;
    socket.receive({ event: 'error', data: { code: 'NAME_TAKEN', message: 'pris', requestId } });
    await expect(joined).rejects.toBeInstanceOf(ServerError);
    await expect(joined).rejects.toMatchObject({ code: 'NAME_TAKEN' });
    expect(readSession()).toBeNull();
  });

  describe('session d’onglet (sessionStorage)', () => {
    it('mémorise la table, le pseudo et le jeton, et le renvoie pour la même table', async () => {
      await joinAsAlice('tok-1');
      expect(readSession()).toEqual({ tableId: 'main', playerName: 'Alice', role: 'player', playerToken: 'tok-1' });

      void service.joinTable({ tableId: 'main', playerName: 'Alice', role: 'player' }).catch(() => undefined);
      expect(socket.sent.at(-1)!.data['playerToken']).toBe('tok-1');
      void service.joinTable({ tableId: 'autre', playerName: 'Alice', role: 'player' }).catch(() => undefined);
      expect(socket.sent.at(-1)!.data['playerToken']).toBeUndefined();
    });

    it('n’utilise pas localStorage (partagé entre onglets)', async () => {
      localStorage.clear();
      await joinAsAlice();
      expect(localStorage.length).toBe(0);
    });

    it('reprend la place au démarrage si l’onglet avait une session', async () => {
      writeSession({ tableId: 'main', playerName: 'Alice', role: 'player', playerToken: 'tok-9' });
      const resumed = service.resumeSession();
      await Promise.resolve();
      const join = socket.sent.at(-1)!;
      expect(join).toMatchObject({ event: 'join_table', data: { tableId: 'main', playerName: 'Alice', playerToken: 'tok-9' } });
      socket.receive({ event: 'welcome', data: { playerId: 'a', playerToken: 'tok-9', role: 'player' } });
      socket.receive({ event: 'table_state', data: table([player('a', 'Alice', { balance: 870 })]) });
      socket.ackLast();
      expect(await resumed).toBe(true);
      expect(service.mySeat()?.balance).toBe(870);
    });

    it('sans session, ne fait rien au démarrage', async () => {
      expect(await service.resumeSession()).toBe(false);
      expect(socket.sent).toEqual([]);
    });

    it('quitter la table oublie la session', async () => {
      await joinAsAlice();
      const left = service.leaveTable();
      socket.ackLast();
      await left;
      expect(readSession()).toBeNull();
      expect(service.joined()).toBe(false);
    });
  });

  it('applique table_state, player_joined / player_left et ignore les messages mal formés', async () => {
    await joinAsAlice();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    socket.receive({ event: 'player_joined', data: { player: player('b', 'Bob') } });
    socket.receive({ event: 'player_joined', data: { player: player('b', 'Bob') } }); // doublon ignoré
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Alice', 'Bob']);

    socket.receive({ event: 'player_left', data: { playerId: 'a' } });
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Bob']);

    socket.receive('pas du json');
    socket.receive('{"data":{"tableId":"main"}}');
    socket.receive('{"event":42}');
    socket.receive('{"event":"evenement_inconnu","data":{}}');
    expect(service.table()?.players.map((p) => p.name)).toEqual(['Bob']);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('garde le résultat de la manche pendant results, puis l’efface', async () => {
    await joinAsAlice();
    socket.receive({
      event: 'round_result',
      data: { dealerValue: 19, results: [{ playerId: 'a', outcome: 'win', payout: 50, balance: 1050 }] },
    });
    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')], { phase: 'results' }) });
    expect(service.lastRound()?.results[0]).toMatchObject({ outcome: 'win', payout: 50 });

    socket.receive({ event: 'table_state', data: table([player('a', 'Alice')], { phase: 'betting' }) });
    expect(service.lastRound()).toBeNull();
  });

  it('alimente le journal avec les noms reçus du serveur', async () => {
    await joinAsAlice();
    socket.receive({ event: 'bet_placed', data: { playerId: 'a', amount: 50, balance: 950 } });
    socket.receive({ event: 'card_dealt', data: { target: 'dealer', card: { hidden: true }, handValue: 10 } });
    const texts = service.log().map((e) => e.text);
    expect(texts).toContain('Alice (vous) mise 50.');
    expect(texts).toContain('Le croupier reçoit carte cachée (10).');
  });

  it('fermeture « session reprise ailleurs » (4000) : message clair et session oubliée', async () => {
    await joinAsAlice();
    socket.close(4000);
    expect(service.joined()).toBe(false);
    expect(service.lastError()?.code).toBe('SESSION_REPLACED');
    expect(readSession()).toBeNull();
  });

  it('connexion perdue : état remis à zéro, session gardée pour reprendre au rechargement', async () => {
    await joinAsAlice();
    const pending = service.send('leave_table', {});
    socket.close(1006);
    await expect(pending).rejects.toThrow();
    expect(service.status()).toBe('disconnected');
    expect(service.table()).toBeNull();
    expect(service.lastError()?.code).toBe('CONNECTION_LOST');
    expect(readSession()?.playerToken).toBe('tok-1');
  });
});
