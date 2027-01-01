// Cartes du deck « Muldrotha, the Gravetide » (bracket 3, Archidekt) : cimetière, terrains, réanimation.
// Règles ajoutées au moteur : Dark Depths / Marit Lage (stateBased.ts), Thespian's Stage (copie avec capacité
// conservée : abilities.ts), Glacial Chasm (combat.ts, ops.ts), Horizon of Progress (lands.ts), ward—Sacrifier une Nourriture
// (ward.ts, events.ts), Ygra et Ashaya (types ajoutés : stateBased.ts, characteristics.ts), coût « renvoyer en main » (returnSelf).
import type { CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type StaticAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, isLegendary, power } from "../characteristics.ts";
import { ask, pump } from "../effects.ts";
import { askYesNo, counterItem } from "../game.ts";
import { addCounters, createToken, destroy, drawCards, gainLife, log, mill, moveCard, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isValidTarget } from "../targets.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { alive, choose, make, self, targetCard } from "./lib/base.ts";
import { surveil } from "./lib/library.ts";
import { reanimate } from "./lib/zones.ts";

const ZOMBIE_DRUID = tokenDef("Zombie Druid", "Token Creature — Zombie Druid", 2, 2, ["B"]);
const ELEMENTAL_5_3 = tokenDef("Elemental", "Token Creature — Elemental", 5, 3, ["G"]);
const WORM = tokenDef("Worm", "Token Creature — Worm", 1, 1, ["B", "G"]);

/** Marqueur de la ligne « {2}, {T} : ce terrain devient une copie d'un terrain » (Thespian's Stage), lue par abilities.ts. */
export const STAGE_LINE = "{2}, {T}: This land becomes a copy of target land, except it has this ability.";

const mine = (me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.controller === me.controller;
const landCard = (state: GameState, db: CardDb, iid: string) => isLand(cardData(db, state.cards[iid]));
const landsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)));
const yourTop = (_db: CardDb, state: GameState, me: CardInstance, other: CardInstance) => other.zone === "library" && other.owner === me.controller && state.players[me.controller].library[0] === other.iid;

function discardTwo(state: GameState, player: number) {
  const hand = [...state.players[player].hand];
  choose(state, player, "Champion of Wits : quelles deux cartes défausser ?", hand, 2, 2, "mcDiscardTwo");
}
defineChoice("mcDiscardTwo", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    log(state, `${playerName(state, player)} se défausse de ${state.cards[iid]?.name}.`);
    moveCard(state, iid, "graveyard");
  }
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Dark Depths", {
  complete: true, // « quand il n'a plus de marqueur de glace » : stateBased.ts (aussi pour une copie par Thespian's Stage)
  etb: { withCounters: { ice: 10 } },
  activated: [
    {
      label: "{3} : retirer un marqueur de glace",
      cost: { mana: "{3}" },
      restriction: (_db, _s, inst) => ((inst.counters.ice ?? 0) > 0 ? null : "Il n'y a plus de marqueur de glace."),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield" || (source.counters.ice ?? 0) <= 0) return;
        source.counters.ice--;
        log(state, `${source.name} : un marqueur de glace retiré (${source.counters.ice}).`);
      },
    },
  ],
});

defineCard("Thespian's Stage", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : devient une copie d'un terrain, avec cette capacité",
      cost: { mana: "{2}", tap: true },
      targets: [{ kind: "land", label: "Cible : un terrain" }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source?.zone !== "battlefield" || !t) return;
        const card = structuredClone(cardData(db, { ...t, animated: undefined }));
        if (!card.oracleText.includes(STAGE_LINE)) card.oracleText = `${card.oracleText}\n${STAGE_LINE}`;
        source.copied = card;
        log(state, `Thespian's Stage devient une copie de ${card.name}.`);
      },
    },
  ],
});

defineCard("Glacial Chasm", {
  complete: true, // créatures qui ne peuvent pas attaquer : game/combat.ts ; blessures prévenues : ops.ts
  triggered: [
    {
      label: "Arrive : sacrifier un terrain",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => choose(state, controller, "Glacial Chasm : quel terrain sacrifier ?", landsOf(db, state, controller).map((i) => i.iid), 1, 1, "mcChasmSacrifice"),
    },
    {
      label: "Entretien : ajouter un marqueur d'âge, puis payer 2 PV par marqueur ou le sacrifier",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source, controller }) => {
        if (source?.zone !== "battlefield") return;
        addCounters(state, source.iid, "age", 1);
        const n = source.counters.age ?? 1;
        if (state.players[controller].life <= 2 * n) {
          log(state, `${playerName(state, controller)} ne peut pas payer l'entretien cumulatif de ${source.name}.`);
          sacrifice(state, source.iid);
          return;
        }
        askYesNo(state, controller, `Glacial Chasm : payer ${2 * n} PV (entretien cumulatif) ? Sinon, le sacrifier.`, "mcChasmUpkeep", { iid: source.iid, life: 2 * n });
      },
    },
  ],
});
defineChoice("mcChasmSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});
defineChoice("mcChasmUpkeep", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.players[player].life > (data.life as number)) {
    state.players[player].life -= data.life as number;
    log(state, `${playerName(state, player)} paie ${data.life} PV pour l'entretien de Glacial Chasm.`);
    state.events.push({ kind: "lifeLost", player, amount: data.life as number });
  } else if (alive(state, iid)) sacrifice(state, iid);
});

defineCard("Horizon of Progress", {
  complete: true, // « {T}, paie 1 PV : un mana d'un type qu'un terrain pourrait produire » : game/lands.ts
  activated: [
    {
      label: "{3}, {T} : mettre un terrain de ta main sur le champ de bataille, engagé",
      cost: { mana: "{3}", tap: true },
      resolve: ({ db, state, controller }) => {
        const options = state.players[controller].hand.filter((i) => landCard(state, db, i));
        choose(state, controller, "Horizon of Progress : quel terrain mettre sur le champ de bataille (engagé) ?", options, 0, 1, "mcHorizonLand");
      },
    },
    { label: "{1}, {T}, sacrifier ce terrain : piocher une carte", cost: { mana: "{1}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) },
  ],
});
defineChoice("mcHorizonLand", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") reanimateFromHand(db, state, iid, player);
});
/** Met une carte de la main sur le champ de bataille, engagée. */
function reanimateFromHand(db: CardDb, state: GameState, iid: string, player: number) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  inst.controller = player;
  inst.tapped = true;
  state.events.push({ kind: "etb", iid, player, from: "hand" });
  void db;
  log(state, `${inst.name} arrive sur le champ de bataille, engagé.`);
}

// ───────────────────────── Artefacts, enchantements ─────────────────────────

defineCard("Soul-Guide Lantern", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exiler une carte d'un cimetière",
      event: "etb",
      condition: self,
      targets: [{ kind: "graveyardCard", label: "Cible : une carte d'un cimetière" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "exile");
      },
    },
  ],
  activated: [
    {
      label: "{T}, sacrifier : exiler le cimetière de chaque adversaire",
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) for (const iid of [...state.players[o].graveyard]) moveCard(state, iid, "exile");
        log(state, `${playerName(state, controller)} exile le cimetière de chaque adversaire.`);
      },
    },
    { label: "{1}, {T}, sacrifier : piocher une carte", cost: { mana: "{1}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) },
  ],
});

defineCard("Seal of Doom", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : détruire une créature non noire (pas de régénération)",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "nonblackCreature", label: "Cible : une créature non noire" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t, true);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Vampire Hexmage", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : retirer tous les marqueurs d'un permanent",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const kinds = Object.keys(t.counters).filter((k) => t.counters[k] > 0);
        for (const k of kinds) t.counters[k] = 0;
        log(state, `Tous les marqueurs de ${t.name} sont retirés.`);
      },
    },
  ],
});

defineCard("Ertai Resurrected", {
  complete: true, // Flash : moteur
  triggered: [
    {
      label: "Arrive : choisir jusqu'à un mode (contrecarrer / détruire)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, item, source }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Ertai Resurrected : quel mode (ou aucun) ?",
          modes: ["Aucun", "Contrecarrer un sort, une capacité activée ou une capacité déclenchée (son contrôleur pioche)", "Détruire une autre créature ou un autre planeswalker (son contrôleur pioche)"],
          key: "mcErtaiMode",
          data: { trigger: item.id, source: source?.iid },
        }),
    },
  ],
});
defineChoice("mcErtaiMode", (db, state, player, answer, data) => {
  const mode = answer.mode ?? 0;
  if (mode === 1) {
    const items = state.stack.filter((s) => s.id !== data.trigger);
    if (!items.length) return void log(state, "Ertai Resurrected : rien à contrecarrer.");
    ask(state, { kind: "chooseMode", player, prompt: "Contrecarrer quoi ?", modes: items.map((s) => s.label), key: "mcErtaiCounter", data: { ids: items.map((s) => s.id) } });
  } else if (mode === 2) {
    const spec = { kind: "creatureOrPlaneswalker" as const, label: "" };
    const options = state.battlefield.filter((i) => i !== data.source && isValidTarget(state, db, spec, { kind: "card", iid: i }, player, data.source as string));
    choose(state, player, "Ertai Resurrected : quelle autre créature ou quel autre planeswalker détruire ?", options, 1, 1, "mcErtaiDestroy");
  }
});
defineChoice("mcErtaiCounter", (db, state, player, answer, data) => {
  const item = state.stack.find((s) => s.id === (data.ids as string[])[answer.mode ?? 0]);
  if (!item) return;
  const owner = item.controller;
  if (item.iid && !item.ability) counterItem(db, state, item);
  else {
    state.stack = state.stack.filter((s) => s !== item);
    log(state, `${item.label} est contrecarré.`);
  }
  drawCards(state, owner, 1);
  void player;
});
defineChoice("mcErtaiDestroy", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  const owner = t.controller;
  destroy(state, db, t.iid);
  drawCards(state, owner, 1);
});

defineCard("Champion of Wits", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux piocher autant de cartes que sa force, puis défausser deux cartes",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const n = source ? power(db, state, source) : 2;
        askYesNo(state, controller, `Champion of Wits : piocher ${n} carte(s), puis défausser deux cartes ?`, "mcChampionDraw", { n });
      },
    },
  ],
  activated: [
    {
      label: "Éternisation {5}{U}{U} : exiler du cimetière, jeton copie 4/4 Zombie noir (rituel)",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{5}{U}{U}", exileSelf: true },
      resolve: ({ db, state, controller, source }) => {
        const card = lookupCard(db, "Champion of Wits");
        if (!card || !source) return;
        const def = { ...structuredClone(card), typeLine: "Token Creature — Zombie Snake Wizard", colors: ["B" as const], manaCost: "", cmc: 0, power: "4", toughness: "4", layout: "copy" as const };
        const ids = createToken(state, controller, def, 1);
        for (const iid of ids) state.events.push({ kind: "etb", iid, player: controller, from: "exile" });
        log(state, `${playerName(state, controller)} éternise Champion of Wits.`);
      },
    },
  ],
});
defineChoice("mcChampionDraw", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  drawCards(state, player, data.n as number, { key: "mcChampionThen" });
});
defineChoice("mcChampionThen", (_db, state, player) => discardTwo(state, player));

defineCard("Bane of Progress", {
  complete: true,
  triggered: [
    {
      label: "Arrive : détruire tous les artefacts et enchantements, un marqueur +1/+1 par permanent détruit",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        let n = 0;
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (!c) continue;
          const card = cardData(db, c);
          if (isArtifact(card) || card.typeLine.includes("Enchantment")) if (destroy(state, db, iid)) n++;
        }
        if (source?.zone === "battlefield" && n > 0) addCounters(state, source.iid, "+1/+1", n);
      },
    },
  ],
});

defineCard("Titania, Protector of Argoth", {
  complete: true,
  triggered: [
    {
      label: "Arrive : renvoyer un terrain de ton cimetière sur le champ de bataille",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de terrain de ton cimetière", where: landCard }],
      resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
    {
      label: "Un terrain que tu contrôles va au cimetière depuis le champ de bataille : un Élémental 5/3",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && !e.snapshot.isToken && e.snapshot.controller === me.controller && isLand(cardData(db, e.snapshot)),
      resolve: ({ state, controller }) => void make(state, controller, ELEMENTAL_5_3),
    },
  ],
});

defineCard("Shigeki, Jukai Visionary", {
  complete: true,
  activated: [
    {
      label: "{1}{G}, {T}, renvoyer Shigeki en main : révéler quatre cartes, un terrain engagé, le reste au cimetière",
      cost: { mana: "{1}{G}", tap: true, returnSelf: true },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i]?.name).join(", ") || "rien"}.`);
        const lands = top.filter((i) => landCard(state, db, i));
        if (lands.length) choose(state, controller, "Shigeki : quel terrain mettre sur le champ de bataille (engagé) ? Le reste va au cimetière.", lands, 0, 1, "mcShigekiLand", { top });
        else for (const iid of top) moveCard(state, iid, "graveyard");
      },
    },
    {
      label: "Canalisation {X}{X}{G}{G}, défausser : renvoyer X cartes non légendaires du cimetière en main",
      zone: "hand",
      cost: { mana: "{X}{X}{G}{G}", discardSelf: true },
      resolve: ({ db, state, controller, x }) => {
        const options = state.players[controller].graveyard.filter((i) => !isLegendary(cardData(db, state.cards[i])));
        if (x > 0) choose(state, controller, `Shigeki : renvoie ${x} carte(s) non légendaire(s) de ton cimetière en main.`, options, Math.min(x, options.length), x, "mcShigekiChannel");
      },
    },
  ],
});
defineChoice("mcShigekiLand", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  for (const iid of data.top as string[]) {
    if (state.cards[iid]?.zone !== "library") continue;
    if (iid === pick) {
      moveCard(state, iid, "battlefield");
      const inst = state.cards[iid];
      if (inst) {
        inst.controller = player;
        inst.tapped = true;
        state.events.push({ kind: "etb", iid, player, from: "library" });
      }
    } else moveCard(state, iid, "graveyard");
  }
  void db;
});
defineChoice("mcShigekiChannel", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

defineCard("Glarb, Calamity's Augur", {
  complete: true, // Deathtouch : moteur ; voir le dessus de la bibliothèque : interface
  statics: [
    { label: "Jouer des terrains depuis le dessus de ta bibliothèque", appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && isLand(cardData(db, o)), landFromTop: true },
    { label: "Lancer des sorts de valeur de mana 4 ou plus depuis le dessus de ta bibliothèque", appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && !isLand(cardData(db, o)) && cardData(db, o).cmc >= 4, castFromTop: true },
  ],
  activated: [{ label: "{T} : surveiller 2", cost: { tap: true }, resolve: ({ state, controller }) => surveil(state, controller, 2) }],
});

defineCard("Teval, the Balanced Scale", {
  complete: true, // Flying : moteur
  triggered: [
    {
      label: "Attaque : meuler trois cartes, puis tu peux renvoyer un terrain du cimetière engagé",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        mill(state, controller, 3);
        const lands = state.players[controller].graveyard.filter((i) => landCard(state, db, i));
        choose(state, controller, "Teval : quel terrain renvoyer sur le champ de bataille (engagé) ?", lands, 0, 1, "mcTevalLand");
      },
    },
    {
      label: "Une ou plusieurs cartes quittent ton cimetière : un Zombie Druide 2/2",
      event: "graveyardLeft",
      condition: (_db, state, me, e) => {
        if (e.player !== me.controller) return false;
        // Un seul déclenchement pour un groupe de cartes parties en même temps.
        return !state.events.some((x) => x.kind === "graveyardLeft" && x !== e && x.player === e.player && state.events.indexOf(x) > state.events.indexOf(e));
      },
      resolve: ({ state, controller }) => void make(state, controller, ZOMBIE_DRUID),
    },
  ],
});
defineChoice("mcTevalLand", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) reanimate(db, state, iid, player, { tapped: true });
});

defineCard("World Shaper", {
  complete: true,
  triggered: [
    {
      label: "Attaque : tu peux meuler trois cartes",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => askYesNo(state, controller, "World Shaper : meuler trois cartes ?", "mcWorldShaperMill", {}),
    },
    {
      label: "Meurt : renvoyer tous les terrains de ton cimetière sur le champ de bataille, engagés",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        for (const iid of [...state.players[controller].graveyard]) if (landCard(state, db, iid)) reanimate(db, state, iid, controller, { tapped: true });
      },
    },
  ],
});
defineChoice("mcWorldShaperMill", (_db, state, player, answer) => {
  if (answer.yes) mill(state, player, 3);
});

// Ygra : les autres créatures sont des artefacts Nourriture (types ajoutés : stateBased.ts + characteristics.ts).
const FOOD_GAIN: ActivatedAbility = {
  label: "{2}, {T}, sacrifier ce permanent : gagner 3 PV",
  cost: { mana: "{2}", tap: true, sacrificeSelf: true },
  resolve: ({ state, controller }) => gainLife(state, controller, 3),
};
const isFood = (db: CardDb, inst: CardInstance) => /\bFood\b/.test(cardData(db, inst).typeLine.split("—")[1] ?? "");
defineCard("Ygra, Eater of All", {
  complete: true, // ward—Sacrifier une Nourriture : ward.ts, events.ts
  statics: [
    {
      label: "Les autres créatures sont des Nourritures artefacts et ont « {2}, {T}, sacrifier : gagner 3 PV »",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.iid !== me.iid && isCreature(cardData(db, o)),
      activated: [FOOD_GAIN],
    } satisfies StaticAbility,
  ],
  triggered: [
    {
      label: "Une Nourriture va au cimetière depuis le champ de bataille : deux marqueurs +1/+1 sur Ygra",
      event: "dies",
      condition: (db, _s, _me, e) => !!e.snapshot && isFood(db, e.snapshot),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 2);
      },
    },
  ],
});
defineKeywordAbility("wardFood", {
  label: "Ward : sacrifier une Nourriture",
  event: "targeted",
  condition: () => false,
  resolve: ({ db, state, item }) => {
    const ev = item.data?.event as { item?: string } | undefined;
    const target = state.stack.find((s) => s.id === ev?.item);
    if (!target) return;
    const options = battlefieldOf(state, target.controller).filter((i) => isFood(db, i)).map((i) => i.iid);
    if (!options.length) return void counterItem(db, state, target);
    askYesNo(state, target.controller, `Ward : sacrifier une Nourriture pour que « ${target.label} » ne soit pas contrecarré ?`, "mcWardFood", { item: target.id, options });
  },
});
defineChoice("mcWardFood", (_db, state, player, answer, data) => {
  const target = state.stack.find((s) => s.id === data.item);
  if (!target) return;
  if (!answer.yes) return void counterItem(_db, state, target as StackItem);
  choose(state, player, "Ward : quelle Nourriture sacrifier ?", (data.options as string[]).filter((i) => alive(state, i)), 1, 1, "mcWardFoodSac", { item: data.item });
});
defineChoice("mcWardFoodSac", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) sacrifice(state, i);
});

defineCard("Massacre Girl", {
  complete: true, // Menace : moteur
  triggered: [
    {
      label: "Arrive : chaque autre créature reçoit -1/-1 jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        if (!source) return;
        source.activations.massacreTurn = state.turn;
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && c.iid !== source.iid && isCreature(cardData(db, c))) pump(state, iid, -1, -1);
        }
      },
    },
    {
      label: "Une créature meurt ce tour : chaque créature autre que Massacre Girl reçoit -1/-1 jusqu'à la fin du tour",
      event: "dies",
      fromGraveyard: true,
      condition: (db, state, me, e) => me.activations.massacreTurn === state.turn && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && c.iid !== source?.iid && isCreature(cardData(db, c))) pump(state, iid, -1, -1);
        }
      },
    },
  ],
});

defineCard("Ashaya, Soul of the Wild", {
  complete: true, // les créatures non-jetons sont des terrains Forêt : stateBased.ts + characteristics.ts
  statics: [
    {
      label: "Sa force et son endurance égalent le nombre de terrains que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => landsOf(db, state, me.controller).length,
      toughness: (db, state, me) => landsOf(db, state, me.controller).length,
    },
  ],
});

defineCard("Umbral Collar Zealot", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une autre créature ou un artefact : surveiller 1",
      cost: { sacrifice: { n: 1, label: "une autre créature ou un artefact", filter: (db, _s, inst, source) => inst.iid !== source?.iid && (isCreature(cardData(db, inst)) || isArtifact(cardData(db, inst))) } },
      resolve: ({ state, controller }) => surveil(state, controller, 1),
    },
  ],
});

defineCard("Lluwen, Imperfect Naturalist", {
  complete: true,
  triggered: [
    {
      label: "Arrive : meuler quatre cartes, puis tu peux mettre une créature ou un terrain parmi elles sur le dessus de ta bibliothèque",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const milled = mill(state, controller, 4).filter((i) => state.cards[i]?.zone === "graveyard" && (isCreature(cardData(db, state.cards[i])) || isLand(cardData(db, state.cards[i]))));
        choose(state, controller, "Lluwen : quelle créature ou quel terrain mettre sur le dessus de ta bibliothèque ?", milled, 0, 1, "mcLluwenTop");
      },
    },
  ],
  activated: [
    {
      label: "{2}{B/G}{B/G}{B/G}, {T}, défausser un terrain : un Ver 1/1 par terrain de ton cimetière",
      cost: { mana: "{2}{B/G}{B/G}{B/G}", tap: true, discard: 1, discardFilter: (db, _s, c) => isLand(cardData(db, c)) },
      resolve: ({ db, state, controller }) => {
        const n = state.players[controller].graveyard.filter((i) => landCard(state, db, i)).length;
        make(state, controller, WORM, n);
      },
    },
  ],
});
defineChoice("mcLluwenTop", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library", "top");
});

// Types pour les aides ci-dessus.
void hasCreatureType;
void opponents;
void mine;
