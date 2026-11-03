import { GAME_RULES } from '@blackjack/shared';
import { TableRegistry } from './table-registry.js';

describe('TableRegistry', () => {
  let registry: TableRegistry;
  beforeEach(() => (registry = new TableRegistry()));

  it('ajoute un joueur et l’expose dans le snapshot, sans son jeton', () => {
    const result = registry.join({ tableId: 't1', playerName: 'Alice', role: 'player' });
    expect(result.ok).toBe(true);
    const state = registry.snapshot('t1');
    expect(state.phase).toBe('waiting');
    expect(state.players).toHaveLength(1);
    expect(state.players[0]).toMatchObject({ name: 'Alice', balance: GAME_RULES.STARTING_BALANCE });
    expect(JSON.stringify(state)).not.toContain(result.ok ? result.member.token : '');
  });

  it('compte les spectateurs à part', () => {
    registry.join({ tableId: 't1', playerName: 'Bob', role: 'spectator' });
    const state = registry.snapshot('t1');
    expect(state.players).toHaveLength(0);
    expect(state.spectatorCount).toBe(1);
  });

  it('refuse un nom déjà pris (insensible à la casse)', () => {
    registry.join({ tableId: 't1', playerName: 'Alice', role: 'player' });
    expect(registry.join({ tableId: 't1', playerName: 'alice', role: 'spectator' })).toMatchObject({
      ok: false,
      code: 'NAME_TAKEN',
    });
  });

  it('refuse un joueur quand la table est complète, mais accepte un spectateur', () => {
    for (let i = 0; i < GAME_RULES.MAX_PLAYERS_PER_TABLE; i++) {
      registry.join({ tableId: 't1', playerName: `P${i}x`, role: 'player' });
    }
    expect(registry.join({ tableId: 't1', playerName: 'Late', role: 'player' })).toMatchObject({
      ok: false,
      code: 'TABLE_FULL',
    });
    expect(registry.join({ tableId: 't1', playerName: 'Watcher', role: 'spectator' }).ok).toBe(true);
  });

  it('isole les tables entre elles et libère une table vide', () => {
    const a = registry.join({ tableId: 't1', playerName: 'Alice', role: 'player' });
    registry.join({ tableId: 't2', playerName: 'Alice', role: 'player' });
    expect(registry.snapshot('t2').players).toHaveLength(1);
    if (a.ok) registry.leave(a.member);
    expect(registry.snapshot('t1').players).toHaveLength(0);
  });
});
