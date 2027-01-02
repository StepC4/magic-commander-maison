// Sorts d'élimination et de blessures.
import { BASIC_LANDS } from "../../shared/cards.ts";
import { defineCard, defineChoice, type SpellScript } from "../cardScripts.ts";
import { cardData, controlsSwamp, power, toughness } from "../characteristics.ts";
import { askYesNo, autoPay, planManaPayment } from "../game.ts";
import { dealDamage, describeTarget, destroy, gainLife, log, moveCard, playerName, shuffle } from "../ops.ts";
import { searchLibrary } from "../effects.ts";
import { possibleTargets } from "../targets.ts";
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
    summary: "3 blessures à n'importe quelle cible. Le joueur touché (ou le contrôleur du permanent) peut payer {R}{R} pour copier le sort.",
    resolve({ state, db, item }) {
      const sourceIid = item.iid ?? (item.data?.copyOf as string | undefined);
      const source = sourceIid ? (state.cards[sourceIid] ?? null) : null;
      const t = item.targets[0];
      if (!t) return;
      dealDamage(state, db, source, t, 3);
      // « That player or that permanent's controller may pay {R}{R}. »
      const who = t.kind === "player" ? t.player : t.kind === "card" && state.cards[t.iid]?.zone === "battlefield" ? state.cards[t.iid].controller : null;
      if (who === null || state.players[who]?.lost || !planManaPayment(db, state, who, "{R}{R}", 0)) return;
      askYesNo(state, who, "Chain Lightning : payer {R}{R} pour copier le sort ?", "chainLightningPay", { copyOf: sourceIid ?? null });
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
      // « Its controller may search » : il choisit le terrain de base, ou rien.
      searchLibrary(db, state, ctrl, (c) => BASIC_LANDS.has(c.name) || (c.typeLine.includes("Basic") && c.typeLine.includes("Land")), {
        to: "battlefield",
        tapped: true,
        prompt: `Path to Exile : ${playerName(state, ctrl)} peut chercher un terrain de base (mis en jeu engagé).`,
      });
    },
  },
  Terminate: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Détruit une créature (elle ne peut pas être régénérée).",
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (iid) destroy(state, db, iid, true);
    },
  },
  "Snuff Out": {
    targets: [{ kind: "nonblackCreature", label: "Cible : une créature non-noire" }],
    summary: "Détruit une créature non-noire (elle ne peut pas être régénérée). Si tu contrôles un Marais, tu peux payer 4 PV au lieu de son coût de mana.",
    alt: [
      {
        key: "snuffLife",
        label: "Payer 4 PV au lieu du coût de mana",
        cost: "",
        life: 4,
        targets: [{ kind: "nonblackCreature", label: "Cible : une créature non-noire" }],
        instant: true,
        available: (db, state, player) => controlsSwamp(db, state, player),
      },
    ],
    resolve({ state, db, item }) {
      const iid = cardTarget(item.targets[0]);
      if (!iid || !state.cards[iid]) return;
      destroy(state, db, iid, true);
    },
  },
  "Fatal Push": {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Détruit la créature si sa valeur de mana est 2 ou moins (4 ou moins si un de tes permanents a quitté le champ de bataille ce tour-ci : révolte).",
    resolve({ state, db, item, controller }) {
      const iid = cardTarget(item.targets[0]);
      if (!iid || state.cards[iid]?.zone !== "battlefield") return;
      const revolt = state.players[controller].leftTurn === state.turn;
      const max = revolt ? 4 : 2;
      if (cardData(db, state.cards[iid]).cmc <= max) destroy(state, db, iid);
      else log(state, `Fatal Push : ${state.cards[iid].name} a une valeur de mana trop élevée${revolt ? "" : " (pas de révolte)"}.`);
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

// Chain Lightning : le joueur touché peut payer {R}{R} pour copier le sort et choisir une nouvelle cible.
const CHAIN_SPEC = { kind: "any", label: "Cible : créature, planeswalker ou joueur" } as const;
defineChoice("chainLightningPay", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  if (!autoPay(db, state, player, "{R}{R}")) {
    log(state, `${playerName(state, player)} ne peut pas payer {R}{R}.`);
    return;
  }
  const targets = possibleTargets(state, db, CHAIN_SPEC, player, (data.copyOf as string | null) ?? undefined);
  if (!targets.length) return;
  const ask = { kind: "chooseMode" as const, player, prompt: "Chain Lightning : cible de la copie ?", modes: targets.map((t) => describeTarget(state, t)), key: "chainLightningCopy", data: { targets, copyOf: data.copyOf } };
  if (state.pending) state.queue.push(ask);
  else state.pending = ask;
});
defineChoice("chainLightningCopy", (_db, state, player, answer, data) => {
  const t = (data.targets as Target[])[answer.mode ?? 0];
  if (!t) return;
  state.stack.push({
    id: `s${state.nextId++}`,
    name: "Chain Lightning",
    controller: player,
    targets: [t],
    x: 0,
    label: `Copie de Chain Lightning → ${describeTarget(state, t)}`,
    copy: true,
    data: { copyOf: data.copyOf },
  });
  log(state, `${playerName(state, player)} paie {R}{R} et copie Chain Lightning (→ ${describeTarget(state, t)}).`);
});
