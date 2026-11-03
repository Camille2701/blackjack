import { TestBed } from '@angular/core/testing';
import { FakeSocket } from '../../core/testing';
import { SOCKET_FACTORY } from '../../core/websocket.service';
import { JoinTable } from './join-table';

describe('JoinTable (cas limites : refus du serveur)', () => {
  let socket: FakeSocket;

  beforeEach(() => {
    sessionStorage.clear();
    socket = new FakeSocket();
    TestBed.configureTestingModule({ providers: [{ provide: SOCKET_FACTORY, useValue: () => socket }] });
  });
  afterEach(() => sessionStorage.clear());

  async function submitAndRefuse(code: string, message: string) {
    const fixture = TestBed.createComponent(JoinTable);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const name = el.querySelector('input[formControlName="playerName"]') as HTMLInputElement;
    name.value = 'Alice';
    name.dispatchEvent(new Event('input'));
    (el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
    socket.open();
    // Laisse le composant envoyer join_table après l'ouverture de la connexion.
    for (let i = 0; i < 10 && socket.sent.length === 0; i++) await new Promise((r) => setTimeout(r));
    expect(socket.sent.at(-1)?.event).toBe('join_table');
    socket.receive({ event: 'error', data: { code: code as never, message, requestId: socket.sent.at(-1)!.data.requestId } });
    for (let i = 0; i < 10 && !el.querySelector('[role="alert"]'); i++) {
      await new Promise((r) => setTimeout(r));
      await fixture.whenStable();
    }
    return el.querySelector('[role="alert"]')?.textContent?.trim();
  }

  it('table pleine : message lisible qui propose le mode spectateur', async () => {
    expect(await submitAndRefuse('TABLE_FULL', 'La table est complète.')).toBe(
      'La table est complète : rejoignez-la en spectateur ou choisissez-en une autre.',
    );
  });

  it('pseudo déjà pris : message lisible', async () => {
    expect(await submitAndRefuse('NAME_TAKEN', 'pris')).toContain('pseudo est déjà pris');
  });
});
