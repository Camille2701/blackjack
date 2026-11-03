import type { ErrorCode } from '@blackjack/shared';

/** Erreurs propres au client (connexion), en plus des codes du protocole. */
export type ConnectionErrorCode =
  | 'CONNECTION_LOST'
  | 'SESSION_REPLACED'
  | 'TIMEOUT'
  | 'NOT_CONNECTED'
  | 'RECONNECT_FAILED';

export type ClientErrorCode = ErrorCode | ConnectionErrorCode;

/** Erreur côté client (connexion fermée, délai dépassé…), avec un code comme celles du serveur. */
export class ClientFailure extends Error {
  constructor(
    readonly code: ConnectionErrorCode,
    message: string = CONNECTION_MESSAGES[code],
  ) {
    super(message);
    this.name = 'ClientFailure';
  }
}

/**
 * Message lisible par code d'erreur du protocole. `null` : le message du
 * serveur est plus précis que tout libellé générique (on l'affiche tel quel).
 * Le type `Record<ErrorCode, …>` oblige à prévoir un libellé pour chaque
 * nouveau code ajouté au protocole.
 */
const SERVER_MESSAGES: Record<ErrorCode, string | null> = {
  INVALID_MESSAGE: 'Le serveur a refusé ce message : format invalide.',
  NOT_IN_TABLE: "Vous n'êtes assis à aucune table.",
  ALREADY_IN_TABLE: 'Vous êtes déjà à une table.',
  TABLE_FULL: 'La table est complète : rejoignez-la en spectateur ou choisissez-en une autre.',
  NAME_TAKEN: 'Ce pseudo est déjà pris à cette table : choisissez-en un autre.',
  INVALID_PHASE: "Ce n'est pas le moment : attendez la bonne phase de la manche.",
  NOT_YOUR_TURN: "Ce n'est pas votre tour.",
  INSUFFICIENT_BALANCE: null, // « Solde insuffisant pour cette mise / pour doubler »
  INVALID_ACTION: null, // « Vous avez déjà misé », « Trop de messages »…
  SPECTATOR_FORBIDDEN: 'Les spectateurs peuvent regarder et discuter, mais pas jouer.',
  INVALID_TOKEN: "Votre ancienne place n'est plus valable : rejoignez la table à nouveau.",
};

const CONNECTION_MESSAGES: Record<ConnectionErrorCode, string> = {
  CONNECTION_LOST: 'Connexion au serveur perdue.',
  SESSION_REPLACED: 'Votre place a été reprise depuis un autre onglet.',
  TIMEOUT: 'Le serveur ne répond pas : réessayez dans un instant.',
  NOT_CONNECTED: "Vous n'êtes pas connecté au serveur.",
  RECONNECT_FAILED: 'Reconnexion impossible : le serveur ne répond pas.',
};

/** Message lisible pour un code (serveur ou client), avec le message brut en repli. */
export function messageFor(code: ClientErrorCode, fallback?: string): string {
  if (code in CONNECTION_MESSAGES) return CONNECTION_MESSAGES[code as ConnectionErrorCode];
  return SERVER_MESSAGES[code as ErrorCode] ?? fallback ?? 'Action refusée par le serveur.';
}

/** Message lisible pour n'importe quelle erreur levée par le service WebSocket. */
export function describeError(error: unknown): string {
  if (error instanceof ClientFailure) return error.message;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return messageFor(error.code as ClientErrorCode, error instanceof Error ? error.message : undefined);
  }
  if (error instanceof Error && error.message) return error.message;
  return 'Une erreur inattendue est survenue.';
}
