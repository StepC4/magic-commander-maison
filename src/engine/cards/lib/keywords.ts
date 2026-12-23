// Bibliothèque commune : mots-clés à coût ou à déclenchement (suspension, équiper, Classe, équipage, distorsion,
// convocation, improvisation, exhumation, annihilateur, « quand vous lancez »).
import type { CardDb } from "../../../shared/cards.ts";
import { defineChoice, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isInstant, power } from "../../characteristics.ts";
import { applyEtbRules, isSorcerySpeed } from "../../game.ts";
import { log, moveCard, playerName, sacrifice } from "../../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../../types.ts";
import { alive, choose, delay, self, targetCard } from "./base.ts";

/** Suspension N—coût : exiler la carte de sa main avec N marqueurs de temps. */
export function suspend(n: number, cost: string): ActivatedAbility {
  return {
    label: `Suspendre ${n} — ${cost}`,
    zone: "hand",
    cost: { mana: cost },
    immediate: true,
    restriction: (db, state, inst) => (isInstant(cardData(db, inst)) || isSorcerySpeed(state, inst.owner) ? null : "On suspend seulement quand on pourrait lancer la carte."),
    resolve: ({ state, source }) => {
      if (!source || source.zone !== "hand") return;
      moveCard(state, source.iid, "exile");
      const c = state.cards[source.iid];
      c.counters.time = n;
      c.suspendedBy = c.owner;
      log(state, `${playerName(state, c.owner)} suspend ${c.name} (${n} marqueurs de temps).`);
    },
  };
}

/** Équipement : attacher à une créature qu'on contrôle. */
export function equip(cost: string): ActivatedAbility {
  return {
    label: `Équiper ${cost}`,
    cost: { mana: cost },
    sorcery: true,
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    resolve: ({ state, source, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!source || source.zone !== "battlefield" || !t) return;
      source.attachedTo = t.iid;
      log(state, `${source.name} est attaché à ${t.name}.`);
    },
  };
}

/** Classe : passer au niveau suivant (rituel). */
export const classLevel = (inst: CardInstance | undefined) => inst?.classLevel ?? 1;

export function levelUp(level: number, cost: string): ActivatedAbility {
  return {
    label: `Niveau ${level} (${cost})`,
    cost: { mana: cost },
    sorcery: true,
    restriction: (_db, _s, inst) => (classLevel(inst) === level - 1 ? null : `Il faut être au niveau ${level - 1}.`),
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.classLevel = level;
      log(state, `${source.name} passe au niveau ${level}.`);
    },
  };
}

/** Animer un permanent jusqu'à la fin du tour (terrains qui deviennent des créatures, véhicules). */
export function becomeCreature(label: string, mana: string, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
  return {
    label,
    cost: { mana },
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.animated = { ...a };
      log(state, `${source.name} devient une créature ${a.power}/${a.toughness} jusqu'à la fin du tour.`);
    },
  };
}

/** Équipage N : engager des créatures de force totale N ou plus. */
export function crew(n: number, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
  return {
    label: `Équipage ${n} (engager une créature de force ${n} ou plus)`,
    cost: { tapCreatures: { n: 1, label: `une créature de force ${n} ou plus`, filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= n } },
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.animated = { ...a };
      log(state, `${source.name} est piloté : c'est une créature artefact ${a.power}/${a.toughness} jusqu'à la fin du tour.`);
    },
  };
}

/** Distorsion : lancée pour son coût de distorsion depuis la main, exilée à la prochaine étape de fin. */
export function warpSpell(cost: string, summary: string): SpellScript {
  return {
    targets: [],
    summary,
    alt: [{ key: "warp", label: `Distorsion ${cost}`, cost, targets: [], available: (_db, _s, _p, inst) => inst.zone === "hand" }],
    resolve: ({ state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield" && inst.castMode === "warp") delay(state, "warpExile", controller, { iid: inst.iid });
    },
  };
}

/** Convocation : depuis la main, engager une créature ajoute un mana réservé à ce sort. */
export const convoke: ActivatedAbility = {
  label: "Convocation : engager une créature pour payer {1} ou un mana de sa couleur",
  zone: "hand",
  cost: { tapCreatures: { n: 1, label: "une créature dégagée", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
  isMana: true,
  resolve: ({ db, state, controller, item, source }) => {
    const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
    const creature = iid ? state.cards[iid] : undefined;
    if (!creature || !source) return;
    const colors = cardData(db, creature).colors as ManaColor[];
    // On prend de préférence une couleur dont le sort a besoin.
    const need = cardData(db, source).manaCost;
    const color: ManaColor = colors.find((c) => need.includes(`{${c}}`)) ?? colors[0] ?? "C";
    const p = state.players[controller];
    const only = `card:${source.iid}`;
    const entry = p.restricted.find((r) => r.color === color && r.only === only);
    if (entry) entry.n++;
    else p.restricted.push({ color, n: 1, only });
    // Créatures ayant convoqué ce sort (Lethal Scheme).
    if (source.convoked?.turn !== state.turn) source.convoked = { turn: state.turn, iids: [] };
    source.convoked.iids.push(creature.iid);
    log(state, `${playerName(state, controller)} engage ${creature.name} pour convoquer (${source.name}).`);
  },
};

const isArtifactInst = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst));

/** Improvisation : depuis la main, engager un artefact ajoute {1} réservé à ce sort. */
export const improvise: ActivatedAbility = {
  label: "Improvisation : engager un artefact pour payer {1}",
  zone: "hand",
  cost: { tapCreatures: { n: 1, label: "un artefact dégagé", filter: isArtifactInst } },
  isMana: true,
  resolve: ({ state, controller, item, source }) => {
    const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
    if (!iid || !source) return;
    const p = state.players[controller];
    const only = `card:${source.iid}`;
    const entry = p.restricted.find((r) => r.color === "C" && r.only === only);
    if (entry) entry.n++;
    else p.restricted.push({ color: "C", n: 1, only });
    log(state, `${playerName(state, controller)} engage ${state.cards[iid]?.name} pour improviser (${source.name}).`);
  },
};

/** Met une carte (cimetière, bibliothèque…) sur le champ de bataille sous le contrôle de `controller`. */
export function putOnto(db: CardDb, state: GameState, iid: string, controller: number) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst) return;
  inst.controller = controller;
  applyEtbRules(db, state, iid, 0);
}

/** « Quand vous lancez ce sort » (la carte sur la pile voit son propre lancement). */
export function onCast(label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility {
  return { label, event: "cast", fromGraveyard: true, condition: (_db, _s, me, e) => e.iid === me.iid, targets, resolve };
}

/** Annihilateur N : le joueur défenseur sacrifie N permanents de son choix. */
export function annihilator(n: number): TriggeredAbility {
  return {
    label: `Annihilateur ${n}`,
    event: "attacks",
    condition: self,
    resolve: ({ state, event }) => {
      const d = event.defender;
      if (d === undefined) return;
      const options = battlefieldOf(state, d).map((i) => i.iid);
      if (!options.length) return;
      choose(state, d, `Annihilateur ${n} : choisis ${n} permanent(s) à sacrifier.`, options, n, n, "annihilate");
    },
  };
}

defineChoice("annihilate", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

/** Exhumation {N} : revient du cimetière avec la célérité, exilée à la prochaine étape de fin ou si elle part. */
export function unearth(cost: string): ActivatedAbility {
  return {
    label: `Exhumation ${cost}`,
    zone: "graveyard",
    sorcery: true,
    cost: { mana: cost },
    resolve: ({ db, state, controller, source }) => {
      if (source?.zone !== "graveyard") return;
      putOnto(db, state, source.iid, controller);
      const inst = state.cards[source.iid];
      inst.unearthed = true;
      inst.grants.push("Haste");
      delay(state, "unearthExile", controller, { iid: inst.iid });
      log(state, `${inst.name} est exhumé.`);
    },
  };
}
