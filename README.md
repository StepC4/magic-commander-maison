# Magic Commander Maison

Logiciel fait maison pour jouer à Magic: The Gathering en Commander (2 à 4 joueurs) entre amis, à distance.
Usage privé et non lucratif. Les données et images des cartes viennent de [Scryfall](https://scryfall.com).

## Installer (Windows)

Télécharge `Magic-Commander-Maison-Setup-<version>.exe` depuis la [dernière version publiée](https://github.com/StepC4/magic-commander-maison/releases/latest) et lance-le.

- L'installateur n'est pas signé : si Windows le bloque (« Windows a protégé votre ordinateur » ou Contrôle intelligent des applications), il faut autoriser l'exécution ou désactiver ce contrôle.
- Ensuite, l'application se met à jour toute seule : quand une nouvelle version est publiée, elle la télécharge et propose de redémarrer pour l'installer.

## État d'avancement

1. **Deck building** ✅ : recherche de cartes avec filtres, decks sauvegardés, import de listes (Moxfield, Archidekt, mtgtop8 .mwDeck), vérification Commander (100 cartes, singleton, identité couleur, cartes bannies en Duel ou en multijoueur).
2. **Moteur de règles et table de jeu** ✅ : tours et phases, priorité et pile, mana (engagement automatique), combat avec les mots-clés courants, attaque des joueurs et des planeswalkers, règles Commander (taxe, retour en zone de commandement, 21 blessures de commandant), mulligan, actions basées sur l'état. Toutes les cartes des 17 decks fournis sont programmées.
3. **Jeu en réseau** ✅ : un joueur héberge la partie sur son ordinateur, les autres le rejoignent.
4. **Installateur Windows** ✅ : avec mises à jour automatiques.

## Decks fournis

Toutes les cartes de ces decks ont leur effet programmé (`npm run coverage` pour le vérifier) :

| Deck | Commandant |
| --- | --- |
| animar-anthony | Animar, Soul of Elements |
| Animar | Animar, Soul of Elements |
| Arcades | Arcades, the Strategist |
| Brago | Brago, King Eternal |
| Bristly Bill | Bristly Bill, Spine Sower |
| Daretti | Daretti, Scrap Savant |
| Electro | Electro, Assaulting Battery |
| Jhoira (Ageless Innovator) | Jhoira, Ageless Innovator |
| Jhoira (Weatherlight Captain) | Jhoira, Weatherlight Captain |
| Kenrith | Kenrith, the Returned King |
| Sai | Sai, Master Thopterist |
| The First Sliver | The First Sliver |
| The Notary Hobbits | The Notary Hobbits |
| The Ur-Dragon | The Ur-Dragon |
| Urza | Urza, Lord High Artificer |
| Vorel | Vorel of the Hull Clade |

D'autres cartes, hors de ces decks, sont aussi programmées et disponibles dans le deck building : la liste est dans `data/extra-cards.txt` (terrains bicolores et tricolores, cartes Animar et Slivers supplémentaires…). Pour en ajouter, il suffit de compléter ce fichier puis de lancer `npm run fetch-cards` (puis `npm run fetch-names` pour les noms français, allemands, espagnols, italiens et portugais).

Les listes importées peuvent utiliser les noms de cartes en français, allemand, espagnol, italien ou portugais : ils sont traduits en noms officiels anglais (`data/names-localized.json`) à l'import et au chargement des decks.

Les jetons créés par les cartes ont leur image Scryfall (`src/shared/tokenImages.ts`). Quand une carte avec un nouveau jeton est programmée, `npm run fetch-token-images` récupère les images manquantes.

## Comment jouer

### Lancer une partie

- **Jouer** → choisis le nombre de joueurs et les decks → **Lancer la partie** (tous sur le même ordinateur).
- **Jouer → Héberger** : ta fenêtre devient la table de la partie (port 47800). Donne ton adresse IP aux autres joueurs.
- **Jouer → Rejoindre** : tape l'adresse IP de l'hôte.
- Pour jouer à distance, le plus simple est un réseau privé virtuel comme [Radmin VPN](https://www.radmin-vpn.com) ou [Tailscale](https://tailscale.com) ; sinon l'hôte doit ouvrir le port 47800 sur sa box.
- Points de vie de départ : 20 en duel, 40 à 3 ou 4 joueurs.

### Pendant la partie

- Clique sur une carte pour voir la liste de ses effets. Les cartes jouables sont en surbrillance ; celles qui ont une capacité activable (hors mana) sont encadrées en vert.
- Le mana est engagé automatiquement ; clique sur un terrain pour l'engager toi-même si tu préfères choisir.
- Les cibles se choisissent toujours à la main, jamais automatiquement.
- **Combat** : clique sur tes créatures pour attaquer. S'il y a plusieurs adversaires ou un planeswalker adverse, un menu par attaquant permet de choisir qui (ou quel planeswalker) il attaque. Pour bloquer, clique sur ta créature puis sur l'attaquant.
- **Clic droit** sur une carte ou un joueur, ou **clic gauche** sur une carte sans effet à activer (ou bouton « Outils manuels » du menu de la carte) : outils manuels. Sur une carte : engager/dégager, déplacer, retirer les blessures, marqueurs de toutes sortes (+1/+1, -1/-1, loyauté, charge… ou un autre nom), 1, 5, 10 ou N à la fois, ajouter du mana à sa réserve, créer un jeton copie, créer les jetons que la carte sait faire (ou n'importe quel jeton connu), donner le contrôle à un autre joueur. Sur un joueur : points de vie, piocher, mélanger, ajouter du mana (couleur et quantité) à sa réserve, créer un jeton pour lui. Ils sont notés en orange dans le journal.
- **Boucles** (Kiki-Jiki + Pestermite…) : quand une suite d'actions ramène la table exactement à la même situation (mêmes cartes engagées, même pile vide) en ayant gagné quelque chose (jetons, cartes piochées, marqueurs, mana, points de vie…), un bandeau vert propose de répéter la boucle N fois. Le logiciel rejoue alors exactement les mêmes actions et s'arrête de lui-même si un tour de boucle devient impossible.

### Raccourcis clavier

| Touche | Effet |
| --- | --- |
| **Espace** | Valide le bouton principal (passer, attaquer, confirmer…), en commençant par l'écran de changement de joueur puis la fenêtre ouverte. |
| **M** | Tout le mana : engage tous tes producteurs de mana. |
| **Ctrl+Z** | Revenir en arrière. |

## Développement

Prérequis : [Node.js](https://nodejs.org) 22 ou plus récent.

```bash
npm install
npm start          # construit puis ouvre l'application
npm test           # tous les tests (~1 min)
npm run test:changed  # seulement les tests touchés par tes changements (contre main)
npm run typecheck  # vérification des types
npm run coverage   # cartes programmées, deck par deck (--list pour le détail)
npm run coverage:mes-decks   # idem pour les decks enregistrés dans l'application installée
```

Pour faire jouer l'IA contre elle-même avec les decks enregistrés dans l'application (toutes les paires de decks) :
`DECKS="$APPDATA/magic-commander-maison/decks.json" node scripts/ai-match.ts 2 21 0` (variables `BUDGET`, `TURNS`, `LOG=1` : voir le haut du script).

Pour vérifier qu'une réorganisation du code ne change aucun comportement : `node scripts/fingerprint.ts 16 4` avant et après (parties IA rejouées à l'identique avec une horloge simulée) : l'empreinte globale doit être la même.

Pour tester le réseau sans Electron : `npm run dev:host` dans un terminal, puis `npm run dev`.

### Moteur de règles

Le moteur (`src/engine/`) est indépendant de l'interface : l'état de la partie est un objet JSON, et `applyAction(db, état, action)` renvoie le nouvel état ou une erreur de règle. En réseau, c'est la fenêtre de l'hôte qui applique les règles.

- `game.ts` : point d'entrée du moteur ; le code est réparti dans `game/` : `setup.ts` (création de la partie), `actions.ts` (applyAction), `pending.ts` (choix en attente), `turns.ts` (tours et étapes), `lands.ts` (terrains et mana), `costs.ts` (coûts des sorts), `stack.ts` (lancement, pile, résolution), `abilities.ts` (capacités activées), `combat.ts`, `stateBased.ts` (actions basées sur l'état), `queries.ts` (aides pour l'interface et l'IA), `copies.ts` (cibles des copies).
- `ai.ts` : point d'entrée de l'IA ; le code est réparti dans `ai/` : `evaluate.ts` (note d'une position), `combos.ts`, `groupHug.ts`, `quick.ts` (choix rapides), `simulate.ts`, `candidates.ts` (coups possibles), `combat.ts`, `pending.ts`, `priority.ts` (aiDecide), `choices.ts` (choix propres à certaines cartes), `settings.ts`. Les fichiers `aiSai.ts`, `aiVorel.ts`… gardent les réglages propres à un deck.
- `ops.ts` : opérations de base (déplacer une carte, blessures, marqueurs, jetons).
- `mana.ts` : coûts et capacités de mana.
- `compile.ts` : capacités reconnues automatiquement à partir du texte des cartes.
- `reader.ts` : lecteur automatique du texte des cartes simples (sorts « pioche N », « N blessures à n'importe quelle cible », « détruis la créature ciblée », jetons, capacités d'arrivée, de mort, d'attaque, d'entretien, capacités activées…). Tout ou rien : une carte dont une seule phrase n'est pas reconnue avec certitude reste à écrire à la main. Il ne s'applique pas aux cartes qui ont un script dans `cards/`. Mesure sur toutes les cartes Magic : `node scripts/reader-check.ts <oracle-cards.jsonl de Scryfall> [--list 50]`.
- `cards/` : effets programmés à la main, un fichier par deck.
- `cards/lib/` : bibliothèque commune des scripts de cartes (cibles, Trésors, regard/surveillance, clignoter, réanimer, équiper, équipage, suspension, présage, Classe, donjons, terrains filtres, pile…). Un nouveau fichier de deck importe ces aides depuis `./lib/index.ts` au lieu de les réécrire ou de les importer d'un autre deck.

### Ajouter des cartes ou un deck

Le catalogue contient les cartes des decks de `data/decks/` (et de `data/extra-cards.txt` si ce fichier existe).
Pour ajouter des cartes : ajoute un deck dans `data/decks/` ou une liste dans `data/extra-cards.txt`, puis lance `npm run fetch-cards`.
Une ligne `// NOM DU DECK : …` en tête d'un fichier de deck lui donne un nom personnalisé.

### Publier une version

1. Augmenter `version` dans `package.json`.
2. Lancer le workflow **Installateur Windows** (onglet Actions → Run workflow) : il fabrique l'installateur et le publie dans la release `v<version>`.
