# Blackjack multijoueur en temps réel

Blackjack à plusieurs joueurs, avec spectateurs et chat de table, en **WebSocket natif** (sans Socket.IO).
Angular pour l'interface, NestJS pour le serveur, un package partagé `@blackjack/shared` pour le protocole (schémas Zod et types), le tout dans un monorepo pnpm et lancé avec Docker.

Le serveur fait autorité : il mélange, distribue, vérifie chaque action et calcule les gains. Le navigateur n'affiche que ce que le serveur lui envoie.

## Prérequis

Pour **lancer** le projet :

- [Docker](https://docs.docker.com/get-docker/) avec **Docker Compose v2** (commande `docker compose`).
- Un port libre parmi **2727**, 7272, 2772, 7227 (le script de lancement choisit le premier disponible).

Pour **développer** (facultatif) :

- **Node.js 26** (version LTS ; voir `.nvmrc`).
- **pnpm 10** : `npm install -g pnpm@10`.

## Lancement en une commande

```bash
./start.sh
```

Le script construit les images, publie l'application sur le premier port libre (**2727** en priorité, sinon 7272, 2772 puis 7227) et affiche l'adresse à ouvrir, par exemple **http://localhost:2727**.

Sans le script (Windows, par exemple) : `docker compose up --build`, puis http://localhost:2727. Pour un autre port : `BLACKJACK_PORT=9000 docker compose up --build` (PowerShell : `$env:BLACKJACK_PORT=9000; docker compose up --build`).

La première construction prend quelques minutes (installation des dépendances et compilation). Pour arrêter : `docker compose down` (ou `Ctrl+C` si lancé avec `docker compose up`).

Deux conteneurs démarrent :

| Service | Rôle | Port |
|---|---|---|
| `client` | Nginx : sert l'application Angular et redirige `/ws` vers le serveur | 2727 par défaut (publié) |
| `server` | NestJS : gateway WebSocket et logique du jeu | 2728 (interne, non publié) |

## Comment jouer

Pour tester à plusieurs sur une seule machine, ouvrir **plusieurs onglets** sur l'adresse affichée (http://localhost:2727 par défaut) : chaque onglet est un joueur ou un spectateur distinct.

### Rejoindre une table

Choisir un **pseudo** (2 à 20 caractères), un **nom de table** (`main` par défaut ; tous ceux qui saisissent le même nom jouent ensemble) et un **rôle** :

- **Joueur** : prend un siège (5 au maximum par table) et commence avec **1 000 jetons**.
- **Spectateur** : voit toute la table et peut discuter, sans jouer. Pratique quand la table est pleine.

### Déroulement d'une manche

1. **Mises** (15 s) : choisir un jeton (10, 25, 50, 100, 500) ou un montant entre 10 et 500, puis « Miser ». La distribution commence dès que tous les joueurs connectés ont misé, ou à la fin du chrono. Ceux qui n'ont pas misé attendent la manche suivante.
2. **Distribution** : deux cartes par joueur, face visible ; deux pour le croupier, dont une **cachée** jusqu'à son tour.
3. **Tour des joueurs** (20 s chacun, dans l'ordre des sièges). Les boutons ne sont actifs que pendant **votre** tour :
   - **Tirer** : une carte de plus. Au-delà de 21, la main a « sauté » et elle est perdue.
   - **Rester** : garder sa main.
   - **Doubler** : seulement sur les deux premières cartes et avec un solde suffisant. La mise est doublée, on reçoit une seule carte, et le tour s'arrête.
   - Sans action avant la fin du chrono, le joueur reste automatiquement.
4. **Tour du croupier** : il révèle sa carte cachée, puis tire tant qu'il a moins de 17.
5. **Résultats** (affichés 5 s) :
   - main supérieure à celle du croupier, ou croupier qui saute : **gain égal à la mise** ;
   - **blackjack** (as + carte de valeur 10 dès les deux premières cartes) : **3 pour 2** ;
   - égalité : mise rendue ;
   - sinon, mise perdue.

L'as vaut 11, ou 1 si la main dépasserait 21. Les figures valent 10.

### Chat et journal

Le panneau de droite contient le **chat de la table**, avec l'historique des 50 derniers messages, et un **journal** des actions de la manche. Joueurs et spectateurs peuvent écrire (300 caractères au plus, 5 messages par 5 secondes).

### Déconnexions et reprise de sa place

- **Recharger la page** fait reprendre automatiquement sa place : même siège, même solde, même main.
- En cas de **coupure réseau**, l'interface garde la table affichée et se reconnecte toute seule, avec des tentatives de plus en plus espacées (1 s, 2 s, 4 s… jusqu'à 30 s, 8 essais).
- Un joueur déconnecté garde son siège **60 secondes**. Pendant ce temps, les autres le voient marqué « déconnecté » ; si c'est son tour, il reste automatiquement à la fin du chrono.
- L'état du jeu est gardé en mémoire : si le serveur redémarre, les tables et les soldes repartent de zéro.

## Développement

```bash
pnpm install
pnpm build:shared      # compile @blackjack/shared (obligatoire avant le reste)
pnpm dev:server        # NestJS sur http://localhost:2728 (WebSocket sur /ws)
pnpm dev:client        # Angular sur http://localhost:4200 (proxy /ws vers le serveur)
```

`pnpm --filter @blackjack/shared dev` recompile le package partagé à chaque modification.

### Tests

```bash
pnpm --filter server test        # tests unitaires : logique du jeu, couche réseau
pnpm --filter server test:e2e    # de bout en bout, avec de vrais WebSocket (dont les cas limites)
pnpm --filter client test        # service WebSocket et composants Angular
pnpm --filter server lint
```

### Jouer en ligne de commande

Un petit client en ligne de commande permet de jouer, ou d'observer le protocole, sans navigateur :

```bash
node apps/server/scripts/ws-client.mjs                          # serveur de développement
node apps/server/scripts/ws-client.mjs ws://localhost:2727/ws   # via Docker
```

Commandes : `join <pseudo> [table] [spectator]`, `bet <montant>`, `hit`, `stand`, `double`, `leave`, `state`, `raw` (affiche le JSON brut), `quit`, ou un message JSON complet.

## Structure du dépôt

```
apps/
  client/             Angular : service WebSocket, écrans d'accueil et de table, Nginx
  server/
    src/game/         logique du blackjack en TypeScript pur (sabot, mains, règles, machine à états)
    src/network/      couche réseau maison (tables, salles, heartbeat, reconnexion, validation)
    src/gateway/      gateway NestJS : valide, appelle la logique, répond ack / error
    test/             tests de bout en bout
packages/
  shared/             @blackjack/shared : protocole (schémas Zod, types) et règles du jeu
docs/notes-rapport.md notes techniques pour le rapport
docker-compose.yml
```

Le protocole est décrit dans `packages/shared/src/protocol.ts`. Chaque message a la forme `{ "event": string, "data": object }`. Chaque demande du client porte un `requestId`, et le serveur répond `ack` ou `error` avec ce même identifiant.

## Dépannage

- **Aucun port libre / port imposé** : `BLACKJACK_PORT=<port> ./start.sh` (ou `BLACKJACK_PORT=<port> docker compose up --build`).
- **Le port 2728 est déjà utilisé en développement** : `PORT=<port> pnpm dev:server`, et reporter ce port dans `apps/client/proxy.conf.json`.
- **Repartir de zéro** : `docker compose down`, puis `docker compose up --build`.
- **Deux onglets prennent la même place** : la fonction « dupliquer l'onglet » du navigateur copie aussi la session. Ouvrir plutôt un nouvel onglet vide.
