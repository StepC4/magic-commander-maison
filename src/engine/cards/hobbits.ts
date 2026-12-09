// Cartes du deck « The Notary Hobbits » de Stéphane (ajout du 2026-12-09).
// Règles ajoutées au moteur pour ces cartes :
// - game.ts : {T} : {C} par Halfelin (The Notary Hobbits), jeton Mélange d'Eldrazi (« Sacrifice this creature: Add {C} »),
//   Marvin (capacités activées et de mana des autres créatures), capacités données jusqu'à la fin du tour (« @emblem: » dans les effets du tour),
//   vérification du coût par rapport aux cibles (checkCost : Kozilek, the Great Distortion) ;
// - ops.ts : Maze of Ith (blessures de combat prévenues, effet « NoCombatDamage »).
// Convention du dépôt pour « jusqu'à N cibles » et les répartitions : le choix se fait à la résolution (voir brago.ts).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isPermanentCard, isSorcery, power } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying, copySpell, counterItem, offerNewTargets, RuleError } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, playerName, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { alive, creaturesOf, targetCard, targetOptions } from "./brago.ts";
import { annihilator, onCast } from "./extra.ts";
import { choose, createTreasures, scry } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const spell = (name: string, s: SpellScript) => defineCard(name, { complete: true, spell: s });
const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const nothing = (summary: string): SpellScript => ({ targets: [], summary, resolve: () => undefined });

const BEAR = tokenDef("Bear", "Token Creature — Bear", 2, 2, ["G"]);
const ELEPHANT = tokenDef("Elephant", "Token Creature — Elephant", 3, 3, ["G"]);
const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this creature: Add {C}.");
const PEST = tokenDef("Pest", "Token Creature — Pest", 1, 1, ["B", "G"], [], "When this creature dies, you gain 1 life.");
const SHAPESHIFTER = tokenDef("Shapeshifter", "Token Creature — Shapeshifter", 1, 1, [], ["Changeling"]);
const MUTAVAULT = tokenDef("Mutavault", "Token Land", null, null, [], [], "{T}: Add {C}.\n{1}: This token becomes a 2/2 creature with all creature types until end of turn. It's still a land.");

/** Valeur de mana d'un sort (la valeur de X compte quand le sort est sur la pile). */
function spellMv(db: CardDb, state: GameState, iid: string): number {
  const inst = state.cards[iid];
  if (!inst) return 0;
  const card = cardData(db, inst);
  const xs = (card.manaCost.split(" // ")[0].match(/\{X\}/g) ?? []).length;
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  return card.cmc + xs * (item?.x ?? inst.castX ?? 0);
}

/** Jetons copies d'un permanent (jeton ou carte), éventuellement non légendaires. */
export function copyTokens(db: CardDb, state: GameState, controller: number, inst: CardInstance, n: number, notLegendary = false): string[] {
  const card = structuredClone(cardData(db, { ...inst, animated: undefined }));
  const def: Card = { ...card, typeLine: notLegendary ? card.typeLine.replace("Legendary ", "") : card.typeLine, layout: card.layout === "token" ? "token" : "copy" };
  const ids = createToken(state, controller, def, n);
  for (const iid of ids) applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, controller)} crée ${ids.length} jeton(s) copie(s) de ${inst.name}.`);
  return ids;
}

/** Les cartes de la liste vont au-dessous de la bibliothèque dans un ordre aléatoire. */
function randomBottom(state: GameState, iids: string[]) {
  const list = [...iids];
  shuffle(state, list);
  for (const iid of list) if (state.cards[iid]) moveCard(state, iid, "library", "bottom");
}

function onBattlefield(db: CardDb, state: GameState, iids: string[], controller: number, tapped = false) {
  for (const iid of iids) {
    if (!state.cards[iid]) continue;
    moveCard(state, iid, "battlefield");
    const inst = state.cards[iid];
    if (inst.zone !== "battlefield") continue;
    inst.controller = controller;
    applyEtbRules(db, state, iid, 0, tapped);
    if (tapped) inst.tapped = true;
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i].name).join(", ")} arrive(nt) sur le champ de bataille.`);
}

/** Choisir un adversaire. */
function askOpponent(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown> = {}) {
  const opps = opponents(state, player);
  if (!opps.length) return;
  ask(state, { kind: "chooseMode", player, prompt, modes: opps.map((o) => playerName(state, o)), key, data: { ...data, opps } });
}

/** Combat : chaque créature inflige des blessures égales à sa force à l'autre. */
function fight(db: CardDb, state: GameState, a: string | null, b: string | null) {
  const x = alive(state, a);
  const y = alive(state, b);
  if (!x || !y) return;
  log(state, `${x.name} se bat contre ${y.name}.`);
  const px = power(db, state, x);
  const py = power(db, state, y);
  dealDamage(state, db, x, { kind: "card", iid: y.iid }, px);
  dealDamage(state, db, y, { kind: "card", iid: x.iid }, py);
}

// Répartition d'un total entre des permanents : on demande la part de chacun (au moins 1), le dernier reçoit le reste.
const DISTRIBUTED: Record<string, (db: CardDb, state: GameState, player: number, iids: string[], amounts: number[], data: Record<string, unknown>) => void> = {};
function distribute(db: CardDb, state: GameState, player: number, total: number, iids: string[], label: string, then: string, extra: Record<string, unknown> = {}, amounts: number[] = []) {
  const i = amounts.length;
  const left = total - amounts.reduce((n, k) => n + k, 0);
  if (i >= iids.length - 1) return DISTRIBUTED[then](db, state, player, iids, [...amounts, left], extra);
  const max = left - (iids.length - 1 - i);
  const modes = Array.from({ length: max }, (_, k) => String(k + 1));
  ask(state, { kind: "chooseMode", player, prompt: `${label} : combien pour ${state.cards[iids[i]]?.name ?? "?"} ? (il reste ${left})`, modes, key: "hbDistribute", data: { total, iids, label, then, extra, amounts } });
}
defineChoice("hbDistribute", (db, state, player, answer, data) => {
  const amounts = [...(data.amounts as number[]), (answer.mode ?? 0) + 1];
  distribute(db, state, player, data.total as number, data.iids as string[], data.label as string, data.then as string, data.extra as Record<string, unknown>, amounts);
});

// ───────────────────────── The Notary Hobbits ─────────────────────────

defineCard("The Notary Hobbits", {
  complete: true,
  triggered: [
    {
      label: "Arrive (si ce n'est pas un jeton) : crée deux jetons copies, non légendaires",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.isToken,
      resolve: ({ db, state, controller, source }) => {
        if (source) copyTokens(db, state, controller, source, 2, true);
      },
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Genesis Wave", {
  targets: [],
  summary: "Révèle les X cartes du dessus ; tu peux mettre sur le champ de bataille des cartes de permanent de valeur de mana X ou moins ; le reste va au cimetière.",
  resolve: ({ db, state, controller, x }) => {
    const top = state.players[controller].library.slice(0, x);
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ") || "rien"} (Genesis Wave).`);
    const options = top.filter((i) => isPermanentCard(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= x);
    if (!options.length) return waveFinish(state, [], top);
    choose(state, controller, `Genesis Wave : choisis les cartes de permanent de valeur de mana ${x} ou moins à mettre sur le champ de bataille.`, options, 0, options.length, "hbWavePick", { top });
  },
});
function waveFinish(state: GameState, put: string[], top: string[]) {
  for (const iid of top) {
    if (!put.includes(iid) && state.cards[iid]?.zone === "library") moveCard(state, iid, "graveyard");
  }
}
defineChoice("hbWavePick", (db, state, player, answer, data) => {
  const put = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  onBattlefield(db, state, put, player);
  waveFinish(state, put, data.top as string[]);
});

// ───────────────────────── Eldrazi ─────────────────────────

defineCard("Kozilek, the Great Distortion", {
  complete: true,
  triggered: [
    onCast("Quand tu le lances : si tu as moins de sept cartes en main, pioche la différence", ({ state, controller }) => {
      const n = 7 - state.players[controller].hand.length;
      if (n > 0) drawCards(state, controller, n);
    }),
  ],
  activated: [
    {
      label: "Défausser une carte de valeur de mana X : contrecarrer un sort de valeur de mana X",
      cost: { discard: 1 },
      targets: [{ kind: "spell", label: "Cible : un sort" }],
      checkCost: (db, state, _inst, targets, costMv) => {
        const t = targets[0];
        if (t?.kind !== "card") return null;
        const mv = spellMv(db, state, t.iid);
        return mv === (costMv[0] ?? 0) ? null : `La carte défaussée doit avoir la valeur de mana du sort ciblé (${mv}).`;
      },
      resolve: ({ db, state, targets, item }) => {
        const iid = targetCard(targets[0]);
        const target = state.stack.find((s) => s.iid === iid && !s.ability);
        if (!target || !iid) return;
        const mv = ((item.data?.costMv as number[] | undefined) ?? [])[0] ?? 0;
        if (spellMv(db, state, iid) !== mv) return;
        counterItem(db, state, target);
      },
    },
  ],
});

spell("Rise of the Eldrazi", {
  targets: [
    { kind: "permanent", label: "Cible : un permanent à détruire" },
    { kind: "player", label: "Cible : un joueur qui pioche quatre cartes" },
  ],
  summary: "Ne peut pas être contrecarré. Détruis un permanent, un joueur pioche quatre cartes, tu joues un tour supplémentaire ; le sort est exilé.",
  resolve: ({ db, state, controller, targets, item }) => {
    const perm = alive(state, targetCard(targets[0]));
    if (perm && destroy(state, db, perm.iid)) log(state, `${perm.name} est détruit.`);
    const p = targets[1];
    if (p?.kind === "player" && !state.players[p.player].lost) drawCards(state, p.player, 4);
    (state.extraTurns ??= []).unshift(controller);
    log(state, `${playerName(state, controller)} jouera un tour supplémentaire.`);
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});

defineCard("Ulamog, the Ceaseless Hunger", {
  complete: true,
  triggered: [
    onCast(
      "Quand tu le lances : exile deux permanents ciblés",
      ({ state, targets }) => {
        for (const t of targets) {
          const inst = alive(state, targetCard(t));
          if (inst) {
            moveCard(state, inst.iid, "exile");
            log(state, `${inst.name} est exilé.`);
          }
        }
      },
      [
        { kind: "permanent", label: "Cible : un premier permanent" },
        { kind: "permanent", label: "Cible : un second permanent" },
      ],
    ),
    {
      label: "Attaque : le joueur défenseur exile les vingt cartes du dessus de sa bibliothèque",
      event: "attacks",
      condition: self,
      resolve: ({ state, event }) => {
        const d = event.defender;
        if (d === undefined) return;
        const top = state.players[d].library.slice(0, 20);
        for (const iid of top) moveCard(state, iid, "exile");
        log(state, `${playerName(state, d)} exile ${top.length} carte(s) du dessus de sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Ulamog, the Infinite Gyre", {
  complete: true,
  triggered: [
    onCast("Quand tu le lances : détruis un permanent ciblé", ({ db, state, targets }) => {
      const inst = alive(state, targetCard(targets[0]));
      if (inst && destroy(state, db, inst.iid)) log(state, `${inst.name} est détruit.`);
    }, [{ kind: "permanent", label: "Cible : un permanent à détruire" }]),
    annihilator(4),
    {
      label: "Mis dans un cimetière depuis n'importe où : son propriétaire mélange son cimetière dans sa bibliothèque",
      event: "toGraveyard",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        if (!source) return;
        const p = state.players[source.owner];
        for (const iid of [...p.graveyard]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        log(state, `${p.name} mélange son cimetière dans sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Kozilek's Command", {
  complete: true,
  spell: kozilekCommand(),
});

function kozilekCommand(): SpellScript {
  const PLAYER: TargetSpec = { kind: "player", label: "Cible : un joueur" };
  const CREATURE: TargetSpec = { kind: "creature", label: "Cible : une créature à exiler" };
  const modes: { name: string; targets: TargetSpec[]; run: (ctx: Parameters<SpellScript["resolve"]>[0], targets: Parameters<SpellScript["resolve"]>[0]["targets"]) => void }[] = [
    {
      name: "un joueur crée X jetons Mélange d'Eldrazi",
      targets: [PLAYER],
      run: ({ state, x }, t) => {
        const who = t[0];
        if (who?.kind !== "player" || state.players[who.player].lost) return;
        createToken(state, who.player, SPAWN, x);
        log(state, `${playerName(state, who.player)} crée ${x} jeton(s) Mélange d'Eldrazi.`);
      },
    },
    {
      name: "un joueur scrute X puis pioche une carte",
      targets: [PLAYER],
      run: ({ state, x }, t) => {
        const who = t[0];
        if (who?.kind !== "player" || state.players[who.player].lost) return;
        scry(state, who.player, x, { draw: 1 });
      },
    },
    {
      name: "exiler une créature de valeur de mana X ou moins",
      targets: [CREATURE],
      run: ({ db, state, x }, t) => {
        const c = alive(state, targetCard(t[0]));
        if (c && cardData(db, c).cmc <= x) {
          moveCard(state, c.iid, "exile");
          log(state, `${c.name} est exilé.`);
        }
      },
    },
    {
      name: "exiler jusqu'à X cartes des cimetières",
      targets: [],
      run: ({ state, controller, x }) => {
        const options = state.players.flatMap((p) => p.graveyard);
        choose(state, controller, `Kozilek's Command : exile jusqu'à ${x} carte(s) des cimetières.`, options, 0, x, "hbExileYards");
      },
    },
  ];
  // Les six façons de choisir deux modes ; la première est le sort par défaut.
  const pairs: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  const specsOf = ([a, b]: [number, number]) => [...modes[a].targets, ...modes[b].targets];
  const run = ([a, b]: [number, number]): SpellScript["resolve"] => (ctx) => {
    const na = modes[a].targets.length;
    modes[a].run(ctx, ctx.targets.slice(0, na));
    modes[b].run(ctx, ctx.targets.slice(na));
  };
  return {
    targets: specsOf(pairs[0]),
    summary: "Choisis deux modes : jetons Mélange d'Eldrazi ; regard X et pioche ; exil d'une créature de valeur de mana X ou moins ; exil de X cartes de cimetières.",
    resolve: run(pairs[0]),
    alt: pairs.slice(1).map((pair, k) => ({
      key: `modes${k + 1}`,
      label: `Modes : ${modes[pair[0]].name} + ${modes[pair[1]].name}`,
      cost: "{X}{C}{C}",
      targets: specsOf(pair),
      instant: true,
      resolve: run(pair),
    })),
  };
}
defineChoice("hbExileYards", (_db, state, player, answer) => {
  const gone = (answer.iids ?? []).filter((i) => ["graveyard"].includes(state.cards[i]?.zone));
  for (const iid of gone) moveCard(state, iid, "exile");
  log(state, `${playerName(state, player)} exile ${gone.map((i) => state.cards[i].name).join(", ") || "aucune carte"} des cimetières.`);
});

// ───────────────────────── Pioche et cartes de valeur ─────────────────────────

defineCard("Sandstone Oracle", {
  complete: true,
  triggered: [
    {
      label: "Arrive : choisis un adversaire ; s'il a plus de cartes en main que toi, pioche la différence",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => askOpponent(state, controller, "Sandstone Oracle : choisis un adversaire.", "hbOracle"),
    },
  ],
});
defineChoice("hbOracle", (_db, state, player, answer, data) => {
  const foe = (data.opps as number[])[answer.mode ?? 0];
  if (foe === undefined) return;
  const n = state.players[foe].hand.length - state.players[player].hand.length;
  log(state, `${playerName(state, player)} choisit ${playerName(state, foe)} (Sandstone Oracle).`);
  if (n > 0) drawCards(state, player, n);
});

spell("Rishkar's Expertise", {
  targets: [],
  summary: "Pioche autant de cartes que la plus grande force parmi tes créatures ; tu peux lancer gratuitement un sort de valeur de mana 5 ou moins de ta main.",
  resolve: ({ db, state, controller }) => {
    const n = Math.max(0, ...creaturesOf(db, state, controller).map((c) => power(db, state, c)));
    drawCards(state, controller, n);
    const options = state.players[controller].hand.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return !isLand(c) && c.cmc <= 5;
    });
    choose(state, controller, "Rishkar's Expertise : lancer gratuitement un sort de valeur de mana 5 ou moins de ta main ? (facultatif)", options, 0, 1, "hbFreeCast");
  },
});
defineChoice("hbFreeCast", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") castWithoutPaying(db, state, player, iid);
});

spell("Shamanic Revelation", {
  targets: [],
  summary: "Pioche une carte par créature que tu contrôles. Féroce : gagne 4 PV par créature de force 4 ou plus.",
  resolve: ({ db, state, controller }) => {
    drawCards(state, controller, creaturesOf(db, state, controller).length);
    const big = creaturesOf(db, state, controller).filter((c) => power(db, state, c) >= 4).length;
    if (big > 0) gainLife(state, controller, 4 * big);
  },
});

defineCard("Up the Beanstalk", {
  complete: true,
  triggered: [
    { label: "Arrive : pioche une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
    {
      label: "Tu lances un sort de valeur de mana 5 ou plus : pioche une carte",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && spellMv(db, state, e.iid) >= 5,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Vivien's Arkbow", {
  complete: true,
  activated: [
    {
      label: "{X}, {T}, défausser une carte : regarde les X cartes du dessus, une créature de valeur de mana X ou moins peut arriver",
      cost: { mana: "{X}", tap: true, discard: 1 },
      resolve: ({ db, state, controller, x }) => {
        const top = state.players[controller].library.slice(0, x);
        log(state, `${playerName(state, controller)} regarde ${top.length} carte(s) (Vivien's Arkbow).`);
        const options = top.filter((i) => isCreature(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= x);
        if (!options.length) return randomBottom(state, top);
        choose(state, controller, `Vivien's Arkbow : une créature de valeur de mana ${x} ou moins à mettre sur le champ de bataille ? (facultatif)`, options, 0, 1, "hbArkbow", { top });
      },
    },
  ],
});
defineChoice("hbArkbow", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const pick = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  onBattlefield(db, state, pick, player);
  randomBottom(state, top.filter((i) => !pick.includes(i) && state.cards[i]?.zone === "library"));
});

/** « Cast a creature spell » : sa valeur de mana. */
defineCard("Dancing from Dark to Dawn", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort de créature : X marqueurs +1/+1 sur une créature, X = sa valeur de mana",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, targets, event }) => {
        const t = alive(state, targetCard(targets[0]));
        const mv = event.iid ? spellMv(db, state, event.iid) : 0;
        if (t && mv > 0) addCounters(state, t.iid, "+1/+1", mv);
      },
    },
    {
      label: "Prise de terrain : crée un jeton Ours 2/2 vert",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        createToken(state, controller, BEAR, 1);
        log(state, `${playerName(state, controller)} crée un jeton Ours.`);
      },
    },
  ],
});

spell("Second Harvest", {
  targets: [],
  summary: "Pour chaque jeton que tu contrôles, crée un jeton qui est une copie de ce permanent.",
  resolve: ({ db, state, controller }) => {
    const tokens = battlefieldOf(state, controller).filter((i) => i.isToken);
    for (const t of tokens) copyTokens(db, state, controller, t, 1);
  },
});

spell("Tamiyo's Safekeeping", {
  targets: [{ kind: "permanentYouControl", label: "Cible : un permanent que tu contrôles" }],
  summary: "Un permanent que tu contrôles gagne le hexproof et l'indestructible jusqu'à la fin du tour ; tu gagnes 2 PV.",
  resolve: ({ state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) {
      t.grants.push("Hexproof", "Indestructible");
      log(state, `${t.name} gagne le hexproof et l'indestructible jusqu'à la fin du tour.`);
    }
    gainLife(state, controller, 2);
  },
});

// ───────────────────────── Recherche de terrains ─────────────────────────

/**
 * Cherche des terrains : l'un arrive sur le champ de bataille engagé, les autres vont en main (field = true), ou tous en main.
 * Si `spell` est donné, cette carte (sur la pile) est mélangée dans la bibliothèque avec le reste (Omen).
 */
function fetchLands(db: CardDb, state: GameState, player: number, filter: (c: Card) => boolean, max: number, field: boolean, prompt: string, spell?: string) {
  state.events.push({ kind: "search", player });
  const options = state.players[player].library.filter((i) => filter(cardData(db, state.cards[i])));
  if (!options.length) {
    log(state, `${playerName(state, player)} ne trouve aucun terrain.`);
    return fetchDone(state, player, [], null, spell);
  }
  choose(state, player, prompt, options, 0, max, "hbFetch", { field, spell: spell ?? null });
}
function fetchDone(state: GameState, player: number, hand: string[], onField: string | null, spell?: string | null, db?: CardDb) {
  if (onField && state.cards[onField]?.zone === "library" && db) onBattlefield(db, state, [onField], player, true);
  for (const iid of hand) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "hand");
  if (hand.length) log(state, `${playerName(state, player)} met ${hand.map((i) => state.cards[i].name).join(", ")} dans sa main.`);
  // Le choix arrive après la résolution du sort : la carte est alors déjà au cimetière.
  if (spell && ["stack", "graveyard"].includes(state.cards[spell]?.zone ?? "")) moveCard(state, spell, "library");
  shuffle(state, state.players[player].library);
}
defineChoice("hbFetch", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  if (iids.length) log(state, `${playerName(state, player)} révèle ${iids.map((i) => state.cards[i].name).join(", ")}.`);
  const spell = data.spell as string | null;
  if (!data.field || iids.length === 0) return fetchDone(state, player, iids, null, spell, db);
  if (iids.length === 1) return fetchDone(state, player, [], iids[0], spell, db);
  choose(state, player, "Lequel mettre sur le champ de bataille engagé ? (les autres vont dans ta main)", iids, 1, 1, "hbFetchField", { iids, spell });
});
defineChoice("hbFetchField", (db, state, player, answer, data) => {
  const iids = data.iids as string[];
  const field = answer.iids?.[0] ?? iids[0];
  fetchDone(state, player, iids.filter((i) => i !== field), field, data.spell as string | null, db);
});

const basicLand = (c: Card) => isLand(c) && c.typeLine.includes("Basic");
const basicForest = (c: Card) => isLand(c) && c.typeLine.includes("Basic") && c.typeLine.includes("Forest");

const twoBasics = (what: string): SpellScript["resolve"] => ({ db, state, controller }) =>
  fetchLands(db, state, controller, what === "forest" ? basicForest : basicLand, 2, true, `Choisis jusqu'à deux terrains de base${what === "forest" ? " Forêt" : ""} : l'un arrive engagé, l'autre va dans ta main.`);

spell("Nissa's Pilgrimage", {
  targets: [],
  summary: "Cherche deux Forêts de base (trois avec la maîtrise des sorts : deux éphémères/rituels au cimetière) : l'une arrive engagée, les autres vont en main.",
  resolve: ({ db, state, controller }) => {
    const n = state.players[controller].graveyard.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return isInstant(c) || isSorcery(c);
    }).length;
    const max = n >= 2 ? 3 : 2;
    fetchLands(db, state, controller, basicForest, max, true, `Choisis jusqu'à ${max} Forêts de base : l'une arrive engagée, les autres vont dans ta main.`);
  },
});

defineCard("Flare of Cultivation", {
  complete: true,
  spell: {
    targets: [],
    summary: "Tu peux sacrifier une créature verte non-jeton au lieu de payer son coût. Cherche deux terrains de base : l'un arrive engagé, l'autre va en main.",
    alt: [
      {
        key: "sacrifice",
        label: "En sacrifiant une créature verte non-jeton (au lieu du coût de mana)",
        cost: "",
        targets: [],
        additional: { label: "une créature verte non-jeton à sacrifier", zone: "battlefield", filter: (db, _s, inst) => !inst.isToken && isCreature(cardData(db, inst)) && cardData(db, inst).colors.includes("G") },
        resolve: twoBasics("basic"),
      },
    ],
    resolve: twoBasics("basic"),
  },
});

defineCard("Troop of Ponies", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, se sacrifier : cherche deux terrains de base, l'un arrive engagé, l'autre va en main",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => fetchLands(db, state, controller, basicLand, 2, true, "Choisis jusqu'à deux terrains de base : l'un arrive engagé, l'autre va dans ta main."),
    },
  ],
});

defineCard("Bloomvine Regent // Claim Territory", {
  complete: true,
  spell: {
    targets: [],
    summary: "Dragon 4/5 volant ; Claim Territory {2}{G} (présage) : cherche deux Forêts de base, l'une arrive engagée, l'autre va en main, puis mélange cette carte.",
    alt: [
      {
        key: "omen",
        label: "Présage : Claim Territory {2}{G}",
        cost: "{2}{G}",
        targets: [],
        resolve: ({ db, state, controller, item }) =>
          fetchLands(db, state, controller, basicForest, 2, true, "Claim Territory : choisis jusqu'à deux Forêts de base : l'une arrive engagée, l'autre va dans ta main.", item.iid),
      },
    ],
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Arrive (elle ou un autre Dragon que tu contrôles) : gagne 3 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.zone === "battlefield" && c.controller === me.controller && isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Dragon");
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 3),
    },
  ],
});

spell("Bala Ged Recovery // Bala Ged Sanctuary", {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" }],
  summary: "Renvoie une carte de ton cimetière dans ta main. (Face arrière : terrain qui arrive engagé et produit {G}.)",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    const c = iid ? state.cards[iid] : undefined;
    if (c?.zone !== "graveyard") return;
    moveCard(state, c.iid, "hand");
    log(state, `${c.name} retourne dans la main de ${playerName(state, c.owner)}.`);
  },
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Deserted Temple", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : dégage un terrain ciblé",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "land", label: "Cible : un terrain" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t?.tapped) {
          t.tapped = false;
          state.events.push({ kind: "untapped", iid: t.iid });
          log(state, `${t.name} se dégage.`);
        }
      },
    },
  ],
});

defineCard("Maze of Ith", {
  complete: true,
  activated: [
    {
      label: "{T} : dégage une créature attaquante ; les blessures de combat qui lui sont infligées et qu'elle inflige sont prévenues ce tour-ci",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature attaquante", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.tapped = false;
        state.events.push({ kind: "untapped", iid: t.iid });
        t.grants.push("NoCombatDamage");
        log(state, `${t.name} se dégage ; ses blessures de combat (infligées et subies) sont prévenues ce tour-ci.`);
      },
    },
  ],
});

defineCard("The Shire", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, controller) => battlefieldOf(state, controller).some((i) => isCreature(cardData(db, i)) && isLegendary(cardData(db, i))) },
  activated: [
    {
      label: "{1}{G}, {T}, engager une créature dégagée que tu contrôles : crée un jeton Nourriture",
      cost: { mana: "{1}{G}", tap: true, tapCreatures: { n: 1, label: "une créature dégagée que tu contrôles", filter: (db, _s, inst) => isCreature(cardData(db, inst)) } },
      resolve: ({ state, controller }) => {
        createToken(state, controller, FOOD, 1);
        log(state, `${playerName(state, controller)} crée un jeton Nourriture.`);
      },
    },
  ],
});

defineCard("Wasteland", {
  complete: true,
  activated: [
    {
      label: "{T}, se sacrifier : détruit un terrain non-base ciblé",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "land", label: "Cible : un terrain non-base", where: (state, db, iid) => !cardData(db, state.cards[iid]).typeLine.includes("Basic") }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Circle of Dreams Druid", { complete: true }); // {T} : {G} par créature : géré par le moteur (comme Gaea's Cradle)

defineCard("Marvin, Murderous Mimic", { complete: true }); // capacités activées et de mana des autres créatures : dans le moteur (marvinAbilities, manaOptions)

defineCard("Mutable Explorer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : crée un jeton Mutavault engagé",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const ids = createToken(state, controller, MUTAVAULT, 1);
        for (const i of ids) state.cards[i].tapped = true;
        log(state, `${playerName(state, controller)} crée un jeton Mutavault engagé.`);
      },
    },
  ],
});

defineCard("Prosperous Innkeeper", {
  complete: true,
  triggered: [
    { label: "Arrive : crée un Trésor", event: "etb", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) },
    {
      label: "Une autre créature que tu contrôles arrive : gagne 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.zone === "battlefield" && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});

defineCard("Springleaf Parade", {
  complete: true,
  triggered: [
    {
      label: "Arrive : crée X jetons Métamorphe 1/1 incolores avec changelin",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const x = source?.castX ?? 0;
        if (x > 0) {
          createToken(state, controller, SHAPESHIFTER, x);
          log(state, `${playerName(state, controller)} crée ${x} jeton(s) Métamorphe.`);
        }
      },
    },
  ],
  statics: [
    {
      label: "Tes jetons de créature ont « {T} : ajoute un mana de la couleur de ton choix »",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.isToken && o.controller === me.controller && isCreature(cardData(db, o)),
      manaAny: true,
    },
  ],
});

defineCard("Chomping Changeling", {
  complete: true,
  triggered: [
    {
      label: "Arrive : détruis jusqu'à un artefact ou enchantement ciblé",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = targetOptions(db, state, { kind: "artifactOrEnchantment", label: "" }, controller, source?.iid);
        choose(state, controller, "Chomping Changeling : détruire un artefact ou un enchantement ? (jusqu'à un)", options, 0, 1, "hbDestroyOne");
      },
    },
  ],
});
defineChoice("hbDestroyOne", (db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) {
    const t = alive(state, iid);
    if (t && destroy(state, db, iid)) log(state, `${t.name} est détruit.`);
  }
});

defineCard("Terastodon", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux détruire jusqu'à trois permanents non-créature ciblés ; leur contrôleur crée un jeton Éléphant 3/3 pour chacun",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = targetOptions(db, state, { kind: "permanent", label: "" }, controller, source?.iid).filter((i) => !isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Terastodon : détruire jusqu'à trois permanents non-créature ? (facultatif)", options, 0, 3, "hbTerastodon");
      },
    },
  ],
});
defineChoice("hbTerastodon", (db, state, _p, answer) => {
  const owners: number[] = [];
  for (const iid of answer.iids ?? []) {
    const t = alive(state, iid);
    if (!t) continue;
    const who = t.controller;
    if (destroy(state, db, iid)) {
      log(state, `${t.name} est détruit.`);
      if (state.cards[iid]?.zone === "graveyard" || t.isToken) owners.push(who);
    }
  }
  for (const who of owners) {
    createToken(state, who, ELEPHANT, 1);
    log(state, `${playerName(state, who)} crée un jeton Éléphant 3/3.`);
  }
});

// ───────────────────────── Monstruosité (Polukranos, Hydra Broodmaster) ─────────────────────────

function monstrosity(label: string, then: (ctx: Parameters<ActivatedAbility["resolve"]>[0], x: number) => void): ActivatedAbility {
  return {
    label,
    cost: { mana: "{X}{X}{G}" },
    resolve: (ctx) => {
      const { state, source, x } = ctx;
      if (source?.zone !== "battlefield" || source.monstrous) return;
      if (x > 0) addCounters(state, source.iid, "+1/+1", x);
      source.monstrous = true;
      log(state, `${source.name} devient monstrueux (${x}).`);
      then(ctx, x);
    },
  };
}

defineCard("Polukranos, World Eater", {
  complete: true,
  activated: [
    monstrosity("Monstruosité X {X}{X}{G} : X blessures réparties entre des créatures adverses, qui blessent Polukranos en retour", ({ db, state, controller, source }, x) => {
      if (x <= 0 || !source) return;
      const options = targetOptions(db, state, { kind: "creatureOpponent", label: "" }, controller, source.iid);
      choose(state, controller, `Polukranos : choisis jusqu'à ${x} créature(s) adverse(s) entre lesquelles répartir ${x} blessure(s).`, options, 0, x, "hbPolukranos", { x, src: source.iid });
    }),
  ],
});
DISTRIBUTED.polukranos = (db, state, _player, iids, amounts, data) => {
  const src = alive(state, data.src as string);
  iids.forEach((iid, k) => {
    const t = alive(state, iid);
    if (!t || !src) return;
    dealDamage(state, db, src, { kind: "card", iid }, amounts[k]);
  });
  // Chacune de ces créatures inflige à Polukranos des blessures égales à sa force.
  for (const iid of iids) {
    const t = alive(state, iid);
    if (t && src && alive(state, src.iid)) dealDamage(state, db, t, { kind: "card", iid: src.iid }, power(db, state, t));
  }
};
defineChoice("hbPolukranos", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield");
  if (!iids.length) return;
  distribute(db, state, player, data.x as number, iids, "Polukranos : blessures", "polukranos", { src: data.src });
});

defineCard("Hydra Broodmaster", {
  complete: true,
  activated: [
    monstrosity("Monstruosité X {X}{X}{G} : crée X jetons Hydre X/X verts", ({ state, controller }, x) => {
      if (x <= 0) return;
      createToken(state, controller, tokenDef("Hydra", "Token Creature — Hydra", x, x, ["G"]), x);
      log(state, `${playerName(state, controller)} crée ${x} jeton(s) Hydre ${x}/${x}.`);
    }),
  ],
});

// ───────────────────────── X : Pest Infestation, Nylea, Squall Line ─────────────────────────

defineCard("Pest", {
  complete: true,
  triggered: [
    {
      label: "Meurt : gagne 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});
defineCard("Eldrazi Spawn", { complete: true }); // « Sacrifice this creature: Add {C}. » : géré par le moteur

spell("Pest Infestation", {
  targets: [],
  summary: "Détruit jusqu'à X artefacts et/ou enchantements ; crée deux fois X jetons Nuisible 1/1 noirs et verts.",
  resolve: ({ db, state, controller, x }) => {
    const options = targetOptions(db, state, { kind: "artifactOrEnchantment", label: "" }, controller);
    if (x > 0 && options.length) choose(state, controller, `Pest Infestation : détruire jusqu'à ${x} artefact(s) et/ou enchantement(s) ? (facultatif)`, options, 0, x, "hbDestroyOne");
    if (x > 0) {
      createToken(state, controller, PEST, 2 * x);
      log(state, `${playerName(state, controller)} crée ${2 * x} jeton(s) Nuisible.`);
    }
  },
});

defineCard("Nylea's Intervention", {
  complete: true,
  spell: {
    targets: [],
    summary: "Au choix : cherche jusqu'à X terrains (révélés, en main) ; ou deux fois X blessures à chaque créature qui vole.",
    alt: [
      {
        key: "damage",
        label: "Mode 2 : deux fois X blessures à chaque créature qui vole",
        cost: "{X}{G}{G}",
        targets: [],
        resolve: ({ db, state, x, item }) => {
          const src = item.iid ? state.cards[item.iid] : null;
          for (const iid of [...state.battlefield]) {
            const c = state.cards[iid];
            if (c && isCreature(cardData(db, c)) && hasKeyword(db, state, c, "Flying")) dealDamage(state, db, src, { kind: "card", iid }, 2 * x);
          }
        },
      },
    ],
    resolve: ({ db, state, controller, x }) => fetchLands(db, state, controller, isLand, x, false, `Nylea's Intervention : choisis jusqu'à ${x} terrain(s) : ils vont dans ta main.`),
  },
});

spell("Squall Line", {
  targets: [],
  summary: "X blessures à chaque créature qui vole et à chaque joueur.",
  resolve: ({ db, state, x, item }) => {
    const src = item.iid ? state.cards[item.iid] : null;
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && isCreature(cardData(db, c)) && hasKeyword(db, state, c, "Flying")) dealDamage(state, db, src, { kind: "card", iid }, x);
    }
    for (const p of state.players) if (!p.lost) dealDamage(state, db, src, { kind: "player", player: p.id }, x);
  },
});

// ───────────────────────── Autres ─────────────────────────

defineCard("Bridgeworks Battle // Tanglespan Bridgeworks", {
  complete: true, // face arrière (terrain) : gérée par le moteur
  spell: {
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    summary: "Une créature que tu contrôles gagne +2/+2 jusqu'à la fin du tour, puis se bat contre jusqu'à une créature que tu ne contrôles pas.",
    resolve: ({ db, state, controller, targets, item }) => {
      const mine = alive(state, targetCard(targets[0]));
      if (!mine) return;
      mine.boost = [mine.boost[0] + 2, mine.boost[1] + 2];
      const options = targetOptions(db, state, { kind: "creatureOpponent", label: "" }, controller, item.iid);
      if (!options.length) return;
      choose(state, controller, "Bridgeworks Battle : se bat contre quelle créature que tu ne contrôles pas ? (jusqu'à une)", options, 0, 1, "hbFight", { a: mine.iid });
    },
  },
});
defineChoice("hbFight", (db, state, _p, answer, data) => {
  const b = answer.iids?.[0];
  if (b) fight(db, state, data.a as string, b);
});

spell("Desecrate Reality", {
  targets: [],
  summary: "Pour chaque adversaire, exile jusqu'à un de ses permanents de valeur de mana paire. Adamant : renvoie une carte de permanent de valeur de mana impaire de ton cimetière sur le champ de bataille.",
  resolve: ({ db, state, controller, item }) => {
    const inst = item.iid ? state.cards[item.iid] : undefined;
    const adamant = (inst?.manaSpent?.C ?? 0) >= 3;
    desecrate(db, state, controller, opponents(state, controller), adamant, item.iid);
  },
});
function desecrate(db: CardDb, state: GameState, controller: number, foes: number[], adamant: boolean, spell?: string) {
  const [foe, ...rest] = foes;
  if (foe === undefined) {
    if (!adamant) return;
    const options = state.players[controller].graveyard.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return isPermanentCard(c) && c.cmc % 2 === 1;
    });
    choose(state, controller, "Desecrate Reality (adamant) : renvoie une carte de permanent de valeur de mana impaire de ton cimetière sur le champ de bataille.", options, 1, 1, "hbDesecrateBack");
    return;
  }
  const options = battlefieldOf(state, foe)
    .map((c) => c.iid)
    .filter((i) => cardData(db, state.cards[i]).cmc % 2 === 0 && targetOptions(db, state, { kind: "permanent", label: "" }, controller, spell).includes(i));
  if (!options.length) return desecrate(db, state, controller, rest, adamant, spell);
  choose(state, controller, `Desecrate Reality : exile jusqu'à un permanent de ${playerName(state, foe)} de valeur de mana paire.`, options, 0, 1, "hbDesecrate", { rest, adamant, spell: spell ?? null });
}
defineChoice("hbDesecrate", (db, state, player, answer, data) => {
  for (const iid of answer.iids ?? []) {
    const t = alive(state, iid);
    if (t) {
      moveCard(state, iid, "exile");
      log(state, `${t.name} est exilé.`);
    }
  }
  desecrate(db, state, player, data.rest as number[], data.adamant as boolean, (data.spell as string | null) ?? undefined);
});
defineChoice("hbDesecrateBack", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") onBattlefield(db, state, [iid], player);
});

// ───────────────────────── Wandering Archaic // Explore the Vastlands ─────────────────────────

defineCard("Wandering Archaic // Explore the Vastlands", {
  complete: true,
  spell: {
    targets: [],
    summary: "Avatar 4/4 ; Explore the Vastlands {3} (rituel) : chaque joueur regarde les cinq cartes du dessus, peut révéler un terrain et/ou un éphémère ou rituel, et gagne 3 PV.",
    alt: [
      {
        key: "explore",
        label: "Face arrière : Explore the Vastlands {3}",
        cost: "{3}",
        targets: [],
        resolve: ({ db, state, controller }) => {
          const order: number[] = [];
          let who = controller;
          for (let i = 0; i < state.players.length; i++) {
            if (!state.players[who].lost) order.push(who);
            who = (who + 1) % state.players.length;
          }
          explore(db, state, order, 0);
        },
      },
    ],
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Un adversaire lance un éphémère ou un rituel : il peut payer {2} ; sinon tu peux le copier",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player === undefined || e.player === me.controller || !e.iid || !state.cards[e.iid]) return false;
        const c = cardData(db, state.cards[e.iid]);
        return isInstant(c) || isSorcery(c);
      },
      resolve: ({ state, controller, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item || event.player === undefined) return;
        askYesNo(state, event.player, "Wandering Archaic : payer {2} pour que ton sort ne soit pas copié ?", "hbArchaicPay", { item: item.id, controller });
      },
    },
  ],
});
defineChoice("hbArchaicPay", (db, state, player, answer, data) => {
  const controller = data.controller as number;
  if (answer.yes && autoPay(db, state, player, "{2}")) {
    log(state, `${playerName(state, player)} paie {2} : le sort n'est pas copié.`);
    return;
  }
  if (answer.yes) log(state, "Pas assez de mana pour payer {2}.");
  const item = state.stack.find((s) => s.id === data.item);
  if (!item) return;
  askYesNo(state, controller, `Wandering Archaic : copier ${item.name} ?`, "hbArchaicCopy", { item: item.id });
});
defineChoice("hbArchaicCopy", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const item: StackItem | undefined = state.stack.find((s) => s.id === data.item);
  if (!item) return;
  offerNewTargets(db, state, player, [copySpell(state, item, player).id]);
});

function explore(db: CardDb, state: GameState, order: number[], k: number) {
  if (k >= order.length) {
    for (const p of order) gainLife(state, p, 3);
    return;
  }
  const p = order[k];
  const top = state.players[p].library.slice(0, 5);
  const options = top.filter((i) => isLand(cardData(db, state.cards[i])) || isInstant(cardData(db, state.cards[i])) || isSorcery(cardData(db, state.cards[i])));
  if (!options.length) {
    randomBottom(state, top);
    return explore(db, state, order, k + 1);
  }
  choose(state, p, "Explore the Vastlands : tu peux révéler une carte de terrain et/ou une carte d'éphémère ou de rituel parmi les cinq du dessus.", options, 0, 2, "hbExplore", { order, k, top });
}
defineChoice("hbExplore", (db, state, player, answer, data) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  const lands = chosen.filter((i) => isLand(cardData(db, state.cards[i]))).length;
  const spells = chosen.length - lands;
  if (lands > 1 || spells > 1) throw new RuleError("Explore the Vastlands : au plus un terrain et au plus un éphémère ou rituel.");
  for (const iid of chosen) moveCard(state, iid, "hand");
  if (chosen.length) log(state, `${playerName(state, player)} révèle ${chosen.map((i) => state.cards[i].name).join(", ")} et le(s) met dans sa main.`);
  randomBottom(state, (data.top as string[]).filter((i) => !chosen.includes(i)));
  explore(db, state, data.order as number[], (data.k as number) + 1);
});

// ───────────────────────── Vorinclex // The Grand Evolution ─────────────────────────

defineCard("Vorinclex // The Grand Evolution", {
  complete: true,
  triggered: [
    {
      label: "Arrive : cherche jusqu'à deux Forêts (révélées, en main)",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.transformed,
      resolve: ({ db, state, controller }) => fetchLands(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Forest"), 2, false, "Vorinclex : choisis jusqu'à deux Forêts : elles vont dans ta main."),
    },
  ],
  activated: [
    {
      label: "{6}{G}{G} : exile Vorinclex puis renvoie-le transformé (The Grand Evolution)",
      cost: { mana: "{6}{G}{G}" },
      sorcery: true,
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        const back = state.cards[me.iid];
        if (back?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        back.transformed = true;
        log(state, "Vorinclex revient transformé : The Grand Evolution.");
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});

defineCard("The Grand Evolution", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : mets les dix cartes du dessus au cimetière, puis jusqu'à deux créatures parmi elles arrivent",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ db, state, controller }) => {
        const milled = state.players[controller].library.slice(0, 10);
        for (const iid of milled) moveCard(state, iid, "graveyard");
        log(state, `${playerName(state, controller)} met ${milled.length} carte(s) au cimetière.`);
        const options = milled.filter((i) => state.cards[i]?.zone === "graveyard" && isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "The Grand Evolution : jusqu'à deux cartes de créature parmi celles-ci arrivent sur le champ de bataille.", options, 0, 2, "hbMilledCreatures");
      },
    },
    {
      label: "Chapitre II : répartis sept marqueurs +1/+1 entre des créatures que tu contrôles",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2,
      resolve: ({ db, state, controller }) => {
        const options = creaturesOf(db, state, controller).map((c) => c.iid);
        choose(state, controller, "The Grand Evolution : choisis les créatures qui reçoivent les sept marqueurs +1/+1 (au plus sept).", options, 0, 7, "hbSevenCounters");
      },
    },
    {
      label: "Chapitre III : tes créatures gagnent « {1} : se bat contre une créature que tu ne contrôles pas » ; la saga revient face avant",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3,
      resolve: ({ db, state, controller, source }) => {
        for (const c of creaturesOf(db, state, controller)) c.grants.push("@emblem:hbFight");
        log(state, "Jusqu'à la fin du tour, tes créatures ont « {1} : se bat contre une créature que tu ne contrôles pas ».");
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        if (state.cards[me.iid]?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        log(state, "The Grand Evolution revient sur le champ de bataille, face avant visible (Vorinclex).");
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});
defineChoice("hbMilledCreatures", (db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "graveyard");
  onBattlefield(db, state, iids, player);
});
DISTRIBUTED.counters = (_db, state, _player, iids, amounts) => {
  iids.forEach((iid, k) => {
    if (alive(state, iid)) addCounters(state, iid, "+1/+1", amounts[k]);
  });
};
defineChoice("hbSevenCounters", (db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield");
  if (!iids.length) return;
  distribute(db, state, player, 7, iids, "The Grand Evolution : marqueurs +1/+1", "counters");
});
defineEmblemAbility("hbFight", {
  appliesTo: (db, _state, inst) => isCreature(cardData(db, inst)),
  ability: {
    label: "{1} : se bat contre une créature que tu ne contrôles pas",
    cost: { mana: "{1}" },
    targets: [{ kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" }],
    resolve: ({ db, state, source, targets }) => fight(db, state, source?.iid ?? null, targetCard(targets[0])),
  },
});
