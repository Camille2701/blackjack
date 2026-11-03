import { computed, DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
// Types uniquement : Zod reste côté serveur et n'entre pas dans le bundle client.
import type {
  ClientData,
  ClientEvent,
  ErrorCode,
  Role,
  ServerData,
  ServerMessage,
  TableState,
} from '@blackjack/shared';
import { ClientFailure, messageFor, type ClientErrorCode } from './error-messages';
import { cardLabel, OUTCOME_LABELS, PHASE_LABELS, signed } from './format';
import { clearSession, readSession, writeSession } from './tab-session';

/** Sous-ensemble de l'API WebSocket du navigateur utilisé par le service (remplaçable en test). */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'error', listener: () => void): void;
  addEventListener(type: 'close', listener: (event: { code: number }) => void): void;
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
export type { ClientErrorCode } from './error-messages';

export interface Me {
  playerId: string;
  role: Role;
}

export interface ClientError {
  code: ClientErrorCode;
  message: string;
}

/** Ligne du journal de table, construite à partir des événements reçus du serveur. */
export interface LogEntry {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'bad';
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
/** Code de fermeture du serveur quand la même place est reprise depuis un autre onglet. */
const SESSION_REPLACED = 4000;
const LOG_SIZE = 30;

/** Reconnexion automatique : nombre de tentatives avant d'abandonner. */
export const MAX_RECONNECT_ATTEMPTS = 8;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/**
 * Délai avant la tentative n° `attempt` (à partir de 0) : 1 s, 2 s, 4 s, 8 s,
 * 16 s puis 30 s au plus, avec ±20 % d'aléa pour que tous les clients coupés
 * en même temps ne reviennent pas tous à la même seconde.
 */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
  return Math.round(base * (0.8 + 0.4 * random()));
}
/** Messages de chat gardés dans l'onglet (l'historique de la table en fournit jusqu'à 50). */
const CHAT_SIZE = 100;

export type ChatEntry = ServerData<'chat_message'>;

/**
 * Connexion WebSocket native au serveur de jeu.
 *
 * - Envoi typé : `send('join_table', { ... })`, le `requestId` est ajouté ici
 *   et la promesse se résout sur `ack` / se rejette sur `error`.
 * - Réception : `JSON.parse` et garde minimal (`isServerMessage`) ; la validation
 *   complète avec Zod est faite par le serveur, qui fait autorité.
 * - État exposé en signals, en lecture seule. Le client n'affiche que ce que le
 *   serveur envoie : `table_state` est la source de l'état de la table, les
 *   autres événements alimentent le journal et les résultats de la manche.
 * - Session d'onglet (`sessionStorage`) : un rechargement reprend la place.
 */
@Injectable({ providedIn: 'root' })
export class WebSocketService {
  private readonly createSocket = inject(SOCKET_FACTORY);
  private socket: SocketLike | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private logCounter = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly _status = signal<ConnectionStatus>('disconnected');
  private readonly _me = signal<Me | null>(null);
  private readonly _table = signal<TableState | null>(null);
  private readonly _lastRound = signal<ServerData<'round_result'> | null>(null);
  private readonly _log = signal<LogEntry[]>([]);
  private readonly _chat = signal<ChatEntry[]>([]);
  private readonly _lastError = signal<ClientError | null>(null);
  private readonly _reconnecting = signal(false);
  private readonly _reconnectAttempt = signal(0);
  private readonly _nextRetryAt = signal<number | null>(null);

  readonly status = this._status.asReadonly();
  readonly me = this._me.asReadonly();
  readonly table = this._table.asReadonly();
  /** Résultat de la dernière manche, affiché pendant la phase `results`. */
  readonly lastRound = this._lastRound.asReadonly();
  readonly log = this._log.asReadonly();
  /** Chat de la table : historique reçu à l'arrivée, puis messages en direct. */
  readonly chat = this._chat.asReadonly();
  readonly lastError = this._lastError.asReadonly();
  /** Vrai pendant la reconnexion automatique : la dernière table reste affichée, grisée. */
  readonly reconnecting = this._reconnecting.asReadonly();
  /** Numéro de la tentative en cours ou à venir (1 à MAX_RECONNECT_ATTEMPTS). */
  readonly reconnectAttempt = this._reconnectAttempt.asReadonly();
  /** Heure de la prochaine tentative (null pendant une tentative). */
  readonly nextRetryAt = this._nextRetryAt.asReadonly();
  readonly joined = computed(() => this._me() !== null && this._table() !== null);
  /** Mon siège dans l'état reçu du serveur (null pour un spectateur). */
  readonly mySeat = computed(() => {
    const me = this._me();
    return this._table()?.players.find((p) => p.id === me?.playerId) ?? null;
  });

  constructor() {
    // Retour du réseau : on retente tout de suite au lieu d'attendre le prochain délai.
    const onOnline = () => {
      if (this._reconnecting()) this.retryNow();
    };
    globalThis.addEventListener?.('online', onOnline);
    inject(DestroyRef).onDestroy(() => {
      globalThis.removeEventListener?.('online', onOnline);
      this.clearRetryTimer();
    });
  }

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
        if (this._status() === 'connecting') reject(new ClientFailure('CONNECTION_LOST', 'Connexion au serveur impossible.'));
      });
      socket.addEventListener('close', (event) => {
        if (this.socket !== socket) return; // fermeture voulue, ou ancienne connexion remplacée
        this.socket = null;
        this._status.set('disconnected');
        this.rejectPending();
        reject(new ClientFailure('CONNECTION_LOST', 'Connexion au serveur impossible.'));
        this.onUnexpectedClose(event.code);
      });
      socket.addEventListener('message', (event) => this.onRawMessage(event.data));
    });
  }

  /** Fermeture volontaire : pas de reconnexion automatique. */
  disconnect(): void {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.stopReconnecting();
    this.reset();
  }

  /** Bouton « Réessayer » : tentative immédiate, ou reprise de la session après un abandon. */
  retry(): Promise<boolean> {
    if (this._reconnecting()) {
      this.retryNow();
      return Promise.resolve(true);
    }
    return this.resumeSession();
  }

  /** Envoie une demande typée ; résolue sur `ack`, rejetée (`ServerError`) sur `error`. */
  send<E extends ClientEvent>(event: E, data: RequestData<E>): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) {
      return Promise.reject(new ClientFailure('NOT_CONNECTED'));
    }

    const requestId = crypto.randomUUID();
    // Typé par le protocole partagé ; le serveur revalide tout avec Zod.
    const message = { event, data: { ...data, requestId } };

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new ClientFailure('TIMEOUT'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify(message));
    });
  }

  /**
   * Rejoint une table. Si cet onglet a déjà une place à cette table (session
   * d'onglet), son jeton est renvoyé pour la reprendre.
   */
  async joinTable(data: RequestData<'join_table'>): Promise<void> {
    this._lastError.set(null);
    const session = readSession();
    const playerToken =
      data.playerToken ?? (session?.tableId === data.tableId ? session.playerToken : undefined);
    writeSession({ tableId: data.tableId, playerName: data.playerName, role: data.role, playerToken });
    try {
      await this.send('join_table', { ...data, playerToken });
    } catch (error) {
      // Refus du serveur (nom pris, table complète…) : rien à reprendre au rechargement.
      if (error instanceof ServerError) clearSession();
      throw error;
    }
  }

  /** Au démarrage : reprend la place de cet onglet s'il en avait une (rechargement de la page). */
  async resumeSession(): Promise<boolean> {
    const session = readSession();
    if (!session) return false;
    try {
      await this.connect();
      await this.joinTable(session);
      return true;
    } catch (error) {
      const code: ClientErrorCode = error instanceof ServerError ? error.code : 'CONNECTION_LOST';
      this.setError(code, `Impossible de reprendre votre place. ${messageFor(code, (error as Error).message)}`);
      return false;
    }
  }

  sendChat(text: string): Promise<void> {
    return this.send('send_chat', { text });
  }

  async leaveTable(): Promise<void> {
    this.stopReconnecting();
    await this.send('leave_table', {});
    // Départ volontaire : la place est libérée, la session d'onglet ne sert plus.
    clearSession();
    this.clearTableState();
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
      case 'welcome': {
        // Nouvelle arrivée ou reconnexion : le serveur renvoie l'historique du chat juste après.
        this._chat.set([]);
        this._me.set({ playerId: message.data.playerId, role: message.data.role });
        const session = readSession();
        if (session) writeSession({ ...session, playerToken: message.data.playerToken });
        break;
      }
      case 'table_state':
        this._table.set(message.data);
        if (message.data.phase !== 'results') this._lastRound.set(null);
        break;
      case 'player_joined': {
        const { player } = message.data;
        this.updateTable((t) =>
          t.players.some((p) => p.id === player.id) ? t : { ...t, players: [...t.players, player] },
        );
        this.addLog(`${player.name} s'assoit à la table.`);
        break;
      }
      case 'player_left':
        this.addLog(`${this.nameOf(message.data.playerId)} quitte la table.`);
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
        this.addLog(
          `${this.nameOf(message.data.playerId)} ${message.data.connected ? 'est de retour.' : 'est déconnecté.'}`,
          message.data.connected ? 'info' : 'bad',
        );
        break;
      case 'phase_changed':
        if (message.data.phase === 'betting' || message.data.phase === 'results') {
          this.addLog(`— ${PHASE_LABELS[message.data.phase]} —`);
        }
        break;
      case 'bet_placed':
        this.addLog(`${this.nameOf(message.data.playerId)} mise ${message.data.amount}.`);
        break;
      case 'card_dealt':
        this.addLog(
          `${this.nameOf(message.data.target)} reçoit ${cardLabel(message.data.card)} (${message.data.handValue}).`,
        );
        break;
      case 'dealer_reveal':
        this.addLog(`Le croupier révèle ${cardLabel(message.data.card)} (${message.data.handValue}).`);
        break;
      case 'turn_changed':
        this.addLog(`Au tour de ${this.nameOf(message.data.playerId)}.`);
        break;
      case 'round_result':
        this._lastRound.set(message.data);
        for (const r of message.data.results) {
          this.addLog(
            `${this.nameOf(r.playerId)} : ${OUTCOME_LABELS[r.outcome]} (${signed(r.payout)}).`,
            r.payout > 0 ? 'good' : r.payout < 0 ? 'bad' : 'info',
          );
        }
        break;
      case 'chat_message':
        this._chat.update((chat) => [...chat, message.data].slice(-CHAT_SIZE));
        break;
      case 'ack':
        this.settle(message.data.requestId);
        break;
      case 'error': {
        const { code, message: text, requestId } = message.data;
        if (requestId && this.pending.has(requestId)) {
          this.settle(requestId, new ServerError(code, text));
        } else {
          this.setError(code, messageFor(code, text));
        }
        break;
      }
      default:
        // Événement inconnu ou traité ailleurs : ignoré.
        break;
    }
  }

  /** Nom affiché d'un participant (le croupier, moi, ou un joueur de l'état reçu). */
  private nameOf(id: string): string {
    if (id === 'dealer') return 'Le croupier';
    const name = this._table()?.players.find((p) => p.id === id)?.name ?? 'Un joueur';
    return id === this._me()?.playerId ? `${name} (vous)` : name;
  }

  private addLog(text: string, tone: LogEntry['tone'] = 'info'): void {
    const entry: LogEntry = { id: ++this.logCounter, text, tone };
    this._log.update((log) => [...log, entry].slice(-LOG_SIZE));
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

  private clearTableState(): void {
    this._me.set(null);
    this._table.set(null);
    this._lastRound.set(null);
    this._log.set([]);
    this._chat.set([]);
  }

  /* -------------------------- Reconnexion automatique -------------------------- */

  /** Fermeture qui n'a pas été demandée : reconnexion si l'onglet avait une place. */
  private onUnexpectedClose(code: number): void {
    if (code === SESSION_REPLACED) {
      // Un autre onglet a repris cette place : celui-ci ne doit ni la reprendre, ni insister.
      clearSession();
      this.stopReconnecting();
      this.reset();
      this.setError('SESSION_REPLACED');
      return;
    }
    if (readSession() && (this.joined() || this._reconnecting())) {
      this.scheduleReconnect();
      return;
    }
    const wasJoined = this.joined();
    this.reset();
    if (wasJoined) this.setError('CONNECTION_LOST');
  }

  private scheduleReconnect(): void {
    this.clearRetryTimer();
    const attempt = this._reconnectAttempt();
    if (attempt >= MAX_RECONNECT_ATTEMPTS) {
      this.giveUp();
      return;
    }
    const delay = reconnectDelay(attempt);
    this._reconnecting.set(true);
    this._nextRetryAt.set(Date.now() + delay);
    this.retryTimer = setTimeout(() => void this.attemptReconnect(), delay);
  }

  private retryNow(): void {
    this.clearRetryTimer();
    void this.attemptReconnect();
  }

  private async attemptReconnect(): Promise<void> {
    this.retryTimer = null;
    this._nextRetryAt.set(null);
    const session = readSession();
    if (!session) {
      this.giveUp();
      return;
    }
    this._reconnectAttempt.update((n) => n + 1);
    try {
      // En cas d'échec, la fermeture du socket replanifie la tentative suivante.
      await this.connect();
    } catch {
      return;
    }
    try {
      await this.joinTable(session);
      this.stopReconnecting();
      this._lastError.set(null);
    } catch (error) {
      if (error instanceof ServerError) {
        // Le serveur refuse la reprise (place expirée et pseudo repris…) : inutile d'insister.
        this.stopReconnecting();
        this.disconnect();
        this.setError(error.code, `Impossible de reprendre votre place. ${messageFor(error.code, error.message)}`);
      } else {
        // Pas de réponse : on ferme, ce qui replanifie une tentative.
        this.socket?.close();
      }
    }
  }

  private giveUp(): void {
    this.stopReconnecting();
    this.reset();
    // La session d'onglet est gardée : « Réessayer » ou un rechargement pourront reprendre la place.
    this.setError('RECONNECT_FAILED');
  }

  private stopReconnecting(): void {
    this.clearRetryTimer();
    this._reconnecting.set(false);
    this._reconnectAttempt.set(0);
    this._nextRetryAt.set(null);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private setError(code: ClientErrorCode, message: string = messageFor(code)): void {
    this._lastError.set({ code, message });
  }

  private rejectPending(): void {
    for (const [requestId, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new ClientFailure('CONNECTION_LOST'));
      this.pending.delete(requestId);
    }
  }

  /** Plus de connexion utilisable : l'état local n'est plus valide, les demandes en cours échouent. */
  private reset(): void {
    this._status.set('disconnected');
    this.clearTableState();
    this.rejectPending();
  }
}
