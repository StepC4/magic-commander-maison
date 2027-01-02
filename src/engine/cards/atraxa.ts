// Cartes du deck Atraxa, Praetors' Voice (bracket 3, Archidekt) : toxique, infection, prolifération.
import { defineCard, defineChoice, defineEmblemTrigger, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasKeyword, isArtifact, isCreature, isLand, isPlaneswalker, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { addCounters, addPoison, createToken, dealDamage, destroy, drawCards, log, loseLife, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isOpponent, teamOf } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, payGeneric, self, spell, targetCard } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { proliferate } from "./lib/actions.ts";
import { equip, putOnto } from "./lib/keywords.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const MITE = tokenDef("Phyrexian Mite", "Token Artifact Creature — Phyrexian Mite", 1, 1, [], ["Toxic"], "Toxic 1\nThis token can't block.");
const INSECT = tokenDef("Phyrexian Insect", "Token Creature — Phyrexian Insect", 1, 1, ["G"], ["Infect"], "Infect");

const poisoned = (state: GameState, me: number, n = 3) => opponents(state, me).filter((o) => state.players[o].poison >= n);
const corrupted = (state: GameState, me: number) => poisoned(state, me).length > 0;
const poisonFoes = (state: GameState, me: number, n: number) => {
  const done = new Set<number>();
  for (const o of opponents(state, me)) {
    if (done.has(o)) continue; // Troll à deux têtes : les marqueurs sont ceux de l'équipe.
    for (const id of teamOf(state, o)) done.add(id);
    addPoison(state, o, me, n);
    log(state, `${playerName(state, o)} reçoit ${n} marqueur(s) poison.`);
  }
};

const etb = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({ label, event: "etb", condition: self, resolve });
const onProliferate = (label: string, resolve: TriggeredAbility["resolve"], fromGraveyard = false): TriggeredAbility => ({
  label,
  event: "proliferated",
  fromGraveyard,
  condition: (_db, _s, me, e) => e.player === me.controller && (fromGraveyard ? me.zone === "graveyard" : me.zone === "battlefield"),
  resolve,
});
const regenerateAbility = (cost: string): ActivatedAbility => ({
  label: `${cost} : régénérer`,
  cost: { mana: cost },
  resolve: ({ state, source }) => {
    if (source?.zone !== "battlefield") return;
    source.regen = (source.regen ?? 0) + 1;
    log(state, `${source.name} reçoit un bouclier de régénération.`);
  },
});

/** « Une ou plusieurs créatures… » : une seule fois par étape de blessures (et par joueur blessé ou contrôleur). */
function firstThisStep(state: GameState, me: CardInstance, tag: string): boolean {
  const key = `${tag}:${state.turn}:${state.step}:${state.combat?.attacks.length ?? 0}`;
  if (me.activations[key]) return false;
  me.activations[key] = 1;
  return true;
}

// ───────────────────────── Planeswalker ─────────────────────────

defineEmblemTrigger("atxAjani", {
  label: "Emblème d'Ajani : un adversaire ciblé reçoit deux marqueurs poison",
  event: "cast",
  condition: (db, state, player, e) => {
    const c = e.iid ? state.cards[e.iid] : undefined;
    return e.player === player && !!c && (isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c)));
  },
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  resolve: ({ state, controller, targets }) => {
    if (targets[0]?.kind === "player") addPoison(state, targets[0].player, controller, 2);
  },
});

defineCard("Ajani, Sleeper Agent", {
  complete: true,
  // {G/W/P} : la façon « Compleated » paie 2 PV au lieu de {G/W} (arrive avec deux loyautés de moins).
  spell: {
    targets: [],
    summary: "Ajani arrive sur le champ de bataille.",
    alt: [{ key: "compleat", label: "Payer 2 PV au lieu de {G/W} (2 loyautés de moins)", cost: "{1}{G}{W}", life: 2, targets: [] }],
    resolve: () => {}, // Loyauté réduite : game/stack.ts
  },
  activated: [
    {
      label: "+1 : révéler la carte du dessus (créature ou planeswalker en main, sinon dessous possible)",
      cost: { loyalty: 1 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const c = cardData(db, state.cards[top]);
        log(state, `${playerName(state, controller)} révèle ${c.name}.`);
        if (isCreature(c) || isPlaneswalker(c)) moveCard(state, top, "hand");
        else ask(state, { kind: "yesNo", player: controller, prompt: `Ajani : mettre ${c.name} au-dessous de ta bibliothèque ?`, key: "atxAjaniBottom", data: { iid: top } });
      },
    },
    {
      label: "−3 : trois marqueurs +1/+1 répartis entre jusqu'à trois créatures, qui gagnent la vigilance",
      cost: { loyalty: -3 },
      sorcery: true,
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Ajani : choisis jusqu'à trois créatures.", max: 3 },
      resolve: viaChoice("atxAjaniThree"),
    },
    {
      label: "−6 : emblème (créature ou planeswalker lancé → 2 marqueurs poison à un adversaire)",
      cost: { loyalty: -6 },
      sorcery: true,
      resolve: ({ state, controller }) => void (state.players[controller].emblems ??= []).push("atxAjani"),
    },
  ],
});
defineChoice("atxAjaniBottom", (_db, state, _p, answer, data) => {
  if (answer.yes) moveCard(state, data.iid as string, "library", "bottom");
});
defineChoice("atxAjaniThree", (_db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => alive(state, i));
  if (!ids.length) return;
  for (const i of ids) grantUntilEndOfTurn(state, i, "Vigilance");
  if (ids.length === 3) for (const i of ids) addCounters(state, i, "+1/+1", 1);
  else if (ids.length === 1) addCounters(state, ids[0], "+1/+1", 3);
  else ask(state, { kind: "chooseMode", player, prompt: "Ajani : quelle créature reçoit deux marqueurs +1/+1 ?", modes: ids.map((i) => state.cards[i].name), key: "atxAjaniSplit", data: { ids } });
});
defineChoice("atxAjaniSplit", (_db, state, _p, answer, data) => {
  (data.ids as string[]).forEach((i, k) => addCounters(state, i, "+1/+1", k === (answer.mode ?? 0) ? 2 : 1));
});

// ───────────────────────── Créatures ─────────────────────────

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Land", "Planeswalker", "Sorcery"];
const TYPE_NAMES: Record<string, string> = { Artifact: "un artefact", Battle: "une bataille", Creature: "une créature", Enchantment: "un enchantement", Instant: "un éphémère", Land: "un terrain", Planeswalker: "un planeswalker", Sorcery: "un rituel" };

/** Atraxa, Grand Unifier : une carte de chaque type au choix parmi les dix révélées, le reste dessous au hasard. */
function unifyStep(db: CardDb, state: GameState, player: number, revealed: string[], from: number) {
  for (let t = from; t < CARD_TYPES.length; t++) {
    const options = revealed.filter((i) => state.cards[i].zone === "library" && cardData(db, state.cards[i]).typeLine.split("//")[0].includes(CARD_TYPES[t]));
    if (options.length) return choose(state, player, `Atraxa : ${TYPE_NAMES[CARD_TYPES[t]]} à prendre (ou aucune) ?`, options, 0, 1, "atxUnify", { revealed, next: t + 1 });
  }
  const rest = revealed.filter((i) => state.cards[i].zone === "library");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
}
defineChoice("atxUnify", (db, state, player, answer, data) => {
  const got = answer.iids?.[0];
  if (got) moveCard(state, got, "hand");
  unifyStep(db, state, player, data.revealed as string[], data.next as number);
});

defineCard("Atraxa, Grand Unifier", {
  complete: true,
  triggered: [
    etb("Arrive : révéler dix cartes, une de chaque type en main", ({ db, state, controller }) => {
      const top = state.players[controller].library.slice(0, 10);
      log(state, `${playerName(state, controller)} révèle : ${top.map((i) => state.cards[i].name).join(", ")}.`);
      unifyStep(db, state, controller, top, 0);
    }),
  ],
});

defineCard("Blight Mamba", { complete: true, activated: [regenerateAbility("{1}{G}")] });

defineCard("Blightbelly Rat", {
  complete: true,
  triggered: [{ label: "Meurt : proliférer", event: "dies", fromGraveyard: true, condition: self, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

defineCard("Branchblight Stalker", { complete: true });
defineCard("Tyrranax Rex", { complete: true });

defineCard("Contaminant Grafter", {
  complete: true,
  triggered: [
    {
      label: "Tes créatures blessent des joueurs en combat : proliférer",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && firstThisStep(state, me, "graft"),
      resolve: ({ state, controller }) => proliferate(state, controller),
    },
    {
      label: "Corruption, début de ton étape de fin : piocher, puis poser un terrain",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && corrupted(state, me.controller),
      resolve: ({ db, state, controller }) => {
        if (!corrupted(state, controller)) return;
        drawCards(state, controller, 1);
        const lands = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
        if (lands.length) choose(state, controller, "Contaminant Grafter : mettre un terrain de ta main sur le champ de bataille (facultatif).", lands, 0, 1, "atxGraftLand");
      },
    },
  ],
});
defineChoice("atxGraftLand", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) putOnto(db, state, iid, player);
});

defineCard("Ezuri, Stalker of Spheres", {
  complete: true,
  triggered: [
    etb("Arrive : payer {3} pour proliférer deux fois", ({ state, controller }) => ask(state, { kind: "yesNo", player: controller, prompt: "Ezuri : payer {3} pour proliférer deux fois ?", key: "atxEzuri", data: {} })),
    onProliferate("Tu prolifères : pioche une carte", ({ state, controller }) => void drawCards(state, controller, 1)),
  ],
});
defineChoice("atxEzuri", (db, state, player, answer) => {
  if (!answer.yes || !payGeneric(db, state, player, 3)) return;
  proliferate(state, player);
  proliferate(state, player);
});

defineCard("Glissa's Retriever", {
  complete: true, // « ne peut pas être bloquée par les créatures de force 2 ou moins » : characteristics.ts
  triggered: [
    {
      label: "Corruption, meurt : l'exiler puis reprendre jusqu'à X cartes de ton cimetière",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, state, me, e) => e.iid === me.iid && corrupted(state, me.controller),
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière", where: (_s, _d, iid, src) => iid !== src },
        prompt: "Glissa's Retriever : reprendre jusqu'à X cartes de ton cimetière (X = adversaires ayant trois marqueurs poison ou plus).",
        max: (state, controller) => poisoned(state, controller).length,
      },
      resolve: (ctx) => {
        const { state, controller, source } = ctx;
        if (!source || source.zone !== "graveyard") return;
        moveCard(state, source.iid, "exile");
        viaChoice("atxRetrieve")(ctx);
      },
    },
  ],
});
defineChoice("atxRetrieve", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

defineCard("Ichor Rats", {
  complete: true,
  triggered: [
    etb("Arrive : chaque joueur reçoit un marqueur poison", ({ state, controller }) => {
      poisonFoes(state, controller, 1);
      addPoison(state, controller, controller, 1);
    }),
  ],
});

defineCard("Myr Convert", { complete: true }); // {T}, 2 PV : un mana (game/lands.ts)

defineCard("Necrogen Rotpriest", {
  complete: true,
  triggered: [
    {
      label: "Une créature toxique à toi blesse un joueur : un marqueur poison de plus",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && hasKeyword(db, state, state.cards[e.iid], "Toxic"),
      resolve: ({ state, controller, event }) => void (event.player !== undefined && addPoison(state, event.player, controller, 1)),
    },
  ],
  activated: [
    {
      label: "{1}{B}{G} : une créature toxique à toi gagne le contact mortel",
      cost: { mana: "{1}{B}{G}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature à toi avec toxique", where: (state, db, iid) => hasKeyword(db, state, state.cards[iid], "Toxic") }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Deathtouch");
      },
    },
  ],
});

defineCard("Norn's Choirmaster", {
  complete: true,
  triggered: (["etb", "attacks"] as const).map((event): TriggeredAbility => ({
    label: "Ton commandant arrive ou attaque : proliférer",
    event,
    condition: (_db, state, me, e) => !!e.iid && !!state.cards[e.iid]?.isCommander && state.cards[e.iid].controller === me.controller,
    resolve: ({ state, controller }) => proliferate(state, controller),
  })),
});

defineCard("Phyrexian Censor", { complete: true }); // costs.ts (un sort non-Phyrexian par tour), lands.ts (arrive engagée)

defineCard("Phyrexian Swarmlord", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : un Insecte avec l'infection par marqueur poison de tes adversaires",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        const seen = new Set<number>();
        let n = 0;
        for (const o of opponents(state, controller)) {
          if (seen.has(o)) continue;
          for (const id of teamOf(state, o)) seen.add(id);
          n += state.players[o].poison;
        }
        if (n > 0) createToken(state, controller, INSECT, n);
      },
    },
  ],
});

defineCard("Skithiryx, the Blight Dragon", {
  complete: true,
  activated: [
    {
      label: "{B} : la célérité jusqu'à la fin du tour",
      cost: { mana: "{B}" },
      resolve: ({ state, source }) => void (source && grantUntilEndOfTurn(state, source.iid, "Haste")),
    },
    regenerateAbility("{B}{B}"),
  ],
});

defineCard("Tekuthal, Inquiry Dominus", {
  complete: true, // proliférer deux fois : lib/actions.ts
  activated: [
    {
      label: "{1}{U/P}{U/P}, retirer trois marqueurs : un marqueur indestructible sur Tekuthal",
      cost: {
        mana: "{1}{U/P}{U/P}",
        removeCounterFrom: {
          label: "Choisis les artefacts, créatures ou planeswalkers dont retirer trois marqueurs (au total)",
          n: 3,
          filter: (db, _s, c) => isArtifact(cardData(db, c)) || isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c)),
        },
      },
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        addCounters(state, source.iid, "indestructible", 1);
        source.grants.push("Indestructible");
      },
    },
  ],
  statics: [{ label: "Marqueur indestructible", appliesTo: (_db, _s, me, other) => me.iid === other.iid && (me.counters.indestructible ?? 0) > 0, keywords: ["Indestructible"] }],
});

defineCard("Venerated Rotpriest", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi devient la cible d'un sort : un adversaire ciblé reçoit un marqueur poison",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        const item = state.stack.find((x) => x.id === e.item);
        return !!t && t.zone === "battlefield" && t.controller === me.controller && isCreature(cardData(db, t)) && !!item && !item.ability;
      },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => void (targets[0]?.kind === "player" && addPoison(state, targets[0].player, controller, 1)),
    },
  ],
});

defineCard("Vishgraz, the Doomhive", {
  complete: true,
  triggered: [etb("Arrive : trois Mites 1/1 toxiques", ({ state, controller }) => void createToken(state, controller, MITE, 3))],
  statics: (() => {
    const bonus = (_db: CardDb, state: GameState, me: CardInstance) => opponents(state, me.controller).reduce((n, o, i, all) => (all.slice(0, i).some((q) => teamOf(state, q).includes(o)) ? n : n + state.players[o].poison), 0);
    return [{ label: "+1/+1 par marqueur poison des adversaires", appliesTo: (_db: CardDb, _s: GameState, me: CardInstance, other: CardInstance) => me.iid === other.iid, power: bonus, toughness: bonus }];
  })(),
});

defineCard("Voidwing Hybrid", {
  complete: true,
  triggered: [onProliferate("Tu prolifères : reviens de ton cimetière dans ta main", ({ state, source }) => void (source?.zone === "graveyard" && moveCard(state, source.iid, "hand")), true)],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Caress of Phyrexia", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Le joueur ciblé pioche trois cartes, perd 3 PV et reçoit trois marqueurs poison.",
  resolve: ({ state, controller, targets }) => {
    if (targets[0]?.kind !== "player") return;
    const p = targets[0].player;
    drawCards(state, p, 3);
    loseLife(state, p, 3);
    addPoison(state, p, controller, 3);
  },
});

spell("Infectious Bite", {
  targets: [
    { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
    { kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" },
  ],
  summary: "Ta créature blesse une créature adverse ; chaque adversaire reçoit un marqueur poison.",
  resolve: ({ db, state, controller, targets }) => {
    const mine = alive(state, targetCard(targets[0]));
    const theirs = alive(state, targetCard(targets[1]));
    if (mine && theirs) dealDamage(state, db, mine, { kind: "card", iid: theirs.iid }, power(db, state, mine));
    poisonFoes(state, controller, 1);
  },
});

spell("Infectious Inquiry", {
  targets: [],
  summary: "Tu pioches deux cartes et perds 2 PV ; chaque adversaire reçoit un marqueur poison.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    loseLife(state, controller, 2);
    poisonFoes(state, controller, 1);
  },
});

spell("Phyresis Outbreak", {
  targets: [],
  summary: "Chaque adversaire reçoit un marqueur poison, puis leurs créatures ont -1/-1 par marqueur de leur contrôleur.",
  resolve: ({ db, state, controller }) => {
    poisonFoes(state, controller, 1);
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (!c || !isOpponent(state, controller, c.controller) || !isCreature(cardData(db, c))) continue;
      const n = state.players[c.controller].poison;
      pump(state, iid, -n, -n);
    }
  },
});

spell("Prologue to Phyresis", {
  targets: [],
  summary: "Chaque adversaire reçoit un marqueur poison ; pioche une carte.",
  resolve: ({ state, controller }) => {
    poisonFoes(state, controller, 1);
    drawCards(state, controller, 1);
  },
});

spell(
  "Thirsting Roots",
  modalSpell({
    cost: "{G}",
    pick: 1,
    summary: "Un terrain de base en main ; ou proliférer.",
    modes: [
      { name: "Chercher un terrain de base", targets: [], run: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "hand", reveal: true, prompt: "Thirsting Roots : un terrain de base" }) },
      { name: "Proliférer", targets: [], run: ({ state, controller }) => proliferate(state, controller) },
    ],
  }),
);

spell("Unnatural Restoration", {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de ton cimetière", where: (state, db, iid) => !/Instant|Sorcery/.test(cardData(db, state.cards[iid]).typeLine.split("//")[0]) }],
  summary: "Renvoie une carte de permanent de ton cimetière en main, puis prolifère.",
  resolve: ({ state, controller, targets }) => {
    const t = targetCard(targets[0]);
    if (t && state.cards[t]?.zone === "graveyard") moveCard(state, t, "hand");
    proliferate(state, controller);
  },
});

/** Vraska's Fall : chaque adversaire choisit sa créature ou son planeswalker, puis tous sacrifient en même temps. */
function fallStep(db: CardDb, state: GameState, controller: number, queue: number[], picks: string[]) {
  const q = [...queue];
  while (q.length) {
    const p = q.shift()!;
    const options = battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i))).map((i) => i.iid);
    if (options.length > 1) return choose(state, p, "Vraska's Fall : choisis la créature ou le planeswalker que tu sacrifies.", options, 1, 1, "atxFall", { queue: q, picks, controller });
    if (options.length) picks.push(options[0]);
  }
  for (const iid of picks) sacrifice(state, iid);
  poisonFoes(state, controller, 1);
}
defineChoice("atxFall", (db, state, _p, answer, data) => {
  fallStep(db, state, data.controller as number, data.queue as number[], [...(data.picks as string[]), ...(answer.iids ?? [])]);
});
spell("Vraska's Fall", {
  targets: [],
  summary: "Chaque adversaire sacrifie une créature ou un planeswalker de son choix et reçoit un marqueur poison.",
  resolve: ({ db, state, controller }) => fallStep(db, state, controller, opponents(state, controller), []),
});

// ───────────────────────── Artefacts et enchantements ─────────────────────────

defineCard("Glistening Sphere", {
  complete: true, // trois manas d'une couleur sous corruption : game/lands.ts
  etb: { tapped: true },
  triggered: [etb("Arrive : proliférer", ({ state, controller }) => proliferate(state, controller))],
});

defineCard("Grafted Exoskeleton", {
  complete: true, // sacrifice quand il se détache : game/stateBased.ts
  activated: [equip("{2}")],
});
defineKeywordAbility("atxGrafted", {
  label: "Grafted Exoskeleton détaché : sacrifier ce permanent",
  event: "leaves",
  condition: () => false,
  resolve: ({ state, event }) => void (event.iid && sacrifice(state, event.iid)),
});

defineCard("Inexorable Tide", {
  complete: true,
  triggered: [{ label: "Tu lances un sort : proliférer", event: "cast", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

defineCard("Norn's Decree", {
  complete: true,
  triggered: [
    {
      label: "Des créatures d'un adversaire te blessent : il reçoit un marqueur poison",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return e.player === me.controller && !!c && isOpponent(state, me.controller, c.controller) && firstThisStep(state, me, `decree${c.controller}`);
      },
      resolve: ({ state, controller, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (c) addPoison(state, c.controller, controller, 1);
      },
    },
    {
      label: "Un joueur attaque un joueur empoisonné : l'attaquant pioche",
      event: "attackersDeclared",
      condition: (_db, state) => (state.combat?.attacks ?? []).some((a) => !a.planeswalker && state.players[a.defender]?.poison > 0),
      resolve: ({ state, event }) => void drawCards(state, event.player ?? state.activePlayer, 1),
    },
  ],
});

defineCard("Skrelv's Hive", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : perdre 1 PV et créer une Mite toxique",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        loseLife(state, controller, 1);
        createToken(state, controller, MITE, 1);
      },
    },
  ],
  statics: [
    {
      label: "Corruption : tes créatures toxiques ont le lien de vie",
      appliesTo: (db, state, me, other) => other.controller === me.controller && corrupted(state, me.controller) && isCreature(cardData(db, other)) && /\bToxic \d/i.test(cardData(db, other).oracleText),
      keywords: ["Lifelink"],
    },
  ],
});

const staff = (life: number, label: string, rest: Partial<ActivatedAbility> & { resolve: ActivatedAbility["resolve"] }): ActivatedAbility => ({ label, cost: { tap: true, life }, ...rest });
defineCard("Staff of Compleation", {
  complete: true,
  activated: [
    staff(1, "{T}, 1 PV : détruire un permanent ciblé qui t'appartient", {
      targets: [{ kind: "permanent", label: "Cible : un permanent qui t'appartient", where: (state, _db, iid, src) => state.cards[iid].owner === state.cards[src ?? ""]?.controller }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
    }),
    // {T}, 2 PV : un mana d'une couleur (game/lands.ts).
    staff(3, "{T}, 3 PV : proliférer", { resolve: ({ state, controller }) => proliferate(state, controller) }),
    staff(4, "{T}, 4 PV : piocher une carte", { resolve: ({ state, controller }) => void drawCards(state, controller, 1) }),
    {
      label: "{5} : dégager le Bâton",
      cost: { mana: "{5}" },
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") source.tapped = false;
        void state;
      },
    },
  ],
});
