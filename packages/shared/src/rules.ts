/*
 * Règles du jeu partagées par le serveur et le client.
 *
 * Volontairement sans import de Zod : le client peut importer GAME_RULES sans
 * embarquer la bibliothèque de validation dans son bundle.
 */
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
