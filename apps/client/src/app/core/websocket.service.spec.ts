import { TestBed } from '@angular/core/testing';
import { describeError, ClientFailure } from './error-messages';
import { readSession, writeSession } from './tab-session';
import { FakeSocket, player, table } from './testing';
import {
  defaultSocketUrl,
  MAX_RECONNECT_ATTEMPTS,
  reconnectDelay,
  SOCKET_FACTORY,
  ServerError,
  WebSocketService,
} from './websocket.service';

describe('WebSocketService', () => {
  let socket: FakeSocket;
  /** Tous les sockets créés : un nouveau à chaque tentative de reconnexion. */
  let sockets: FakeSocket[];
  let service: WebSocketService;
  const latest = () => sockets.at(-1)!;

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
    sockets = [];
    TestBed.configureTestingModule({
      providers: [{ provide: SOCKET_FACTORY, useValue: () => (sockets.push(new FakeSocket()), latest()) }],
    });
    service = TestBed.inject(WebSocketService);
    const connected = service.connect('ws://test/ws');
    socket = latest();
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

  describe('reconnexion automatique', () => {
    afterEach(() => vi.useRealTimers());

    /** Le serveur accepte la reprise sur le dernier socket ouvert. */
    function serverAcceptsResume(sock: FakeSocket) {
      sock.receive({ event: 'welcome', data: { playerId: 'a', playerToken: 'tok-1', role: 'player' } });
      sock.receive({ event: 'table_state', data: table([player('a', 'Alice', { balance: 940, bet: 60 })]) });
      sock.ackLast();
    }

    it('délais croissants (1, 2, 4, 8, 16 s) plafonnés à 30 s, avec ±20 % d’aléa', () => {
      const exact = (n: number) => reconnectDelay(n, () => 0.5);
      expect([0, 1, 2, 3, 4, 5, 6, 10].map(exact)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
      expect(reconnectDelay(0, () => 0)).toBe(800);
      expect(reconnectDelay(0, () => 1)).toBe(1200);
    });

    it('garde la table affichée, retente, puis reprend la place avec le jeton', async () => {
      await joinAsAlice('tok-1');
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5);

      const pending = service.send('place_bet', { amount: 10 });
      socket.close(1006);
      await expect(pending).rejects.toBeInstanceOf(ClientFailure);
      expect(service.reconnecting()).toBe(true);
      expect(service.joined()).toBe(true); // la dernière table reste affichée
      expect(service.nextRetryAt()).toBe(Date.now() + 1000);

      // 1re tentative après 1 s : le serveur est toujours injoignable.
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
      latest().close(1006);
      await vi.advanceTimersByTimeAsync(0);
      expect(service.reconnectAttempt()).toBe(1);
      expect(service.nextRetryAt()).toBe(Date.now() + 2000);

      // 2e tentative après 2 s : la connexion s'ouvre, la place est reprise avec le jeton.
      await vi.advanceTimersByTimeAsync(2000);
      latest().open();
      await vi.advanceTimersByTimeAsync(0);
      expect(latest().sent.at(-1)).toMatchObject({ event: 'join_table', data: { playerToken: 'tok-1', playerName: 'Alice' } });
      serverAcceptsResume(latest());
      await vi.advanceTimersByTimeAsync(0);

      expect(service.reconnecting()).toBe(false);
      expect(service.reconnectAttempt()).toBe(0);
      expect(service.status()).toBe('open');
      expect(service.mySeat()).toMatchObject({ balance: 940, bet: 60 });
      expect(service.lastError()).toBeNull();
    });

    it(`abandonne après ${MAX_RECONNECT_ATTEMPTS} tentatives, en gardant la session pour « Réessayer »`, async () => {
      await joinAsAlice();
      vi.useFakeTimers();
      socket.close(1006);
      for (let i = 0; i < MAX_RECONNECT_ATTEMPTS; i++) {
        await vi.advanceTimersByTimeAsync(40_000);
        latest().close(1006);
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(sockets).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
      expect(service.reconnecting()).toBe(false);
      expect(service.joined()).toBe(false);
      expect(service.lastError()?.code).toBe('RECONNECT_FAILED');
      expect(readSession()?.playerToken).toBe('tok-1');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(sockets).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS); // plus aucune tentative
    });

    it('le retour du réseau (événement online) déclenche une tentative immédiate', async () => {
      await joinAsAlice();
      vi.useFakeTimers();
      socket.close(1006);
      expect(sockets).toHaveLength(1);
      globalThis.dispatchEvent(new Event('online'));
      expect(sockets).toHaveLength(2);
    });

    it('arrête si le serveur refuse la reprise (place expirée, pseudo repris)', async () => {
      await joinAsAlice();
      vi.useFakeTimers();
      socket.close(1006);
      await vi.advanceTimersByTimeAsync(2000);
      latest().open();
      await vi.advanceTimersByTimeAsync(0);
      latest().receive({
        event: 'error',
        data: { code: 'NAME_TAKEN', message: 'pris', requestId: latest().sent.at(-1)!.data.requestId },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(service.reconnecting()).toBe(false);
      expect(service.lastError()?.code).toBe('NAME_TAKEN');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(2);
    });

    it('pas de reconnexion après le code 4000 (place reprise ailleurs)', async () => {
      await joinAsAlice();
      vi.useFakeTimers();
      socket.close(4000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);
      expect(service.lastError()?.code).toBe('SESSION_REPLACED');
    });

    it('pas de reconnexion après avoir quitté la table', async () => {
      await joinAsAlice();
      vi.useFakeTimers();
      const left = service.leaveTable();
      socket.ackLast();
      await left;
      socket.close(1006); // la connexion tombe ensuite : plus de place à reprendre
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);
      expect(service.reconnecting()).toBe(false);
    });

    it('pas de reconnexion pour un onglet qui n’avait rejoint aucune table', async () => {
      vi.useFakeTimers();
      socket.close(1006);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);
      expect(service.reconnecting()).toBe(false);
    });
  });

  it('describeError : messages lisibles pour les erreurs serveur et de connexion', () => {
    expect(describeError(new ServerError('NOT_YOUR_TURN', "Ce n'est pas votre tour."))).toBe("Ce n'est pas votre tour.");
    expect(describeError(new ServerError('TABLE_FULL', 'La table est complète.'))).toContain('spectateur');
    // INVALID_ACTION : le message du serveur, plus précis, est gardé.
    expect(describeError(new ServerError('INVALID_ACTION', 'Trop de messages : patientez.'))).toBe('Trop de messages : patientez.');
    expect(describeError(new ClientFailure('TIMEOUT'))).toBe('Le serveur ne répond pas : réessayez dans un instant.');
    expect(describeError('???')).toBe('Une erreur inattendue est survenue.');
  });
});
