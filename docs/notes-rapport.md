# Notes pour le rapport

Matière première pour rédiger `RAPPORT.md` : faits, mesures, fichiers et commits concernés. **Ce n'est pas le rapport** : il reste à l'écrire avec ses propres mots, en gardant ce qui a compté pour soi et en ajoutant son ressenti.

Le plan suggéré dans `HANDOFF.md` (section 6) peut servir de trame. Les numéros de commit permettent de retrouver chaque changement (`git show <commit>`).

---

## 1. Choix techniques

| Choix | Pourquoi | Fichiers |
|---|---|---|
| WebSocket natif avec `@nestjs/platform-ws` (`WsAdapter`) | Consigne : pas de Socket.IO. `WsAdapter` garde le modèle de gateway de NestJS (`@SubscribeMessage`) sur le protocole WebSocket brut. | `apps/server/src/main.ts`, `apps/server/src/gateway/game.gateway.ts` |
| Messages `{ event, data }` | Format attendu par `WsAdapter` pour aiguiller un message vers son handler. | `packages/shared/src/protocol.ts` |
| Package partagé `@blackjack/shared` | Une seule source de vérité pour le protocole : les schémas Zod en déduisent les types utilisés par le serveur et le client. | `packages/shared/src/` |
| Zod côté serveur uniquement | Le serveur valide tout message reçu (règle : ne jamais faire confiance au client). Le client n'importe que des types et `GAME_RULES`, ce qui allège son bundle de 63 % (voir 2.10). | `apps/server/src/network/client-message-parser.ts`, `apps/client/src/app/core/websocket.service.ts` |
| Serveur qui fait autorité | Le client n'envoie que des intentions (miser, tirer, rester). Le serveur vérifie phase, tour et solde, mélange, distribue et paie. | `apps/server/src/game/table-game.ts` |
| Carte cachée jamais divulguée | La 2ᵉ carte du croupier part sous la forme `{ hidden: true }` jusqu'à `dealer_reveal`, dans les événements comme dans `table_state`. Impossible à lire dans les outils de développement du navigateur. | `table-game.ts` (`publicDealerHand`, `visibleDealerValue`) |
| Logique du jeu en TypeScript pur, sans timer | `TableGame` reçoit une horloge (`now()`), et c'est l'appelant qui la réveille à l'échéance (`tick()`). Tous les cas se testent de façon déterministe, sans attendre de vraies secondes, avec une pile de cartes imposée. | `apps/server/src/game/` |
| Couche réseau maison isolée | Ce que Socket.IO aurait fourni, recodé et testable sans NestJS : salles (`Rooms`), registre des tables et reconnexion (`TableManager`), heartbeat. | `apps/server/src/network/` |
| Accusés de réception par `requestId` | Chaque demande reçoit `ack` ou `error` avec le même identifiant ; côté client, chaque `send()` est une promesse. | `game.gateway.ts` (`reply`), `websocket.service.ts` (`send`, `settle`) |
| Heartbeat avec les ping/pong natifs | Le navigateur répond aux pings tout seul : aucun message applicatif à écrire. Une connexion muette est fermée au passage suivant (15 s). | `apps/server/src/network/heartbeat.ts` |
| Reconnexion par `playerToken` + délai de grâce de 60 s | Un joueur coupé garde sa place, son solde et sa main ; s'il ne revient pas, son tour se termine au chrono et son siège est libéré après 60 s. | `apps/server/src/network/table-manager.ts` |
| `table_state` complet après chaque action | Le client remplace son état sans rien déduire (voir 2.8). Les événements fins servent au journal. | `table-manager.ts` (`dispatch`) |
| Session d'onglet en `sessionStorage` | Une place par onglet, conservée au rechargement (voir 2.11). | `apps/client/src/app/core/tab-session.ts` |
| Reconnexion automatique avec temporisation croissante | 1 s, 2 s, 4 s… jusqu'à 30 s, ±20 % d'aléa pour ne pas que tous les clients reviennent en même temps, 8 essais. La table reste affichée pendant ce temps. | `websocket.service.ts` (`reconnectDelay`, `scheduleReconnect`) |
| Nginx devant le client, `/ws` redirigé | Même origine pour la page et le WebSocket : pas de CORS ni d'URL à configurer. Les en-têtes `Upgrade` et `Connection` sont transmis. | `apps/client/nginx.conf` |
| Images Docker multi-étapes, Node 26 LTS | Le package partagé est compilé en premier. Images finales légères : Nginx pour le client ; dépendances de production seulement et utilisateur non root pour le serveur. | `apps/*/Dockerfile`, `docker-compose.yml` |
| Protections simples | Taille maximale des messages (16 Ko), chat limité à 5 messages par 5 s, pseudo et chat bornés par Zod, texte du chat affiché sans interprétation HTML. | `game.gateway.ts`, `table-manager.ts`, `chat-panel.ts` |

---

## 2. Difficultés rencontrées et solutions

Chaque fois : ce qu'on a observé, la cause, la solution, et où la retrouver.

### 2.1 Les messages invalides étaient ignorés sans réponse

- **Constat** : avec `WsAdapter`, un JSON cassé ou un événement inconnu ne produisait aucune réponse. Impossible de renvoyer `error` / `INVALID_MESSAGE` comme prévu.
- **Cause** : le parseur par défaut de `WsAdapter` écarte silencieusement ces messages avant qu'ils n'atteignent la gateway (lu dans le code source de `@nestjs/platform-ws`).
- **Solution** : un parseur maison (`messageParser`) qui valide chaque message avec Zod (`parseClientMessage`) et redirige les échecs vers un événement interne, traité par un handler qui répond `INVALID_MESSAGE` avec le `requestId` s'il est lisible. Un client ne peut pas usurper cet événement : il ne fait pas partie du schéma.
- **Fichiers** : `apps/server/src/network/client-message-parser.ts`, `game.gateway.ts` — commit `af08a17`.

### 2.2 Le test e2e généré par NestJS cherchait Socket.IO

- **Constat** : dès qu'une gateway a existé, le test e2e HTTP fourni par NestJS s'arrêtait avec `process.exit(1)`.
- **Cause** : sans adaptateur explicite, NestJS charge l'adaptateur par défaut, Socket.IO, qui n'est pas installé.
- **Solution** : une fonction `createWsAdapter(app)` utilisée par `main.ts` et par tous les tests e2e.
- **Fichiers** : `apps/server/test/app.e2e-spec.ts` — commit `af08a17`.

### 2.3 Deux onglets à la même table ne se voyaient pas

- **Constat** : en préparant le critère « deux onglets se voient », la gateway ne répondait qu'au client qui rejoignait.
- **Solution** : une première version des salles (`Map` table → connexions) et une diffusion filtrée par table, avant la couche réseau complète.
- **Fichiers** : `apps/server/src/network/rooms.ts` — commit `48f098b`.

### 2.4 Un vieux processus occupait le port 3000

- **Constat** : lors d'un test, le premier onglet ne voyait pas le second alors que les tests automatiques passaient.
- **Cause** : un serveur lancé plus tôt tournait encore (le `pkill` visait `nest start`, pas le processus Node enfant). Le nouveau serveur avait échoué avec `EADDRINUSE`, et c'était l'ancien code qui répondait.
- **Solution** : arrêter les processus par port (`lsof -ti tcp:3000 | xargs kill`) avant chaque essai. Leçon : lire les logs du serveur avant de soupçonner son propre code.

### 2.5 Construire les images Docker : corepack et `pnpm deploy`

- **Constat 1** : `corepack enable`, la méthode habituelle pour avoir pnpm, n'est plus disponible : corepack n'est plus livré avec Node depuis la version 25. **Solution** : `npm install -g pnpm@10.23.0` dans l'étape de construction.
- **Constat 2** : `pnpm deploy` (qui extrait les dépendances de production du serveur) respecte le `.gitignore`, où figure `dist/`. **Solution** : copier `apps/server/dist` à part dans l'image finale.
- **Fichiers** : `apps/server/Dockerfile`, `apps/client/Dockerfile` — commit `3e18a98`.

### 2.6 L'arrêt du serveur prenait 10 secondes

- **Constat** : un `docker compose restart server` coupait le jeu pendant environ 11 secondes.
- **Cause** : dans le conteneur, Node est le processus principal et ignore le signal d'arrêt (SIGTERM) si l'application ne s'y abonne pas. Docker attend alors 10 secondes avant de le tuer.
- **Solution** : `app.enableShutdownHooks()`. Le serveur s'arrête proprement en moins d'une seconde (heartbeat et timers des tables arrêtés), et la coupure vue par les clients tombe à environ une demi-seconde, rattrapée dès la première tentative de reconnexion.
- **Fichiers** : `apps/server/src/main.ts` — étape 10.

### 2.7 Pile de cartes imposée tirée à l'envers

- **Constat** : en écrivant le sabot, la pile imposée pour les tests aurait été tirée dans l'ordre inverse.
- **Cause** : le sabot tire avec `pop()`, donc par la fin du tableau.
- **Solution** : inverser la pile imposée à la construction, et un test qui vérifie l'ordre de tirage.
- **Fichiers** : `apps/server/src/game/cards.ts`, `cards.spec.ts` — commit `d455d40`.

### 2.8 Le client aurait dû deviner l'état

- **Constat** : certains changements n'ont pas d'événement dédié (un joueur qui « reste » passe au statut `stood`), et le client n'aurait pu les connaître qu'en recalculant, ce qu'interdit la règle « le client n'affiche que ce que le serveur envoie ».
- **Solution** : le serveur envoie un `table_state` complet après chaque lot d'événements. Le client le prend tel quel ; les événements fins alimentent le journal. Pour 5 joueurs, le surcoût est négligeable.
- **Fichiers** : `table-manager.ts` (`dispatch`) — commit `e4a7511`.

### 2.9 Reconnexion avant que le heartbeat ne détecte la coupure

- **Constat** : un onglet rechargé revient avec son jeton alors que l'ancienne connexion n'est pas encore considérée comme morte (le heartbeat ne passe que toutes les 15 s).
- **Solution** : la nouvelle connexion remplace l'ancienne, qui est fermée avec un code dédié (4000). Le client reconnaît ce code, affiche « Votre place a été reprise depuis un autre onglet » et ne tente pas de se reconnecter.
- **Fichiers** : `table-manager.ts` (`reconnect`), `websocket.service.ts` — commits `fe1f018`, `6b60600`.

### 2.10 Bundle client trop lourd à cause de Zod

- **Constat** : 728 kB pour le bundle initial, au-dessus de l'avertissement d'Angular (500 kB) ; Zod en représentait 444 kB.
- **Cause** : le client utilisait deux valeurs Zod du package partagé, et `import { z } from "zod"` embarque toute la bibliothèque, traductions des messages d'erreur comprises.
- **Solution** : Zod reste côté serveur ; le client n'importe que des types (effacés à la compilation) et `GAME_RULES`, déplacé dans `rules.ts` sans Zod. À la réception, un `JSON.parse` et une vérification minimale (un objet avec un champ `event`).
- **Difficulté dans la difficulté** : `"sideEffects": false` ne suffisait pas. Dès que le client importait `GAME_RULES`, Zod revenait, car `index.ts` exportait `GAME_RULES` par deux chemins (`export *` depuis `rules.js` et depuis `protocol.js`), et le bundler gardait alors `protocol.js`. Un export nommé explicite a levé l'ambiguïté. Essais, avec `GAME_RULES` importé : sans `sideEffects` → 728 kB ; `sideEffects` seul → 728 kB ; `sideEffects` + export nommé → 269 kB.
- **Mesures** :

  | | Taille brute | Transfert estimé (compressé) | Dont Zod |
  |---|---|---|---|
  | Avant | 728,28 kB | 148,55 kB | 444,1 kB |
  | Après | 269,21 kB | 71,61 kB | 0 |

  Soit −63 % en taille brute et −52 % en transfert. Après les étapes 8 à 10 (toute l'interface), le bundle fait environ 308 kB.
- **Contrepartie** : le client fait confiance au serveur pour la forme des messages ; les tests e2e, eux, valident toutes les réponses avec Zod.
- **Fichiers** : `packages/shared/src/{rules,index}.ts`, `packages/shared/package.json` — commit `a68bd47`.

### 2.11 Le jeton de reconnexion était partagé entre les onglets

- **Constat** : le jeton était rangé dans `localStorage`, commun à tous les onglets du site. Deux onglets du même navigateur à la même table (le scénario de test même), et le second aurait repris la place du premier.
- **Solution** : `sessionStorage`, propre à chaque onglet et conservé au rechargement. L'onglet y garde aussi la table, le pseudo et le rôle, pour reprendre sa place automatiquement.
- **Limite** : « dupliquer l'onglet » copie `sessionStorage`. Le double reprend alors la place, et l'original reçoit le code 4000 avec un message clair.
- **Fichiers** : `apps/client/src/app/core/tab-session.ts` — commit `e4a7511`.

### 2.12 Petits pièges de mise au point

- **Tests client exécutés deux fois** : un fichier de test importait des fonctions utilitaires depuis un autre fichier de test, ce qui réenregistrait tous ses tests (35 au lieu de 23). Les utilitaires ont été déplacés dans `core/testing.ts`.
- **Fichier de cache commité** : `tsconfig.build.tsbuildinfo` avait été ajouté au premier commit ; retiré et ajouté au `.gitignore` (commit `251da2b`).
- **Tests trop faibles** : quelques tests passaient du premier coup parce qu'ils ne vérifiaient pas ce que leur titre annonçait (par exemple, « nom pris même par un joueur déconnecté » sans déconnexion). Ils ont été renforcés. Un test qui passe n'est utile que s'il peut échouer.
- **Scripts de recette** : plusieurs « échecs » venaient du script de test lui-même (messages déjà consommés, table d'un passage précédent encore occupée pendant le délai de grâce), pas du jeu. Le serveur faisait exactement ce qu'il devait.

---

## 3. Cas limites testés

Fichier `apps/server/test/edge-cases.e2e-spec.ts` (vrais WebSocket ; cartes imposées grâce à `TABLE_GAME_FACTORY` quand le scénario en dépend), complété par des tests unitaires et des tests de composants.

| Cas | Comportement vérifié |
|---|---|
| Déconnexion pendant son tour | Siège et tour conservés, les autres voient « déconnecté », personne ne peut jouer à sa place (`NOT_YOUR_TURN`). Revenu à temps, le joueur reprend sa main et joue ; sinon il reste au bout des 20 s (faux timers, `table-manager.spec.ts`). |
| Table pleine | Le 6ᵉ joueur reçoit `TABLE_FULL` avec son `requestId` ; il peut entrer en spectateur. Côté client, le message propose le mode spectateur. |
| Mise supérieure au solde | Après avoir tout perdu (mise de 500 doublée), une mise de 10 est refusée (`INSUFFICIENT_BALANCE`). Côté client, jetons et bouton grisés au-delà du solde, à titre indicatif. |
| Message JSON invalide | JSON cassé, schéma non respecté, événement inconnu, événement interne usurpé : `INVALID_MESSAGE`, et la connexion reste utilisable. Un message de plus de 16 Ko ferme la connexion (code 1009). |
| Action d'un spectateur | Mise et coups refusés (`SPECTATOR_FORBIDDEN`), chat autorisé, état de la table inchangé. |

Bilan des tests à la fin de l'étape 10 : 72 unitaires et 15 e2e côté serveur, 37 côté client.

---

## 4. Limites et pistes d'amélioration

- **État en mémoire** : un redémarrage du serveur efface tables et soldes. Le client se reconnecte, mais sur une nouvelle place (même pseudo, 1 000 jetons). Piste : Redis pour les tables, une base de données pour les soldes.
- **Un seul serveur** : les salles sont dans la mémoire d'un processus. Plusieurs instances demanderaient un bus de messages (Redis pub/sub par exemple).
- **Chronos affichés avec l'horloge du navigateur** : `endsAt` est une heure absolue du serveur. Si l'horloge du joueur est décalée, le compte à rebours l'est aussi (les échéances réelles restent appliquées par le serveur). Piste : envoyer l'heure du serveur pour corriger le décalage.
- **Onglet dupliqué** : il copie la session et reprend la place de l'original (voir 2.11).
- **Pas de compression dans Nginx** : le bundle est envoyé sans gzip (~308 kB au lieu de ~80 kB). Il suffit de quelques lignes `gzip on;` dans `nginx.conf`.
- **Messages trop gros consignés en erreur** : `WsAdapter` écrit chaque rejet au-delà de 16 Ko comme `ERROR` dans les logs, ce qui pourrait servir à les inonder.
- **Pas de comptes** : le pseudo suffit pour jouer ; aucune authentification.
- **Règles simplifiées** : pas de split ni d'assurance, un seul paquet de règles (le croupier reste sur tous les 17).
