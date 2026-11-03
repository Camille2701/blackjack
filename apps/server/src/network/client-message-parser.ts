import type { INestApplicationContext } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import { parseClientMessage, type ClientMessage } from '@blackjack/shared';

/**
 * Nom d'événement interne vers lequel sont aiguillés les messages invalides.
 *
 * Par défaut, WsAdapter ignore silencieusement le JSON invalide et les
 * événements inconnus. On le remplace par notre propre parseur : tout message
 * qui ne respecte pas `ClientMessageSchema` est redirigé vers cet événement,
 * pour que la gateway puisse répondre `error` / `INVALID_MESSAGE`.
 *
 * Un client ne peut pas usurper cet événement : il ne fait pas partie de
 * `ClientMessageSchema`, donc un message qui le porte est lui-même invalide.
 */
export const INVALID_MESSAGE_EVENT = '__invalid_message__';

export interface InvalidMessageData {
  reason: string;
  /** `requestId` récupéré dans le message brut s'il était lisible, pour l'écho dans `error`. */
  requestId?: string;
}

type RawWsData = string | Buffer | ArrayBuffer | Buffer[];

export type ParsedFrame =
  | ClientMessage
  | { event: typeof INVALID_MESSAGE_EVENT; data: InvalidMessageData };

function rawToString(raw: RawWsData): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  return raw.toString('utf8');
}

/** Tente de récupérer un `requestId` plausible dans un message refusé. */
function extractRequestId(text: string): string | undefined {
  try {
    const json: unknown = JSON.parse(text);
    if (typeof json !== 'object' || json === null) return undefined;
    const data = (json as { data?: unknown }).data;
    if (typeof data !== 'object' || data === null) return undefined;
    const requestId = (data as { requestId?: unknown }).requestId;
    return typeof requestId === 'string' && requestId.length >= 1 && requestId.length <= 64
      ? requestId
      : undefined;
  } catch {
    return undefined;
  }
}

/** Parseur branché sur WsAdapter : valide chaque frame avec Zod via `parseClientMessage`. */
export function clientMessageParser(raw: RawWsData): ParsedFrame {
  const text = rawToString(raw);
  const result = parseClientMessage(text);
  if (result.success) return result.message;
  return {
    event: INVALID_MESSAGE_EVENT,
    data: { reason: result.error, requestId: extractRequestId(text) },
  };
}

/** Crée l'adaptateur WebSocket natif utilisé par l'application (et par les tests e2e). */
export function createWsAdapter(app: INestApplicationContext): WsAdapter {
  return new WsAdapter(app, { messageParser: clientMessageParser });
}
