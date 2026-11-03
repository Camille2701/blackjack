import { GAME_RULES, type ServerMessage } from '@blackjack/shared';
import { Shoe } from '../game/cards.js';
import { TableGame } from '../game/table-game.js';
import { cards } from '../game/test-helpers.js';
import { TableManager } from './table-manager.js';

/** Connexion de test : boîte de réception. */
class Conn {
  inbox: ServerMessage[] = [];
  closed = false;
  constructor(readonly name: string) {}
  events(): string[] {
    return this.inbox.map((m) => m.event);
  }
  last<E extends ServerMessage['event']>(event: E): Extract<ServerMessage, { event: E }> | undefined {
    return this.inbox.filter((m): m is Extract<ServerMessage, { event: E }> => m.event === event).at(-1);
  }
  clear(): void {
    this.inbox = [];
  }
}

function setup(stack?: Parameters<typeof cards>) {
  vi.useFakeTimers({ now: 0 });
  const manager = new TableManager<Conn>({
    send: (conn, message) => conn.inbox.push(message),
    close: (conn) => {
      conn.closed = true;
    },
    createGame: (id) => new TableGame(id, stack ? { shoe: new Shoe({ stacked: cards(...stack) }) } : {}),
    reconnectGraceMs: 60_000,
  });
  return manager;
}

const join = (m: TableManager<Conn>, conn: Conn, tableId = 'main', role: 'player' | 'spectator' = 'player', playerToken?: string) =>
  m.join(conn, { tableId, playerName: conn.name, role, playerToken });

describe('TableManager', () => {
  afterEach(() => vi.useRealTimers());

  it('accueille un joueur et diffuse son arrivée aux seuls membres de sa table', () => {
    const m = setup();
    const alice = new Conn('Alice');
    const zoe = new Conn('Zoe');
    const bob = new Conn('Bob');
    expect(join(m, alice)).toEqual({ ok: true });
    expect(alice.events()).toEqual(['welcome', 'table_state']);
    join(m, zoe, 'other');
    alice.clear();
    zoe.clear();

    join(m, bob);
    expect(alice.events()).toEqual(['player_joined', 'table_state']);
    expect(zoe.inbox).toEqual([]);
    expect(m.snapshot('main')?.players.map((p) => p.name)).toEqual(['Alice', 'Bob']);
  });

  it('refuse un nom déjà pris, même par un joueur déconnecté', () => {
    const m = setup();
    const alice = new Conn('Alice');
    join(m, alice);
    join(m, new Conn('Bob'));
    expect(join(m, new Conn('alice'))).toMatchObject({ ok: false, code: 'NAME_TAKEN' });
    m.disconnect(alice); // siège conservé pendant le délai de grâce
    expect(join(m, new Conn('ALICE'))).toMatchObject({ ok: false, code: 'NAME_TAKEN' });
  });

  it('compte les spectateurs sans leur donner de siège, et leur interdit de jouer', () => {
    const m = setup();
    const watcher = new Conn('Watcher');
    join(m, new Conn('Alice'));
    join(m, watcher, 'main', 'spectator');
    expect(m.snapshot('main')).toMatchObject({ spectatorCount: 1, players: [{ name: 'Alice' }] });
    expect(m.placeBet(watcher, 10)).toMatchObject({ ok: false, code: 'SPECTATOR_FORBIDDEN' });
    m.disconnect(watcher);
    expect(m.snapshot('main')?.spectatorCount).toBe(0);
  });

  it('reconnexion : même identifiant, même place, même solde', () => {
    const m = setup(['10', '10', '9', '7']);
    const alice = new Conn('Alice');
    const bob = new Conn('Bob');
    join(m, alice);
    join(m, bob);
    const welcome = alice.last('welcome')!.data;
    m.placeBet(alice, 100);

    bob.clear();
    m.disconnect(alice);
    expect(bob.last('player_connection')?.data).toEqual({ playerId: welcome.playerId, connected: false });

    const back = new Conn('Alice2');
    expect(join(m, back, 'main', 'player', welcome.playerToken)).toEqual({ ok: true });
    expect(back.last('welcome')?.data).toEqual(welcome);
    expect(back.last('table_state')?.data.players[0]).toMatchObject({ id: welcome.playerId, balance: 900, bet: 100, connected: true });
    expect(bob.last('player_connection')?.data).toEqual({ playerId: welcome.playerId, connected: true });
  });

  it('reconnexion alors que l’ancienne connexion est encore ouverte : elle est fermée', () => {
    const m = setup();
    const tab1 = new Conn('Alice');
    join(m, tab1);
    const { playerToken } = tab1.last('welcome')!.data;
    const tab2 = new Conn('Alice');
    join(m, tab2, 'main', 'player', playerToken);
    expect(tab1.closed).toBe(true);
    // L'ancienne connexion ne parle plus au nom du joueur.
    expect(m.placeBet(tab1, 10)).toMatchObject({ ok: false, code: 'NOT_IN_TABLE' });
    expect(m.placeBet(tab2, 10)).toEqual({ ok: true });
  });

  it('jeton d’une autre table refusé, jeton inconnu ignoré', () => {
    const m = setup();
    const alice = new Conn('Alice');
    join(m, alice);
    const { playerToken } = alice.last('welcome')!.data;
    expect(join(m, new Conn('X'), 'other', 'player', playerToken)).toMatchObject({ ok: false, code: 'INVALID_TOKEN' });
    expect(join(m, new Conn('Y'), 'main', 'player', 'jeton-inconnu')).toEqual({ ok: true });
  });

  it('un joueur déconnecté est retiré après le délai de grâce', () => {
    const m = setup();
    const alice = new Conn('Alice');
    const bob = new Conn('Bob');
    join(m, alice);
    join(m, bob);
    const { playerId, playerToken } = alice.last('welcome')!.data;
    m.disconnect(alice);

    vi.advanceTimersByTime(59_999);
    expect(m.snapshot('main')?.players).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(m.snapshot('main')?.players.map((p) => p.name)).toEqual(['Bob']);
    expect(bob.last('player_left')?.data.playerId).toBe(playerId);
    // Le jeton n'est plus valable : adhésion normale.
    const again = new Conn('Alice');
    join(m, again, 'main', 'player', playerToken);
    expect(again.last('welcome')?.data.playerId).not.toBe(playerId);
  });

  it('déconnecté pendant son tour sans revenir : il reste au bout du chrono, la manche continue', () => {
    // Alice 10 + 8, Bob 10 + 7, croupier 9 + 8.
    const m = setup(['10', '10', '9', '8', '7', '8']);
    const alice = new Conn('Alice');
    const bob = new Conn('Bob');
    join(m, alice);
    join(m, bob);
    m.placeBet(alice, 50);
    m.placeBet(bob, 50);
    expect(m.snapshot('main')?.currentPlayerId).toBe(alice.last('welcome')!.data.playerId);

    m.disconnect(alice);
    vi.advanceTimersByTime(GAME_RULES.TURN_DURATION_MS - 1);
    expect(m.snapshot('main')?.players[0]).toMatchObject({ status: 'playing', connected: false });

    vi.advanceTimersByTime(1); // fin du chrono : Alice reste automatiquement
    const state = m.snapshot('main')!;
    expect(state.players[0].status).toBe('stood');
    expect(state.currentPlayerId).toBe(bob.last('welcome')!.data.playerId);

    m.act(bob, 'stand');
    expect(bob.last('round_result')?.data.results.map((r) => r.outcome)).toEqual(['win', 'push']);
    // Toujours dans le délai de grâce : le siège d'Alice est conservé.
    expect(m.snapshot('main')?.players).toHaveLength(2);
  });

  it('les chronos font avancer la partie : mise expirée, tour expiré, résultats', () => {
    // Alice seule : 10 + 9 contre 10 + 7.
    const m = setup(['10', '10', '9', '7']);
    const alice = new Conn('Alice');
    join(m, alice);
    m.placeBet(alice, 10); // seule joueuse : la distribution part tout de suite
    expect(m.snapshot('main')?.phase).toBe('player_turns');

    vi.advanceTimersByTime(GAME_RULES.TURN_DURATION_MS); // auto-stand
    expect(alice.last('round_result')?.data.results[0]).toMatchObject({ outcome: 'win', balance: 1010 });
    expect(m.snapshot('main')?.phase).toBe('results');
    // Chaque lot d'événements est suivi d'un table_state complet.
    expect(alice.events().at(-1)).toBe('table_state');

    vi.advanceTimersByTime(GAME_RULES.RESULTS_DURATION_MS);
    expect(m.snapshot('main')?.phase).toBe('betting');
  });

  it('envoie l’état complet après chaque action, même sans changement de phase', () => {
    const m = setup();
    const alice = new Conn('Alice');
    const bob = new Conn('Bob');
    join(m, alice);
    join(m, bob);
    bob.clear();
    m.placeBet(alice, 50); // Bob n'a pas misé : on reste en betting
    expect(bob.events()).toEqual(['bet_placed', 'table_state']);
    expect(bob.last('table_state')?.data.players[0]).toMatchObject({ bet: 50, balance: 950, status: 'ready' });
  });

  describe('chat', () => {
    it('diffuse aux seuls membres de la table, spectateurs compris (ils peuvent écrire)', () => {
      const m = setup();
      const alice = new Conn('Alice');
      const watcher = new Conn('Watcher');
      const zoe = new Conn('Zoe');
      join(m, alice);
      join(m, watcher, 'main', 'spectator');
      join(m, zoe, 'other');
      for (const c of [alice, watcher, zoe]) c.clear();

      expect(m.chat(watcher, 'Bonne chance !')).toEqual({ ok: true });
      const expected = {
        event: 'chat_message',
        data: { from: { id: expect.any(String), name: 'Watcher', role: 'spectator' }, text: 'Bonne chance !', sentAt: 0 },
      };
      expect(alice.inbox).toEqual([expected]);
      expect(watcher.inbox).toEqual([expected]);
      expect(zoe.inbox).toEqual([]);
    });

    it('refuse hors table', () => {
      const m = setup();
      expect(m.chat(new Conn('X'), 'salut')).toMatchObject({ ok: false, code: 'NOT_IN_TABLE' });
    });

    it('renvoie les 50 derniers messages à qui arrive ou revient', () => {
      const m = setup();
      const alice = new Conn('Alice');
      join(m, alice);
      for (let i = 1; i <= 55; i++) {
        m.chat(alice, `message ${i}`);
        vi.advanceTimersByTime(1_000); // sous la limite anti-flood
      }

      const bob = new Conn('Bob');
      join(m, bob);
      const history = bob.inbox.filter((msg) => msg.event === 'chat_message');
      expect(history).toHaveLength(50);
      expect(bob.events().slice(0, 2)).toEqual(['welcome', 'table_state']);
      expect(history[0].data).toMatchObject({ text: 'message 6' });
      expect(history.at(-1)?.data).toMatchObject({ text: 'message 55' });

      // Reconnexion : l'historique est renvoyé aussi.
      const { playerToken } = bob.last('welcome')!.data;
      m.disconnect(bob);
      const back = new Conn('Bob');
      join(m, back, 'main', 'player', playerToken);
      expect(back.inbox.filter((msg) => msg.event === 'chat_message')).toHaveLength(50);
    });

    it('limite le débit : 5 messages par 5 secondes', () => {
      const m = setup();
      const alice = new Conn('Alice');
      join(m, alice);
      for (let i = 0; i < 5; i++) expect(m.chat(alice, `m${i}`)).toEqual({ ok: true });
      expect(m.chat(alice, 'de trop')).toMatchObject({ ok: false, code: 'INVALID_ACTION' });
      vi.advanceTimersByTime(5_000);
      expect(m.chat(alice, 'à nouveau')).toEqual({ ok: true });
    });
  });

  it('supprime la table quand le dernier membre part', () => {
    const m = setup();
    const alice = new Conn('Alice');
    join(m, alice);
    expect(m.leave(alice)).toEqual({ ok: true });
    expect(m.snapshot('main')).toBeNull();
    expect(m.leave(alice)).toMatchObject({ ok: false, code: 'NOT_IN_TABLE' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
