// Point d'entrée de @blackjack/shared.
// - rules.ts : GAME_RULES, sans dépendance (utilisable par le client).
// - protocol.ts : schémas Zod, types déduits et helpers de validation (serveur).
//
// GAME_RULES est exporté nommément depuis rules.ts : protocol.ts le réexporte
// aussi, et sans cet export explicite le bundler, voyant deux chemins possibles,
// garderait protocol.ts (et donc Zod) dans le bundle client.
export { GAME_RULES } from './rules.js';
export * from './protocol.js';
