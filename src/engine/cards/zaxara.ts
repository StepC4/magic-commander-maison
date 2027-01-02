// Cartes du deck « Zaxara, the Exemplary » (bracket 3, Archidekt) : sorts à {X} et Hydres.
// Règles ajoutées au moteur : SpellScript.checkTargets (cibles limitées par X, Blue Sun's Twilight),
// « protection from multicolored » (Stonecoil Serpent), mana de l'Elementalist's Palette réservé aux coûts à {X}.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isLand, isPermanentCard, isType, nameOf } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { emitTargeted } from "../game.ts";
import { addCounters, destroy, drawCards, loseLife, log, moveCard, playerName, random, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, copyTokens, counterUnlessPays, make, onCast, putOnto, self, spell, targetCard, targetOptions, fight } from "./lib/index.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const HYDRA = tokenDef("Hydra", "Token Creature — Hydra", 0, 0, ["G"]);
const BEAST = tokenDef("Beast", "Token Creature — Beast", 4, 4, ["G"]);
const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");

const hasX = (card: { manaCost: string }) => /\{X\}/.test(card.manaCost.split(" // ")[0]);
const counters = (inst: CardInstance | undefined) => inst?.counters["+1/+1"] ?? 0;
const xCounters = { counters: (_db: CardDb, _s: GameState, _i: CardInstance, x: number) => x };

/** Le sort lancé par le contrôleur de `me` (données de la carte), ou null. */
function yourSpell(db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return e.player === me.controller && s?.zone === "stack" ? cardData(db, s) : null;
}
const youCastX: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = yourSpell(db, state, me, e);
  return !!c && hasX(c);
};
const spellX = (state: GameState, iid: string | undefined) => state.stack.find((s) => s.iid === iid && !s.ability)?.x ?? (iid ? (state.cards[iid]?.castX ?? 0) : 0);

defineCard("Zaxara, the Exemplary", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort avec {X} : une Hydre 0/0 avec X marqueurs +1/+1",
      event: "cast",
      condition: youCastX,
      resolve: ({ state, controller, event }) => {
        const x = spellX(state, event.iid);
        for (const iid of make(state, controller, HYDRA)) if (x > 0) addCounters(state, iid, "+1/+1", x);
      },
    },
  ],
});

// ───────────────────────── Hydres et créatures à X ─────────────────────────

defineCard("Genesis Hydra", {
  complete: true,
  etb: xCounters,
  triggered: [
    onCast("Quand tu la lances : révèle les X cartes du dessus, un permanent non-terrain de valeur de mana X ou moins sur le champ de bataille", ({ db, state, controller, event }) => {
      const x = spellX(state, event.iid);
      const top = state.players[controller].library.slice(0, x);
      if (top.length) log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
      const ok = top.filter((i) => {
        const c = cardData(db, state.cards[i]);
        return isPermanentCard(c) && !isLand(c) && c.cmc <= x;
      });
      if (!ok.length) return shuffle(state, state.players[controller].library);
      choose(state, controller, "Genesis Hydra : mettre un de ces permanents sur le champ de bataille ?", ok, 0, 1, "zxGenesis");
    }),
  ],
});
defineChoice("zxGenesis", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") putOnto(db, state, iid, player);
  shuffle(state, state.players[player].library);
});

defineCard("Neverwinter Hydra", {
  complete: true, // parade (ward) {4} : mot-clé lu par le moteur
  etb: {
    counters: (_db, state, inst, x) => {
      const rolls = Array.from({ length: x }, () => 1 + Math.floor(random(state) * 6));
      const total = rolls.reduce((a, b) => a + b, 0);
      if (x > 0) log(state, `${inst.name} : ${rolls.join(" + ")} = ${total}.`);
      return total;
    },
  },
});

defineCard("Nyxborn Hydra", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive avec X marqueurs +1/+1 (octroi {X}{G}{G} : aura sur une créature).",
    alt: [{ key: "bestow", label: "Octroi {X}{G}{G} (aura sur une créature)", cost: "{X}{G}{G}", targets: [{ kind: "creature", label: "Cible : une créature" }] }],
    resolve: () => undefined,
  },
  etb: xCounters,
  statics: [
    {
      label: "La créature enchantée gagne +1/+1 par marqueur +1/+1 sur l'aura, avec la portée et le piétinement",
      appliesTo: (_db, _s, me, o) => !!me.bestowed && me.attachedTo === o.iid,
      power: (_db, _s, me) => counters(me),
      toughness: (_db, _s, me) => counters(me),
      keywords: ["Reach", "Trample"],
    },
  ],
});

defineCard("Primordial Hydra", {
  complete: true,
  etb: xCounters,
  triggered: [
    {
      label: "Ton entretien : double les marqueurs +1/+1",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me && counters(me) > 0) addCounters(state, me.iid, "+1/+1", counters(me));
      },
    },
  ],
  statics: [{ label: "Piétinement tant qu'elle a dix marqueurs +1/+1 ou plus", appliesTo: (_db, _s, me, o) => o.iid === me.iid && counters(me) >= 10, keywords: ["Trample"] }],
});

defineCard("Steelbane Hydra", {
  complete: true,
  etb: xCounters,
  activated: [
    {
      label: "{2}{G}, retire un marqueur +1/+1 : détruire un artefact ou un enchantement",
      cost: { mana: "{2}{G}", removeCounters: { kind: "+1/+1", n: 1 } },
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

// Reach, piétinement et protection contre le multicolore : mots-clés lus par le moteur.
defineCard("Stonecoil Serpent", { complete: true, etb: xCounters });

defineCard("The Goose Mother", {
  complete: true,
  etb: xCounters,
  triggered: [
    {
      label: "Arrive : la moitié de X Nourritures (arrondie au supérieur)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => void make(state, controller, FOOD, Math.ceil((source?.castX ?? 0) / 2)),
    },
    {
      label: "Attaque : tu peux sacrifier une Nourriture pour piocher",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const foods = battlefieldOf(state, controller).filter((i) => cardData(db, i).typeLine.includes("Food")).map((i) => i.iid);
        choose(state, controller, "The Goose Mother : sacrifier une Nourriture pour piocher une carte ?", foods, 0, 1, "zxGoose");
      },
    },
  ],
});
defineChoice("zxGoose", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  sacrifice(state, iid);
  drawCards(state, player, 1);
});

defineCard("Gargos, Vicious Watcher", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts d'Hydre coûtent {4} de moins",
      amount: (db, state, me, s) => (s.owner === me.controller && s.castMode !== "bestow" && isCreature(cardData(db, s)) && hasCreatureType(db, state, s, "Hydra") ? 4 : 0),
    },
  ],
  triggered: [
    {
      label: "Une de tes créatures est ciblée par un sort : Gargos se bat contre jusqu'à une créature que tu ne contrôles pas",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        if (!t || t.zone !== "battlefield" || t.controller !== me.controller || !isCreature(cardData(db, t))) return false;
        return state.stack.some((s) => s.id === e.item && !s.ability);
      },
      anyTargets: { spec: { kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" }, prompt: "Gargos : contre quelle créature se bat-il ? (jusqu'à une)", max: 1 },
      resolve: (ctx) => {
        const me = alive(ctx.state, ctx.source?.iid);
        if (me) viaChoice("zxGargos", () => ({ iid: me.iid }))(ctx);
      },
    },
  ],
});
defineChoice("zxGargos", (db, state, _p, answer, data) => {
  fight(db, state, data.iid as string, answer.iids?.[0]);
});

defineCard("Runadi, Behemoth Caller", {
  complete: true, // {T} : {G} lu par le moteur
  triggered: [
    {
      label: "Sort de créature de valeur de mana 5 ou plus : il arrive avec (valeur de mana − 4) marqueurs +1/+1 en plus",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = yourSpell(db, state, me, e);
        if (!c || !isCreature(c)) return false;
        return c.cmc + spellX(state, e.iid) * (c.manaCost.split(" // ")[0].match(/\{X\}/g)?.length ?? 0) >= 5;
      },
      resolve: ({ db, state, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item?.iid) return;
        const c = cardData(db, state.cards[item.iid]);
        const mv = c.cmc + item.x * (c.manaCost.split(" // ")[0].match(/\{X\}/g)?.length ?? 0);
        if (mv > 4) item.data = { ...item.data, grow: ((item.data?.grow as number | undefined) ?? 0) + mv - 4 };
      },
    },
  ],
  statics: [{ label: "Tes créatures avec trois marqueurs +1/+1 ou plus ont la célérité", appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)) && counters(o) >= 3, keywords: ["Haste"] }],
});

// ───────────────────────── Sorts à X ─────────────────────────

const twilightTarget: TargetSpec = { kind: "creature", label: "Cible : une créature de valeur de mana X ou moins" };
spell("Blue Sun's Twilight", {
  targets: [twilightTarget],
  summary: "Prends le contrôle d'une créature de valeur de mana X ou moins ; si X ≥ 5, crée aussi un jeton copie.",
  checkTargets: (db, state, targets, x) => {
    const t = targets[0]?.kind === "card" ? state.cards[targets[0].iid] : undefined;
    return t && cardData(db, t).cmc > x ? "La valeur de mana de la créature doit être X ou moins." : null;
  },
  resolve: ({ db, state, controller, targets, x }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t || cardData(db, t).cmc > x) return;
    // Changement de contrôle permanent (aucune durée).
    delete t.controlSource;
    t.controller = controller;
    t.sick = true;
    log(state, `${playerName(state, controller)} prend le contrôle de ${t.name}.`);
    if (x >= 5) copyTokens(db, state, controller, t, 1);
  },
});

spell("Mind into Matter", {
  targets: [],
  summary: "Pioche X cartes, puis tu peux mettre engagé un permanent de valeur de mana X ou moins de ta main.",
  resolve: ({ db, state, controller, x }) => {
    drawCards(state, controller, x);
    const ok = state.players[controller].hand.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return isPermanentCard(c) && c.cmc <= x;
    });
    choose(state, controller, `Mind into Matter : mettre un permanent de valeur de mana ${x} ou moins sur le champ de bataille, engagé ?`, ok, 0, 1, "zxMatter");
  },
});
defineChoice("zxMatter", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !state.players[player].hand.includes(iid)) return;
  putOnto(db, state, iid, player);
  if (state.cards[iid]?.zone === "battlefield") state.cards[iid].tapped = true;
});

spell("Stargaze", {
  targets: [],
  summary: "Regarde 2X cartes, gardes-en X en main et le reste au cimetière ; tu perds X PV.",
  resolve: ({ state, controller, x }) => {
    const top = state.players[controller].library.slice(0, 2 * x);
    const n = Math.min(x, top.length);
    if (!n) return void loseLife(state, controller, x);
    choose(state, controller, `Stargaze : choisis ${n} carte(s) à mettre en main (le reste va au cimetière).`, top, n, n, "zxStargaze", { top, x });
  },
});
defineChoice("zxStargaze", (_db, state, player, answer, data) => {
  const keep = answer.iids ?? [];
  for (const iid of data.top as string[]) {
    if (state.cards[iid]?.zone !== "library") continue;
    moveCard(state, iid, keep.includes(iid) ? "hand" : "graveyard");
  }
  log(state, `${playerName(state, player)} garde ${keep.length} carte(s) avec Stargaze.`);
  loseLife(state, player, data.x as number);
});

spell("Maelstrom Pulse", {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
  summary: "Détruit le permanent ciblé et tous les autres permanents du même nom.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const name = nameOf(db, t);
    for (const iid of state.battlefield.filter((i) => i === t.iid || nameOf(db, state.cards[i]) === name)) destroy(state, db, iid);
  },
});

spell("Whirlwind Denial", {
  targets: [],
  summary: "Contrecarre chaque sort et capacité de tes adversaires à moins que leur contrôleur paie {4}.",
  resolve: ({ state, controller, item }) => {
    // Du haut de la pile vers le bas.
    for (const s of [...state.stack].reverse()) if (s.id !== item.id && isOpponent(state, controller, s.controller)) counterUnlessPays(state, s, "{4}", "Whirlwind Denial");
  },
});

// ───────────────────────── Artefacts, enchantements et terrains ─────────────────────────

defineCard("Elementalist's Palette", {
  complete: true, // les deux capacités de mana : game/lands.ts
  triggered: [
    {
      label: "Tu lances un sort avec {X} : deux marqueurs de charge",
      event: "cast",
      condition: youCastX,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "charge", 2);
      },
    },
  ],
});

defineCard("Combine Chrysalis", {
  complete: true,
  statics: [{ label: "Tes jetons créatures ont le vol", appliesTo: (db, _s, me, o) => o.controller === me.controller && !!o.isToken && isCreature(cardData(db, o)), keywords: ["Flying"] }],
  activated: [
    {
      label: "{2}{G}{U}, {T}, sacrifier un jeton : une Bête 4/4",
      cost: { mana: "{2}{G}{U}", tap: true, sacrifice: { n: 1, label: "un jeton", filter: (_db, _s, inst) => !!inst.isToken } },
      sorcery: true,
      resolve: ({ state, controller }) => void make(state, controller, BEAST),
    },
  ],
});

defineCard("Dust Bowl", {
  complete: true, // {T} : {C} lu par le moteur
  activated: [
    {
      label: "{3}, {T}, sacrifier un terrain : détruire un terrain non-base",
      cost: { mana: "{3}", tap: true, sacrifice: { n: 1, label: "un terrain", filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      targets: [{ kind: "land", label: "Cible : un terrain non-base", where: (state, db, iid) => !isType(cardData(db, state.cards[iid]), "Basic") }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

defineCard("Insight", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort vert : pioche une carte",
      event: "cast",
      condition: (db, state, me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        return e.player !== undefined && isOpponent(state, me.controller, e.player) && !!s && cardData(db, s).colors.includes("G");
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// Retribution of the Ancients : le retrait des marqueurs (coût) est demandé créature par créature, puis la
// capacité va sur la pile.
const RETRIBUTION_TARGET: TargetSpec = { kind: "creature", label: "Cible : une créature" };
defineCard("Retribution of the Ancients", {
  complete: true,
  activated: [
    {
      label: "{B}, retirer X marqueurs +1/+1 de tes créatures : la créature ciblée gagne -X/-X",
      cost: { mana: "{B}" },
      targets: [RETRIBUTION_TARGET],
      immediate: true,
      resolve: ({ db, state, controller, targets, source }) => {
        const from = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && counters(i) > 0).map((i) => i.iid);
        askRetribution(state, controller, { from, x: 0, target: targets[0], source: source?.iid });
      },
    },
  ],
});
type Retribution = { from: string[]; x: number; target: unknown; source?: string };
function askRetribution(state: GameState, player: number, data: Retribution) {
  const next = data.from.find((i) => alive(state, i) && counters(state.cards[i]) > 0);
  if (!next) {
    const item = {
      id: `s${state.nextId++}`,
      name: "Retribution of the Ancients",
      controller: player,
      targets: [data.target as never],
      x: data.x,
      label: `Retribution of the Ancients : -${data.x}/-${data.x}`,
      ability: "@zxRetribution",
      source: data.source,
    };
    state.stack.push(item);
    log(state, `${playerName(state, player)} : ${item.label}.`);
    emitTargeted(state, item);
    return;
  }
  const max = counters(state.cards[next]);
  // Le plus grand nombre d'abord.
  ask(state, { kind: "chooseMode", player, prompt: `Retribution of the Ancients : combien de marqueurs retirer de ${state.cards[next].name} ? (X = ${data.x})`, modes: Array.from({ length: max + 1 }, (_, k) => String(max - k)), key: "zxRetribution", data: { ...data, next, max } });
}
defineChoice("zxRetribution", (_db, state, player, answer, data) => {
  const next = data.next as string;
  const n = (data.max as number) - (answer.mode ?? 0);
  if (n > 0 && alive(state, next)) addCounters(state, next, "+1/+1", -n, true);
  const d = data as unknown as Retribution;
  askRetribution(state, player, { from: d.from.filter((i) => i !== next), x: d.x + n, target: d.target, source: d.source });
});
defineKeywordAbility("zxRetribution", {
  label: "Retribution of the Ancients : -X/-X",
  event: "activated",
  condition: () => false,
  targets: [RETRIBUTION_TARGET],
  resolve: ({ state, targets, item }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    t.boost[0] -= item.x;
    t.boost[1] -= item.x;
  },
});

