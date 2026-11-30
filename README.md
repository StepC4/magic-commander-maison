# Magic Commander Maison

Logiciel fait maison pour jouer à Magic: The Gathering en Commander (2 à 4 joueurs) entre amis, à distance.
Usage privé et non lucratif. Les données et images des cartes viennent de [Scryfall](https://scryfall.com).

## État d'avancement

1. **Deck building** ✅ : recherche de cartes avec filtres, decks sauvegardés, import de listes (Moxfield, Archidekt, mtgtop8 .mwDeck), vérification Commander (100 cartes, singleton, identité couleur, cartes bannies en Duel ou en multijoueur).
2. Moteur de règles et table de jeu : à venir.
3. Jeu en réseau (partie hébergée par un joueur) : à venir.
4. Installateur Windows : à venir.

## Lancer le logiciel (développement)

Prérequis : [Node.js](https://nodejs.org) 22 ou plus récent.

```bash
npm install
npm start          # construit puis ouvre l'application
npm test           # tests automatiques
```

## Cartes gérées

Le catalogue contient les cartes des decks de `data/decks/` (et de `data/extra-cards.txt` si ce fichier existe).
Pour ajouter des cartes : ajoute un deck dans `data/decks/` ou une liste dans `data/extra-cards.txt`, puis lance `npm run fetch-cards`.
