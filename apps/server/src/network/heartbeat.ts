/**
 * Heartbeat avec les frames ping/pong natives du protocole WebSocket.
 *
 * À chaque passage, une connexion qui n'a pas répondu au ping précédent est
 * considérée comme morte et fermée brutalement (`terminate()`), ce qui
 * déclenche la déconnexion normale côté gateway. Les autres reçoivent un
 * nouveau ping ; le navigateur répond `pong` automatiquement, sans code client.
 */

export const HEARTBEAT_INTERVAL_MS = 15_000;

/** Ce dont le heartbeat a besoin d'une socket (`ws` le fournit). */
export interface HeartbeatSocket {
  ping(): void;
  terminate(): void;
  on(event: 'pong', listener: () => void): unknown;
}

export class Heartbeat<S extends HeartbeatSocket> {
  /** Vrai si la connexion a répondu depuis le dernier ping. */
  private readonly alive = new Map<S, boolean>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly intervalMs = HEARTBEAT_INTERVAL_MS) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.alive.clear();
  }

  track(socket: S): void {
    this.alive.set(socket, true);
    socket.on('pong', () => {
      if (this.alive.has(socket)) this.alive.set(socket, true);
    });
  }

  untrack(socket: S): void {
    this.alive.delete(socket);
  }

  get size(): number {
    return this.alive.size;
  }

  /** Un passage du heartbeat (appelé par le timer, public pour les tests). */
  check(): void {
    for (const [socket, alive] of this.alive) {
      if (!alive) {
        this.alive.delete(socket);
        socket.terminate();
        continue;
      }
      this.alive.set(socket, false);
      try {
        socket.ping();
      } catch {
        // Socket en cours de fermeture : le prochain passage la terminera.
      }
    }
  }
}
