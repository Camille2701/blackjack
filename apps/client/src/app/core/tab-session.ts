import type { Role } from '@blackjack/shared';

/*
 * Session de l'onglet, dans `sessionStorage` : propre à chaque onglet et
 * conservée au rechargement de la page.
 *
 * Surtout pas `localStorage`, partagé entre les onglets : un 2ᵉ onglet qui
 * rejoint la même table enverrait le jeton du 1ᵉʳ et prendrait sa place.
 *
 * Le stockage peut être indisponible (navigation privée stricte, stockage
 * bloqué) : on s'en passe alors, sans reprise automatique.
 */

export interface TabSession {
  tableId: string;
  playerName: string;
  role: Role;
  /** Jeton reçu dans `welcome`, renvoyé pour reprendre sa place. */
  playerToken?: string;
}

const KEY = 'blackjack.session';

export function readSession(): TabSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<TabSession>;
    if (typeof value.tableId !== 'string' || typeof value.playerName !== 'string') return null;
    if (value.role !== 'player' && value.role !== 'spectator') return null;
    return {
      tableId: value.tableId,
      playerName: value.playerName,
      role: value.role,
      playerToken: typeof value.playerToken === 'string' ? value.playerToken : undefined,
    };
  } catch {
    return null;
  }
}

export function writeSession(session: TabSession): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // Stockage indisponible : pas de reprise automatique, sans gravité.
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // idem
  }
}
