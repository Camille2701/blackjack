# Blackjack multijoueur — contexte du projet

Projet de cours « Web temps réel » : un blackjack multijoueur en **WebSocket natif** (pas de Socket.IO), avec chat de table et spectateurs.

## Stack

- **Monorepo pnpm** (`pnpm-workspace.yaml` : `apps/*`, `packages/*`), tout en **ESM**.
- **`apps/server`** : NestJS, gateway WebSocket avec `@nestjs/platform-ws` (`WsAdapter`). Ne jamais installer ni utiliser Socket.IO.
- **`apps/client`** : Angular (standalone components, SCSS, sans SSR). Connexion avec l'API `WebSocket` native du navigateur, encapsulée dans un service.
- **`packages/shared`** (`@blackjack/shared`) : schémas Zod du protocole (`protocol.ts`), types déduits et règles du jeu (`GAME_RULES`, dans `rules.ts`, sans Zod). C'est la **seule source de vérité** du protocole.
- **Zod valide côté serveur ; le client n'utilise que les types et `GAME_RULES`.** Côté client, n'importer de `@blackjack/shared` que des types (`import type`) et `GAME_RULES`, sinon Zod (~440 kB) revient dans le bundle. `GAME_RULES` doit rester exporté nommément dans `index.ts`, et `"sideEffects": false` rester dans le `package.json` du package : les deux sont nécessaires (voir `docs/notes-rapport.md`).
- **Docker** : `docker compose up --build` doit lancer tout le projet. Nginx sert le client et redirige `/ws` vers le serveur.

## Commandes

- `pnpm build:shared` : compile `@blackjack/shared` (obligatoire après un clone, le serveur et le client lisent `dist/`).
- `pnpm --filter @blackjack/shared dev` : recompile le package partagé à chaque modification.
- `pnpm dev:server` : lance NestJS (port 2728, variable `PORT`).
- `pnpm dev:client` : lance Angular (port 4200), avec un proxy `/ws` vers le serveur.
- `node apps/server/scripts/ws-client.mjs [url]` : client WebSocket en ligne de commande pour jouer à la main (défaut `ws://localhost:2728/ws`, ou `ws://localhost:2727/ws` via Docker).
- `./start.sh` : lance tout le projet avec Docker sur le premier port libre (2727, sinon 7272, 2772, 7227).
- `docker compose up --build` : lance tout le projet sur http://localhost:2727 (`BLACKJACK_PORT` pour en changer ; Nginx sert le client et redirige `/ws` vers NestJS).

## Protocole

- Format imposé par `WsAdapter` : `{ "event": string, "data": object }`.
- Tous les messages sont définis dans `packages/shared/src/protocol.ts` (`ClientMessageSchema`, `ServerMessageSchema`). Pour ajouter un message : l'ajouter d'abord dans ce fichier, puis dans les unions discriminées.
- Le serveur valide chaque message reçu avec Zod (`parseClientMessage`). Le client reçoit les messages avec `JSON.parse` et un garde minimal (champ `event` de type chaîne) : il fait confiance au serveur.
- Après chaque action, le serveur envoie les événements fins puis un `table_state` complet : **le client affiche `table_state`**, les autres événements servent au journal et aux résultats. Le client ne calcule rien qui fasse foi (seulement le compte à rebours et l'état des boutons, à titre indicatif).
- Chat : le serveur garde les 50 derniers messages par table et les renvoie (en `chat_message`) à qui arrive ou se reconnecte ; anti-flood à 5 messages / 5 s.
- Le client se reconnecte tout seul après une coupure (temporisation croissante, 8 essais) et reprend sa place avec le jeton ; pas de reconnexion après le code 4000 ni après « Quitter ». Les messages d'erreur affichés passent par `core/error-messages.ts` (un libellé par code).
- Session d'onglet en **`sessionStorage`** (jamais `localStorage`, partagé entre onglets) : un rechargement reprend la place avec le `playerToken`.
- Chaque demande du client porte un `requestId`. Le serveur répond par `ack` ou par `error` avec le même `requestId`.
- Le heartbeat utilise les frames ping/pong natives de WebSocket, pas de message applicatif.

## Règles impératives

1. **Le serveur fait autorité.** Le client envoie des intentions (miser, tirer, rester) ; le serveur valide et décide. Le client ne calcule jamais un résultat qui fait foi.
2. **Toujours valider avec Zod** tout message reçu par le serveur (`safeParse`), et renvoyer `error` avec le code `INVALID_MESSAGE` en cas d'échec. Ne jamais faire confiance au client.
3. **Ne jamais divulguer la carte cachée du croupier** avant `dealer_reveal` : elle est envoyée sous la forme `{ hidden: true }`.
4. **Vérifier la phase et le tour** avant chaque action (`INVALID_PHASE`, `NOT_YOUR_TURN`, `INSUFFICIENT_BALANCE`, `INVALID_ACTION`, `SPECTATOR_FORBIDDEN`).
5. **Isolation par table** : un message n'est diffusé qu'aux connexions de la table concernée.
6. **Utiliser les types de `@blackjack/shared`** des deux côtés ; ne pas redéfinir localement un type de message.

## Organisation du serveur

- La logique du blackjack (sabot, valeur d'une main, croupier, paiements) est en **TypeScript pur**, sans dépendance à NestJS ni à WebSocket, et testée unitairement.
- La gateway ne fait que : valider, appeler la logique, diffuser.
- Les parties sont créées par `TABLE_GAME_FACTORY` (injectée dans la gateway) : les tests e2e la remplacent pour imposer les cartes.
- La logique du jeu est dans `apps/server/src/game/` ; `TableGame` n'a pas de timer (horloge injectée, `tick()` appelé à `endsAt`).
- La couche réseau maison (tables, heartbeat, accusés, reconnexion) est isolée dans `apps/server/src/network/` (`TableManager`, `Heartbeat`, `Rooms`).

## Conventions

- Code, noms de variables et de fichiers en anglais ; commentaires et documentation en français.
- Commits au format Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`).
- Le rapport du projet est dans `RAPPORT.md` à la racine.
