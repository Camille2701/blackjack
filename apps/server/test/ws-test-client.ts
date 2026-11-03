import { parseServerMessage, type ServerMessage } from '@blackjack/shared';

/* Client WebSocket de test, partagé par les specs e2e. */

export type Msg<E extends ServerMessage['event']> = Extract<ServerMessage, { event: E }>;
export type TestClient = Awaited<ReturnType<typeof connect>>;

/** Client de test : file des messages serveur reçus, validés avec le schéma partagé. */
export async function connect(url: string) {
  const ws = new WebSocket(url);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  ws.addEventListener('message', (ev) => {
    const parsed = parseServerMessage(String(ev.data));
    if (!parsed.success) throw new Error(`Message serveur invalide : ${parsed.error}`);
    inbox.push(parsed.message);
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('connexion impossible')));
  });

  let counter = 0;
  const client = {
    ws,
    inbox,
    send: (msg: unknown) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
    /** Envoie une demande et renvoie son requestId. */
    request(event: string, data: Record<string, unknown> = {}): string {
      const requestId = `r${++counter}`;
      client.send({ event, data: { ...data, requestId } });
      return requestId;
    },
    async next(): Promise<ServerMessage> {
      while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
      return inbox.shift()!;
    },
    /** Consomme les messages jusqu'au premier `event` qui satisfait `match`. */
    async until<E extends ServerMessage['event']>(event: E, match: (m: Msg<E>) => boolean = () => true): Promise<Msg<E>> {
      for (;;) {
        const m = await client.next();
        if (m.event === event && match(m as Msg<E>)) return m as Msg<E>;
      }
    },
    /** Rejoint une table et renvoie le `welcome` reçu. */
    async join(tableId: string, playerName: string, role = 'player', playerToken?: string) {
      const requestId = client.request('join_table', { tableId, playerName, role, playerToken });
      const welcome = await client.until('welcome');
      await client.until('ack', (m) => m.data.requestId === requestId);
      return welcome.data;
    },
  };
  return client;
}
