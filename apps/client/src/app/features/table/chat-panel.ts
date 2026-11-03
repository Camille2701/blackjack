import { Component, computed, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { GAME_RULES } from '@blackjack/shared';
import { describeError } from '../../core/error-messages';
import { type ChatEntry, WebSocketService } from '../../core/websocket.service';

/**
 * Chat de la table, ouvert aux joueurs et aux spectateurs. Les messages sont
 * affichés par interpolation Angular (texte échappé, jamais de HTML).
 */
@Component({
  selector: 'app-chat-panel',
  template: `
    <section class="panel chat">
      <h2>Chat de la table</h2>
      <ol class="chat-list" #list aria-live="polite">
        @for (entry of messages(); track $index) {
          <li [class.mine]="entry.from.id === myId()">
            <span class="chat-meta">
              <strong>{{ entry.from.name }}</strong>
              @if (entry.from.role === 'spectator') { <span class="badge spectator">spectateur</span> }
              <time>{{ time(entry.sentAt) }}</time>
            </span>
            <span class="chat-text">{{ entry.text }}</span>
          </li>
        } @empty {
          <li class="muted">Aucun message pour l'instant.</li>
        }
      </ol>
      <form class="chat-form" (submit)="$event.preventDefault(); submit()">
        <input #field type="text" [maxLength]="max" placeholder="Votre message…" aria-label="Message"
               [value]="draft()" (input)="draft.set(field.value)" [disabled]="sending()" />
        <button type="submit" [disabled]="!canSend() || ws.reconnecting()">Envoyer</button>
      </form>
      <div class="chat-foot">
        <span class="muted">{{ draft().length }} / {{ max }}</span>
        @if (error(); as message) { <span class="error" role="alert">{{ message }}</span> }
      </div>
    </section>
  `,
})
export class ChatPanel {
  protected readonly ws = inject(WebSocketService);
  readonly messages = input.required<ChatEntry[]>();
  readonly myId = input<string | null>(null);

  protected readonly max = GAME_RULES.CHAT_MAX_LENGTH;
  protected readonly draft = signal('');
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canSend = computed(() => this.draft().trim().length > 0 && !this.sending());

  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  constructor() {
    // Défile en bas à chaque nouveau message.
    effect(() => {
      this.messages();
      const el = this.list()?.nativeElement;
      if (el) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    });
  }

  protected time(sentAt: number): string {
    return new Date(sentAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  protected async submit(): Promise<void> {
    const text = this.draft().trim();
    if (!text || this.sending()) return;
    this.sending.set(true);
    this.error.set(null);
    try {
      await this.ws.sendChat(text);
      this.draft.set('');
    } catch (err) {
      this.error.set(describeError(err));
    } finally {
      this.sending.set(false);
    }
  }
}
