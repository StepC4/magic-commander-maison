// Cartes ajoutées le 2026-12-03 à partir de la liste Bristly Bill de Stéphane (data/extra-cards.txt).
// Règles générales qu'elles amènent, dans le moteur :
// - ops.ts (addCounters) : Branching Evolution et Dr. Joseph M'Benga doublent les marqueurs ;
// - game.ts : Azusa (deux terrains de plus), Defiler of Vigor (mode de lancement « payer 2 PV »),
//   mana de Gyre Sage et des créatures à marqueurs de Rishkar, mana réservé de Castle Garenbrig ;
// - events.ts : Ancient Greenwarden (un terrain qui arrive déclenche une fois de plus).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isForest, isLand, isPermanentCard, power, toughness } from "../characteristics.ts";
import { ask, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { addCounters, createToken, dealDamage, drawCards, gainLife, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import { possibleTargets } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { warpSpell } from "./animar.ts";
import { alive, self, targetCard } from "./brago.ts";
import { choose, createTreasures } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const PLANT = tokenDef("Plant", "Token Creature — Plant", 0, 1, ["G"]);
const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");

const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;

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

const FIGHT_TARGETS = [
  { kind: "creatureYouControl" as const, label: "Cible : une créature que tu contrôles" },
  { kind: "creatureOpponent" as const, label: "Cible : une créature que tu ne contrôles pas" },
];

/** Une autre créature que vous contrôlez (encore sur le champ de bataille ou instantané de l'événement). */
function otherCreature(db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; snapshot?: CardInstance }, dies: boolean): CardInstance | null {
  if (!e.iid || e.iid === me.iid) return null;
  const c = dies ? (e.snapshot ?? null) : alive(state, e.iid);
  if (!c || c.controller !== me.controller || !isCreature(cardData(db, c))) return null;
  return c;
}

// ───────────────────────── Créatures ─────────────────────────

defineCard("Avenger of Zendikar", {
  complete: true,
  triggered: [
    {
      label: "Une Plante 0/1 par terrain que tu contrôles",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
        if (n > 0) createToken(state, controller, PLANT, n);
        log(state, `${playerName(state, controller)} crée ${n} Plante(s) 0/1.`);
      },
    },
    {
      label: "Atterrissage : un marqueur +1/+1 sur chacune de tes Plantes",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Avenger of Zendikar : mettre un marqueur +1/+1 sur chaque Plante que tu contrôles ?", "avengerPlants", {}),
    },
  ],
});

defineChoice("avengerPlants", (db, state, player, answer) => {
  if (!answer.yes) return;
  const plants = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)) && cardData(db, i).typeLine.includes("Plant"));
  for (const p of plants) addCounters(state, p.iid, "+1/+1", 1);
  log(state, `${playerName(state, player)} met un marqueur +1/+1 sur ${plants.length} Plante(s).`);
});

defineCard("Azusa, Lost but Seeking", { complete: true }); // deux terrains de plus : géré par le moteur (landLimit)
defineCard("Exploration", { complete: true }); // un terrain de plus : géré par le moteur (landLimit)
defineCard("Branching Evolution", { complete: true }); // marqueurs doublés : géré par le moteur (addCounters)

defineCard("Defiler of Vigor", {
  complete: true, // le coût supplémentaire « payer 2 PV » est un mode de lancement ajouté par le moteur (altModes)
  triggered: [
    {
      label: "Tu lances un sort de permanent vert : marqueur +1/+1 sur chacune de tes créatures",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.iid || !state.cards[e.iid]) return false;
        const c = cardData(db, state.cards[e.iid]);
        return isPermanentCard(c) && c.colors.includes("G");
      },
      resolve: ({ db, state, controller }) => {
        const mine = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)));
        for (const c of mine) addCounters(state, c.iid, "+1/+1", 1);
        log(state, `${playerName(state, controller)} met un marqueur +1/+1 sur chacune de ses créatures.`);
      },
    },
  ],
});

defineCard("Disciple of Freyalise // Garden of Freyalise", {
  complete: true, // face arrière (Garden of Freyalise, payer 3 PV ou engagé) : gérée par le moteur
  triggered: [
    {
      label: "Sacrifier une autre créature : gagner X PV et piocher X cartes",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const others = battlefieldOf(state, controller)
          .filter((i) => i.iid !== source?.iid && isCreature(cardData(db, i)))
          .map((i) => i.iid);
        choose(state, controller, "Disciple of Freyalise : sacrifier une autre créature ? (tu gagnes X PV et pioches X cartes, X = sa force)", others, 0, 1, "discipleSac");
      },
    },
  ],
});

defineChoice("discipleSac", (db, state, player, answer) => {
  const victim = alive(state, answer.iids?.[0]);
  if (!victim) return;
  const x = Math.max(0, power(db, state, victim));
  log(state, `${playerName(state, player)} sacrifie ${victim.name}.`);
  moveCard(state, victim.iid, "graveyard");
  gainLife(state, player, x);
  drawCards(state, player, x);
  log(state, `${playerName(state, player)} gagne ${x} PV et pioche ${x} carte(s).`);
});

defineCard("Dr. Joseph M'Benga", {
  complete: true, // marqueurs doublés : géré par le moteur (addCounters)
  statics: [
    {
      label: "Tes autres créatures avec des marqueurs ont la défense talismanique",
      appliesTo: (db, _s, me, o) =>
        o.iid !== me.iid && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && Object.values(o.counters).some((n) => n > 0),
      keywords: ["Hexproof"],
    },
  ],
});

defineCard("Evolution Witness", {
  complete: true,
  activated: [
    {
      label: "{1}{G} : Adaptation 2",
      cost: { mana: "{1}{G}" },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        if ((me.counters["+1/+1"] ?? 0) > 0) {
          log(state, `${me.name} a déjà des marqueurs +1/+1 : l'adaptation ne fait rien.`);
          return;
        }
        addCounters(state, me.iid, "+1/+1", 2);
      },
    },
  ],
  triggered: [
    {
      label: "Reçoit des marqueurs +1/+1 : un permanent de ton cimetière revient en main",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "+1/+1",
      targets: [
        {
          kind: "yourGraveyardCard",
          label: "Cible : une carte de permanent de ton cimetière",
          where: (state, db, iid) => isPermanentCard(cardData(db, state.cards[iid])),
        },
      ],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "hand");
        log(state, `${state.cards[iid].name} revient dans la main de ${playerName(state, state.cards[iid].owner)}.`);
      },
    },
  ],
});

defineCard("Gyre Sage", {
  complete: true, // {T} : {G} par marqueur +1/+1 : géré par le moteur (manaOptions)
  triggered: [
    {
      label: "Évolution",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = otherCreature(db, state, me, e, false);
        return !!c && (power(db, state, c) > power(db, state, me) || toughness(db, state, c) > toughness(db, state, me));
      },
      resolve: ({ db, state, source, event }) => {
        const me = alive(state, source?.iid);
        const c = alive(state, event.iid);
        if (!me || !c) return;
        if (power(db, state, c) > power(db, state, me) || toughness(db, state, c) > toughness(db, state, me)) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Hexhaven Invigorator", {
  complete: true,
  triggered: [
    {
      label: "Reçoit des blessures : chercher autant de terrains",
      event: "damage",
      condition: (_db, _s, me, e) => e.target === me.iid && (e.amount ?? 0) > 0,
      resolve: ({ state, controller, event }) => {
        const n = event.amount ?? 0;
        askYesNo(state, controller, `Hexhaven Invigorator : chercher jusqu'à ${n} carte(s) de terrain (elles arrivent engagées) ?`, "hexhavenSearch", { n });
      },
    },
  ],
});

defineChoice("hexhavenSearch", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const n = data.n as number;
  searchLibrary(db, state, player, (c) => isLand(c), { to: "battlefield", tapped: true, max: n, prompt: `Choisis jusqu'à ${n} carte(s) de terrain (elles arrivent engagées).` });
});

defineCard("Mightform Harmonizer", {
  complete: true,
  spell: warpSpell("{2}{G}", "Créature 4/4 ; distorsion {2}{G}."),
  triggered: [
    {
      label: "Atterrissage : doubler la force d'une de tes créatures",
      event: "landfall",
      condition: yourLandfall,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        const p = power(db, state, c);
        pump(state, c.iid, p, 0);
        log(state, `La force de ${c.name} double jusqu'à la fin du tour (${p} → ${p * 2}).`);
      },
    },
  ],
});

/** Pelt Collector : la créature concernée a-t-elle une force supérieure ? */
function peltBigger(db: CardDb, state: GameState, me: CardInstance, c: CardInstance | null): boolean {
  return !!c && power(db, state, c) > power(db, state, me);
}

defineCard("Pelt Collector", {
  complete: true,
  triggered: [
    {
      label: "Une autre de tes créatures plus forte arrive : marqueur +1/+1",
      event: "etb",
      condition: (db, state, me, e) => peltBigger(db, state, me, otherCreature(db, state, me, e, false)),
      resolve: ({ db, state, source, event }) => {
        const me = alive(state, source?.iid);
        if (me && peltBigger(db, state, me, alive(state, event.iid))) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
    {
      label: "Une autre de tes créatures plus forte meurt : marqueur +1/+1",
      event: "dies",
      condition: (db, state, me, e) => peltBigger(db, state, me, otherCreature(db, state, me, e, true)),
      resolve: ({ db, state, source, event }) => {
        const me = alive(state, source?.iid);
        if (me && event.snapshot && peltBigger(db, state, me, event.snapshot)) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
  statics: [{ label: "Trois marqueurs +1/+1 ou plus : piétinement", appliesTo: (_db, _s, me, o) => o.iid === me.iid && (me.counters["+1/+1"] ?? 0) >= 3, keywords: ["Trample"] }],
});

defineCard("Rishkar, Peema Renegade", {
  complete: true, // « {T} : Ajoutez {G} » des créatures avec un marqueur : géré par le moteur (manaOptions)
  triggered: [
    {
      label: "Un marqueur +1/+1 sur jusqu'à deux créatures",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = possibleTargets(state, db, { kind: "creature", label: "" }, controller, source?.iid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
        choose(state, controller, "Rishkar : un marqueur +1/+1 sur jusqu'à deux créatures ciblées.", options, 0, 2, "rishkarCounters");
      },
    },
  ],
});

defineChoice("rishkarCounters", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
});

defineCard("Tireless Provisioner", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : une Nourriture ou un Trésor",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Tireless Provisioner : créer une Nourriture ou un Trésor ?", modes: ["Une Nourriture", "Un Trésor"], key: "provisioner", data: {} }),
    },
  ],
});

defineChoice("provisioner", (_db, state, player, answer) => {
  if (answer.mode === 1) {
    createTreasures(state, player, 1);
    return;
  }
  createToken(state, player, FOOD, 1);
  log(state, `${playerName(state, player)} crée une Nourriture.`);
});

defineCard("Ancient Greenwarden", {
  complete: true, // déclenchement supplémentaire des terrains : géré par le moteur (events.ts)
  statics: [
    {
      label: "Jouer des terrains depuis ton cimetière",
      appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)),
      landFromGraveyard: true,
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

defineCard("Blizzard Brawl", {
  complete: true,
  spell: {
    targets: FIGHT_TARGETS,
    summary: "Ta créature se bat contre une créature adverse (avec trois permanents neige : +1/+0 et indestructible).",
    resolve: ({ db, state, controller, targets }) => {
      const mine = alive(state, targetCard(targets[0]));
      const snow = battlefieldOf(state, controller).filter((i) => /\bSnow\b/.test(cardData(db, i).typeLine)).length;
      if (mine && snow >= 3) {
        pump(state, mine.iid, 1, 0);
        mine.grants.push("Indestructible");
        log(state, `${mine.name} gagne +1/+0 et l'indestructible jusqu'à la fin du tour.`);
      }
      fight(db, state, targetCard(targets[0]), targetCard(targets[1]));
    },
  },
});

defineCard("Bushwhack", {
  complete: true,
  spell: {
    targets: [],
    summary: "Mode 1 : chercher un terrain de base (en main). Mode 2 : ta créature se bat contre une créature adverse.",
    alt: [
      {
        key: "fight",
        label: "Mode 2 : ta créature se bat contre une créature adverse",
        cost: "{G}",
        targets: FIGHT_TARGETS,
        resolve: ({ db, state, targets }) => fight(db, state, targetCard(targets[0]), targetCard(targets[1])),
      },
    ],
    resolve: ({ db, state, controller }) =>
      searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "hand", reveal: true, prompt: "Choisis un terrain de base (révélé, en main)." }),
  },
});

defineCard("Finale of Devastation", {
  complete: true,
  spell: {
    targets: [],
    summary: "Cherche dans ta bibliothèque et/ou ton cimetière une créature de valeur de mana X ou moins et la met sur le champ de bataille. Si X ≥ 10 : +X/+X et célérité.",
    resolve: ({ db, state, controller, item }) => {
      const p = state.players[controller];
      const x = item.x;
      const fits = (iid: string) => {
        const c = cardData(db, state.cards[iid]);
        return isCreature(c) && c.cmc <= x;
      };
      const options = [...p.graveyard.filter(fits), ...p.library.filter(fits)];
      if (!options.length) {
        log(state, `${playerName(state, controller)} ne trouve aucune créature de valeur de mana ${x} ou moins.`);
        state.events.push({ kind: "search", player: controller });
        shuffle(state, p.library);
        finaleBoost(db, state, controller, x);
        return;
      }
      choose(state, controller, `Finale of Devastation : une créature de valeur de mana ${x} ou moins (bibliothèque ou cimetière).`, options, 0, 1, "finale", { x });
    },
  },
});

function finaleBoost(db: CardDb, state: GameState, player: number, x: number) {
  if (x < 10) return;
  for (const c of battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)))) {
    pump(state, c.iid, x, x);
    c.grants.push("Haste");
  }
  log(state, `Les créatures de ${playerName(state, player)} gagnent +${x}/+${x} et la célérité jusqu'à la fin du tour.`);
}

defineChoice("finale", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const fromGraveyard = !!iid && state.cards[iid]?.zone === "graveyard";
  if (!fromGraveyard) {
    state.events.push({ kind: "search", player });
  }
  if (iid) {
    moveCard(state, iid, "battlefield");
    applyEtbRules(db, state, iid, 0);
    log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille (${fromGraveyard ? "depuis son cimetière" : "depuis sa bibliothèque"}).`);
  }
  if (!fromGraveyard) shuffle(state, state.players[player].library);
  finaleBoost(db, state, player, data.x as number);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Brokers Hideout", {
  complete: true,
  triggered: [
    {
      label: "Se sacrifier : chercher une Forêt, Plaine ou Île de base, gagner 1 PV",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!alive(state, source?.iid)) return;
        moveCard(state, source!.iid, "graveyard");
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic") && ["Forest", "Plains", "Island"].some((t) => c.typeLine.includes(t)), {
          to: "battlefield",
          tapped: true,
          prompt: "Choisis une Forêt, une Plaine ou une Île de base.",
        });
        gainLife(state, controller, 1);
      },
    },
  ],
});

const garenbrigMana: ActivatedAbility = {
  label: "{2}{G}{G}, {T} : six {G} (sorts de créature et capacités de créatures)",
  cost: { mana: "{2}{G}{G}", tap: true },
  isMana: true,
  resolve: ({ state, controller }) => {
    const p = state.players[controller];
    const entry = p.restricted.find((r) => r.color === "G" && r.only === "creatureOrAbility");
    if (entry) entry.n += 6;
    else p.restricted.push({ color: "G", n: 6, only: "creatureOrAbility" });
    log(state, `${playerName(state, controller)} ajoute six {G} (seulement pour des sorts de créature ou des capacités de créatures).`);
  },
};

defineCard("Castle Garenbrig", {
  complete: true,
  etb: { untappedIf: (db, state, player) => battlefieldOf(state, player).some((i) => isForest(db, state, i)) },
  activated: [garenbrigMana],
});

defineCard("Evendo, Waking Haven", {
  complete: true,
  activated: [
    {
      label: "Station (engager une autre créature : marqueurs de charge égaux à sa force)",
      cost: { tapCreatures: { n: 1, label: "une autre créature", filter: (db, _s, inst) => isCreature(cardData(db, inst)) } },
      sorcery: true,
      resolve: ({ db, state, source, item }) => {
        const me = alive(state, source?.iid);
        const tapped = state.cards[(item.data?.costChoices as string[] | undefined)?.[0] ?? ""];
        if (!me || !tapped) return;
        const n = Math.max(0, power(db, state, tapped));
        if (n > 0) addCounters(state, me.iid, "charge", n);
        log(state, `${me.name} reçoit ${n} marqueur(s) de charge (${me.counters.charge ?? 0} au total).`);
      },
    },
    {
      label: "12+ : {G}, {T} : {G} par créature que tu contrôles",
      cost: { mana: "{G}", tap: true },
      isMana: true,
      restriction: (_db, _s, inst) => ((inst.counters.charge ?? 0) >= 12 ? null : "Il faut 12 marqueurs de charge ou plus."),
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
        state.players[controller].manaPool.G += n;
        log(state, `${playerName(state, controller)} ajoute ${n} {G}.`);
      },
    },
  ],
});
