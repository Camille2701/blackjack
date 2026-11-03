import { Heartbeat, type HeartbeatSocket } from './heartbeat.js';

class FakeSocket implements HeartbeatSocket {
  pings = 0;
  terminated = false;
  private onPong: (() => void) | null = null;
  constructor(private readonly answers: boolean) {}
  ping(): void {
    this.pings++;
    if (this.answers) this.onPong?.();
  }
  terminate(): void {
    this.terminated = true;
  }
  on(_event: 'pong', listener: () => void): void {
    this.onPong = listener;
  }
}

describe('Heartbeat', () => {
  afterEach(() => vi.useRealTimers());

  it('ferme une connexion qui ne répond pas au ping, garde celle qui répond', () => {
    const heartbeat = new Heartbeat<FakeSocket>(1000);
    const alive = new FakeSocket(true);
    const dead = new FakeSocket(false);
    heartbeat.track(alive);
    heartbeat.track(dead);

    heartbeat.check(); // 1er passage : ping à tout le monde
    expect([alive.pings, dead.pings]).toEqual([1, 1]);
    expect(dead.terminated).toBe(false);

    heartbeat.check(); // 2e passage : pas de pong → fermée
    expect(dead.terminated).toBe(true);
    expect(alive.terminated).toBe(false);
    expect(alive.pings).toBe(2);
    expect(heartbeat.size).toBe(1);
  });

  it('tourne sur un intervalle et s’arrête proprement', () => {
    vi.useFakeTimers();
    const heartbeat = new Heartbeat<FakeSocket>(1000);
    const dead = new FakeSocket(false);
    heartbeat.track(dead);
    heartbeat.start();
    vi.advanceTimersByTime(2000);
    expect(dead.terminated).toBe(true);

    const other = new FakeSocket(false);
    heartbeat.track(other);
    heartbeat.stop();
    vi.advanceTimersByTime(5000);
    expect(other.pings).toBe(0);
  });

  it('ignore une connexion retirée', () => {
    const heartbeat = new Heartbeat<FakeSocket>(1000);
    const socket = new FakeSocket(false);
    heartbeat.track(socket);
    heartbeat.untrack(socket);
    heartbeat.check();
    heartbeat.check();
    expect(socket.pings).toBe(0);
    expect(socket.terminated).toBe(false);
  });
});
