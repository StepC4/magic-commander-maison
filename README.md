# Magic Commander Maison

Logiciel fait maison pour jouer à Magic: The Gathering en Commander (2 à 4 joueurs) entre amis, à distance.
Usage privé et non lucratif. Les données et images des cartes viennent de [Scryfall](https://scryfall.com).

## État d'avancement

1. **Deck building** ✅ : recherche de cartes avec filtres, decks sauvegardés, import de listes (Moxfield, Archidekt, mtgtop8 .mwDeck), vérification Commander (100 cartes, singleton, identité couleur, cartes bannies en Duel ou en multijoueur).
2. **Moteur de règles et table de jeu** 🟡 (jalon 1 fait) : partie de 2 à 4 joueurs sur le même ordinateur, tours et phases, priorité et pile, mana (engagement automatique), combat avec les mots-clés courants, règles Commander (taxe, retour en zone de commandement, 21 blessures), mulligan, outils manuels pour les cartes pas encore programmées. Reste : programmer les effets des cartes des 5 decks.
3. Jeu en réseau (partie hébergée par un joueur) : à venir.
4. Installateur Windows : à venir.

## Lancer le logiciel (développement)

Prérequis : [Node.js](https://nodejs.org) 22 ou plus récent.

```bash
npm install
npm start          # construit puis ouvre l'application
npm test           # tests automatiques
```

## Comment jouer (pour l'instant)

- **Jouer** → choisis le nombre de joueurs et les decks → **Lancer la partie**.
- Clique sur une carte en surbrillance verte pour la jouer : le mana est engagé automatiquement.
- Clique sur un terrain pour l'engager à la main si tu préfères choisir.
- Au combat : clique sur tes créatures pour attaquer ; pour bloquer, clique sur ta créature puis sur l'attaquant.
- **Clic droit** sur une carte ou un joueur : outils manuels (déplacer une carte, marqueurs, points de vie, piocher, chercher dans la bibliothèque). Ils servent pour les cartes dont l'effet n'est pas encore programmé ; ils sont notés en orange dans le journal.
- **Annuler** revient à l'action précédente.

## Moteur de règles

Le moteur (`src/engine/`) est indépendant de l'interface : l'état de la partie est un objet JSON, et `applyAction(db, état, action)` renvoie le nouvel état ou une erreur de règle. Le même moteur servira au jeu en réseau.

- `game.ts` : tours, priorité, pile, combat, actions basées sur l'état.
- `mana.ts` : coûts et capacités de mana.
- `scripts.ts` : effets programmés des cartes (ajouter une carte = ajouter une entrée).

## Cartes gérées

Le catalogue contient les cartes des decks de `data/decks/` (et de `data/extra-cards.txt` si ce fichier existe).
Pour ajouter des cartes : ajoute un deck dans `data/decks/` ou une liste dans `data/extra-cards.txt`, puis lance `npm run fetch-cards`.
