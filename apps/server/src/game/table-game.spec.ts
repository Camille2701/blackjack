import { GAME_RULES, type Rank, type ServerMessage } from '@blackjack/shared';
import { Shoe } from './cards.js';
import { TableGame, type GameResult } from './table-game.js';
import { cards } from './test-helpers.js';

/**
 * Ordre de distribution avec deux joueurs (A = Alice, B = Bob, D = croupier) :
 *   A1, B1, D (visible), A2, B2, D (cachée), puis les cartes tirées ensuite.
 */
function setup(stack: Rank[]) {
  let time = 0;
  const clock = {
    advance(ms: number) {
      time += ms;
    },
  };
  const game = new TableGame('t1', { now: () => time, shoe: new Shoe({ stacked: cards(...stack) }) });
  return { game, clock };
}

function events(result: GameResult): ServerMessage[] {
  if (!result.ok) throw new Error(`Refusé : ${result.code} — ${result.message}`);
  return result.events;
}

const names = (msgs: ServerMessage[]) => msgs.map((m) => m.event);
const find = <E extends ServerMessage['event']>(msgs: ServerMessage[], event: E) =>
  msgs.filter((m): m is Extract<ServerMessage, { event: E }> => m.event === event);

/** Alice et Bob assis, phase de mise ouverte. */
function twoPlayers(stack: Rank[]) {
  const ctx = setup(stack);
  events(ctx.game.addPlayer('a', 'Alice'));
  events(ctx.game.addPlayer('b', 'Bob'));
  return ctx;
}

describe('TableGame — phases', () => {
  it('passe de waiting à betting dès qu’un joueur s’assoit', () => {
    const { game } = setup([]);
    expect(game.phase).toBe('waiting');
    const evts = events(game.addPlayer('a', 'Alice'));
    expect(names(evts)).toEqual(['player_joined', 'phase_changed']);
    expect(game.phase).toBe('betting');
    expect(game.endsAt).toBe(GAME_RULES.BETTING_DURATION_MS);
  });

  it('distribue quand tous les joueurs ont misé, en cachant la 2ᵉ carte du croupier', () => {
    const { game } = twoPlayers(['10', '5', '10', '9', '6', '7']);
    expect(names(events(game.placeBet('a', 50)))).toEqual(['bet_placed']);
    expect(game.phase).toBe('betting');

    const evts = events(game.placeBet('b', 100));
    expect(names(evts)).toEqual([
      'bet_placed',
      'phase_changed', // dealing
      'card_dealt', 'card_dealt', 'card_dealt',
      'card_dealt', 'card_dealt', 'card_dealt',
      'phase_changed', // player_turns
      'turn_changed',
    ]);

    const dealerCards = find(evts, 'card_dealt').filter((m) => m.data.target === 'dealer');
    expect(dealerCards[0].data.card).toMatchObject({ rank: '10' });
    expect(dealerCards[1].data).toEqual({ target: 'dealer', card: { hidden: true }, handValue: 10 });

    const state = game.snapshot();
    expect(state.phase).toBe('player_turns');
    expect(state.dealerHand[1]).toEqual({ hidden: true });
    expect(state.dealerVisibleValue).toBe(10);
    expect(state.currentPlayerId).toBe('a');
    expect(state.players.map((p) => [p.handValue, p.status, p.balance])).toEqual([
      [19, 'playing', 950],
      [11, 'playing', 900],
    ]);
  });

  it('joue une manche complète : stand, double, révélation, paiements, nouvelle mise', () => {
    // Alice 19, Bob 11 puis double avec un roi (21), croupier 10 + 7 = 17.
    const { game, clock } = twoPlayers(['10', '5', '10', '9', '6', '7', 'K']);
    events(game.placeBet('a', 50));
    events(game.placeBet('b', 100));

    const afterAlice = events(game.act('a', 'stand'));
    expect(find(afterAlice, 'turn_changed')[0].data.playerId).toBe('b');

    const afterBob = events(game.act('b', 'double'));
    expect(find(afterBob, 'bet_placed')[0].data).toEqual({ playerId: 'b', amount: 200, balance: 800 });
    expect(find(afterBob, 'dealer_reveal')[0].data).toEqual({ card: { rank: '7', suit: 'spades' }, handValue: 17 });
    expect(find(afterBob, 'round_result')[0].data).toEqual({
      dealerValue: 17,
      results: [
        { playerId: 'a', outcome: 'win', payout: 50, balance: 1050 },
        { playerId: 'b', outcome: 'win', payout: 200, balance: 1200 },
      ],
    });
    expect(game.phase).toBe('results');

    // Les résultats restent affichés 5 s, puis les mises rouvrent.
    clock.advance(GAME_RULES.RESULTS_DURATION_MS - 1);
    expect(game.tick()).toEqual([]);
    clock.advance(1);
    expect(names(game.tick())).toEqual(['phase_changed']);
    const state = game.snapshot();
    expect(state.phase).toBe('betting');
    expect(state.dealerHand).toEqual([]);
    expect(state.players.every((p) => p.hand.length === 0 && p.bet === 0 && p.status === 'betting')).toBe(true);
  });

  it('le croupier tire jusqu’à 17', () => {
    // Alice 18 ; croupier 10 + 2 puis 3 et 4 → 19.
    const { game } = setup(['10', '10', '8', '2', '3', '4', '9']);
    events(game.addPlayer('a', 'Alice'));
    events(game.placeBet('a', 10));
    const evts = events(game.act('a', 'stand'));
    const drawn = find(evts, 'card_dealt').map((m) => m.data.handValue);
    expect(drawn).toEqual([15, 19]);
    expect(find(evts, 'round_result')[0].data.results[0]).toMatchObject({ outcome: 'lose', payout: -10 });
  });

  it('hit : un joueur qui saute termine son tour, et le croupier ne tire pas si tout le monde a sauté', () => {
    // Alice 10 + 6 puis K = 26 ; croupier 10 + 5 (15, devrait tirer s'il restait une main en jeu).
    const { game } = setup(['10', '10', '6', '5', 'K']);
    events(game.addPlayer('a', 'Alice'));
    events(game.placeBet('a', 10));
    const evts = events(game.act('a', 'hit'));
    expect(game.snapshot().players[0].status).toBe('busted');
    expect(names(evts)).toEqual(['card_dealt', 'phase_changed', 'dealer_reveal', 'phase_changed', 'round_result']);
    expect(find(evts, 'round_result')[0].data).toEqual({
      dealerValue: 15,
      results: [{ playerId: 'a', outcome: 'lose', payout: -10, balance: 990 }],
    });
  });

  it('hit : atteindre 21 termine le tour automatiquement', () => {
    const { game } = twoPlayers(['5', '10', '10', '6', '8', '7', 'K']);
    events(game.placeBet('a', 10));
    events(game.placeBet('b', 10));
    const evts = events(game.act('a', 'hit'));
    expect(game.snapshot().players[0]).toMatchObject({ handValue: 21, status: 'stood' });
    expect(find(evts, 'turn_changed')[0].data.playerId).toBe('b');
  });
});

describe('TableGame — blackjacks', () => {
  it('blackjack naturel : le joueur ne joue pas et est payé 3:2', () => {
    // Alice A + K ; Bob 10 + 8 ; croupier 9 + 9.
    const { game } = twoPlayers(['A', '10', '9', 'K', '8', '9']);
    events(game.placeBet('a', 100));
    const evts = events(game.placeBet('b', 100));
    expect(game.snapshot().players[0].status).toBe('blackjack');
    expect(find(evts, 'turn_changed')[0].data.playerId).toBe('b');

    const end = events(game.act('b', 'stand'));
    expect(find(end, 'round_result')[0].data.results).toEqual([
      { playerId: 'a', outcome: 'blackjack', payout: 150, balance: 1150 },
      { playerId: 'b', outcome: 'push', payout: 0, balance: 1000 },
    ]);
  });

  it('blackjack du croupier : pas de tour de joueur, égalité pour un blackjack joueur', () => {
    // Alice A + Q (blackjack) ; Bob 10 + 9 ; croupier A + K.
    const { game } = twoPlayers(['A', '10', 'A', 'Q', '9', 'K']);
    events(game.placeBet('a', 100));
    const evts = events(game.placeBet('b', 100));
    expect(names(evts)).not.toContain('turn_changed');
    expect(game.phase).toBe('results');
    expect(find(evts, 'round_result')[0].data.results).toEqual([
      { playerId: 'a', outcome: 'push', payout: 0, balance: 1000 },
      { playerId: 'b', outcome: 'lose', payout: -100, balance: 900 },
    ]);
  });
});

describe('TableGame — chronos', () => {
  it('mise expirée sans aucune mise : les mises rouvrent', () => {
    const { game, clock } = twoPlayers([]);
    clock.advance(GAME_RULES.BETTING_DURATION_MS);
    expect(names(game.tick())).toEqual(['phase_changed']);
    expect(game.phase).toBe('betting');
    expect(game.endsAt).toBe(2 * GAME_RULES.BETTING_DURATION_MS);
  });

  it('mise expirée : seuls ceux qui ont misé jouent', () => {
    // Seule Alice joue : A1, D, A2, D.
    const { game, clock } = twoPlayers(['10', '10', '9', '7']);
    events(game.placeBet('a', 10));
    clock.advance(GAME_RULES.BETTING_DURATION_MS);
    game.tick();
    const [alice, bob] = game.snapshot().players;
    expect(alice).toMatchObject({ status: 'playing', handValue: 19 });
    expect(bob).toMatchObject({ status: 'waiting', hand: [] });
    expect(game.act('b', 'hit')).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
  });

  it('tour expiré : le joueur reste automatiquement', () => {
    const { game, clock } = twoPlayers(['10', '5', '10', '9', '6', '7', 'K']);
    events(game.placeBet('a', 10));
    events(game.placeBet('b', 10));
    clock.advance(GAME_RULES.TURN_DURATION_MS);
    const evts = game.tick();
    expect(game.snapshot().players[0].status).toBe('stood');
    expect(find(evts, 'turn_changed')[0].data).toEqual({
      playerId: 'b',
      endsAt: 2 * GAME_RULES.TURN_DURATION_MS,
    });
  });
});

describe('TableGame — refus', () => {
  it('vérifie la phase, le tour et les mises', () => {
    const { game } = twoPlayers(['10', '5', '10', '9', '6', '7']);
    expect(game.act('a', 'hit')).toMatchObject({ ok: false, code: 'INVALID_PHASE' });
    events(game.placeBet('a', 10));
    expect(game.placeBet('a', 10)).toMatchObject({ ok: false, code: 'INVALID_ACTION' });
    expect(game.placeBet('b', 5)).toMatchObject({ ok: false, code: 'INVALID_ACTION' });
    events(game.placeBet('b', 10));
    expect(game.placeBet('b', 10)).toMatchObject({ ok: false, code: 'INVALID_PHASE' });
    expect(game.act('b', 'stand')).toMatchObject({ ok: false, code: 'NOT_YOUR_TURN' });
    expect(game.act('x', 'stand')).toMatchObject({ ok: false, code: 'NOT_IN_TABLE' });
  });

  it('doubler : seulement sur deux cartes et avec un solde suffisant', () => {
    // Manche 1 : Alice mise 500 et perd (10 + 6 contre 10 + 9). Manche 2 : elle mise ses 500 restants.
    const { game, clock } = setup(['10', '10', '6', '9', '2', '10', '3', '7', '5']);
    events(game.addPlayer('a', 'Alice'));
    events(game.placeBet('a', 500));
    events(game.act('a', 'stand'));
    expect(game.snapshot().players[0].balance).toBe(500);

    clock.advance(GAME_RULES.RESULTS_DURATION_MS);
    game.tick();
    events(game.placeBet('a', 500));
    expect(game.act('a', 'double')).toMatchObject({ ok: false, code: 'INSUFFICIENT_BALANCE' });
    events(game.act('a', 'hit'));
    expect(game.act('a', 'double')).toMatchObject({ ok: false, code: 'INVALID_ACTION' });
  });

  it('refuse une mise supérieure au solde', () => {
    // Manche 1 : Alice mise 500 et perd ; manche 2 : 500 puis perd encore ; il lui reste 0.
    const { game, clock } = setup(['10', '10', '6', '9', '10', '10', '6', '9']);
    events(game.addPlayer('a', 'Alice'));
    for (let round = 0; round < 2; round++) {
      events(game.placeBet('a', 500));
      events(game.act('a', 'stand'));
      clock.advance(GAME_RULES.RESULTS_DURATION_MS);
      game.tick();
    }
    expect(game.snapshot().players[0].balance).toBe(0);
    expect(game.placeBet('a', 10)).toMatchObject({ ok: false, code: 'INSUFFICIENT_BALANCE' });
  });

  it('refuse un 6ᵉ joueur', () => {
    const { game } = setup([]);
    for (let i = 0; i < GAME_RULES.MAX_PLAYERS_PER_TABLE; i++) events(game.addPlayer(`p${i}`, `P${i}`));
    expect(game.addPlayer('late', 'Late')).toMatchObject({ ok: false, code: 'TABLE_FULL' });
  });
});

describe('TableGame — arrivées, départs, connexions', () => {
  it('un joueur arrivé en cours de manche attend la prochaine', () => {
    const { game } = setup(['10', '10', '9', '7']);
    events(game.addPlayer('a', 'Alice'));
    events(game.placeBet('a', 10));
    events(game.addPlayer('b', 'Bob'));
    expect(game.snapshot().players[1]).toMatchObject({ status: 'waiting', hand: [] });
    const results = find(events(game.act('a', 'stand')), 'round_result')[0].data.results;
    expect(results.map((r) => r.playerId)).toEqual(['a']); // Bob n'a pas joué cette manche
    expect(game.snapshot().players[1].balance).toBe(GAME_RULES.STARTING_BALANCE);
  });

  it('un joueur déconnecté ne bloque pas la distribution', () => {
    const { game } = twoPlayers(['10', '10', '9', '7']);
    events(game.placeBet('a', 10));
    expect(names(game.setConnected('b', false))).toContain('card_dealt');
    expect(game.phase).toBe('player_turns');
  });

  it('un départ pendant son tour passe la main au joueur suivant', () => {
    const { game } = twoPlayers(['10', '5', '10', '9', '6', '7']);
    events(game.placeBet('a', 10));
    events(game.placeBet('b', 10));
    const evts = game.removePlayer('a');
    expect(names(evts)).toEqual(['player_left', 'turn_changed']);
    expect(game.snapshot().currentPlayerId).toBe('b');
  });

  it('la table revient en waiting quand le dernier joueur part', () => {
    const { game } = setup([]);
    events(game.addPlayer('a', 'Alice'));
    game.removePlayer('a');
    expect(game.phase).toBe('waiting');
    expect(game.endsAt).toBeNull();
  });
});
