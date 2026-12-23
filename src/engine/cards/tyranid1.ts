// Deck « Tyranid Swarm » (partie 1) : The Swarmlord, les Voraces (Ravenous) et leurs seigneurs.
// Règle ajoutée au moteur pour Hierophant Bio-Titan : SpellScript.counterCost (game/stack.ts) — retirer des marqueurs +1/+1
// de ses créatures au lancement, chacun réduisant le coût de {2}.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { cardData, isCreature, power, toughness } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, log, moveCard, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, make, self, targetCard } from "./lib/base.ts";

const TYRANID = tokenDef("Tyranid", "Token Creature — Tyranid", 1, 1, ["G"]);
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const countersOf = (inst: CardInstance | undefined, kind = "+1/+1") => inst?.counters[kind] ?? 0;
const mine = (me: CardInstance, o: CardInstance | undefined) => !!o && o.controller === me.controller && o.zone === "battlefield";
const isBasicLand = (c: { typeLine: string }) => /^Basic\b.*Land/.test(c.typeLine);
const hasAnyCounter = (i: CardInstance | undefined) => !!i && Object.values(i.counters).some((n) => n > 0);

/** Vorace (Ravenous) : arrive avec X marqueurs +1/+1 ; si X vaut 5 ou plus, on pioche une carte. */
const xCounters = { counters: (_db: CardDb, _s: GameState, _i: CardInstance, x: number) => x };
const ravenousDraw: TriggeredAbility = {
  label: "Vorace : si X vaut 5 ou plus, pioche une carte",
  event: "etb",
  condition: self,
  resolve: ({ state, controller, source }) => {
    if ((source?.castX ?? 0) >= 5) drawCards(state, controller, 1);
  },
};

/** Évolution : une créature plus grosse arrive sous ton contrôle, un marqueur +1/+1. */
const evolves = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => {
  const o = alive(state, iid);
  return !!o && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && (power(db, state, o) > power(db, state, me) || toughness(db, state, o) > toughness(db, state, me));
};
const evolve: TriggeredAbility = {
  label: "Évolution : une créature plus grosse arrive, un marqueur +1/+1",
  event: "etb",
  condition: (db, state, me, e) => evolves(db, state, me, e.iid),
  resolve: ({ db, state, source, event }) => {
    if (source && source.zone === "battlefield" && evolves(db, state, source, event.iid)) addCounters(state, source.iid, "+1/+1", 1);
  },
};

// ───────────────────────── Commandant ─────────────────────────

defineCard("The Swarmlord", {
  complete: true,
  // Deux marqueurs +1/+1 par fois où tu as lancé ton commandant depuis la zone de commandement (ce lancement compris).
  etb: { counters: (_db, state, inst) => 2 * (state.players[inst.owner].commanderCasts[inst.iid] ?? 0) },
  triggered: [
    {
      label: "Une créature à toi avec un marqueur meurt : pioche une carte",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) && hasAnyCounter(e.snapshot),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Voraces ─────────────────────────

defineCard("Aberrant", {
  complete: true, // piétinement : lu dans le texte
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Blesse un joueur : détruit un artefact ou un enchantement de ce joueur",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      targets: [
        {
          kind: "artifactOrEnchantment",
          label: "Cible : un artefact ou un enchantement du joueur blessé",
          where: (state, _db, iid, sourceIid) => {
            const hit = (state.events as { kind?: string; iid?: string; player?: number }[]).find((x) => x.kind === "combatDamagePlayer" && x.iid === sourceIid);
            return !hit || state.cards[iid]?.controller === hit.player;
          },
        },
      ],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
    },
  ],
});

defineCard("Exocrine", {
  complete: true,
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Arrive : X blessures à chaque joueur et à chaque autre créature",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        const x = source?.castX ?? 0;
        if (!source || x <= 0) return;
        const victims = state.battlefield.filter((i) => i !== source.iid && state.cards[i] && isCreature(cardData(db, state.cards[i])));
        for (const p of state.players) if (!p.lost) dealDamage(state, db, source, { kind: "player", player: p.id }, x);
        for (const i of victims) dealDamage(state, db, source, { kind: "card", iid: i }, x);
      },
    },
  ],
});

defineCard("Hormagaunt Horde", {
  complete: true,
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Un terrain arrive sous ton contrôle : payer {2}{G} pour reprendre cette carte du cimetière en main",
      event: "landfall",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => me.zone === "graveyard" && e.player === me.owner,
      resolve: ({ state, source, controller }) => {
        if (source?.zone === "graveyard") askYesNo(state, controller, "Hormagaunt Horde : payer {2}{G} pour la reprendre en main ?", "tyHormagaunt", { iid: source.iid });
      },
    },
  ],
});
defineChoice("tyHormagaunt", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (!answer.yes || c?.zone !== "graveyard") return;
  if (autoPay(db, state, player, "{2}{G}")) {
    moveCard(state, c.iid, "hand");
    log(state, `${playerName(state, player)} reprend ${c.name} en main.`);
  } else log(state, `${playerName(state, player)} ne peut pas payer {2}{G}.`);
});

defineCard("Ravener", {
  complete: true, // flash : lu dans le texte
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Arrive : une créature ciblée attaque l'adversaire ciblé ce tour-ci si elle le peut",
      event: "etb",
      condition: self,
      targets: [
        { kind: "creature", label: "Cible : une créature" },
        { kind: "opponent", label: "Cible : un adversaire" },
      ],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        const t = targets[1];
        if (!c || t?.kind !== "player") return;
        c.mustAttack = t.player;
        log(state, `${c.name} doit attaquer ${playerName(state, t.player)} ce tour-ci si elle le peut.`);
      },
    },
  ],
});

defineCard("Sporocyst", {
  complete: true, // défenseur : lu dans le texte
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Arrive : cherche jusqu'à X terrains de base, engagés sur le champ de bataille",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const x = source?.castX ?? 0;
        if (x <= 0) return;
        searchLibrary(db, state, controller, isBasicLand, { to: "battlefield", tapped: true, max: x, prompt: `Sporocyst : cherche jusqu'à ${x} terrain(s) de base.` });
      },
    },
  ],
});

defineCard("Termagant Swarm", {
  complete: true,
  etb: xCounters,
  triggered: [
    ravenousDraw,
    {
      label: "Meurt : crée autant de jetons Tyranid 1/1 que sa force",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      fromGraveyard: true,
      resolve: ({ db, state, controller, event }) => {
        const n = event.snapshot ? Math.max(0, power(db, state, event.snapshot)) : 0;
        if (n > 0) make(state, controller, TYRANID, n);
      },
    },
  ],
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Haruspex", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature meurt : un marqueur +1/+1 sur Haruspex",
      event: "dies",
      condition: (db, _s, me, e) => e.iid !== me.iid && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, source }) => {
        if (source && source.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
  activated: [
    {
      label: "{T}, retirer X marqueurs +1/+1 : X mana d'une même couleur au choix",
      cost: { tap: true },
      isMana: true,
      restriction: (_db, _s, inst) => (countersOf(inst) > 0 ? null : "Aucun marqueur +1/+1 à retirer."),
      resolve: ({ state, controller, source }) => {
        const max = countersOf(source);
        if (!source || max <= 0) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Haruspex : combien de marqueurs +1/+1 retirer (autant de manas) ?", modes: Array.from({ length: max }, (_, i) => String(i + 1)), key: "tyHaruspexX", data: { iid: source.iid } });
      },
    },
  ],
});
defineChoice("tyHaruspexX", (_db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  const n = Math.min((answer.mode ?? 0) + 1, countersOf(c ?? undefined));
  if (!c || n <= 0) return;
  c.counters["+1/+1"] = countersOf(c) - n;
  log(state, `${playerName(state, player)} retire ${n} marqueur(s) +1/+1 de ${c.name}.`);
  ask(state, { kind: "chooseMode", player, prompt: `Haruspex : quelle couleur (${n} mana) ?`, modes: COLOR_NAMES, key: "addManaColor", data: { n } });
});

defineCard("Purestrain Genestealer", {
  complete: true,
  etb: { counters: () => 2 },
  triggered: [
    {
      label: "Attaque : retirer un marqueur +1/+1 pour chercher un terrain de base (engagé)",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller, source }) => {
        if (source && source.zone === "battlefield" && countersOf(source) > 0) askYesNo(state, controller, "Purestrain Genestealer : retirer un marqueur +1/+1 pour chercher un terrain de base ?", "tyPurestrain", { iid: source.iid });
      },
    },
  ],
});
defineChoice("tyPurestrain", (db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!answer.yes || !c || countersOf(c) <= 0) return;
  c.counters["+1/+1"] = countersOf(c) - 1;
  log(state, `${playerName(state, player)} retire un marqueur +1/+1 de ${c.name}.`);
  searchLibrary(db, state, player, isBasicLand, { to: "battlefield", tapped: true, max: 1, prompt: "Purestrain Genestealer : cherche un terrain de base." });
});

defineCard("Tyranid Prime", {
  complete: true,
  triggered: [evolve],
  statics: [{ label: "Tes autres créatures ont l'évolution", appliesTo: (db, _s, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)), triggered: [evolve] }],
});

defineCard("Clamavus", {
  complete: true,
  statics: [
    {
      label: "Chaque créature que tu contrôles gagne +1/+1 par marqueur +1/+1 qu'elle porte",
      appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)),
      power: (_db, _s, _me, o) => countersOf(o),
      toughness: (_db, _s, _me, o) => countersOf(o),
    },
  ],
});

defineCard("Hierophant Bio-Titan", {
  complete: true, // portée, vigilance, ward {2} et « Titanic » (blocage) : lus dans le texte / characteristics.ts
  spell: { targets: [], summary: "Tu peux retirer des marqueurs +1/+1 de tes créatures : {2} de moins par marqueur.", counterCost: { each: 2 }, resolve: () => undefined },
});

