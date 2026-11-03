import { TestBed } from '@angular/core/testing';
import { FakeSocket, player, table } from '../../core/testing';
import { SOCKET_FACTORY, WebSocketService } from '../../core/websocket.service';
import { ChatPanel } from './chat-panel';
import { TableView } from './table-view';

/** Service branché sur un faux socket, déjà à la table « main » sous le rôle demandé. */
async function joined(role: 'player' | 'spectator') {
  sessionStorage.clear();
  const socket = new FakeSocket();
  TestBed.configureTestingModule({ providers: [{ provide: SOCKET_FACTORY, useValue: () => socket }] });
  const ws = TestBed.inject(WebSocketService);
  const connected = ws.connect('ws://test/ws');
  socket.open();
  await connected;
  const join = ws.joinTable({ tableId: 'main', playerName: role === 'player' ? 'Alice' : 'Watcher', role });
  const id = role === 'player' ? 'a' : 'w';
  socket.receive({ event: 'welcome', data: { playerId: id, playerToken: 't', role } });
  socket.receive({
    event: 'table_state',
    data: table([player('a', 'Alice', { status: 'playing', hand: [{ rank: '9', suit: 'clubs' }, { rank: '7', suit: 'hearts' }] })], {
      phase: 'player_turns',
      currentPlayerId: 'a',
      dealerHand: [{ rank: '10', suit: 'spades' }, { hidden: true }],
      dealerVisibleValue: 10,
      spectatorCount: role === 'spectator' ? 1 : 0,
    }),
  });
  socket.ackLast();
  await join;
  return { socket, ws };
}

describe('Chat', () => {
  afterEach(() => sessionStorage.clear());

  it('le service accumule les messages, repart de l’historique à chaque welcome et vide en quittant', async () => {
    const { socket, ws } = await joined('player');
    const msg = (text: string) =>
      socket.receive({ event: 'chat_message', data: { from: { id: 'w', name: 'Watcher', role: 'spectator' }, text, sentAt: 0 } });
    msg('un');
    msg('deux');
    expect(ws.chat().map((m) => m.text)).toEqual(['un', 'deux']);

    socket.receive({ event: 'welcome', data: { playerId: 'a', playerToken: 't', role: 'player' } });
    msg('historique');
    expect(ws.chat().map((m) => m.text)).toEqual(['historique']);

    const left = ws.leaveTable();
    socket.ackLast();
    await left;
    expect(ws.chat()).toEqual([]);
  });

  it('le panneau envoie le message, affiche le compteur et le badge spectateur', async () => {
    const { socket } = await joined('player');
    const fixture = TestBed.createComponent(ChatPanel);
    fixture.componentRef.setInput('messages', [
      { from: { id: 'w', name: 'Watcher', role: 'spectator' }, text: '<b>salut</b>', sentAt: 0 },
    ]);
    fixture.componentRef.setInput('myId', 'a');
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    // Texte échappé : pas de HTML interprété.
    expect(el.querySelector('.chat-text')?.textContent).toBe('<b>salut</b>');
    expect(el.querySelector('.chat-text b')).toBeNull();
    expect(el.querySelector('.badge.spectator')).not.toBeNull();

    const input = el.querySelector('input') as HTMLInputElement;
    input.value = 'Bonne chance';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(el.textContent).toContain('12 / 300');

    (el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
    expect(socket.sent.at(-1)).toMatchObject({ event: 'send_chat', data: { text: 'Bonne chance' } });
  });
});

describe('Mode spectateur', () => {
  afterEach(() => sessionStorage.clear());

  it('voit la table (cartes, carte cachée, joueurs, chat) sans aucun contrôle de jeu', async () => {
    await joined('spectator');
    const fixture = TestBed.createComponent(TableView);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('Vous regardez en spectateur');
    expect(el.querySelector('app-player-seat')?.textContent).toContain('Alice');
    expect(el.querySelector('.dealer .card.back')).not.toBeNull();
    expect(el.querySelector('app-chat-panel')).not.toBeNull();
    expect(el.querySelector('app-action-bar')).toBeNull();
    expect(el.querySelector('app-bet-panel')).toBeNull();
  });

  it('un joueur dont c’est le tour voit la barre d’actions', async () => {
    await joined('player');
    const fixture = TestBed.createComponent(TableView);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-action-bar')).not.toBeNull();
    expect(el.textContent).not.toContain('Vous regardez en spectateur');
  });
});
