import { z } from "zod";

/* =========================================================================
 * Protocole WebSocket du blackjack
 *
 * Format imposé par le WsAdapter de NestJS : { "event": string, "data": object }
 * - Client -> serveur : ClientMessageSchema (validé côté serveur, toujours)
 * - Serveur -> client : ServerMessageSchema (validable côté client)
 *
 * Les demandes du client portent un `requestId` : le serveur répond par un
 * `ack` (succès) ou un `error` qui reprend ce `requestId`.
 *
 * Heartbeat : géré avec les frames ping/pong natives du protocole WebSocket
 * (le navigateur y répond automatiquement), donc aucun message applicatif ici.
 * ========================================================================= */

/* ----------------------------- Règles du jeu ----------------------------- */

export const GAME_RULES = {
  MAX_PLAYERS_PER_TABLE: 5,
  STARTING_BALANCE: 1000,
  MIN_BET: 10,
  MAX_BET: 500,
  DEALER_STANDS_ON: 17,
  BLACKJACK_PAYOUT: 1.5, // un blackjack paie 3:2
  BETTING_DURATION_MS: 15_000,
  TURN_DURATION_MS: 20_000,
  RESULTS_DURATION_MS: 5_000,
  CHAT_MAX_LENGTH: 300,
} as const;

/* -------------------------------- Cartes -------------------------------- */

export const SuitSchema = z.enum(["hearts", "diamonds", "clubs", "spades"]);
export const RankSchema = z.enum([
  "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
]);

export const CardSchema = z.object({
  suit: SuitSchema,
  rank: RankSchema,
});

/** Carte face cachée : le client ne reçoit jamais sa valeur. */
export const HiddenCardSchema = z.object({
  hidden: z.literal(true),
});

export const VisibleOrHiddenCardSchema = z.union([CardSchema, HiddenCardSchema]);

/* ------------------------------ État de table ------------------------------ */

export const PhaseSchema = z.enum([
  "waiting",      // en attente de joueurs
  "betting",      // mises
  "dealing",      // distribution
  "player_turns", // tour des joueurs
  "dealer_turn",  // tour du croupier
  "results",      // résultats de la manche
]);

export const RoleSchema = z.enum(["player", "spectator"]);

export const PlayerStatusSchema = z.enum([
  "waiting",   // assis, ne joue pas cette manche
  "betting",   // doit encore miser
  "ready",     // a misé
  "playing",   // c'est (ou ce sera) son tour
  "stood",     // a terminé son tour
  "busted",    // a dépassé 21
  "blackjack", // blackjack naturel
]);

export const PlayerPublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  balance: z.number().int().nonnegative(),
  bet: z.number().int().nonnegative(),
  hand: z.array(CardSchema),
  handValue: z.number().int().nonnegative(),
  status: PlayerStatusSchema,
  connected: z.boolean(),
});

export const TableStateSchema = z.object({
  tableId: z.string(),
  phase: PhaseSchema,
  players: z.array(PlayerPublicSchema),
  spectatorCount: z.number().int().nonnegative(),
  dealerHand: z.array(VisibleOrHiddenCardSchema),
  /** Valeur des cartes visibles du croupier uniquement. */
  dealerVisibleValue: z.number().int().nonnegative(),
  currentPlayerId: z.string().nullable(),
  /** Timestamp (ms) de fin de la phase ou du tour en cours, pour le chrono. */
  endsAt: z.number().int().nullable(),
});

/* ------------------------- Messages client -> serveur ------------------------- */

const RequestIdSchema = z.string().min(1).max(64);

const PlayerNameSchema = z.string().trim().min(2).max(20);

export const JoinTableMessageSchema = z.object({
  event: z.literal("join_table"),
  data: z.object({
    requestId: RequestIdSchema,
    tableId: z.string().min(1).max(32),
    playerName: PlayerNameSchema,
    role: RoleSchema,
    /** Jeton reçu dans `welcome`, renvoyé pour reprendre sa place après une déconnexion. */
    playerToken: z.string().optional(),
  }),
});

export const LeaveTableMessageSchema = z.object({
  event: z.literal("leave_table"),
  data: z.object({
    requestId: RequestIdSchema,
  }),
});

export const PlaceBetMessageSchema = z.object({
  event: z.literal("place_bet"),
  data: z.object({
    requestId: RequestIdSchema,
    amount: z.number().int().min(GAME_RULES.MIN_BET).max(GAME_RULES.MAX_BET),
  }),
});

export const MoveSchema = z.enum(["hit", "stand", "double"]);

export const PlayerActionMessageSchema = z.object({
  event: z.literal("player_action"),
  data: z.object({
    requestId: RequestIdSchema,
    move: MoveSchema,
  }),
});

export const SendChatMessageSchema = z.object({
  event: z.literal("send_chat"),
  data: z.object({
    requestId: RequestIdSchema,
    text: z.string().trim().min(1).max(GAME_RULES.CHAT_MAX_LENGTH),
  }),
});

export const ClientMessageSchema = z.discriminatedUnion("event", [
  JoinTableMessageSchema,
  LeaveTableMessageSchema,
  PlaceBetMessageSchema,
  PlayerActionMessageSchema,
  SendChatMessageSchema,
]);

/* ------------------------- Messages serveur -> client ------------------------- */

export const ErrorCodeSchema = z.enum([
  "INVALID_MESSAGE",      // JSON invalide ou schéma Zod non respecté
  "NOT_IN_TABLE",         // action sans avoir rejoint une table
  "ALREADY_IN_TABLE",
  "TABLE_FULL",
  "NAME_TAKEN",
  "INVALID_PHASE",        // action impossible dans la phase actuelle
  "NOT_YOUR_TURN",
  "INSUFFICIENT_BALANCE",
  "INVALID_ACTION",       // action impossible dans l'état actuel (miser deux fois, doubler après 2 cartes…)
  "SPECTATOR_FORBIDDEN",  // un spectateur tente de jouer
  "INVALID_TOKEN",
]);

export const WelcomeMessageSchema = z.object({
  event: z.literal("welcome"),
  data: z.object({
    playerId: z.string(),
    /** À stocker côté client (localStorage) pour la reconnexion. */
    playerToken: z.string(),
    role: RoleSchema,
  }),
});

export const TableStateMessageSchema = z.object({
  event: z.literal("table_state"),
  data: TableStateSchema,
});

export const PlayerJoinedMessageSchema = z.object({
  event: z.literal("player_joined"),
  data: z.object({ player: PlayerPublicSchema }),
});

export const PlayerLeftMessageSchema = z.object({
  event: z.literal("player_left"),
  data: z.object({ playerId: z.string() }),
});

export const PlayerConnectionMessageSchema = z.object({
  event: z.literal("player_connection"),
  data: z.object({ playerId: z.string(), connected: z.boolean() }),
});

export const PhaseChangedMessageSchema = z.object({
  event: z.literal("phase_changed"),
  data: z.object({ phase: PhaseSchema, endsAt: z.number().int().nullable() }),
});

export const BetPlacedMessageSchema = z.object({
  event: z.literal("bet_placed"),
  data: z.object({ playerId: z.string(), amount: z.number().int(), balance: z.number().int() }),
});

export const CardDealtMessageSchema = z.object({
  event: z.literal("card_dealt"),
  data: z.object({
    /** Identifiant du joueur, ou "dealer" pour le croupier. */
    target: z.string(),
    card: VisibleOrHiddenCardSchema,
    handValue: z.number().int().nonnegative(),
  }),
});

export const DealerRevealMessageSchema = z.object({
  event: z.literal("dealer_reveal"),
  data: z.object({ card: CardSchema, handValue: z.number().int().nonnegative() }),
});

export const TurnChangedMessageSchema = z.object({
  event: z.literal("turn_changed"),
  data: z.object({ playerId: z.string(), endsAt: z.number().int() }),
});

export const OutcomeSchema = z.enum(["win", "lose", "push", "blackjack"]);

export const RoundResultMessageSchema = z.object({
  event: z.literal("round_result"),
  data: z.object({
    dealerValue: z.number().int().nonnegative(),
    results: z.array(
      z.object({
        playerId: z.string(),
        outcome: OutcomeSchema,
        payout: z.number().int(), // gain net (négatif si perte)
        balance: z.number().int().nonnegative(),
      }),
    ),
  }),
});

export const ChatMessageSchema = z.object({
  event: z.literal("chat_message"),
  data: z.object({
    from: z.object({ id: z.string(), name: z.string(), role: RoleSchema }),
    text: z.string(),
    sentAt: z.number().int(),
  }),
});

export const AckMessageSchema = z.object({
  event: z.literal("ack"),
  data: z.object({ requestId: RequestIdSchema }),
});

export const ErrorMessageSchema = z.object({
  event: z.literal("error"),
  data: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    /** Reprend le requestId de la demande refusée, si elle en avait un. */
    requestId: RequestIdSchema.optional(),
  }),
});

export const ServerMessageSchema = z.discriminatedUnion("event", [
  WelcomeMessageSchema,
  TableStateMessageSchema,
  PlayerJoinedMessageSchema,
  PlayerLeftMessageSchema,
  PlayerConnectionMessageSchema,
  PhaseChangedMessageSchema,
  BetPlacedMessageSchema,
  CardDealtMessageSchema,
  DealerRevealMessageSchema,
  TurnChangedMessageSchema,
  RoundResultMessageSchema,
  ChatMessageSchema,
  AckMessageSchema,
  ErrorMessageSchema,
]);

/* --------------------------------- Types --------------------------------- */

export type Suit = z.infer<typeof SuitSchema>;
export type Rank = z.infer<typeof RankSchema>;
export type Card = z.infer<typeof CardSchema>;
export type HiddenCard = z.infer<typeof HiddenCardSchema>;
export type VisibleOrHiddenCard = z.infer<typeof VisibleOrHiddenCardSchema>;
export type Phase = z.infer<typeof PhaseSchema>;
export type Role = z.infer<typeof RoleSchema>;
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;
export type PlayerPublic = z.infer<typeof PlayerPublicSchema>;
export type TableState = z.infer<typeof TableStateSchema>;
export type Move = z.infer<typeof MoveSchema>;
export type Outcome = z.infer<typeof OutcomeSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ClientEvent = ClientMessage["event"];
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type ServerEvent = ServerMessage["event"];

/** Données d'un message client à partir de son nom d'événement. */
export type ClientData<E extends ClientEvent> = Extract<ClientMessage, { event: E }>["data"];
/** Données d'un message serveur à partir de son nom d'événement. */
export type ServerData<E extends ServerEvent> = Extract<ServerMessage, { event: E }>["data"];

/* -------------------------------- Helpers -------------------------------- */

export type ParseResult<T> =
  | { success: true; message: T }
  | { success: false; error: string };

function parseRaw<T>(raw: string, schema: z.ZodType<T>): ParseResult<T> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { success: false, error: "JSON invalide" };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { success: true, message: result.data }
    : { success: false, error: result.error.message };
}

/** Valide un message texte reçu par le serveur. */
export const parseClientMessage = (raw: string) => parseRaw(raw, ClientMessageSchema);

/** Valide un message texte reçu par le client. */
export const parseServerMessage = (raw: string) => parseRaw(raw, ServerMessageSchema);
