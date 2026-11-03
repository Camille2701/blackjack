# Passation — Blackjack multijoueur (WebSocket)

Résumé des décisions prises avant de poursuivre dans Claude Code. Les règles permanentes du projet sont dans `CLAUDE.md` ; ce fichier-ci donne l'historique, l'avancement et la suite.

## 1. Consignes du prof (non négociables)

- **WebSocket natif uniquement** : pas de Socket.IO, pas de SSE ni de polling.
- **Docker** : le projet doit se lancer en **une seule commande** (`docker compose up --build`) pour la correction.
- **Front** : Angular. **Back** : NestJS. **Types partagés** avec Zod dans un package `shared`.
- **Rapport** : `RAPPORT.md` à la racine, personnalisé et complet (à rédiger au fil de l'eau, avec mes propres mots et mes vraies difficultés).
- **GitHub** : dépôt privé partagé au prof, compte `bunlock` (Settings → Collaborators). Nom du compte à confirmer avec le prof.

## 2. Décisions techniques et justifications

| Décision | Pourquoi |
|---|---|
| Thème : blackjack multijoueur avec chat de table et spectateurs | Tour par tour avec état caché (carte du croupier) : montre bien la validation côté serveur et la diffusion ciblée. |
| `@nestjs/platform-ws` + `WsAdapter` | Seul moyen de rester en WebSocket pur avec NestJS (l'adaptateur par défaut est Socket.IO). Même code de gateway, une ligne dans `main.ts`. |
| Format des messages `{ event, data }` | Imposé par `WsAdapter` pour aiguiller vers `@SubscribeMessage`. Remplace le `{ type, payload }` envisagé au départ. |
| Package `@blackjack/shared` | `@shared` seul n'est pas un nom de package valide (il faut un scope + un nom). |
| Monorepo pnpm, tout en ESM | NestJS 12 génère du ESM ; le package partagé est aligné. Imports relatifs avec l'extension `.js`. |
| État des tables en mémoire | Simplifie Docker. Redis ou Postgres pour conserver les soldes = bonus éventuel plus tard. |
| Heartbeat avec les frames ping/pong natives | Le navigateur répond automatiquement ; aucun message applicatif nécessaire. |
| Nginx devant le client, `/ws` redirigé vers NestJS | Même origine pour le front et le WebSocket : pas de CORS, pas d'URL à configurer. |

### Ce que Socket.IO aurait fourni et qu'il faut coder soi-même

C'est la valeur ajoutée du projet, à mettre en avant dans le rapport :

- **Salles** : une `Map` table → connexions, et une diffusion filtrée par table.
- **Accusés de réception** : un `requestId` dans chaque demande, réponse `ack` ou `error` avec le même identifiant.
- **Détection des déconnexions** : ping régulier, fermeture des connexions qui ne répondent pas.
- **Reconnexion** : le serveur envoie un `playerToken` dans `welcome` ; le client le stocke (localStorage) et le renvoie dans `join_table` pour reprendre sa place.

## 3. Conception du jeu

### Phases d'une manche

`waiting` → `betting` → `dealing` → `player_turns` → `dealer_turn` → `results` → retour à `betting` (ou à `waiting` si la table est vide).

- `waiting` → `betting` dès qu'il y a au moins un joueur.
- `betting` → `dealing` quand toutes les mises sont placées ou que le chrono expire (les joueurs sans mise ne jouent pas la manche).
- `player_turns` → `dealer_turn` quand tous les joueurs ont fini.

### Rôles

- **Joueur** : mise, puis `hit`, `stand` ou `double` pendant son tour.
- **Spectateur** : voit la table et le chat, ne peut pas jouer (`SPECTATOR_FORBIDDEN`).
- **Croupier** : c'est le serveur ; il tire jusqu'à 17.

### Règles (constantes `GAME_RULES` dans le package partagé)

5 joueurs max par table, solde de départ 1000, mise entre 10 et 500, blackjack payé 3:2, 15 s pour miser, 20 s par tour, 5 s d'affichage des résultats, messages de chat limités à 300 caractères.

### Garanties côté serveur

- Le serveur mélange le sabot et tire les cartes.
- La carte cachée du croupier est envoyée sous la forme `{ hidden: true }` jusqu'à `dealer_reveal`.
- Toute action hors tour, hors phase ou avec une mise invalide est refusée avec un code d'erreur.
- Un joueur inactif ou déconnecté pendant son tour « reste » automatiquement à la fin du chrono.
- Un joueur qui se reconnecte reçoit `table_state` complet.

### Protocole

Défini dans `packages/shared/src/protocol.ts` (vérifié : compile en strict avec Zod 3 et Zod 4).

- **Client → serveur** : `join_table`, `leave_table`, `place_bet`, `player_action`, `send_chat`.
- **Serveur → client** : `welcome`, `table_state`, `player_joined`, `player_left`, `player_connection`, `phase_changed`, `bet_placed`, `card_dealt`, `dealer_reveal`, `turn_changed`, `round_result`, `chat_message`, `ack`, `error`.
- Helpers : `parseClientMessage(raw)` et `parseServerMessage(raw)` gèrent le JSON invalide et la validation Zod.
- Types utilitaires : `ClientData<"place_bet">`, `ServerData<"table_state">`.

## 4. Avancement

- [x] **Étape 1 — Monorepo** : pnpm workspace, NestJS 12 (`apps/server`), Angular 22 (`apps/client`), `@blackjack/shared` avec Zod. Raccourcis `pnpm build:shared`, `pnpm dev:server`, `pnpm dev:client`. Premier commit `d051e1a`.
- [x] **Étape 2 — Protocole** : intégrer `protocol.ts` et `CLAUDE.md`, supprimer `PingMessageSchema`, exporter depuis `src/index.ts`, compiler, commit.
- [x] **Étape 3 — Gateway NestJS** : accepter une connexion, valider chaque message avec `parseClientMessage`, répondre à `join_table` par `welcome` + `table_state`, renvoyer `error` / `INVALID_MESSAGE` sinon.
  - Gateway sur le chemin `/ws` (`apps/server/src/gateway/game.gateway.ts`). `WsAdapter` ignore par défaut le JSON invalide et les événements inconnus : il est configuré avec un `messageParser` maison (`src/network/client-message-parser.ts`) qui valide avec `parseClientMessage` et redirige les échecs vers un handler qui répond `INVALID_MESSAGE` (en reprenant le `requestId` s'il est lisible).
  - `join_table` → `welcome`, `table_state`, puis `ack`. `leave_table` → `ack`. `place_bet` / `player_action` → `NOT_IN_TABLE`, `SPECTATOR_FORBIDDEN` ou `INVALID_PHASE` (la table reste en `waiting` tant que l'étape 7 n'est pas faite).
  - Registre de tables minimal en TypeScript pur (`src/tables/table-registry.ts`) : `NAME_TAKEN`, `TABLE_FULL`, spectateurs comptés à part. Une déconnexion libère la place.
  - Diffusion par table (`src/network/rooms.ts`, une `Map` table → connexions) : à une arrivée, les autres membres reçoivent `player_joined` (si joueur) puis `table_state` ; à un départ ou une déconnexion, `player_left` (si joueur) puis `table_state`. `table_state` est renvoyé en entier car le nombre de spectateurs n'a pas d'événement dédié.
  - Reste pour l'étape 6 : reconnexion par `playerToken` (ignoré pour l'instant), heartbeat. `send_chat` n'a pas encore de handler (étape 9) : il est validé puis ignoré.
  - Tests : unitaires (parseur, registre) et e2e avec un vrai WebSocket (`test/game.e2e-spec.ts`). Le test e2e HTTP généré doit lui aussi brancher `createWsAdapter`, sinon Nest cherche Socket.IO.
- [x] **Étape 4 — Client Angular** : un service WebSocket (connexion, envoi typé, réception validée avec `parseServerMessage`, exposition en signals ou observables), un écran simple pour rejoindre une table.
  - `apps/client/src/app/core/websocket.service.ts` : URL `ws(s)://<même hôte>/ws` ; `send(event, data)` typé avec `ClientData`, ajoute le `requestId`, résout sur `ack` / rejette (`ServerError`) sur `error` ; réception par `JSON.parse` et garde minimal (champ `event`), Zod restant côté serveur (bundle passé de 728 à 269 kB, voir `docs/notes-rapport.md`) ; signals `status`, `me`, `table`, `lastError`, `joined`. La fabrique de socket (`SOCKET_FACTORY`) est remplaçable en test.
  - Écrans : `features/join/join-table` (pseudo, table, rôle, erreurs serveur lisibles) et `features/table/table-view` (joueurs, spectateurs, quitter). Pas de routing pour l'instant.
  - Dev : `proxy.conf.json` redirige `/ws` de `ng serve` (4200) vers NestJS (3000), comme Nginx en Docker.
  - Tests : `websocket.service.spec.ts` (faux socket) et `app.spec.ts`.
- [x] **Étape 5 — Docker** (dès que les étapes 3 et 4 tournent, pas à la fin) : Dockerfiles multi-étapes qui compilent `@blackjack/shared` en premier ; client compilé puis servi par Nginx ; serveur compilé puis lancé avec Node LTS ; `docker-compose.yml` à la racine ; Nginx redirige `/ws` vers le serveur (avec les en-têtes `Upgrade` et `Connection`). Résultat attendu : `docker compose up --build` puis `http://localhost:8080`.
  - `apps/server/Dockerfile` et `apps/client/Dockerfile` (contexte = racine) : étape `build` sur `node:26-slim` (installe pnpm avec `npm i -g` : corepack n'est plus livré avec Node depuis la version 25), compile `@blackjack/shared` puis l'application. Serveur : `pnpm deploy --prod --legacy` puis image `node:26-alpine` lancée en utilisateur `node`. Client : `dist/client/browser` servi par `nginx:stable-alpine`.
  - `apps/client/nginx.conf` : `/ws` → `http://server:3000` avec `Upgrade` / `Connection`, repli SPA sur `index.html`. Le port 3000 n'est pas publié : tout passe par Nginx sur 8080.
  - Vérifié : deux clients sur `ws://localhost:8080/ws` à la même table se voient (arrivée et départ), une autre table ne reçoit rien.
- [x] **Étape 6 — Couche réseau maison** : tables, heartbeat, accusés, reconnexion par `playerToken`.
  - `apps/server/src/network/table-manager.ts` (`TableManager`, TS pur, générique sur le type de connexion) : registre des tables (une `TableGame` par table, ses membres, le timer de la phase en cours replanifié sur `endsAt`), diffusion par table via `Rooms`, `table_state` complet après chaque changement de phase et chaque arrivée ou départ. Remplace `src/tables/table-registry.ts`.
  - Reconnexion : `join_table` avec le `playerToken` reçu dans `welcome` → même `playerId`, même place, même solde, même main ; les autres reçoivent `player_connection`. Un joueur déconnecté garde son siège 60 s (`RECONNECT_GRACE_MS`), puis il est retiré (`player_left`). Si l'ancienne connexion est encore ouverte, elle est fermée avec le code 4000. Jeton d'une autre table → `INVALID_TOKEN` ; jeton inconnu (serveur redémarré) → adhésion normale. Les spectateurs n'ont pas de siège : retirés dès la déconnexion.
  - `apps/server/src/network/heartbeat.ts` : ping natif toutes les 15 s, `terminate()` des connexions qui n'ont pas répondu au précédent. Vérifié avec une socket TCP qui ne répond jamais au ping, en direct et à travers Nginx.
  - La gateway ne fait plus que : message validé → appel au `TableManager` → `ack` ou `error` avec le `requestId`.
  - Client : `WebSocketService` mémorise le jeton par table dans `localStorage` et le renvoie au `join_table` (recharger l'onglet = retrouver sa place) ; le jeton est oublié sur `leave_table`.
  - `apps/server/scripts/ws-client.mjs` : client en ligne de commande pour jouer à la main (`join`, `bet`, `hit`, `stand`, `double`, `leave`, `state`, `raw`, ou JSON brut).
  - Tests : `heartbeat.spec.ts`, `table-manager.spec.ts`, et e2e avec de vrais WebSocket (manche complète à deux, reconnexion, remplacement de connexion, isolation des tables).
- [x] **Étape 7 — Logique du blackjack** : en TypeScript pur, sans NestJS, avec tests unitaires (valeur d'une main avec les as, croupier, paiements, blackjack naturel, égalité).
  - `apps/server/src/game/` : `cards.ts` (sabot de 6 jeux, Fisher-Yates avec `crypto.randomInt`, remélange sous 25 %, pile imposée pour les tests), `hand.ts` (valeur avec as à 1 ou 11, blackjack, bust), `rules.ts` (croupier reste sur tous les 17 ; `settle` : blackjack 3:2 arrondi à l'inférieur, égalités, joueur sauté perd toujours), `table-game.ts` (machine à états `TableGame`).
  - `TableGame` n'a aucun timer : horloge injectée, l'appelant planifie un réveil à `endsAt` et appelle `tick()`. Chaque opération renvoie les messages à diffuser (tous publics, carte cachée en `{ hidden: true }` jusqu'à `dealer_reveal`). La mise est débitée à `place_bet` et rendue avec le gain au règlement. Mises closes quand tous les joueurs connectés ont misé ou au chrono ; tour expiré → `stand` automatique ; blackjack du croupier → pas de tour de joueur ; le croupier ne tire pas si toutes les mains ont sauté.
  - Nouveau code d'erreur `INVALID_ACTION` dans le protocole (miser deux fois, doubler après deux cartes, mise hors bornes).
  - Développée avant l'étape 6, qui la branche sur la gateway.
- [x] **Étape 8 — Interface de jeu Angular** : table, cartes, mises, boutons d'action, chronos, résultats.
  - Serveur : `table_state` est maintenant envoyé après **chaque** lot d'événements de jeu (plus seulement aux changements de phase) ; le client remplace son état et n'a rien à déduire. Les événements fins alimentent le journal.
  - Client : composants `features/table/` (`playing-card`, `dealer-area` avec carte cachée, `player-seat` avec pastille de connexion et résultat, `countdown`, `bet-panel`, `action-bar` actif seulement pendant mon tour, `table-view`). Tout ce qui est affiché vient du serveur ; seuls le compte à rebours (depuis `endsAt`) et les boutons grisés sont calculés côté client, à titre indicatif.
  - Service : signaux `lastRound` (résultat affiché pendant `results`), `log` (journal), `mySeat`.
  - Session d'onglet en `sessionStorage` (`core/tab-session.ts`) : table, pseudo, rôle et jeton. Au chargement, l'application reprend automatiquement la place de l'onglet. **Correctif** : le jeton était en `localStorage`, partagé entre onglets, si bien qu'un 2ᵉ onglet rejoignant la même table aurait pris la place du 1ᵉʳ. Limite connue : « dupliquer l'onglet » copie la session, et le double reprend la place de l'original (qui reçoit le code 4000 et un message clair).
  - Connexion perdue : message « rechargez la page pour reprendre votre place » ; la reconnexion automatique sans rechargement reste pour l'étape 10.
- [x] **Étape 9 — Chat de table et spectateurs.**
  - Serveur : `TableManager.chat` diffuse `chat_message` aux seuls membres de la table (joueurs et spectateurs peuvent écrire), garde les 50 derniers messages par table et les renvoie après `welcome` + `table_state` à l'arrivée et à la reconnexion. Anti-flood : 5 messages par 5 s et par membre (`INVALID_ACTION`). Handler `send_chat` dans la gateway.
  - Client : `chat-panel` (historique, badge spectateur, heure, compteur de caractères, texte échappé par Angular) ; mode spectateur : bandeau, aucun contrôle de jeu, tout le reste visible.
  - Recette (script à 3 clients via Nginx, puis contrôle visuel) : 2 joueurs + 1 spectateur, 3 manches, chat croisé, spectateur refusé s'il mise, carte cachée jamais divulguée, rechargement d'un joueur en pleine manche → même place, solde, mise, main, et historique du chat.
- [x] **Étape 10 — Finitions** : gestion des erreurs côté client, README (lancement en une commande), RAPPORT.md.
  - Client : messages lisibles par code d'erreur (`core/error-messages.ts`) ; reconnexion automatique avec temporisation croissante (1 s → 30 s, ±20 %, 8 essais, tentative immédiate sur l'événement `online`) ; la table reste affichée pendant la reconnexion ; bandeau et bouton « Réessayer ».
  - Cas limites testés de bout en bout (`apps/server/test/edge-cases.e2e-spec.ts`) : déconnexion pendant son tour, table pleine, mise supérieure au solde, messages invalides, action d'un spectateur. `TABLE_GAME_FACTORY` permet d'imposer les cartes dans les tests e2e. Messages limités à 16 Ko.
  - Serveur : `enableShutdownHooks()` (arrêt en moins d'une seconde au lieu de 10 s dans Docker).
  - `README.md` : prérequis, lancement en une commande, comment jouer, développement, tests.
  - `docs/notes-rapport.md` : choix techniques, difficultés et solutions (avec fichiers et commits), cas limites, limites. **`RAPPORT.md` reste à rédiger soi-même** à partir de ces notes.

## 5. Points en suspens

- Node LTS (26) : fait dans les images Docker ; `.nvmrc` ajouté à la racine, reste à passer la machine locale de Node 25 à Node 26.
- Confirmer le nom exact du compte GitHub du prof (`bunlock`) et l'ajouter en collaborateur dès que le dépôt est poussé.
- Avertissement pnpm sur un module wasm optionnel d'Angular : sans impact, à ignorer.

## 6. Plan suggéré pour RAPPORT.md

1. Présentation du projet et choix du thème.
2. Architecture (monorepo, schéma client / Nginx / NestJS).
3. Protocole de messages et rôle de Zod.
4. Ce qu'il a fallu reconstruire sans Socket.IO (salles, accusés, heartbeat, reconnexion).
5. Le serveur qui fait autorité : validations, carte cachée, anti-triche.
6. Docker et lancement en une commande.
7. Difficultés rencontrées et solutions.
8. Limites et améliorations possibles.
