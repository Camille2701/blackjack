import { randomUUID } from 'node:crypto';
import {
  GAME_RULES,
  type ErrorCode,
  type PlayerPublic,
  type Role,
  type TableState,
} from '@blackjack/shared';

/*
 * Registre des tables, en mémoire et en TypeScript pur (aucune dépendance à
 * NestJS ni à WebSocket).
 *
 * Version minimale de l'étape 3 : rejoindre / quitter une table et produire
 * son `TableState`. Les phases de jeu, la diffusion par table et la
 * reconnexion par `playerToken` arrivent aux étapes 6 et 7.
 */

export interface Member {
  id: string;
  /** Jeton secret de reconnexion, envoyé uniquement à l'intéressé dans `welcome`. */
  token: string;
  name: string;
  role: Role;
  tableId: string;
  balance: number;
  connected: boolean;
}

interface Table {
  id: string;
  /** Joueurs assis, dans l'ordre d'arrivée (l'ordre des tours). */
  players: Map<string, Member>;
  spectators: Map<string, Member>;
}

export interface JoinRequest {
  tableId: string;
  playerName: string;
  role: Role;
}

export type JoinResult =
  | { ok: true; member: Member }
  | { ok: false; code: ErrorCode; message: string };

export class TableRegistry {
  private readonly tables = new Map<string, Table>();

  join({ tableId, playerName, role }: JoinRequest): JoinResult {
    const table = this.getOrCreate(tableId);
    const name = playerName.trim();

    const lowerName = name.toLowerCase();
    const nameTaken = [...table.players.values(), ...table.spectators.values()].some(
      (m) => m.name.toLowerCase() === lowerName,
    );
    if (nameTaken) {
      return { ok: false, code: 'NAME_TAKEN', message: `Le nom « ${name} » est déjà pris à cette table.` };
    }

    if (role === 'player' && table.players.size >= GAME_RULES.MAX_PLAYERS_PER_TABLE) {
      return { ok: false, code: 'TABLE_FULL', message: 'La table est complète.' };
    }

    const member: Member = {
      id: randomUUID(),
      token: randomUUID(),
      name,
      role,
      tableId,
      balance: GAME_RULES.STARTING_BALANCE,
      connected: true,
    };
    (role === 'player' ? table.players : table.spectators).set(member.id, member);
    return { ok: true, member };
  }

  leave(member: Pick<Member, 'id' | 'tableId'>): void {
    const table = this.tables.get(member.tableId);
    if (!table) return;
    table.players.delete(member.id);
    table.spectators.delete(member.id);
    // On libère la mémoire dès qu'une table est vide.
    if (table.players.size === 0 && table.spectators.size === 0) {
      this.tables.delete(table.id);
    }
  }

  /** État public de la table : ne contient ni jetons ni carte cachée. */
  snapshot(tableId: string): TableState {
    const table = this.tables.get(tableId);
    const players: PlayerPublic[] = table
      ? [...table.players.values()].map((m) => ({
          id: m.id,
          name: m.name,
          balance: m.balance,
          bet: 0,
          hand: [],
          handValue: 0,
          status: 'waiting',
          connected: m.connected,
        }))
      : [];

    return {
      tableId,
      phase: 'waiting',
      players,
      spectatorCount: table?.spectators.size ?? 0,
      dealerHand: [],
      dealerVisibleValue: 0,
      currentPlayerId: null,
      endsAt: null,
    };
  }

  private getOrCreate(tableId: string): Table {
    let table = this.tables.get(tableId);
    if (!table) {
      table = { id: tableId, players: new Map(), spectators: new Map() };
      this.tables.set(tableId, table);
    }
    return table;
  }
}
