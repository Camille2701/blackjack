import { randomUUID } from 'node:crypto';
import type { ClientData, ErrorCode, Move, Role, ServerMessage, TableState } from '@blackjack/shared';
import { TableGame } from '../game/table-game.js';
import { Rooms } from './rooms.js';

/*
 * Couche réseau maison : ce que Socket.IO aurait fourni, reconstruit à la main.
 *
 * - Registre des tables : une `TableGame` par table, ses membres (joueurs et
 *   spectateurs), et le timer de la phase en cours.
 * - Diffusion par table : un message ne part qu'aux connexions de sa table.
 * - Reconnexion : le `playerToken` remis dans `welcome` permet de retrouver
 *   sa place, son solde et sa main. Un joueur déconnecté garde son siège
 *   pendant `RECONNECT_GRACE_MS`.
 *
 * Générique sur le type de connexion `C` (une `WebSocket` en production, un
 * simple objet en test) : aucune dépendance à NestJS ni à `ws`.
 */

export const RECONNECT_GRACE_MS = 60_000;
/** Nombre de messages de chat gardés par table et renvoyés à qui arrive ou revient. */
export const CHAT_HISTORY_SIZE = 50;
/** Anti-flood : au plus `count` messages par fenêtre de `windowMs`, par membre. */
export const CHAT_RATE_LIMIT = { count: 5, windowMs: 5_000 };

type ChatMessage = Extract<ServerMessage, { event: 'chat_message' }>;

export type OpResult = { ok: true } | { ok: false; code: ErrorCode; message: string };

interface Member<C> {
  id: string;
  token: string;
  name: string;
  role: Role;
  tableId: string;
  /** Connexion active, ou `null` pendant une déconnexion. */
  conn: C | null;
  graceTimer: ReturnType<typeof setTimeout> | null;
  /** Horodatages des derniers messages de chat (anti-flood). */
  chatTimes: number[];
}

interface Table<C> {
  id: string;
  game: TableGame;
  members: Map<string, Member<C>>;
  phaseTimer: ReturnType<typeof setTimeout> | null;
  /** Derniers messages du chat de la table, du plus ancien au plus récent. */
  chatHistory: ChatMessage[];
}

export interface TableManagerOptions<C> {
  send: (conn: C, message: ServerMessage) => void;
  /** Ferme une connexion remplacée par une reconnexion. */
  close: (conn: C) => void;
  now?: () => number;
  createGame?: (tableId: string) => TableGame;
  reconnectGraceMs?: number;
}

const fail = (code: ErrorCode, message: string): OpResult => ({ ok: false, code, message });
const OK: OpResult = { ok: true };

export class TableManager<C> {
  private readonly tables = new Map<string, Table<C>>();
  private readonly rooms = new Rooms<C>();
  private readonly connections = new Map<C, Member<C>>();
  private readonly tokens = new Map<string, Member<C>>();
  private readonly now: () => number;
  private readonly createGame: (tableId: string) => TableGame;
  private readonly graceMs: number;

  constructor(private readonly options: TableManagerOptions<C>) {
    this.now = options.now ?? Date.now;
    this.createGame = options.createGame ?? ((id) => new TableGame(id, { now: this.now }));
    this.graceMs = options.reconnectGraceMs ?? RECONNECT_GRACE_MS;
  }

  /* ------------------------------ Adhésion ------------------------------ */

  join(conn: C, data: Omit<ClientData<'join_table'>, 'requestId'>): OpResult {
    if (this.connections.has(conn)) return fail('ALREADY_IN_TABLE', 'Vous êtes déjà à une table.');

    if (data.playerToken) {
      const member = this.tokens.get(data.playerToken);
      if (member) {
        if (member.tableId !== data.tableId) {
          return fail('INVALID_TOKEN', "Ce jeton correspond à une autre table.");
        }
        return this.reconnect(conn, member);
      }
      // Jeton inconnu (serveur redémarré, place expirée) : adhésion normale.
    }

    const name = data.playerName.trim();
    const existing = this.tables.get(data.tableId);
    const lower = name.toLowerCase();
    if (existing && [...existing.members.values()].some((m) => m.name.toLowerCase() === lower)) {
      return fail('NAME_TAKEN', `Le nom « ${name} » est déjà pris à cette table.`);
    }

    const table = existing ?? this.createTable(data.tableId);
    const id = randomUUID();
    let events: ServerMessage[] = [];
    if (data.role === 'player') {
      const result = table.game.addPlayer(id, name);
      if (!result.ok) {
        if (table.members.size === 0) this.destroyTable(table);
        return result;
      }
      events = result.events;
    }

    const member: Member<C> = {
      id,
      token: randomUUID(),
      name,
      role: data.role,
      tableId: table.id,
      conn,
      graceTimer: null,
      chatTimes: [],
    };
    table.members.set(id, member);
    this.tokens.set(member.token, member);

    // Les membres déjà présents voient l'arrivée (et un éventuel début de mises)…
    this.broadcast(table, events);
    // …puis l'arrivant rejoint la salle et reçoit son accueil et l'état complet.
    this.attach(conn, member);
    this.sendWelcome(conn, member, table);
    this.broadcast(table, [this.tableStateMessage(table)], conn);
    this.schedule(table);
    return OK;
  }

  leave(conn: C): OpResult {
    const member = this.connections.get(conn);
    if (!member) return fail('NOT_IN_TABLE', "Vous n'êtes à aucune table.");
    this.removeMember(member);
    return OK;
  }

  /** Connexion fermée (volontairement ou par le heartbeat). */
  disconnect(conn: C): void {
    const member = this.connections.get(conn);
    if (!member) return;
    const table = this.tables.get(member.tableId);
    this.detach(conn, member);
    if (!table) return;

    // Un spectateur n'a pas de siège à garder.
    if (member.role === 'spectator') {
      this.removeMember(member);
      return;
    }
    this.dispatch(table, table.game.setConnected(member.id, false));
    member.graceTimer = setTimeout(() => this.removeMember(member), this.graceMs);
  }

  /* ------------------------------ Jeu ------------------------------ */

  placeBet(conn: C, amount: number): OpResult {
    return this.play(conn, (game, id) => game.placeBet(id, amount));
  }

  act(conn: C, move: Move): OpResult {
    return this.play(conn, (game, id) => game.act(id, move));
  }

  /* ------------------------------ Chat ------------------------------ */

  /**
   * Message de chat d'un membre (joueur ou spectateur), diffusé à toute sa table
   * et gardé dans l'historique. Le texte a déjà été borné et nettoyé par Zod.
   */
  chat(conn: C, text: string): OpResult {
    const member = this.connections.get(conn);
    if (!member) return fail('NOT_IN_TABLE', "Vous n'êtes à aucune table.");
    const table = this.tables.get(member.tableId);
    if (!table) return fail('NOT_IN_TABLE', "Vous n'êtes à aucune table.");

    const now = this.now();
    member.chatTimes = member.chatTimes.filter((t) => now - t < CHAT_RATE_LIMIT.windowMs);
    if (member.chatTimes.length >= CHAT_RATE_LIMIT.count) {
      return fail('INVALID_ACTION', 'Trop de messages : patientez quelques secondes.');
    }
    member.chatTimes.push(now);

    const message: ChatMessage = {
      event: 'chat_message',
      data: { from: { id: member.id, name: member.name, role: member.role }, text, sentAt: now },
    };
    table.chatHistory.push(message);
    if (table.chatHistory.length > CHAT_HISTORY_SIZE) table.chatHistory.shift();
    this.broadcast(table, [message]);
    return OK;
  }

  /* ------------------------------ Divers ------------------------------ */

  /** État public d'une table (pour les tests et l'outillage). */
  snapshot(tableId: string): TableState | null {
    const table = this.tables.get(tableId);
    return table ? this.tableStateMessage(table).data : null;
  }

  /** Arrête tous les timers (arrêt du serveur, fin des tests). */
  dispose(): void {
    for (const table of this.tables.values()) {
      if (table.phaseTimer) clearTimeout(table.phaseTimer);
      for (const member of table.members.values()) {
        if (member.graceTimer) clearTimeout(member.graceTimer);
      }
    }
    this.tables.clear();
    this.tokens.clear();
    this.connections.clear();
  }

  /* ------------------------------ Interne ------------------------------ */

  private play(
    conn: C,
    action: (game: TableGame, playerId: string) => ReturnType<TableGame['placeBet']>,
  ): OpResult {
    const member = this.connections.get(conn);
    if (!member) return fail('NOT_IN_TABLE', "Vous n'êtes à aucune table.");
    if (member.role === 'spectator') return fail('SPECTATOR_FORBIDDEN', 'Un spectateur ne peut pas jouer.');
    const table = this.tables.get(member.tableId);
    if (!table) return fail('NOT_IN_TABLE', "Vous n'êtes à aucune table.");

    const result = action(table.game, member.id);
    if (!result.ok) return result;
    this.dispatch(table, result.events);
    return OK;
  }

  private reconnect(conn: C, member: Member<C>): OpResult {
    const table = this.tables.get(member.tableId);
    if (!table) return fail('INVALID_TOKEN', 'Cette place a expiré.');

    if (member.graceTimer) clearTimeout(member.graceTimer);
    member.graceTimer = null;

    // Ancienne connexion encore ouverte (onglet rechargé avant que le heartbeat
    // ne la détecte) : elle est remplacée par la nouvelle.
    const previous = member.conn;
    if (previous !== null) {
      this.detach(previous, member);
      this.options.close(previous);
    }

    this.attach(conn, member);
    if (member.role === 'player') {
      this.broadcast(table, table.game.setConnected(member.id, true), conn);
    }
    this.sendWelcome(conn, member, table);
    return OK;
  }

  private removeMember(member: Member<C>): void {
    if (member.graceTimer) clearTimeout(member.graceTimer);
    member.graceTimer = null;
    if (member.conn !== null) this.detach(member.conn, member);
    this.tokens.delete(member.token);

    const table = this.tables.get(member.tableId);
    if (!table || !table.members.delete(member.id)) return;

    if (table.members.size === 0) {
      this.destroyTable(table);
      return;
    }
    const events = member.role === 'player' ? table.game.removePlayer(member.id) : [];
    this.broadcast(table, [...events, this.tableStateMessage(table)]);
    this.schedule(table);
  }

  /**
   * Diffuse les messages d'une opération de jeu, suivis de l'état complet, et
   * replanifie le chrono. Les événements fins servent au journal ; `table_state`
   * est la seule source de ce que le client affiche, qui n'a ainsi rien à déduire
   * (un `stand`, par exemple, n'a pas d'événement dédié).
   */
  private dispatch(table: Table<C>, events: ServerMessage[]): void {
    if (events.length > 0) this.broadcast(table, [...events, this.tableStateMessage(table)]);
    this.schedule(table);
  }

  /** Programme le réveil de la table à l'échéance de la phase en cours. */
  private schedule(table: Table<C>): void {
    if (table.phaseTimer) clearTimeout(table.phaseTimer);
    table.phaseTimer = null;
    const endsAt = table.game.endsAt;
    if (endsAt === null) return;
    table.phaseTimer = setTimeout(
      () => {
        table.phaseTimer = null;
        if (this.tables.get(table.id) === table) this.dispatch(table, table.game.tick());
      },
      Math.max(0, endsAt - this.now()),
    );
  }

  private attach(conn: C, member: Member<C>): void {
    member.conn = conn;
    this.connections.set(conn, member);
    this.rooms.join(member.tableId, conn);
  }

  private detach(conn: C, member: Member<C>): void {
    if (member.conn === conn) member.conn = null;
    this.connections.delete(conn);
    this.rooms.leave(member.tableId, conn);
  }

  private sendWelcome(conn: C, member: Member<C>, table: Table<C>): void {
    this.options.send(conn, {
      event: 'welcome',
      data: { playerId: member.id, playerToken: member.token, role: member.role },
    });
    this.options.send(conn, this.tableStateMessage(table));
    // Historique du chat de la table, pour qui arrive ou revient.
    for (const message of table.chatHistory) this.options.send(conn, message);
  }

  private broadcast(table: Table<C>, messages: ServerMessage[], except?: C): void {
    if (messages.length === 0) return;
    for (const conn of this.rooms.members(table.id)) {
      if (conn === except) continue;
      for (const message of messages) this.options.send(conn, message);
    }
  }

  private tableStateMessage(table: Table<C>): Extract<ServerMessage, { event: 'table_state' }> {
    const spectators = [...table.members.values()].filter((m) => m.role === 'spectator').length;
    return { event: 'table_state', data: table.game.snapshot(spectators) };
  }

  private createTable(id: string): Table<C> {
    const table: Table<C> = { id, game: this.createGame(id), members: new Map(), phaseTimer: null, chatHistory: [] };
    this.tables.set(id, table);
    return table;
  }

  private destroyTable(table: Table<C>): void {
    if (table.phaseTimer) clearTimeout(table.phaseTimer);
    this.tables.delete(table.id);
  }
}
