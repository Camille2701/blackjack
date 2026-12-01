#!/usr/bin/env node
/*
 * Client WebSocket en ligne de commande, pour jouer « à la main » et observer
 * le protocole. WebSocket natif de Node (≥ 22), aucune dépendance.
 *
 *   node apps/server/scripts/ws-client.mjs [url]       (défaut : ws://localhost:2728/ws)
 *   node apps/server/scripts/ws-client.mjs ws://localhost:2727/ws   (via Nginx / Docker)
 *
 * Commandes : join <pseudo> [table] [spectator] [jeton] · bet <montant> · hit · stand
 *             double · leave · state · raw (affiche le JSON brut) · quit
 *             ou un message JSON complet : {"event":"…","data":{…}}
 */
import readline from 'node:readline';

const url = process.argv[2] ?? 'ws://localhost:2728/ws';
const SUITS = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };

let counter = 0;
let raw = false;
let me = null;
let token = null;
let table = null;
const names = new Map(); // playerId → pseudo

const card = (c) => (c.hidden ? '🂠' : `${c.rank}${SUITS[c.suit]}`);
const hand = (cards) => cards.map(card).join(' ') || '—';
const who = (id) => (id === 'dealer' ? 'croupier' : id === me ? `${names.get(id) ?? id} (vous)` : (names.get(id) ?? id));
const seconds = (endsAt) => (endsAt ? ` — ${Math.max(0, Math.round((endsAt - Date.now()) / 1000))} s` : '');

function print(line) {
  readline.clearLine(process.stdout, 0);
  readline.cursorTo(process.stdout, 0);
  console.log(line);
  rl.prompt(true);
}

function printTable(t) {
  const lines = [`  table « ${t.tableId} » · phase ${t.phase}${seconds(t.endsAt)} · ${t.spectatorCount} spectateur(s)`];
  lines.push(`  croupier : ${hand(t.dealerHand)} (${t.dealerVisibleValue} visible)`);
  for (const p of t.players) {
    const turn = p.id === t.currentPlayerId ? ' ◀ son tour' : '';
    const conn = p.connected ? '' : ' [déconnecté]';
    lines.push(`  ${who(p.id)} : ${hand(p.hand)} (${p.handValue}) · mise ${p.bet} · solde ${p.balance} · ${p.status}${conn}${turn}`);
  }
  return lines.join('\n');
}

function describe(msg) {
  const d = msg.data;
  switch (msg.event) {
    case 'welcome':
      me = d.playerId;
      token = d.playerToken;
      return `✔ bienvenue (${d.role}) · id ${d.playerId}\n  jeton de reconnexion : ${d.playerToken}`;
    case 'table_state':
      table = d;
      for (const p of d.players) names.set(p.id, p.name);
      return `≡ état de la table\n${printTable(d)}`;
    case 'player_joined':
      names.set(d.player.id, d.player.name);
      return `+ ${d.player.name} s'assoit (solde ${d.player.balance})`;
    case 'player_left':
      return `- ${who(d.playerId)} quitte la table`;
    case 'player_connection':
      return `~ ${who(d.playerId)} ${d.connected ? 'est reconnecté' : 'est déconnecté'}`;
    case 'phase_changed':
      return `» phase : ${d.phase}${seconds(d.endsAt)}`;
    case 'bet_placed':
      return `$ ${who(d.playerId)} mise ${d.amount} (solde ${d.balance})`;
    case 'card_dealt':
      return `  carte pour ${who(d.target)} : ${card(d.card)} → ${d.handValue}`;
    case 'dealer_reveal':
      return `  le croupier révèle ${card(d.card)} → ${d.handValue}`;
    case 'turn_changed':
      return d.playerId === me
        ? `▶ À VOUS de jouer (hit / stand / double)${seconds(d.endsAt)}`
        : `▶ tour de ${who(d.playerId)}${seconds(d.endsAt)}`;
    case 'round_result':
      return [
        `★ résultats · croupier ${d.dealerValue}`,
        ...d.results.map((r) => `  ${who(r.playerId)} : ${r.outcome} (${r.payout >= 0 ? '+' : ''}${r.payout}) → solde ${r.balance}`),
      ].join('\n');
    case 'chat_message':
      return `💬 ${d.from.name} : ${d.text}`;
    case 'ack':
      return `  ack ${d.requestId}`;
    case 'error':
      return `✖ erreur ${d.code}${d.requestId ? ` (${d.requestId})` : ''} : ${d.message}`;
    default:
      return JSON.stringify(msg);
  }
}

function send(event, data = {}) {
  const requestId = `r${++counter}`;
  const message = { event, data: { ...data, requestId } };
  if (raw) print(`→ ${JSON.stringify(message)}`);
  ws.send(JSON.stringify(message));
}

function handle(line) {
  const input = line.trim();
  if (!input) return;
  if (input.startsWith('{')) {
    ws.send(input);
    return;
  }
  const [command, ...args] = input.split(/\s+/);
  switch (command) {
    case 'join': {
      const [playerName, tableId = 'main', role = 'player', playerToken] = args;
      if (!playerName) return print('usage : join <pseudo> [table] [player|spectator] [jeton]');
      send('join_table', { tableId, playerName, role, ...(playerToken ? { playerToken } : {}) });
      break;
    }
    case 'bet':
      send('place_bet', { amount: Number(args[0]) });
      break;
    case 'hit':
    case 'stand':
    case 'double':
      send('player_action', { move: command });
      break;
    case 'leave':
      send('leave_table');
      break;
    case 'state':
      print(table ? printTable(table) : 'aucune table rejointe');
      break;
    case 'token':
      print(token ?? 'pas encore de jeton');
      break;
    case 'raw':
      raw = !raw;
      print(`JSON brut : ${raw ? 'affiché' : 'masqué'}`);
      break;
    case 'quit':
    case 'exit':
      ws.close();
      break;
    default:
      print('commandes : join, bet, hit, stand, double, leave, state, token, raw, quit — ou du JSON');
  }
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
const ws = new WebSocket(url);

ws.addEventListener('open', () => {
  print(`connecté à ${url}`);
  rl.on('line', handle);
});
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data));
  if (raw) print(`← ${String(event.data)}`);
  print(describe(msg));
});
ws.addEventListener('close', (event) => {
  print(`connexion fermée (code ${event.code}${event.reason ? ` : ${event.reason}` : ''})`);
  rl.close();
  process.exit(0);
});
ws.addEventListener('error', () => {
  console.error(`impossible de se connecter à ${url}`);
  process.exit(1);
});
