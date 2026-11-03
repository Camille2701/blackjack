import {
  GAME_RULES,
  type Card,
  type ErrorCode,
  type Move,
  type Phase,
  type PlayerPublic,
  type PlayerStatus,
  type ServerMessage,
  type TableState,
  type VisibleOrHiddenCard,
} from '@blackjack/shared';
import { Shoe } from './cards.js';
import { handValue, isBlackjack } from './hand.js';
import { dealerShouldHit, settle } from './rules.js';

/*
 * Machine à états d'une table de blackjack, en TypeScript pur.
 *
 * Aucune dépendance à NestJS, à WebSocket ni aux timers : l'horloge est
 * injectée, et c'est le code appelant qui planifie un réveil à `endsAt` puis
 * appelle `tick()`. Chaque opération renvoie la liste des messages à diffuser
 * à toute la table (ils sont tous publics : la carte cachée du croupier n'y
 * apparaît que sous la forme `{ hidden: true }` jusqu'à `dealer_reveal`).
 *
 * waiting → betting → dealing → player_turns → dealer_turn → results → betting…
 */

export type GameResult =
  | { ok: true; events: ServerMessage[] }
  | { ok: false; code: ErrorCode; message: string };

interface Seat {
  id: string;
  name: string;
  balance: number;
  bet: number;
  hand: Card[];
  status: PlayerStatus;
  connected: boolean;
  /** A misé et reçu des cartes pour la manche en cours. */
  inRound: boolean;
}

export interface TableGameOptions {
  now?: () => number;
  shoe?: Shoe;
}

const HIDDEN: VisibleOrHiddenCard = { hidden: true };

export class TableGame {
  private readonly now: () => number;
  private readonly shoe: Shoe;
  /** Sièges dans l'ordre d'arrivée, qui est aussi l'ordre des tours. */
  private readonly seats = new Map<string, Seat>();
  private _phase: Phase = 'waiting';
  private _endsAt: number | null = null;
  private dealer: Card[] = [];
  private holeRevealed = false;
  private currentPlayerId: string | null = null;
  /** Messages produits par l'opération en cours. */
  private events: ServerMessage[] = [];

  constructor(
    readonly tableId: string,
    options: TableGameOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.shoe = options.shoe ?? new Shoe();
  }

  get phase(): Phase {
    return this._phase;
  }

  /** Échéance de la phase ou du tour en cours : le code appelant doit appeler `tick()` à ce moment. */
  get endsAt(): number | null {
    return this._endsAt;
  }

  get playerCount(): number {
    return this.seats.size;
  }

  hasPlayer(playerId: string): boolean {
    return this.seats.has(playerId);
  }

  /* ------------------------------ Sièges ------------------------------ */

  addPlayer(id: string, name: string): GameResult {
    if (this.seats.size >= GAME_RULES.MAX_PLAYERS_PER_TABLE) {
      return { ok: false, code: 'TABLE_FULL', message: 'La table est complète.' };
    }
    return this.run(() => {
      const seat: Seat = {
        id,
        name,
        balance: GAME_RULES.STARTING_BALANCE,
        bet: 0,
        hand: [],
        // Arrivé pendant une manche : il attend la prochaine phase de mise.
        status: this._phase === 'betting' ? 'betting' : 'waiting',
        connected: true,
        inRound: false,
      };
      this.seats.set(id, seat);
      this.emit({ event: 'player_joined', data: { player: this.toPublic(seat) } });
      if (this._phase === 'waiting') this.startBetting();
    });
  }

  /** Départ définitif. Une mise engagée dans la manche en cours est perdue. */
  removePlayer(id: string): ServerMessage[] {
    const seat = this.seats.get(id);
    if (!seat) return [];
    return this.unwrap(
      this.run(() => {
        this.seats.delete(id);
        this.emit({ event: 'player_left', data: { playerId: id } });

        if (this.seats.size === 0 && (this._phase === 'betting' || this._phase === 'waiting')) {
          this.setPhase('waiting', null);
        } else if (this._phase === 'betting') {
          this.dealIfEveryoneReady();
        } else if (this._phase === 'player_turns' && this.currentPlayerId === id) {
          this.nextTurn();
        }
      }),
    );
  }

  /** Déconnexion ou reconnexion : le siège est conservé. */
  setConnected(id: string, connected: boolean): ServerMessage[] {
    const seat = this.seats.get(id);
    if (!seat || seat.connected === connected) return [];
    return this.unwrap(
      this.run(() => {
        seat.connected = connected;
        this.emit({ event: 'player_connection', data: { playerId: id, connected } });
        // Un joueur déconnecté ne bloque pas le début de la manche.
        if (!connected && this._phase === 'betting') this.dealIfEveryoneReady();
      }),
    );
  }

  /* ------------------------------ Actions ------------------------------ */

  placeBet(id: string, amount: number): GameResult {
    const seat = this.seats.get(id);
    if (!seat) return { ok: false, code: 'NOT_IN_TABLE', message: "Vous n'êtes pas assis à cette table." };
    if (this._phase !== 'betting') {
      return { ok: false, code: 'INVALID_PHASE', message: 'Les mises ne sont pas ouvertes.' };
    }
    if (seat.status !== 'betting') {
      return { ok: false, code: 'INVALID_ACTION', message: 'Vous avez déjà misé pour cette manche.' };
    }
    if (!Number.isInteger(amount) || amount < GAME_RULES.MIN_BET || amount > GAME_RULES.MAX_BET) {
      return {
        ok: false,
        code: 'INVALID_ACTION',
        message: `La mise doit être comprise entre ${GAME_RULES.MIN_BET} et ${GAME_RULES.MAX_BET}.`,
      };
    }
    if (amount > seat.balance) {
      return { ok: false, code: 'INSUFFICIENT_BALANCE', message: 'Solde insuffisant pour cette mise.' };
    }

    return this.run(() => {
      seat.balance -= amount;
      seat.bet = amount;
      seat.status = 'ready';
      this.emit({ event: 'bet_placed', data: { playerId: id, amount, balance: seat.balance } });
      this.dealIfEveryoneReady();
    });
  }

  act(id: string, move: Move): GameResult {
    const seat = this.seats.get(id);
    if (!seat) return { ok: false, code: 'NOT_IN_TABLE', message: "Vous n'êtes pas assis à cette table." };
    if (this._phase !== 'player_turns') {
      return { ok: false, code: 'INVALID_PHASE', message: "Ce n'est pas le moment de jouer." };
    }
    if (this.currentPlayerId !== id) {
      return { ok: false, code: 'NOT_YOUR_TURN', message: "Ce n'est pas votre tour." };
    }

    if (move === 'double') {
      if (seat.hand.length !== 2) {
        return { ok: false, code: 'INVALID_ACTION', message: 'On ne peut doubler que sur les deux premières cartes.' };
      }
      if (seat.balance < seat.bet) {
        return { ok: false, code: 'INSUFFICIENT_BALANCE', message: 'Solde insuffisant pour doubler.' };
      }
    }

    return this.run(() => {
      switch (move) {
        case 'stand':
          seat.status = 'stood';
          break;
        case 'hit':
          this.dealTo(seat);
          break;
        case 'double':
          seat.balance -= seat.bet;
          seat.bet *= 2;
          this.emit({ event: 'bet_placed', data: { playerId: id, amount: seat.bet, balance: seat.balance } });
          this.dealTo(seat);
          // Après un double, une seule carte : le tour se termine.
          if (seat.status === 'playing') seat.status = 'stood';
          break;
      }
      if (seat.status !== 'playing') this.nextTurn();
    });
  }

  /** À appeler quand `endsAt` est atteint : fait avancer la phase en cours. */
  tick(): ServerMessage[] {
    if (this._endsAt === null || this.now() < this._endsAt) return [];
    return this.unwrap(
      this.run(() => {
        switch (this._phase) {
          case 'betting':
            // Seuls ceux qui ont misé jouent ; sans aucune mise, on rouvre les mises.
            if (this.readySeats().length > 0) this.deal();
            else this.startBetting();
            break;
          case 'player_turns': {
            // Joueur inactif ou déconnecté : il reste automatiquement.
            const seat = this.currentPlayerId ? this.seats.get(this.currentPlayerId) : undefined;
            if (seat) seat.status = 'stood';
            this.nextTurn();
            break;
          }
          case 'results':
            this.startBetting();
            break;
          default:
            break;
        }
      }),
    );
  }

  /* ------------------------------ État public ------------------------------ */

  snapshot(spectatorCount = 0): TableState {
    const dealerHand = this.publicDealerHand();
    return {
      tableId: this.tableId,
      phase: this._phase,
      players: [...this.seats.values()].map((s) => this.toPublic(s)),
      spectatorCount,
      dealerHand,
      dealerVisibleValue: this.visibleDealerValue(),
      currentPlayerId: this.currentPlayerId,
      endsAt: this._endsAt,
    };
  }

  /* ------------------------------ Déroulement ------------------------------ */

  private startBetting(): void {
    this.dealer = [];
    this.holeRevealed = false;
    this.currentPlayerId = null;
    for (const seat of this.seats.values()) {
      seat.bet = 0;
      seat.hand = [];
      seat.inRound = false;
      seat.status = 'betting';
    }
    if (this.seats.size === 0) this.setPhase('waiting', null);
    else this.setPhase('betting', this.now() + GAME_RULES.BETTING_DURATION_MS);
  }

  /** Lance la distribution si tous les joueurs connectés ont misé. */
  private dealIfEveryoneReady(): void {
    const connected = [...this.seats.values()].filter((s) => s.connected);
    const ready = this.readySeats();
    if (ready.length > 0 && connected.every((s) => s.status === 'ready')) this.deal();
  }

  private deal(): void {
    this.shoe.prepareRound();
    this.setPhase('dealing', null);

    const players = this.readySeats();
    for (const seat of this.seats.values()) {
      seat.inRound = seat.status === 'ready';
      if (!seat.inRound) seat.status = 'waiting';
    }

    // Deux tours de distribution ; la 2ᵉ carte du croupier reste cachée.
    for (let round = 0; round < 2; round++) {
      for (const seat of players) {
        seat.status = 'playing';
        this.dealTo(seat);
      }
      const card = this.shoe.draw();
      this.dealer.push(card);
      this.emit({
        event: 'card_dealt',
        data: { target: 'dealer', card: round === 0 ? card : HIDDEN, handValue: this.visibleDealerValue() },
      });
    }

    for (const seat of players) {
      if (isBlackjack(seat.hand)) seat.status = 'blackjack';
    }

    // Blackjack du croupier : la manche se termine sans tour de joueur.
    if (isBlackjack(this.dealer)) this.dealerTurn();
    else this.nextTurn();
  }

  /** Donne une carte visible à un joueur et met à jour son statut. */
  private dealTo(seat: Seat): void {
    const card = this.shoe.draw();
    seat.hand.push(card);
    const { total } = handValue(seat.hand);
    this.emit({ event: 'card_dealt', data: { target: seat.id, card, handValue: total } });
    // Pendant la distribution initiale, un 21 est un blackjack (traité ensuite).
    if (this._phase !== 'player_turns') return;
    if (total > 21) seat.status = 'busted';
    else if (total === 21) seat.status = 'stood';
  }

  /** Passe au prochain joueur qui doit jouer, ou au croupier s'il n'y en a plus. */
  private nextTurn(): void {
    const next = [...this.seats.values()].find((s) => s.inRound && s.status === 'playing');
    if (!next) {
      this.dealerTurn();
      return;
    }
    const endsAt = this.now() + GAME_RULES.TURN_DURATION_MS;
    this.currentPlayerId = next.id;
    if (this._phase !== 'player_turns') this.setPhase('player_turns', endsAt);
    else this._endsAt = endsAt;
    this.emit({ event: 'turn_changed', data: { playerId: next.id, endsAt } });
  }

  private dealerTurn(): void {
    this.currentPlayerId = null;
    this.setPhase('dealer_turn', null);

    this.holeRevealed = true;
    this.emit({ event: 'dealer_reveal', data: { card: this.dealer[1], handValue: handValue(this.dealer).total } });

    // Le croupier ne tire que si au moins une main encore en jeu peut être battue.
    const contested = [...this.seats.values()].some((s) => s.inRound && s.status === 'stood');
    while (contested && dealerShouldHit(this.dealer)) {
      const card = this.shoe.draw();
      this.dealer.push(card);
      this.emit({ event: 'card_dealt', data: { target: 'dealer', card, handValue: handValue(this.dealer).total } });
    }

    this.showResults();
  }

  private showResults(): void {
    this.setPhase('results', this.now() + GAME_RULES.RESULTS_DURATION_MS);
    const results = [...this.seats.values()]
      .filter((s) => s.inRound)
      .map((seat) => {
        const { outcome, payout } = settle(seat.hand, seat.bet, this.dealer);
        // La mise a été débitée à l'avance : on rend mise + gain net.
        seat.balance += seat.bet + payout;
        return { playerId: seat.id, outcome, payout, balance: seat.balance };
      });
    this.emit({ event: 'round_result', data: { dealerValue: handValue(this.dealer).total, results } });
  }

  /* ------------------------------ Utilitaires ------------------------------ */

  private readySeats(): Seat[] {
    return [...this.seats.values()].filter((s) => s.status === 'ready');
  }

  private setPhase(phase: Phase, endsAt: number | null): void {
    this._phase = phase;
    this._endsAt = endsAt;
    this.emit({ event: 'phase_changed', data: { phase, endsAt } });
  }

  private publicDealerHand(): VisibleOrHiddenCard[] {
    return this.dealer.map((card, i) => (i === 1 && !this.holeRevealed ? HIDDEN : card));
  }

  private visibleDealerValue(): number {
    const visible = this.holeRevealed ? this.dealer : this.dealer.filter((_, i) => i !== 1);
    return handValue(visible).total;
  }

  private toPublic(seat: Seat): PlayerPublic {
    return {
      id: seat.id,
      name: seat.name,
      balance: seat.balance,
      bet: seat.bet,
      hand: [...seat.hand],
      handValue: handValue(seat.hand).total,
      status: seat.status,
      connected: seat.connected,
    };
  }

  private emit(message: ServerMessage): void {
    this.events.push(message);
  }

  /** Exécute une opération et renvoie les messages qu'elle a produits. */
  private run(operation: () => void): GameResult {
    this.events = [];
    operation();
    const events = this.events;
    this.events = [];
    return { ok: true, events };
  }

  private unwrap(result: GameResult): ServerMessage[] {
    return result.ok ? result.events : [];
  }
}
