import { TableGame } from './table-game.js';

/**
 * Fabrique des parties, injectée dans la gateway. Par défaut, un sabot mélangé ;
 * les tests e2e la remplacent (`overrideProvider`) pour imposer les cartes et
 * jouer des scénarios déterministes.
 */
export type TableGameFactory = (tableId: string) => TableGame;

export const TABLE_GAME_FACTORY = Symbol('TABLE_GAME_FACTORY');

export const defaultTableGameFactory: TableGameFactory = (tableId) => new TableGame(tableId);
