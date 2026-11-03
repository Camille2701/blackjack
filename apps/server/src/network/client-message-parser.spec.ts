import { clientMessageParser, INVALID_MESSAGE_EVENT } from './client-message-parser.js';

describe('clientMessageParser', () => {
  it('laisse passer un message valide', () => {
    const raw = Buffer.from(JSON.stringify({ event: 'place_bet', data: { requestId: 'r1', amount: 50 } }));
    expect(clientMessageParser(raw)).toEqual({ event: 'place_bet', data: { requestId: 'r1', amount: 50 } });
  });

  it('redirige le JSON invalide vers INVALID_MESSAGE_EVENT', () => {
    const parsed = clientMessageParser('pas du json');
    expect(parsed.event).toBe(INVALID_MESSAGE_EVENT);
    expect(parsed.data).toMatchObject({ requestId: undefined });
  });

  it('reprend le requestId d’un message qui ne respecte pas le schéma', () => {
    const parsed = clientMessageParser(JSON.stringify({ event: 'place_bet', data: { requestId: 'r2', amount: 5 } }));
    expect(parsed).toMatchObject({ event: INVALID_MESSAGE_EVENT, data: { requestId: 'r2' } });
  });

  it('refuse un client qui envoie lui-même l’événement interne', () => {
    const parsed = clientMessageParser(JSON.stringify({ event: INVALID_MESSAGE_EVENT, data: { reason: 'x' } }));
    expect(parsed.event).toBe(INVALID_MESSAGE_EVENT);
    expect((parsed.data as { reason: string }).reason).not.toBe('x');
  });
});
