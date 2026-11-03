import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { SOCKET_FACTORY } from './core/websocket.service';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      // Aucune vraie connexion pendant les tests.
      providers: [{ provide: SOCKET_FACTORY, useValue: () => { throw new Error('pas de réseau en test'); } }],
    }).compileComponents();
  });

  it('affiche le formulaire pour rejoindre une table tant qu’on n’a rien rejoint', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Rejoindre une table');
    expect(el.querySelector('app-table-view')).toBeNull();
  });
});
