// Sorts d'élimination et de blessures.
import { BASIC_LANDS } from "../../shared/cards.ts";
import { defineCard, type SpellScript } from "../cardScripts.ts";
import { cardData, power, toughness } from "../characteristics.ts";
import { dealDamage, destroy, gainLife, log, moveCard, playerName, shuffle } from "../ops.ts";
import type { Target } from "../types.ts";


function cardTarget(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

const SPELLS: Record<string, SpellScript> = {
  "Lightning Bolt": {
    targets: [{ kind: "any", label: "Cible : créature, planeswalker ou joueur" }],
    summary: "3 blessures à n'importe quelle cible.",
    resolve({ state, db, item }) {
      dealDamage(state, db, state.cards[item.iid!], item.targets[0], 3);
    },
  },
  "Chain Lightning": {
    targets: [{ kind: "any", label: "Cible : créature, planeswalker ou joueur" }],
    summary: "3 blessures à n'importe quelle cible (la copie n'est pas gérée).",
    resolve({ state, db, item }) {
      dealDamage(state, db, state.cards[item.iid!], item.targets[0], 3);
    },
  },
  "Flame Slash": {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "4 blessures à une créature.",
    resolve({ state, db, item }) {
      dealDamage(state, db, state.cards[item.iid!], item.targets[0], 4);
    },
  },
  "Swords to Plowshares": {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Exile une créature ; son contrôleur gagne autant de vie que sa force.",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (!iid) return;
      const inst = state.cards[iid];
      const ctrl = inst.controller;
      const pow = power(db, state, inst);
      moveCard(state, iid, "exile");
      gainLife(state, ctrl, Math.max(0, pow));
    },
  },
  "Path to Exile": {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Exile une créature ; son contrôleur peut chercher un terrain de base (mis en jeu engagé).",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (!iid) return;
      const ctrl = state.cards[iid].controller;
      moveCard(state, iid, "exile");
      const p = state.players[ctrl];
      const basic = p.library.find((id) => BASIC_LANDS.has(state.cards[id].name));
      if (basic) {
        moveCard(state, basic, "battlefield");
        state.cards[basic].tapped = true;
        log(state, `${playerName(state, ctrl)} cherche ${state.cards[basic].name}.`);
      }
      shuffle(state, p.library);
    },
  },
  Terminate: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Détruit une créature (elle ne peut pas être régénérée).",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (iid) destroy(state, db, iid);
    },
  },
  "Snuff Out": {
    targets: [{ kind: "nonblackCreature", label: "Cible : une créature non-noire" }],
    summary: "Détruit une créature non-noire (le coût alternatif n'est pas géré).",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (iid) destroy(state, db, iid);
    },
  },
  "Fatal Push": {
    targets: [
      {
        kind: "creature",
        label: "Cible : une créature de valeur de mana 2 ou moins",
        where: (state, db, iid) => cardData(db, state.cards[iid]).cmc <= 2,
      },
    ],
    summary: "Détruit une créature de valeur de mana 2 ou moins (révolte non gérée).",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (iid) destroy(state, db, iid);
    },
  },
  Dismember: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Une créature prend -5/-5 jusqu'à la fin du tour.",
    resolve({ state, item }) {
      const iid = cardTarget(item.targets[0]);
      if (!iid) return;
      const inst = state.cards[iid];
      inst.boost = [inst.boost[0] - 5, inst.boost[1] - 5];
    },
  },
  "Cut Down": {
    targets: [
      {
        kind: "creature",
        label: "Cible : une créature de force + endurance 5 ou moins",
        where: (state, db, iid) => power(db, state, state.cards[iid]) + toughness(db, state, state.cards[iid]) <= 5,
      },
    ],
    summary: "Détruit une créature dont la force plus l'endurance vaut 5 ou moins.",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (iid) destroy(state, db, iid);
    },
  },
};

for (const [name, spell] of Object.entries(SPELLS)) defineCard(name, { spell, complete: true });
