import { Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
} from '@nestjs/websockets';
import { WebSocket } from 'ws';
import type { ClientData, ErrorCode, ServerMessage } from '@blackjack/shared';
import {
  INVALID_MESSAGE_EVENT,
  type InvalidMessageData,
} from '../network/client-message-parser.js';
import { Heartbeat } from '../network/heartbeat.js';
import { TableManager, type OpResult } from '../network/table-manager.js';

/** Code de fermeture envoyé à une connexion remplacée par une reconnexion. */
const SESSION_REPLACED = 4000;

/**
 * Gateway WebSocket du jeu (WebSocket natif via WsAdapter, chemin `/ws`).
 *
 * Elle ne fait que : recevoir des messages déjà validés par Zod (voir
 * `clientMessageParser`), appeler la couche réseau / la logique de jeu, et
 * répondre `ack` ou `error` avec le `requestId` de la demande.
 */
@WebSocketGateway({ path: '/ws' })
export class GameGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  private readonly logger = new Logger(GameGateway.name);
  private readonly heartbeat = new Heartbeat<WebSocket>();
  private readonly tables = new TableManager<WebSocket>({
    send: (conn, message) => this.send(conn, message),
    close: (conn) => conn.close(SESSION_REPLACED, 'Session reprise depuis une autre connexion'),
  });

  afterInit(): void {
    this.heartbeat.start();
  }

  onModuleDestroy(): void {
    this.heartbeat.stop();
    this.tables.dispose();
  }

  handleConnection(client: WebSocket): void {
    this.heartbeat.track(client);
    this.logger.log(`Connexion ouverte (${this.heartbeat.size} active(s))`);
  }

  handleDisconnect(client: WebSocket): void {
    this.heartbeat.untrack(client);
    this.tables.disconnect(client);
    this.logger.log(`Connexion fermée (${this.heartbeat.size} active(s))`);
  }

  @SubscribeMessage(INVALID_MESSAGE_EVENT)
  onInvalidMessage(@ConnectedSocket() client: WebSocket, @MessageBody() data: InvalidMessageData): void {
    this.sendError(client, 'INVALID_MESSAGE', `Message invalide : ${data.reason}`, data.requestId);
  }

  @SubscribeMessage('join_table')
  onJoinTable(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'join_table'>): void {
    const { requestId, ...request } = data;
    this.reply(client, requestId, this.tables.join(client, request));
  }

  @SubscribeMessage('leave_table')
  onLeaveTable(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'leave_table'>): void {
    this.reply(client, data.requestId, this.tables.leave(client));
  }

  @SubscribeMessage('place_bet')
  onPlaceBet(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'place_bet'>): void {
    this.reply(client, data.requestId, this.tables.placeBet(client, data.amount));
  }

  @SubscribeMessage('player_action')
  onPlayerAction(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'player_action'>): void {
    this.reply(client, data.requestId, this.tables.act(client, data.move));
  }

  @SubscribeMessage('send_chat')
  onSendChat(@ConnectedSocket() client: WebSocket, @MessageBody() data: ClientData<'send_chat'>): void {
    this.reply(client, data.requestId, this.tables.chat(client, data.text));
  }

  /** Accusé de réception : `ack` si l'opération a réussi, `error` sinon, avec le même `requestId`. */
  private reply(client: WebSocket, requestId: string, result: OpResult): void {
    if (result.ok) this.send(client, { event: 'ack', data: { requestId } });
    else this.sendError(client, result.code, result.message, requestId);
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
