import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import { WebSocket } from 'ws';
import type { ClientData, ErrorCode, ServerMessage } from '@blackjack/shared';
import {
  INVALID_MESSAGE_EVENT,
  type InvalidMessageData,
} from '../network/client-message-parser.js';
import { TableRegistry, type Member } from '../tables/table-registry.js';

/**
 * Gateway WebSocket du jeu (WebSocket natif via WsAdapter, chemin `/ws`).
 *
 * Elle ne fait que : recevoir des messages déjà validés par Zod (voir
 * `clientMessageParser`), appeler la logique, puis répondre.
 * Chaque demande reçoit un `ack` ou un `error` portant le même `requestId`.
 */
@WebSocketGateway({ path: '/ws' })
export class GameGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(GameGateway.name);
  private readonly tables = new TableRegistry();
  /** Membre (joueur ou spectateur) associé à chaque connexion ayant rejoint une table. */
  private readonly sessions = new Map<WebSocket, Member>();

  handleConnection(): void {
    this.logger.log('Nouvelle connexion WebSocket');
  }

  handleDisconnect(client: WebSocket): void {
    const member = this.sessions.get(client);
    if (member) {
      // Sans reconnexion pour l'instant (étape 6) : la place est libérée.
      this.tables.leave(member);
      this.sessions.delete(client);
      this.logger.log(`${member.name} a quitté la table ${member.tableId} (déconnexion)`);
    }
  }

  @SubscribeMessage(INVALID_MESSAGE_EVENT)
  onInvalidMessage(@ConnectedSocket() client: WebSocket, @MessageBody() data: InvalidMessageData): void {
    this.sendError(client, 'INVALID_MESSAGE', `Message invalide : ${data.reason}`, data.requestId);
  }

  @SubscribeMessage('join_table')
  onJoinTable(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'join_table'>): void {
    if (this.sessions.has(client)) {
      return this.sendError(client, 'ALREADY_IN_TABLE', 'Vous êtes déjà à une table.', data.requestId);
    }

    const result = this.tables.join({
      tableId: data.tableId,
      playerName: data.playerName,
      role: data.role,
    });
    if (!result.ok) {
      return this.sendError(client, result.code, result.message, data.requestId);
    }

    const { member } = result;
    this.sessions.set(client, member);
    this.logger.log(`${member.name} (${member.role}) a rejoint la table ${member.tableId}`);

    this.send(client, {
      event: 'welcome',
      data: { playerId: member.id, playerToken: member.token, role: member.role },
    });
    this.send(client, { event: 'table_state', data: this.tables.snapshot(member.tableId) });
    this.send(client, { event: 'ack', data: { requestId: data.requestId } });
  }

  @SubscribeMessage('leave_table')
  onLeaveTable(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'leave_table'>): void {
    const member = this.sessions.get(client);
    if (!member) {
      return this.sendError(client, 'NOT_IN_TABLE', "Vous n'êtes à aucune table.", data.requestId);
    }
    this.tables.leave(member);
    this.sessions.delete(client);
    this.send(client, { event: 'ack', data: { requestId: data.requestId } });
  }

  @SubscribeMessage('place_bet')
  onPlaceBet(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'place_bet'>): void {
    this.rejectGameAction(client, data.requestId);
  }

  @SubscribeMessage('player_action')
  onPlayerAction(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'player_action'>): void {
    this.rejectGameAction(client, data.requestId);
  }

  /**
   * Vérifications communes aux actions de jeu. Tant que la boucle de jeu
   * (étape 7) n'existe pas, la table reste en phase `waiting` : toute action
   * de jeu d'un joueur assis est donc refusée avec `INVALID_PHASE`.
   */
  private rejectGameAction(client: WebSocket, requestId: string): void {
    const member = this.sessions.get(client);
    if (!member) {
      return this.sendError(client, 'NOT_IN_TABLE', "Vous n'êtes à aucune table.", requestId);
    }
    if (member.role === 'spectator') {
      return this.sendError(client, 'SPECTATOR_FORBIDDEN', 'Un spectateur ne peut pas jouer.', requestId);
    }
    const { phase } = this.tables.snapshot(member.tableId);
    this.sendError(client, 'INVALID_PHASE', `Action impossible pendant la phase « ${phase} ».`, requestId);
  }

  private sendError(client: WebSocket, code: ErrorCode, message: string, requestId?: string): void {
    this.send(client, { event: 'error', data: { code, message, requestId } });
  }

  /** Envoi typé : seul un `ServerMessage` du protocole partagé peut partir. */
  private send(client: WebSocket, message: ServerMessage): void {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(message));
    }
  }
}
