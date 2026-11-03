/**
 * Salles : association table → connexions, pour diffuser un message
 * uniquement aux membres d'une table (ce que Socket.IO appelle des « rooms »).
 *
 * Générique et sans dépendance à `ws`, pour être testable unitairement.
 */
export class Rooms<C> {
  private readonly rooms = new Map<string, Set<C>>();

  join(roomId: string, client: C): void {
    let members = this.rooms.get(roomId);
    if (!members) {
      members = new Set();
      this.rooms.set(roomId, members);
    }
    members.add(client);
  }

  leave(roomId: string, client: C): void {
    const members = this.rooms.get(roomId);
    if (!members) return;
    members.delete(client);
    if (members.size === 0) this.rooms.delete(roomId);
  }

  /** Copie des membres : on peut quitter la salle pendant qu'on l'itère. */
  members(roomId: string): C[] {
    return [...(this.rooms.get(roomId) ?? [])];
  }
}
