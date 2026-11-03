# Notes pour le rapport

Faits mesurés au fil du projet, à reprendre dans `RAPPORT.md`.

## Taille du bundle client : retirer Zod du navigateur

**Constat.** Le premier build de production du client Angular dépassait le budget d'avertissement (500 kB) : Zod représentait à lui seul 444 kB des 728 kB du bundle initial. Le client importait deux valeurs de `@blackjack/shared` (`parseServerMessage` à la réception, `ClientMessageSchema.parse` à l'envoi), et `import { z } from "zod"` embarque toute la bibliothèque, traductions des messages d'erreur comprises.

**Décision.** Zod ne sert qu'au serveur, qui fait autorité et valide tout message reçu. Le client n'importe plus que des **types** (`import type`, effacés à la compilation) et `GAME_RULES`. Il reçoit les messages avec un `JSON.parse` et un garde minimal (un objet avec un champ `event` de type chaîne), puis ignore les événements qu'il ne connaît pas.

**Mise en œuvre.**
- `GAME_RULES` déplacé dans `packages/shared/src/rules.ts`, sans import de Zod, et réexporté par `protocol.ts` et `index.ts` (rien ne change côté serveur).
- `"sideEffects": false` dans `packages/shared/package.json`, pour que le bundler puisse écarter `protocol.js` quand aucune de ses valeurs n'est utilisée.
- Les schémas Zod n'ont pas changé.

**Mesures** (`ng build`, configuration production, bundle initial) :

| | Taille brute | Transfert estimé (compressé) | Dont Zod |
|---|---|---|---|
| Avant | 728,28 kB | 148,55 kB | 444,1 kB |
| Après | 269,21 kB | 71,61 kB | 0 |

Soit −63 % en taille brute et −52 % en transfert ; l'avertissement de budget a disparu.

**Difficulté rencontrée.** `"sideEffects": false` ne suffisait pas. Dès que le client importait `GAME_RULES`, Zod revenait en entier, parce que `index.ts` faisait `export *` depuis `rules.js` et depuis `protocol.js`, qui réexporte aussi `GAME_RULES`. Face à ces deux chemins, esbuild conservait `protocol.js`, donc Zod. La solution est un export nommé explicite dans `index.ts` (`export { GAME_RULES } from './rules.js'`), qui l'emporte sur les `export *`. Vérifié par essais avec `GAME_RULES` importé dans le client :
- sans `sideEffects: false` : 728 kB, Zod présent ;
- `sideEffects: false` avec deux `export *` : 728 kB, Zod présent ;
- `sideEffects: false` avec l'export nommé : 269 kB, sans Zod.

Il faut donc les deux.

**Contrepartie.** Le client ne vérifie plus en détail la forme des messages du serveur : il lui fait confiance, ce qui est cohérent avec un serveur qui fait autorité. Un message mal formé est ignoré s'il n'a pas de champ `event` ; sinon, c'est un bug serveur que les tests e2e (qui, eux, valident les réponses avec Zod) doivent attraper.

## Reconnexion : le jeton partagé entre onglets

**Constat.** À l'étape 6, le client rangeait le `playerToken` dans `localStorage`, par table. En préparant l'interface, j'ai remarqué que `localStorage` est commun à tous les onglets d'un même site. Si deux onglets du même navigateur rejoignent la même table (exactement le scénario de test : deux joueurs et un spectateur), le second envoie le jeton du premier, et le serveur, qui fait confiance au jeton, lui rend la place du premier joueur. La connexion du premier onglet est alors fermée avec le code 4000.

**Correction.** Le jeton est désormais rangé dans `sessionStorage`, propre à chaque onglet et conservé quand on recharge la page. C'est exactement la portée voulue : une place par onglet. L'onglet garde aussi la table, le pseudo et le rôle, ce qui permet de reprendre la place automatiquement au rechargement.

**Limite.** La fonction « dupliquer l'onglet » des navigateurs copie aussi `sessionStorage` : le double reprend la place de l'original. Celui-ci reçoit le code 4000 et affiche « Votre place a été reprise depuis un autre onglet ».
