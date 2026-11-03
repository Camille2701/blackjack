import { computed, Injectable, InjectionToken, inject, signal } from '@angular/core';
// Types uniquement : Zod reste côté serveur et n'entre pas dans le bundle client.
import type { ClientData, ClientEvent, ErrorCode, Role, ServerMessage, TableState } from '@blackjack/shared';

/** Sous-ensemble de l'API WebSocket du navigateur utilisé par le service (remplaçable en test). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'close' | 'error', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/** Fabrique de socket : en production, l'API `WebSocket` native du navigateur. */
export const SOCKET_FACTORY = new InjectionToken<(url: string) => SocketLike>('SOCKET_FACTORY', {
  providedIn: 'root',
  factory: () => (url: string) => new WebSocket(url),
});

/** URL du serveur : même origine que la page (Nginx en Docker, proxy `ng serve` en dev). */
export function defaultSocketUrl(loc: Pick<Location, 'protocol' | 'host'> = location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'open';

export interface Me {
  playerId: string;
  role: Role;
}

/** Erreur renvoyée par le serveur (`error`), rejetée par `send()`. */
export class ServerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServerError';
  }
}

/** Données d'une demande, sans le `requestId` que le service ajoute lui-même. */
export type RequestData<E extends ClientEvent> = Omit<ClientData<E>, 'requestId'>;

interface PendingRequest {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Garde minimal sur un message reçu : un objet avec un champ `event` de type
 * chaîne. Le serveur fait autorité et valide tout avec Zod ; le client lui
 * fait confiance pour la forme des données, et ignore les événements inconnus.
 */
function isServerMessage(value: unknown): value is ServerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { event?: unknown }).event === 'string'
  );
}

const OPEN = 1;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Jeton de reconnexion, mémorisé par table : en rechargeant l'onglet, le
 * joueur retrouve sa place et son solde. Le stockage peut être indisponible
 * (navigation privée, stockage bloqué) : on s'en passe alors.
 */
const tokenKey = (tableId: string) => `blackjack.playerToken.${tableId}`;

function readToken(tableId: string): string | undefined {
  try {
    return localStorage.getItem(tokenKey(tableId)) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeToken(tableId: string, token: string | null): void {
  try {
    if (token === null) localStorage.removeItem(tokenKey(tableId));
    else localStorage.setItem(tokenKey(tableId), token);
  } catch {
    // Stockage indisponible : pas de reconnexion automatique, sans gravité.
  }
}

/**
 * Connexion WebSocket native au serveur de jeu.
 *
 * - Envoi typé : `send('join_table', { ... })`, le `requestId` est ajouté ici
 *   et la promesse se résout sur `ack` / se rejette sur `error`.
 * - Réception : `JSON.parse` et garde minimal (`isServerMessage`) ; la validation
 *   complète avec Zod est faite par le serveur, qui fait autorité.
 * - État exposé en signals, en lecture seule. Le serveur fait autorité : le
 *   client ne fait que refléter ce qu'il reçoit.
 */
@Injectable({ providedIn: 'root' })
export class WebSocketService {
  private readonly createSocket = inject(SOCKET_FACTORY);
  private socket: SocketLike | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  /** Table demandée par le dernier `join_table`, pour ranger le jeton reçu dans `welcome`. */
  private joiningTableId: string | null = null;

  private readonly _status = signal<ConnectionStatus>('disconnected');
  private readonly _me = signal<Me | null>(null);
  private readonly _table = signal<TableState | null>(null);
  private readonly _lastError = signal<{ code: ErrorCode; message: string } | null>(null);

  readonly status = this._status.asReadonly();
  readonly me = this._me.asReadonly();
  readonly table = this._table.asReadonly();
  readonly lastError = this._lastError.asReadonly();
  readonly joined = computed(() => this._me() !== null && this._table() !== null);

  /** Ouvre la connexion (sans effet si elle est déjà ouverte). */
  connect(url: string = defaultSocketUrl()): Promise<void> {
    if (this.socket && this._status() === 'open') return Promise.resolve();
    this.socket?.close();

    const socket = this.createSocket(url);
    this.socket = socket;
    this._status.set('connecting');

    return new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => {
        this._status.set('open');
        resolve();
      });
      socket.addEventListener('error', () => {
        if (this._status() === 'connecting') reject(new Error('Connexion au serveur impossible.'));
      });
      socket.addEventListener('close', () => {
        if (this.socket !== socket) return; // ancienne connexion remplacée
        this.socket = null;
        this.reset();
        reject(new Error('Connexion au serveur impossible.'));
      });
      socket.addEventListener('message', (event) => this.onRawMessage(event.data));
    });
  }

  disconnect(): void {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.reset();
  }

  /** Envoie une demande typée ; résolue sur `ack`, rejetée (`ServerError`) sur `error`. */
  send<E extends ClientEvent>(event: E, data: RequestData<E>): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) {
      return Promise.reject(new Error("La connexion au serveur n'est pas ouverte."));
    }

    const requestId = crypto.randomUUID();
    // Typé par le protocole partagé ; le serveur revalide tout avec Zod.
    const message = { event, data: { ...data, requestId } };

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('Le serveur ne répond pas.'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify(message));
    });
  }

  /** Rejoint une table, en reprenant sa place si un jeton a été mémorisé pour elle. */
  joinTable(data: RequestData<'join_table'>): Promise<void> {
    this._lastError.set(null);
    this.joiningTableId = data.tableId;
    return this.send('join_table', { ...data, playerToken: data.playerToken ?? readToken(data.tableId) });
  }

  async leaveTable(): Promise<void> {
    const tableId = this._table()?.tableId;
    await this.send('leave_table', {});
    // Départ volontaire : la place est libérée, le jeton ne sert plus.
    if (tableId) writeToken(tableId, null);
    this._me.set(null);
    this._table.set(null);
  }

  private onRawMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      console.warn('Message serveur ignoré : JSON invalide.');
      return;
    }
    if (!isServerMessage(message)) {
      console.warn('Message serveur ignoré : champ « event » manquant.', message);
      return;
    }
    this.handle(message);
  }

  /** Applique un message serveur à l'état local. */
  private handle(message: ServerMessage): void {
    switch (message.event) {
      case 'welcome':
        this._me.set({ playerId: message.data.playerId, role: message.data.role });
        if (this.joiningTableId) writeToken(this.joiningTableId, message.data.playerToken);
        break;
      case 'table_state':
        this._table.set(message.data);
        break;
      case 'player_joined': {
        const { player } = message.data;
        this.updateTable((t) =>
          t.players.some((p) => p.id === player.id) ? t : { ...t, players: [...t.players, player] },
        );
        break;
      }
      case 'player_left':
        this.updateTable((t) => ({
          ...t,
          players: t.players.filter((p) => p.id !== message.data.playerId),
        }));
        break;
      case 'player_connection':
        this.updateTable((t) => ({
          ...t,
          players: t.players.map((p) =>
            p.id === message.data.playerId ? { ...p, connected: message.data.connected } : p,
          ),
        }));
        break;
      case 'ack':
        this.settle(message.data.requestId);
        break;
      case 'error': {
        const { code, message: text, requestId } = message.data;
        if (requestId && this.pending.has(requestId)) {
          this.settle(requestId, new ServerError(code, text));
        } else {
          this._lastError.set({ code, message: text });
        }
        break;
      }
      default:
        // Événements de jeu (mises, cartes, tours…) : gérés aux étapes 8 et 9.
        break;
    }
  }

  private updateTable(update: (table: TableState) => TableState): void {
    this._table.update((t) => (t ? update(t) : t));
  }

  private settle(requestId: string, error?: Error): void {
    const request = this.pending.get(requestId);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(requestId);
    if (error) request.reject(error);
    else request.resolve();
  }

  /** Connexion perdue : l'état local n'est plus valide, les demandes en cours échouent. */
  private reset(): void {
    this._status.set('disconnected');
    this._me.set(null);
    this._table.set(null);
    for (const [requestId, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new Error('Connexion au serveur perdue.'));
      this.pending.delete(requestId);
    }
  }
}
