import { TestBed } from '@angular/core/testing';
import type { Move, PlayerPublic, TableState } from '@blackjack/shared';
import { player, table } from '../../core/testing';
import { ActionBar } from './action-bar';
import { PlayerSeat } from './player-seat';
import { PlayingCard } from './playing-card';

const buttons = (el: HTMLElement) =>
  Object.fromEntries([...el.querySelectorAll('button')].map((b) => [b.textContent!.trim(), b.disabled]));

describe('ActionBar', () => {
  async function render(t: TableState, seat: PlayerPublic | null) {
    const fixture = TestBed.createComponent(ActionBar);
    fixture.componentRef.setInput('table', t);
    fixture.componentRef.setInput('seat', seat);
    await fixture.whenStable();
    return fixture;
  }

  const alice = player('a', 'Alice', { status: 'playing', bet: 50, balance: 950, hand: [
    { rank: '5', suit: 'hearts' }, { rank: '6', suit: 'clubs' },
  ] });

  it('active les boutons pendant mon tour, et émet le coup choisi', async () => {
    const fixture = await render(table([alice], { phase: 'player_turns', currentPlayerId: 'a' }), alice);
    const el = fixture.nativeElement as HTMLElement;
    expect(buttons(el)).toEqual({ Tirer: false, Rester: false, Doubler: false });

    const moves: Move[] = [];
    fixture.componentInstance.move.subscribe((m) => moves.push(m));
    (el.querySelectorAll('button')[1] as HTMLButtonElement).click();
    expect(moves).toEqual(['stand']);
  });

  it('désactive tout quand ce n’est pas mon tour', async () => {
    const fixture = await render(table([alice], { phase: 'player_turns', currentPlayerId: 'b' }), alice);
    expect(buttons(fixture.nativeElement)).toEqual({ Tirer: true, Rester: true, Doubler: true });
  });

  it('désactive tout pour un spectateur (pas de siège)', async () => {
    const fixture = await render(table([alice], { phase: 'player_turns', currentPlayerId: 'a' }), null);
    expect(buttons(fixture.nativeElement)).toEqual({ Tirer: true, Rester: true, Doubler: true });
  });

  it('grise « Doubler » après deux cartes ou si le solde ne suffit pas', async () => {
    const three = { ...alice, hand: [...alice.hand, { rank: '2' as const, suit: 'spades' as const }] };
    let fixture = await render(table([three], { phase: 'player_turns', currentPlayerId: 'a' }), three);
    expect(buttons(fixture.nativeElement)['Doubler']).toBe(true);

    const poor = { ...alice, balance: 10 };
    fixture = await render(table([poor], { phase: 'player_turns', currentPlayerId: 'a' }), poor);
    expect(buttons(fixture.nativeElement)).toEqual({ Tirer: false, Rester: false, Doubler: true });
  });
});

describe('PlayingCard', () => {
  it('affiche une carte visible, ou un dos de carte si elle est cachée', async () => {
    const fixture = TestBed.createComponent(PlayingCard);
    fixture.componentRef.setInput('card', { rank: 'K', suit: 'hearts' });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('K');
    expect(el.textContent).toContain('♥');
    expect(el.querySelector('.card')?.classList).toContain('red');

    fixture.componentRef.setInput('card', { hidden: true });
    await fixture.whenStable();
    expect(el.querySelector('.card.back')).not.toBeNull();
    expect(el.textContent?.trim()).toBe('');
  });
});

describe('PlayerSeat', () => {
  async function render(p: PlayerPublic, inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(PlayerSeat);
    fixture.componentRef.setInput('player', p);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('affiche les valeurs envoyées par le serveur, sans les recalculer', async () => {
    // handValue volontairement « faux » : le siège affiche ce que dit le serveur.
    const el = await render(player('a', 'Alice', {
      hand: [{ rank: 'A', suit: 'spades' }, { rank: 'K', suit: 'hearts' }], handValue: 99, bet: 50, balance: 950,
    }), { isMe: true });
    expect(el.querySelector('.hand-value')?.textContent).toBe('99');
    expect(el.textContent).toContain('(vous)');
    expect(el.textContent).toContain('950');
  });

  it('montre la connexion du joueur', async () => {
    let el = await render(player('a', 'Alice'));
    expect(el.querySelector('.presence.online')).not.toBeNull();
    el = await render(player('a', 'Alice', { connected: false }));
    expect(el.querySelector('.presence.online')).toBeNull();
    expect(el.textContent).toContain('déconnecté');
  });

  it('affiche le résultat de la manche', async () => {
    const el = await render(player('a', 'Alice'), { result: { outcome: 'blackjack', payout: 75 } });
    expect(el.querySelector('.seat-result')?.textContent?.trim()).toBe('blackjack +75');
  });
});

describe('BetPanel (cas limite : mise supérieure au solde)', () => {
  it('désactive les jetons et le bouton au-delà du solde ; le serveur reste juge', async () => {
    const { BetPanel } = await import('./bet-panel');
    const fixture = TestBed.createComponent(BetPanel);
    fixture.componentRef.setInput('balance', 40);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const chips = Object.fromEntries([...el.querySelectorAll('.chip')].map((b) => [b.textContent!.trim(), (b as HTMLButtonElement).disabled]));
    expect(chips).toEqual({ '10': false, '25': false, '50': true, '100': true, '500': true });

    const input = el.querySelector('input') as HTMLInputElement;
    input.value = '45';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect((el.querySelector('button.primary') as HTMLButtonElement).disabled).toBe(true);

    input.value = '40';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect((el.querySelector('button.primary') as HTMLButtonElement).disabled).toBe(false);
  });
});
