// Cartes du deck Urza, Lord High Artificer : contresorts, tuteurs, artefacts de mana et verrous
// (Static Orb, Winter Orb, Back to Basics, Trinisphere…).
// Les règles générales sont dans le moteur : étape de dégagement (Orbs, Back to Basics), Trinisphere (coût des sorts),
// High Tide (mana des Îles), Narset (pioches des adversaires), Karn (capacités des artefacts adverses),
// Mana Drain (mana à la prochaine phase principale), Chrome Mox et Saprazzan Skerry (mana), Power Artifact (coût des capacités).
import { lookupCard, type Card, type CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, scriptFor, type ActivatedAbility, type AltCost, type SpellScript } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isInstant, isLand, isSorcery } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { applyEtbRules, autoPay, castWithoutPaying, counterItem, cantBeCountered, finishPermanentSpell, newInstance, RuleError } from "../game.ts";
import { addCounters, createToken, dealDamage, describeTarget, destroy, drawCards, log, loseLife, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import { possibleTargets, type TargetSpec } from "../targets.ts";
import type { GameState, StackItem, Target } from "../types.ts";
import { alive, self, targetCard } from "./brago.ts";
import { choose, orderCards } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

const APE = tokenDef("Ape", "Token Creature — Ape", 3, 3, ["G"]);
const ELEMENTAL = tokenDef("Elemental", "Token Creature — Elemental", 4, 4, ["U", "R"]);
const BIRD = tokenDef("Bird", "Token Creature — Bird", 2, 2, ["U"], ["Flying"]);

/** Le sort (pas une capacité) ciblé sur la pile. */
function targetSpell(state: GameState, t: Target | undefined): StackItem | undefined {
  const iid = targetCard(t);
  return iid ? state.stack.find((s) => s.iid === iid && !s.ability) : undefined;
}

/** Sorts ciblables : « sort d'éphémère ou de rituel », « sort non-créature »… */
const spellWhere = (label: string, ok: (c: Card) => boolean): TargetSpec => ({ kind: "spell", label, where: (state, db, iid) => ok(cardData(db, state.cards[iid])) });
const ANY_SPELL: TargetSpec = { kind: "spell", label: "Cible : un sort" };
const INSTANT_SORCERY_SPELL = spellWhere("Cible : un sort d'éphémère ou de rituel", (c) => isInstant(c) || isSorcery(c));
const NONCREATURE_SPELL = spellWhere("Cible : un sort non-créature", (c) => !isCreature(c));

/** Contrecarre un sort ; la carte va dans `zone` (cimetière, ou exil pour Force of Negation). */
function counterTo(db: CardDb, state: GameState, item: StackItem, zone: "graveyard" | "exile"): boolean {
  if (zone === "graveyard") return counterItem(db, state, item);
  if (!state.stack.includes(item)) return false;
  if (cantBeCountered(db, state, item)) {
    log(state, `${item.label} ne peut pas être contrecarré.`);
    return false;
  }
  state.stack = state.stack.filter((s) => s !== item);
  const spellInst = item.iid ? state.cards[item.iid] : undefined;
  if (spellInst && spellInst.zone === "stack") moveCard(state, spellInst.iid, "exile");
  log(state, `${item.label} est contrecarré et exilé.`);
  return true;
}

/** « Contrecarrez … à moins que son contrôleur paie {N} » : le contrôleur du sort choisit de payer ou non. */
function counterUnless(state: GameState, item: StackItem | undefined, cost: string, source: string) {
  if (!item) return;
  ask(state, { kind: "yesNo", player: item.controller, prompt: `${source} : payer ${cost} pour que ${item.name} ne soit pas contrecarré ?`, key: "payOrCounter", data: { item: item.id, cost } });
}

/** Mélange le reste des cartes regardées puis les met au-dessous de la bibliothèque (ordre aléatoire). */
function bottomRandom(state: GameState, player: number, iids: string[]) {
  const rest = iids.filter((i) => state.cards[i]?.zone === "library" && state.players[player].library.includes(i));
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
}

/** Révèle le dessus de la bibliothèque jusqu'à une carte de créature. */
function revealUntilCreature(db: CardDb, state: GameState, player: number): { creature?: string; revealed: string[] } {
  const lib = state.players[player].library;
  const revealed: string[] = [];
  for (const iid of lib) {
    if (isCreature(cardData(db, state.cards[iid]))) {
      log(state, `${playerName(state, player)} révèle ${[...revealed, iid].map((i) => state.cards[i].name).join(", ")}.`);
      return { creature: iid, revealed };
    }
    revealed.push(iid);
  }
  log(state, `${playerName(state, player)} révèle toute sa bibliothèque sans trouver de créature${revealed.length ? ` (${revealed.map((i) => state.cards[i].name).join(", ")})` : ""}.`);
  return { revealed };
}

/** Met une carte de créature sur le champ de bataille sous le contrôle de `player`. */
function putCreature(db: CardDb, state: GameState, iid: string, player: number) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst) return;
  inst.controller = player;
  applyEtbRules(db, state, iid, 0);
  log(state, `${inst.name} arrive sur le champ de bataille sous le contrôle de ${playerName(state, player)}.`);
}

/** Copie d'un sort sur la pile, puis proposition de nouvelles cibles. */
function pushCopy(state: GameState, original: { name: string; targets: Target[]; x: number; data?: Record<string, unknown> }, controller: number): StackItem {
  const copy: StackItem = {
    id: `s${state.nextId++}`,
    name: original.name,
    controller,
    targets: structuredClone(original.targets),
    x: original.x,
    label: `Copie de ${original.name}`,
    copy: true,
    data: original.data ? structuredClone(original.data) : undefined,
  };
  state.stack.push(copy);
  log(state, `${playerName(state, controller)} copie ${original.name}.`);
  return copy;
}

/**
 * « Vous pouvez choisir de nouvelles cibles pour la copie » : pour chaque cible de chaque copie,
 * le joueur garde la cible actuelle ou en choisit une autre.
 */
export function offerNewTargets(db: CardDb, state: GameState, player: number, itemIds: string[]) {
  for (const id of itemIds) {
    const item = state.stack.find((s) => s.id === id);
    if (!item) continue;
    const card = lookupCard(db, item.name);
    const specs = card ? (scriptSpecs(db, card) ?? []) : [];
    specs.forEach((spec, idx) => {
      const current = item.targets[idx];
      const options = possibleTargets(state, db, spec, player).filter((t) => !current || JSON.stringify(t) !== JSON.stringify(current));
      if (!options.length) return;
      const keep = current ? [`Garder la cible : ${describeTarget(state, current)}`] : [];
      ask(state, {
        kind: "chooseMode",
        player,
        prompt: `${item.label} : choisir une nouvelle cible (${spec.label.replace(/^Cible : /, "")}) ?`,
        modes: [...keep, ...options.map((t) => describeTarget(state, t))],
        key: "newTarget",
        data: { item: id, idx, options, keep: keep.length },
      });
    });
  }
}
function scriptSpecs(db: CardDb, card: Card): TargetSpec[] | undefined {
  return scriptFor(db, card).spell?.targets;
}

defineChoice("newTarget", (_db, state, _player, answer, data) => {
  const item = state.stack.find((s) => s.id === data.item);
  if (!item) return;
  const k = (answer.mode ?? 0) - (data.keep as number);
  if (k < 0) return;
  const t = (data.options as Target[])[k];
  if (!t) return;
  item.targets[data.idx as number] = t;
  item.label = `Copie de ${item.name} → ${item.targets.map((x) => describeTarget(state, x)).join(", ")}`;
  state.events.push(t.kind === "card" ? { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id } : { kind: "targeted", player: t.player, controller: item.controller, item: item.id });
  log(state, `Nouvelle cible pour ${item.name} : ${describeTarget(state, t)}.`);
});

// ───────────────────────── Contresorts ─────────────────────────

spell("Force of Will", {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort. Coût alternatif : 1 PV et exiler une carte bleue de ta main.",
  alt: [
    {
      key: "pitch",
      label: "Payer 1 PV et exiler une carte bleue de ta main",
      cost: "",
      life: 1,
      targets: [ANY_SPELL],
      instant: true,
      additional: { label: "une carte bleue de ta main à exiler", zone: "hand", filter: (db, _s, inst) => cardData(db, inst).colors.includes("U") },
    },
  ],
  resolve: ({ db, state, targets }) => {
    const item = targetSpell(state, targets[0]);
    if (item) counterItem(db, state, item);
  },
});

const negationResolve: SpellScript["resolve"] = ({ db, state, targets }) => {
  const item = targetSpell(state, targets[0]);
  if (item) counterTo(db, state, item, "exile");
};
spell("Force of Negation", {
  targets: [NONCREATURE_SPELL],
  summary: "Contrecarre un sort non-créature et l'exile. Hors de ton tour : exiler une carte bleue de ta main au lieu de payer.",
  alt: [
    {
      key: "pitch",
      label: "Exiler une carte bleue de ta main (pas ton tour)",
      cost: "",
      targets: [NONCREATURE_SPELL],
      instant: true,
      available: (_db, state, player) => state.activePlayer !== player,
      additional: { label: "une carte bleue de ta main à exiler", zone: "hand", filter: (db, _s, inst) => cardData(db, inst).colors.includes("U") },
      resolve: negationResolve,
    },
  ],
  resolve: negationResolve,
});

spell("Mana Drain", {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort. À ta prochaine phase principale, ajoute {C} égal à sa valeur de mana.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpell(state, targets[0]);
    if (!item) return;
    const inst = item.iid ? state.cards[item.iid] : undefined;
    const card = inst ? cardData(db, inst) : undefined;
    const mv = card ? card.cmc + ((card.manaCost.match(/\{X\}/g)?.length ?? 0) * item.x) : 0;
    counterItem(db, state, item);
    // La valeur de mana du sort est ajoutée même s'il n'a pas pu être contrecarré.
    if (mv > 0) {
      (state.mainPhaseMana ??= []).push({ player: controller, n: mv });
      log(state, `Mana Drain : ${mv} mana incolore au début de la prochaine phase principale de ${playerName(state, controller)}.`);
    }
  },
});

spell("Pact of Negation", {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort. À ton prochain entretien, paie {3}{U}{U} ou perds la partie.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpell(state, targets[0]);
    if (item) counterItem(db, state, item);
    (state.players[controller].pactCosts ??= []).push({ name: "Pact of Negation", cost: "{3}{U}{U}" });
  },
});

defineKeywordAbility("pactCost", {
  label: "Pacte : payer son coût ou perdre la partie",
  event: "upkeep",
  condition: () => false,
  resolve: ({ state, controller, item }) => {
    const cost = item.data?.cost as string;
    ask(state, { kind: "yesNo", player: controller, prompt: `${item.data?.name as string} : payer ${cost} ? (sinon tu perds la partie)`, key: "pactCostPay", data: { cost, name: item.data?.name } });
  },
});
defineChoice("pactCostPay", (db, state, player, answer, data) => {
  if (answer.yes && autoPay(db, state, player, data.cost as string)) {
    log(state, `${playerName(state, player)} paie ${data.name as string}.`);
    return;
  }
  state.players[player].lostReason = `n'a pas payé ${data.name as string}`;
});

spell("Spell Pierce", {
  targets: [NONCREATURE_SPELL],
  summary: "Contrecarre un sort non-créature à moins que son contrôleur paie {2}.",
  resolve: ({ state, targets }) => counterUnless(state, targetSpell(state, targets[0]), "{2}", "Spell Pierce"),
});

spell("Miscast", {
  targets: [INSTANT_SORCERY_SPELL],
  summary: "Contrecarre un sort d'éphémère ou de rituel à moins que son contrôleur paie {3}.",
  resolve: ({ state, targets }) => counterUnless(state, targetSpell(state, targets[0]), "{3}", "Miscast"),
});

spell(
  "Flusterstorm",
  {
    targets: [INSTANT_SORCERY_SPELL],
    summary: "Contrecarre un sort d'éphémère ou de rituel à moins que son contrôleur paie {1}. Tempête (nouvelles cibles possibles pour les copies).",
    resolve: ({ state, targets }) => counterUnless(state, targetSpell(state, targets[0]), "{1}", "Flusterstorm"),
  },
  {
    triggered: [
      {
        label: "Tempête : une copie par sort lancé avant lui ce tour-ci",
        event: "cast",
        // Le nombre de sorts lancés avant celui-ci est fixé au moment du lancement.
        condition: (_db, state, me, e) => {
          if (e.iid !== me.iid) return false;
          e.amount = state.players.reduce((n, p) => n + p.spellsCast, 0) - 1;
          return true;
        },
        fromGraveyard: true,
        resolve: ({ db, state, controller, event }) => {
          const n = event.amount ?? 0;
          if (n <= 0) return;
          const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
          const base = original ?? { name: "Flusterstorm", targets: [], x: 0 };
          const ids: string[] = [];
          for (let i = 0; i < n; i++) ids.push(pushCopy(state, base, controller).id);
          log(state, `Tempête : ${n} copie(s) de Flusterstorm.`);
          offerNewTargets(db, state, controller, ids);
        },
      },
    ],
  },
);

spell("Swan Song", {
  targets: [spellWhere("Cible : un sort d'enchantement, d'éphémère ou de rituel", (c) => isEnchantment(c) || isInstant(c) || isSorcery(c))],
  summary: "Contrecarre un sort d'enchantement, d'éphémère ou de rituel ; son contrôleur crée un Oiseau 2/2 volant.",
  resolve: ({ db, state, targets }) => {
    const item = targetSpell(state, targets[0]);
    if (!item) return;
    counterItem(db, state, item);
    createToken(state, item.controller, BIRD, 1);
    log(state, `${playerName(state, item.controller)} crée un jeton Oiseau 2/2 bleu volant.`);
  },
});

// Mindbreak Trap : « exilez n'importe quel nombre de sorts ciblés » (une à cinq cibles), gratuit si un adversaire a lancé trois sorts ce tour-ci.
const trapTargets = (n: number): TargetSpec[] => Array.from({ length: n }, (_, i) => ({ kind: "spell" as const, label: `Cible : un sort (${i + 1}/${n})` }));
const trapResolve: SpellScript["resolve"] = ({ state, targets }) => {
  const iids = [...new Set(targets.map(targetCard).filter((i): i is string => !!i))];
  for (const iid of iids) {
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (!item) continue;
    moveCard(state, iid, "exile");
    log(state, `${item.name} est exilé (Mindbreak Trap).`);
  }
};
const trapFree = (_db: CardDb, state: GameState, player: number) => state.players.some((p) => p.id !== player && !p.lost && p.spellsCast >= 3);
const trapModes: AltCost[] = [];
for (let n = 1; n <= 5; n++) {
  if (n > 1) trapModes.push({ key: `t${n}`, label: `${n} sorts ciblés`, cost: "{2}{U}{U}", targets: trapTargets(n), instant: true, resolve: trapResolve });
  trapModes.push({ key: `free${n}`, label: `Payer {0} (un adversaire a lancé 3 sorts) — ${n} sort${n > 1 ? "s" : ""} ciblé${n > 1 ? "s" : ""}`, cost: "{0}", targets: trapTargets(n), instant: true, available: trapFree, resolve: trapResolve });
}
spell("Mindbreak Trap", {
  targets: trapTargets(1),
  summary: "Exile n'importe quel nombre de sorts ciblés (choisis le mode selon le nombre de cibles). {0} si un adversaire a lancé trois sorts ou plus ce tour-ci.",
  alt: trapModes,
  resolve: trapResolve,
});

spell("Narset's Reversal", {
  targets: [INSTANT_SORCERY_SPELL],
  summary: "Copie un sort d'éphémère ou de rituel (nouvelles cibles possibles), puis le renvoie dans la main de son propriétaire.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpell(state, targets[0]);
    if (!item?.iid) return;
    const copy = pushCopy(state, item, controller);
    const inst = state.cards[item.iid];
    moveCard(state, item.iid, "hand");
    log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
    offerNewTargets(db, state, controller, [copy.id]);
  },
});

spell("Sink into Stupor // Soporific Springs", {
  targets: [{ kind: "spellOrNonlandPermanentOpponent", label: "Cible : un sort ou un permanent non-terrain qu'un adversaire contrôle" }],
  summary: "Renvoie dans la main de son propriétaire un sort ou un permanent non-terrain adverse. (Face arrière : terrain.)",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    const inst = iid ? state.cards[iid] : undefined;
    if (!inst || (inst.zone !== "stack" && inst.zone !== "battlefield")) return;
    moveCard(state, inst.iid, "hand");
    log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
  },
});

// ───────────────────────── Tuteurs ─────────────────────────

const instantOrSorcery = (c: Card) => isInstant(c) || isSorcery(c);
spell("Mystical Tutor", {
  targets: [],
  summary: "Cherche un éphémère ou un rituel, le révèle, mélange et le met sur le dessus.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, instantOrSorcery, { to: "library-top", reveal: true, prompt: "Choisis un éphémère ou un rituel à mettre sur le dessus de ta bibliothèque." }),
});
spell("Personal Tutor", {
  targets: [],
  summary: "Cherche un rituel, le révèle, mélange et le met sur le dessus.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isSorcery, { to: "library-top", reveal: true, prompt: "Choisis un rituel à mettre sur le dessus de ta bibliothèque." }),
});
spell("Merchant Scroll", {
  targets: [],
  summary: "Cherche un éphémère bleu, le révèle et le met dans ta main.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isInstant(c) && c.colors.includes("U"), { to: "hand", reveal: true, prompt: "Choisis un éphémère bleu." }),
});
spell("Solve the Equation", {
  targets: [],
  summary: "Cherche un éphémère ou un rituel, le révèle et le met dans ta main.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, instantOrSorcery, { to: "hand", reveal: true, prompt: "Choisis un éphémère ou un rituel." }),
});

spell("Reshape", {
  targets: [],
  additional: { label: "un artefact à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier un artefact. Cherche un artefact de valeur de mana X ou moins et le met sur le champ de bataille.",
  resolve: ({ db, state, controller, item }) =>
    searchLibrary(db, state, controller, (c) => isArtifact(c) && c.cmc <= item.x, { to: "battlefield", prompt: `Choisis un artefact de valeur de mana ${item.x} ou moins.` }),
});

const scourSearch: SpellScript["resolve"] = ({ db, state, controller }) =>
  searchLibrary(db, state, controller, isArtifact, { to: "hand", reveal: true, prompt: "Choisis un artefact à mettre dans ta main." });
const scourReturn: SpellScript["resolve"] = ({ state, targets }) => {
  const iid = targetCard(targets[0]);
  const inst = iid ? state.cards[iid] : undefined;
  if (inst?.zone !== "graveyard") return;
  moveCard(state, inst.iid, "hand");
  log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
};
const ARTIFACT_IN_YARD: TargetSpec = { kind: "yourGraveyardCard", label: "Cible : une carte d'artefact de ton cimetière", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) };
spell("Scour for Scrap", {
  targets: [],
  summary: "Choisis un mode ou les deux : chercher un artefact (dans ta main) ; reprendre un artefact de ton cimetière.",
  alt: [
    { key: "return", label: "Mode 2 seul : reprendre un artefact de ton cimetière", cost: "{3}{U}", targets: [ARTIFACT_IN_YARD], instant: true, resolve: scourReturn },
    {
      key: "both",
      label: "Les deux modes",
      cost: "{3}{U}",
      targets: [ARTIFACT_IN_YARD],
      instant: true,
      resolve: (ctx) => {
        scourSearch(ctx);
        scourReturn(ctx);
      },
    },
  ],
  resolve: scourSearch,
});

spell("Gifts Ungiven", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "Cherche jusqu'à quatre cartes de noms différents ; l'adversaire en choisit deux pour ton cimetière, les autres vont dans ta main.",
  resolve: ({ state, controller, targets }) => {
    const opp = targets[0]?.kind === "player" ? targets[0].player : null;
    state.events.push({ kind: "search", player: controller });
    const lib = state.players[controller].library;
    if (!lib.length) return;
    ask(state, { kind: "choosePermanents", player: controller, prompt: "Gifts Ungiven : choisis jusqu'à quatre cartes de noms différents.", options: [...lib], min: 0, max: Math.min(4, lib.length), key: "giftsPick", data: { opp } });
  },
});
defineChoice("giftsPick", (db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  const names = chosen.map((i) => cardData(db, state.cards[i]).name);
  if (new Set(names).size !== names.length) throw new RuleError("Gifts Ungiven : les cartes doivent avoir des noms différents.");
  const opp = data.opp as number | null;
  if (chosen.length) log(state, `${playerName(state, player)} révèle ${names.join(", ")}.`);
  if (!chosen.length || opp === null || state.players[opp]?.lost) {
    for (const i of chosen) moveCard(state, i, "hand");
    shuffle(state, state.players[player].library);
    return;
  }
  const n = Math.min(2, chosen.length);
  ask(state, { kind: "choosePermanents", player: opp, prompt: `Gifts Ungiven : choisis ${n} carte(s) qui iront au cimetière de ${playerName(state, player)} (les autres vont dans sa main).`, options: chosen, min: n, max: n, key: "giftsSplit", data: { caster: player, cards: chosen } });
});
defineChoice("giftsSplit", (_db, state, _p, answer, data) => {
  const caster = data.caster as number;
  const yard = answer.iids ?? [];
  for (const i of data.cards as string[]) {
    if (state.cards[i]?.zone !== "library") continue;
    moveCard(state, i, yard.includes(i) ? "graveyard" : "hand");
  }
  log(state, `Gifts Ungiven : ${yard.map((i) => state.cards[i].name).join(", ") || "rien"} au cimetière, le reste dans la main de ${playerName(state, caster)}.`);
  shuffle(state, state.players[caster].library);
});

spell("Bribery", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "Cherche une créature dans la bibliothèque d'un adversaire et la met sur le champ de bataille sous ton contrôle ; il mélange.",
  resolve: ({ db, state, controller, targets }) => {
    const opp = targets[0]?.kind === "player" ? targets[0].player : null;
    if (opp === null) return;
    state.events.push({ kind: "search", player: controller });
    const options = state.players[opp].library.filter((i) => isCreature(cardData(db, state.cards[i])));
    if (!options.length) {
      log(state, `${playerName(state, controller)} ne trouve aucune créature.`);
      shuffle(state, state.players[opp].library);
      return;
    }
    ask(state, { kind: "choosePermanents", player: controller, prompt: `Bribery : choisis une créature de la bibliothèque de ${playerName(state, opp)}.`, options, min: 0, max: 1, key: "bribery", data: { opp } });
  },
});
defineChoice("bribery", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) putCreature(db, state, iid, player);
  shuffle(state, state.players[data.opp as number].library);
});

spell("Transmute Artifact", {
  targets: [],
  summary: "Sacrifie un artefact ; cherche un artefact : il arrive si sa valeur de mana n'est pas plus grande, sinon paie la différence.",
  resolve: ({ db, state, controller }) => {
    const mine = battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i))).map((i) => i.iid);
    if (!mine.length) {
      log(state, "Transmute Artifact : aucun artefact à sacrifier.");
      return;
    }
    choose(state, controller, "Transmute Artifact : quel artefact sacrifier ?", mine, 1, 1, "transmuteSac");
  },
});
defineChoice("transmuteSac", (db, state, player, answer) => {
  const sac = alive(state, answer.iids?.[0]);
  if (!sac) return;
  const mv = cardData(db, sac).cmc;
  moveCard(state, sac.iid, "graveyard");
  log(state, `${playerName(state, player)} sacrifie ${sac.name}.`);
  state.events.push({ kind: "search", player });
  const options = state.players[player].library.filter((i) => isArtifact(cardData(db, state.cards[i])));
  if (!options.length) {
    log(state, `${playerName(state, player)} ne trouve aucun artefact.`);
    shuffle(state, state.players[player].library);
    return;
  }
  ask(state, { kind: "choosePermanents", player, prompt: `Transmute Artifact : choisis un artefact (valeur de mana ${mv} ou moins : il arrive directement).`, options, min: 0, max: 1, key: "transmutePick", data: { mv } });
});
defineChoice("transmutePick", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid) {
    shuffle(state, state.players[player].library);
    return;
  }
  const diff = cardData(db, state.cards[iid]).cmc - (data.mv as number);
  if (diff <= 0) {
    moveCard(state, iid, "battlefield");
    applyEtbRules(db, state, iid, 0);
    log(state, `${state.cards[iid].name} arrive sur le champ de bataille.`);
    shuffle(state, state.players[player].library);
    return;
  }
  ask(state, { kind: "yesNo", player, prompt: `Transmute Artifact : payer {${diff}} pour mettre ${state.cards[iid].name} sur le champ de bataille ? (sinon il va au cimetière)`, key: "transmutePay", data: { iid, diff } });
});
defineChoice("transmutePay", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && autoPay(db, state, player, `{${data.diff as number}}`)) {
    moveCard(state, iid, "battlefield");
    applyEtbRules(db, state, iid, 0);
    log(state, `${playerName(state, player)} paie {${data.diff as number}} : ${state.cards[iid].name} arrive sur le champ de bataille.`);
  } else {
    moveCard(state, iid, "graveyard");
    log(state, `${state.cards[iid].name} va au cimetière.`);
  }
  shuffle(state, state.players[player].library);
});

// ───────────────────────── Autres éphémères et rituels ─────────────────────────

spell("Borne Upon a Wind", {
  targets: [],
  summary: "Tu peux lancer tes sorts ce tour-ci comme s'ils avaient le flash. Pioche une carte.",
  resolve: ({ state, controller }) => {
    state.players[controller].flashTurn = state.turn;
    drawCards(state, controller, 1);
    log(state, `${playerName(state, controller)} peut lancer ses sorts comme s'ils avaient le flash ce tour-ci.`);
  },
});

spell("High Tide", {
  targets: [],
  summary: "Jusqu'à la fin du tour, chaque Île engagée pour du mana donne {U} de plus.",
  resolve: ({ state }) => {
    state.highTide = { turn: state.turn, n: state.highTide?.turn === state.turn ? state.highTide.n + 1 : 1 };
    log(state, "High Tide : jusqu'à la fin du tour, chaque Île engagée pour du mana donne {U} de plus.");
  },
});

spell("Chain of Vapor", {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
  summary: "Renvoie un permanent non-terrain dans la main de son propriétaire ; son contrôleur peut sacrifier un terrain pour copier le sort.",
  resolve: ({ db, state, targets }) => {
    const inst = alive(state, targetCard(targets[0]));
    if (!inst) return;
    const ctrl = inst.controller;
    moveCard(state, inst.iid, "hand");
    log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
    const lands = battlefieldOf(state, ctrl).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
    if (!lands.length || state.players[ctrl].lost) return;
    ask(state, { kind: "choosePermanents", player: ctrl, prompt: "Chain of Vapor : sacrifier un terrain pour pouvoir copier le sort ? (aucun = non)", options: lands, min: 0, max: 1, key: "chainSac", data: { targets } });
  },
});
defineChoice("chainSac", (_db, state, player, answer, data) => {
  const land = alive(state, answer.iids?.[0]);
  if (!land) return;
  moveCard(state, land.iid, "graveyard");
  log(state, `${playerName(state, player)} sacrifie ${land.name}.`);
  ask(state, { kind: "yesNo", player, prompt: "Chain of Vapor : copier le sort (tu pourras choisir une nouvelle cible) ?", key: "chainCopy", data });
});
defineChoice("chainCopy", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const copy = pushCopy(state, { name: "Chain of Vapor", targets: data.targets as Target[], x: 0 }, player);
  offerNewTargets(db, state, player, [copy.id]);
});

spell("Polymorph", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit une créature (pas de régénération) ; son contrôleur révèle jusqu'à une créature et la met sur le champ de bataille.",
  resolve: ({ db, state, targets }) => {
    const inst = alive(state, targetCard(targets[0]));
    if (!inst) return;
    const ctrl = inst.controller;
    if (destroy(state, db, inst.iid, true)) log(state, `${inst.name} est détruit.`);
    if (state.players[ctrl].lost) return;
    const { creature } = revealUntilCreature(db, state, ctrl);
    if (creature) putCreature(db, state, creature, ctrl);
    shuffle(state, state.players[ctrl].library);
  },
});

spell("Pongify", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit une créature (pas de régénération) ; son contrôleur crée un Singe 3/3 vert.",
  resolve: ({ db, state, targets }) => {
    const inst = alive(state, targetCard(targets[0]));
    if (!inst) return;
    const ctrl = inst.controller;
    if (destroy(state, db, inst.iid, true)) log(state, `${inst.name} est détruit.`);
    createToken(state, ctrl, APE, 1);
    log(state, `${playerName(state, ctrl)} crée un jeton Singe 3/3 vert.`);
  },
});

spell("Resculpt", {
  targets: [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature" }],
  summary: "Exile un artefact ou une créature ; son contrôleur crée un Élémental 4/4 bleu et rouge.",
  resolve: ({ state, targets }) => {
    const inst = alive(state, targetCard(targets[0]));
    if (!inst) return;
    const ctrl = inst.controller;
    moveCard(state, inst.iid, "exile");
    log(state, `${inst.name} est exilé.`);
    createToken(state, ctrl, ELEMENTAL, 1);
    log(state, `${playerName(state, ctrl)} crée un jeton Élémental 4/4 bleu et rouge.`);
  },
});

spell("Timetwister", {
  targets: [],
  summary: "Chaque joueur mélange sa main et son cimetière dans sa bibliothèque, puis pioche sept cartes.",
  resolve: ({ state }) => {
    for (const p of state.players) {
      if (p.lost) continue;
      for (const i of [...p.hand, ...p.graveyard]) moveCard(state, i, "library");
      shuffle(state, p.library);
    }
    for (const p of state.players) if (!p.lost) drawCards(state, p.id, 7);
    log(state, "Timetwister : chaque joueur mélange sa main et son cimetière dans sa bibliothèque et pioche sept cartes.");
  },
});

spell("Windfall", {
  targets: [],
  summary: "Chaque joueur se défausse de sa main, puis pioche autant de cartes que la plus grosse défausse.",
  resolve: ({ state }) => {
    let most = 0;
    for (const p of state.players) {
      if (p.lost) continue;
      const hand = [...p.hand];
      most = Math.max(most, hand.length);
      for (const i of hand) moveCard(state, i, "graveyard");
      if (hand.length) log(state, `${p.name} se défausse de ${hand.map((i) => state.cards[i].name).join(", ")}.`);
    }
    for (const p of state.players) if (!p.lost) drawCards(state, p.id, most);
    log(state, `Windfall : chaque joueur pioche ${most} carte(s).`);
  },
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Trinisphere", { complete: true }); // coût minimal de trois manas : géré par le moteur
defineCard("Static Orb", { complete: true }); // étape de dégagement : gérée par le moteur
defineCard("Back to Basics", { complete: true }); // étape de dégagement : gérée par le moteur

defineCard("Grim Monolith", {
  complete: true, // ne se dégage pas, {T} : {C}{C}{C} : gérés par le moteur
  activated: [
    {
      label: "{4} : dégager Grim Monolith",
      cost: { mana: "{4}" },
      resolve: ({ source }) => {
        if (source?.zone === "battlefield") source.tapped = false;
      },
    },
  ],
});

defineCard("Mana Vault", {
  complete: true, // ne se dégage pas, {T} : {C}{C}{C} : gérés par le moteur
  triggered: [
    {
      label: "Entretien : tu peux payer {4} pour dégager Mana Vault",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        if (source?.zone !== "battlefield") return;
        ask(state, { kind: "yesNo", player: controller, prompt: "Mana Vault : payer {4} pour le dégager ?", key: "vaultUntap", data: { iid: source.iid } });
      },
    },
    {
      label: "Étape de pioche : 1 blessure s'il est engagé",
      event: "drawStep",
      condition: (_db, _s, me, e) => e.player === me.controller && me.tapped,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me?.tapped) return;
        dealDamage(state, db, me, { kind: "player", player: controller }, 1);
        log(state, `Mana Vault inflige 1 blessure à ${playerName(state, controller)}.`);
      },
    },
  ],
});
defineChoice("vaultUntap", (db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!answer.yes || !me) return;
  if (!autoPay(db, state, player, "{4}")) {
    log(state, "Pas assez de mana pour payer {4}.");
    return;
  }
  me.tapped = false;
  log(state, `${playerName(state, player)} paie {4} et dégage Mana Vault.`);
});

defineCard("Chrome Mox", {
  complete: true, // mana des couleurs de la carte exilée : géré par le moteur
  triggered: [
    {
      label: "Empreinte : exiler une carte non-artefact non-terrain de ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return !isArtifact(c) && !isLand(c);
        });
        choose(state, controller, "Chrome Mox : exiler une carte non-artefact non-terrain de ta main ? (aucune = non)", options, 0, 1, "imprint", { iid: source?.iid });
      },
    },
  ],
});
defineChoice("imprint", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const me = alive(state, data.iid as string);
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "exile");
  if (me) me.linked = [...(me.linked ?? []), iid];
  log(state, `${playerName(state, player)} exile ${state.cards[iid].name} (empreinte de ${me?.name ?? "l'artefact"}).`);
});

spell(
  "Mox Diamond",
  {
    targets: [],
    summary: "En arrivant, tu peux te défausser d'une carte de terrain ; sinon il va au cimetière.",
    resolve: () => undefined,
    enterInstead: ({ db, state, controller, item }) => {
      const lands = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
      if (!lands.length) {
        log(state, "Mox Diamond : aucune carte de terrain à défausser, il va au cimetière.");
        finishPermanentSpell(db, state, item, false);
        return true;
      }
      ask(state, { kind: "choosePermanents", player: controller, prompt: "Mox Diamond : te défausser d'une carte de terrain pour qu'il arrive ? (aucune = il va au cimetière)", options: lands, min: 0, max: 1, key: "moxDiamond", data: { item } });
      return true;
    },
  },
);
defineChoice("moxDiamond", (db, state, player, answer, data) => {
  const land = answer.iids?.[0];
  const item = data.item as StackItem;
  if (land && state.cards[land]?.zone === "hand") {
    moveCard(state, land, "graveyard");
    log(state, `${playerName(state, player)} se défausse de ${state.cards[land].name} : Mox Diamond arrive.`);
    finishPermanentSpell(db, state, item, true);
  } else {
    log(state, "Mox Diamond va au cimetière.");
    finishPermanentSpell(db, state, item, false);
  }
});

defineCard("Isochron Scepter", {
  complete: true,
  triggered: [
    {
      label: "Empreinte : exiler un éphémère de valeur de mana 2 ou moins de ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isInstant(c) && c.cmc <= 2;
        });
        choose(state, controller, "Isochron Scepter : exiler un éphémère de valeur de mana 2 ou moins de ta main ? (aucun = non)", options, 0, 1, "imprint", { iid: source?.iid });
      },
    },
  ],
  activated: [
    {
      label: "{2}, {T} : copier la carte exilée et lancer la copie sans payer son coût",
      cost: { mana: "{2}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        const exiled = (source?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile");
        if (!exiled.length) {
          log(state, "Isochron Scepter : aucune carte exilée à copier.");
          return;
        }
        const name = cardData(db, state.cards[exiled[0]]).name;
        ask(state, { kind: "yesNo", player: controller, prompt: `Isochron Scepter : copier ${name} et lancer la copie sans payer son coût de mana ?`, key: "scepterCast", data: { name } });
      },
    },
  ],
});
defineChoice("scepterCast", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  castCardCopy(db, state, player, data.name as string);
});

/** Copie d'une carte (pas d'un sort) lancée sans payer son coût de mana : elle cesse d'exister en quittant la pile. */
export function castCardCopy(db: CardDb, state: GameState, player: number, name: string) {
  const card = lookupCard(db, name);
  if (!card) return;
  const iid = `t${state.nextId++}`;
  state.cards[iid] = { ...newInstance(iid, card.name, player, "exile", false), isToken: true, token: { ...structuredClone(card), layout: "copy" } };
  state.players[player].exile.push(iid);
  log(state, `${playerName(state, player)} copie ${card.name}.`);
  if (!castWithoutPaying(db, state, player, iid)) {
    state.players[player].exile = state.players[player].exile.filter((i) => i !== iid);
    delete state.cards[iid];
  }
}

defineCard("Sensei's Divining Top", {
  complete: true,
  activated: [
    {
      label: "{1} : regarder les trois cartes du dessus et les remettre dans l'ordre de ton choix",
      cost: { mana: "{1}" },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 3);
        log(state, `${playerName(state, controller)} regarde les ${top.length} cartes du dessus de sa bibliothèque.`);
        orderCards(state, controller, top, "top");
      },
    },
    {
      label: "{T} : piocher une carte, puis mettre Sensei's Divining Top sur le dessus de ta bibliothèque",
      cost: { tap: true },
      resolve: ({ state, controller, source }) => {
        drawCards(state, controller, 1);
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "library", "top");
        log(state, `Sensei's Divining Top est mis sur le dessus de la bibliothèque de ${playerName(state, me.owner)}.`);
      },
    },
  ],
});

defineCard("Proteus Staff", {
  complete: true,
  activated: [
    {
      label: "{2}{U}, {T} : mettre une créature au-dessous de la bibliothèque ; son contrôleur révèle jusqu'à une créature",
      cost: { mana: "{2}{U}", tap: true },
      sorcery: true,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst) return;
        const ctrl = inst.controller;
        moveCard(state, inst.iid, "library", "bottom");
        log(state, `${inst.name} est mis au-dessous de la bibliothèque de ${playerName(state, inst.owner)}.`);
        const { creature, revealed } = revealUntilCreature(db, state, ctrl);
        if (creature) putCreature(db, state, creature, ctrl);
        // Les autres cartes révélées vont au-dessous, dans l'ordre choisi par ce joueur.
        if (revealed.length) orderCards(state, ctrl, revealed, "bottom");
      },
    },
  ],
});

defineCard("Copy Artifact", {
  complete: true,
  spell: {
    targets: [],
    summary: "Peut arriver comme une copie d'un artefact (c'est aussi un enchantement).",
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = state.battlefield.filter((i) => i !== inst.iid && isArtifact(cardData(db, state.cards[i])));
      if (!options.length) return;
      inst.copyPending = true;
      choose(state, controller, "Copy Artifact : quel artefact copier ? (aucun = il reste un simple enchantement)", options, 0, 1, "copyArtifact", { iid: inst.iid });
    },
  },
});
defineChoice("copyArtifact", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  delete inst.copyPending;
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!model || inst.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  if (!card.typeLine.includes("Enchantment")) card.typeLine = `Enchantment ${card.typeLine}`;
  inst.copied = card;
  log(state, `${playerName(state, player)} : Copy Artifact devient une copie de ${card.name}.`);
  state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
});

defineCard("Power Artifact", { complete: true }); // réduction de coût : gérée avec Training Grounds (extra.ts)

defineCard("The One Ring", {
  complete: true,
  triggered: [
    {
      label: "Arrive (si lancé) : protection contre tout jusqu'à ton prochain tour",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.wasCast,
      resolve: ({ state, controller }) => {
        state.players[controller].ringProtection = true;
        log(state, `${playerName(state, controller)} a la protection contre tout jusqu'à son prochain tour.`);
      },
    },
    {
      label: "Entretien : perdre 1 PV par marqueur de fardeau",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const n = source?.zone === "battlefield" ? (source.counters.burden ?? 0) : 0;
        if (n <= 0) return;
        loseLife(state, controller, n);
        log(state, `${playerName(state, controller)} perd ${n} PV (The One Ring).`);
      },
    },
  ],
  activated: [
    {
      label: "{T} : un marqueur de fardeau, puis piocher une carte par marqueur",
      cost: { tap: true },
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "burden", 1);
        const n = me.counters.burden ?? 0;
        drawCards(state, controller, n);
        log(state, `${playerName(state, controller)} pioche ${n} carte(s) (The One Ring).`);
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Mystic Remora", {
  complete: true,
  triggered: [
    {
      label: "Entretien cumulatif {1}",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "age", 1);
        const n = me.counters.age ?? 1;
        ask(state, { kind: "yesNo", player: controller, prompt: `Mystic Remora : payer {${n}} (entretien cumulatif) ? Sinon elle est sacrifiée.`, key: "remoraUpkeep", data: { iid: me.iid, n } });
      },
    },
    {
      label: "Un adversaire lance un sort non-créature : piocher à moins qu'il paie {4}",
      event: "cast",
      condition: (db, state, me, e) => e.player !== undefined && e.player !== me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, event }) => {
        if (state.players[event.player!]?.lost) return;
        ask(state, { kind: "yesNo", player: event.player!, prompt: `Mystic Remora : payer {4} pour que ${playerName(state, controller)} ne puisse pas piocher ?`, key: "remoraPay", data: { drawer: controller } });
      },
    },
  ],
});
defineChoice("remoraUpkeep", (db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!me) return;
  if (answer.yes && autoPay(db, state, player, `{${data.n as number}}`)) {
    log(state, `${playerName(state, player)} paie {${data.n as number}} pour Mystic Remora.`);
    return;
  }
  moveCard(state, me.iid, "graveyard");
  log(state, `${playerName(state, player)} sacrifie Mystic Remora.`);
});
defineChoice("remoraPay", (db, state, player, answer, data) => {
  if (answer.yes && autoPay(db, state, player, "{4}")) {
    log(state, `${playerName(state, player)} paie {4} (Mystic Remora).`);
    return;
  }
  const drawer = data.drawer as number;
  ask(state, { kind: "yesNo", player: drawer, prompt: "Mystic Remora : piocher une carte ?", key: "remoraDraw", data: {} });
});
defineChoice("remoraDraw", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 1);
  log(state, `${playerName(state, player)} pioche une carte (Mystic Remora).`);
});

// ───────────────────────── Créatures et planeswalkers ─────────────────────────

defineCard("Tidespout Tyrant", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort : renvoyer un permanent dans la main de son propriétaire",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
      },
    },
  ],
});

const karnAnimate = (label: string, targets: TargetSpec[]): ActivatedAbility => ({
  label,
  cost: { loyalty: 1 },
  targets,
  resolve: ({ db, state, controller, targets: ts }) => {
    const t = alive(state, targetCard(ts[0]));
    if (!t) return;
    const card = cardData(db, t);
    if (!isArtifact(card) || isCreature(card)) return;
    t.animated = { power: card.cmc, toughness: card.cmc, type: "", keywords: [], lasting: true, artifact: true, untilTurnOf: controller };
    log(state, `${t.name} devient une créature artefact ${card.cmc}/${card.cmc} jusqu'au prochain tour de ${playerName(state, controller)}.`);
  },
});
defineCard("Karn, the Great Creator", {
  complete: true, // capacités des artefacts adverses bloquées : géré par le moteur
  activated: [
    karnAnimate("+1 : un artefact non-créature ciblé devient une créature (force et endurance = sa valeur de mana)", [
      { kind: "artifact", label: "Cible : un artefact non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) },
    ]),
    karnAnimate("+1 : sans cible", []),
    {
      label: "−2 : mettre dans ta main une carte d'artefact (exil face visible, ou hors de la partie)",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => {
        const exiled = karnExiled(db, state, controller);
        const modes = ["Ne rien prendre", "Une carte d'artefact hors de la partie (ta collection)"];
        if (exiled.length) modes.push("Une carte d'artefact que tu possèdes en exil");
        ask(state, { kind: "chooseMode", player: controller, prompt: "Karn, the Great Creator : quelle carte d'artefact prendre ?", modes, key: "karnWish", data: {} });
      },
    },
  ],
});
function karnExiled(db: CardDb, state: GameState, player: number): string[] {
  return state.players[player].exile.filter((i) => {
    const c = state.cards[i];
    return c && c.owner === player && !c.isToken && c.foretoldTurn === undefined && !c.mergedInto && isArtifact(cardData(db, c));
  });
}
const artifactNames = (db: CardDb) =>
  [...new Set(Object.values(db).filter((c) => c.layout !== "token" && isArtifact(c)).map((c) => c.name))].sort((a, b) => a.localeCompare(b));
defineChoice("karnWish", (db, state, player, answer) => {
  if (answer.mode === 1) {
    const names = artifactNames(db);
    ask(state, { kind: "chooseMode", player, prompt: "Karn : quelle carte d'artefact de ta collection révéler et mettre dans ta main ?", modes: names, key: "karnOutside", data: { names } });
  } else if (answer.mode === 2) {
    choose(state, player, "Karn : quelle carte d'artefact exilée mettre dans ta main ?", karnExiled(db, state, player), 1, 1, "karnExile");
  }
});
defineChoice("karnOutside", (db, state, player, answer, data) => {
  const name = (data.names as string[])[answer.mode ?? -1];
  const card = name ? lookupCard(db, name) : undefined;
  if (!card) return;
  const iid = `c${state.nextId++}`;
  state.cards[iid] = newInstance(iid, card.name, player, "hand", false);
  state.players[player].hand.push(iid);
  log(state, `${playerName(state, player)} révèle ${card.name} (hors de la partie) et la met dans sa main.`);
});
defineChoice("karnExile", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  moveCard(state, iid, "hand");
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} (exil) dans sa main.`);
});

defineCard("Narset, Parter of Veils", {
  complete: true, // une seule pioche par tour pour les adversaires : géré par le moteur
  activated: [
    {
      label: "−2 : regarder les quatre cartes du dessus, prendre un sort non-créature non-terrain",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        if (!top.length) return;
        log(state, `${playerName(state, controller)} regarde ${top.map((i) => state.cards[i].name).join(", ")}.`);
        const options = top.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return !isCreature(c) && !isLand(c);
        });
        if (!options.length) {
          bottomRandom(state, controller, top);
          return;
        }
        ask(state, { kind: "choosePermanents", player: controller, prompt: "Narset : révéler une carte non-créature non-terrain et la mettre dans ta main ? (les autres vont au-dessous, au hasard)", options, min: 0, max: 1, key: "lookTakeRest", data: { top, reveal: true } });
      },
    },
  ],
});
defineChoice("lookTakeRest", (_db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  if (pick && state.cards[pick]?.zone === "library") {
    moveCard(state, pick, "hand");
    log(state, `${playerName(state, player)} ${data.reveal ? `révèle ${state.cards[pick].name} et la met` : "met une carte"} dans sa main.`);
  }
  bottomRandom(state, player, (data.top as string[]).filter((i) => i !== pick));
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("City of Traitors", {
  complete: true,
  triggered: [
    {
      label: "Tu joues un autre terrain : sacrifier City of Traitors",
      event: "landPlayed",
      condition: (_db, _s, me, e) => e.player === me.controller && e.iid !== me.iid,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "graveyard");
        log(state, `${playerName(state, me.controller)} sacrifie City of Traitors.`);
      },
    },
  ],
});

defineCard("Fomori Vault", {
  complete: true,
  activated: [
    {
      label: "{3}, {T}, défausser une carte : regarder X cartes (X = tes artefacts), en prendre une",
      cost: { mana: "{3}", tap: true, discard: 1 },
      resolve: ({ db, state, controller }) => {
        const x = battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i))).length;
        const top = state.players[controller].library.slice(0, x);
        if (!top.length) {
          log(state, "Fomori Vault : aucune carte à regarder.");
          return;
        }
        ask(state, { kind: "choosePermanents", player: controller, prompt: `Fomori Vault : quelle carte mettre dans ta main ? (les ${top.length - 1} autres vont au-dessous, au hasard)`, options: top, min: 1, max: 1, key: "lookTakeRest", data: { top } });
      },
    },
  ],
});

defineCard("Saprazzan Skerry", { complete: true, etb: { tapped: true, withCounters: { depletion: 2 } } }); // mana et sacrifice : gérés par le moteur

defineCard("Mystic Sanctuary", {
  complete: true,
  etb: {
    tapped: true,
    // « à moins que vous ne contrôliez au moins trois autres Îles » (elle-même est une Île déjà sur le champ de bataille).
    untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => cardData(db, i).typeLine.includes("Island")).length - 1 >= 3,
  },
  triggered: [
    {
      label: "Arrive dégagé : tu peux mettre un éphémère ou un rituel de ton cimetière sur ta bibliothèque",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (state, db, iid) => instantOrSorcery(cardData(db, state.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        ask(state, { kind: "yesNo", player: controller, prompt: `Mystic Sanctuary : mettre ${state.cards[iid].name} sur le dessus de ta bibliothèque ?`, key: "sanctuaryTop", data: { iid } });
      },
    },
  ],
});
defineChoice("sanctuaryTop", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "library", "top");
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le dessus de sa bibliothèque.`);
});
