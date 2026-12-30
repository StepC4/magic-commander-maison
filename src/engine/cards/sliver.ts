// Cartes du deck The First Sliver (et effets communs : cascade, types choisis, mana spécial…).
import { isOpponent } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import {
  defineCard,
  defineChoice,
  defineKeywordAbility,
  type ActivatedAbility,
  type StaticAbility,
  type TriggeredAbility,
} from "../cardScripts.ts";
import {
  abilitiesLost,
  battlefieldOf,
  cardData,
  cardHasType,
  hasCreatureType,
  isCreature,
  isLand,
  isSliverCard,
  subtypes,
} from "../characteristics.ts";
import { landFilter, searchLibrary } from "../effects.ts";
import { askCreatureType, askYesNo, autoPay, castWithoutPaying, copySpell, counterItem } from "../game.ts";
import { addPoison, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, payLife, playerName, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";

// ───────────────────────── Aides ─────────────────────────

const SLIVER_TOKEN = tokenDef("Sliver", "Token Creature — Sliver", 1, 1);

function isSliverCreature(db: CardDb, state: GameState, inst: CardInstance): boolean {
  return inst.zone === "battlefield" && isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Sliver");
}

/** « All Slivers » : tous les Slivers en jeu, quel que soit leur contrôleur. */
const allSlivers: StaticAbility["appliesTo"] = (db, state, _self, other) => isSliverCreature(db, state, other);
/** « Sliver creatures you control ». */
const yourSlivers: StaticAbility["appliesTo"] = (db, state, self, other) => isSliverCreature(db, state, other) && other.controller === self.controller;

const entersSelf: TriggeredAbility["condition"] = (_db, _s, self, e) => e.iid === self.iid;

function sourceCard(state: GameState, iid: string | undefined): CardInstance | undefined {
  return iid ? state.cards[iid] : undefined;
}

/** Le permanent qui a infligé les blessures (ou son instantané s'il a disparu) est-il un Sliver ? */
function damageBySliver(db: CardDb, state: GameState, e: { iid?: string; snapshot?: CardInstance }): boolean {
  const inst = e.snapshot ?? sourceCard(state, e.iid);
  return !!inst && isSliverCard(cardData(db, inst));
}

function bottomRandom(state: GameState, player: number, iids: string[]) {
  const list = [...iids];
  shuffle(state, list);
  for (const iid of list) if (state.cards[iid]) moveCard(state, iid, "library", "bottom");
  void player;
}

/** La carte partage-t-elle un type de créature avec une créature que contrôle le joueur ? */
function sharesTypeWithYourCreature(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  const card = cardData(db, inst);
  const yours = battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c)));
  if (!yours.length) return false;
  if (card.keywords.includes("Changeling")) return yours.some((c) => subtypes(cardData(db, c)).length > 0 || cardData(db, c).keywords.includes("Changeling"));
  return subtypes(card).some((t) => yours.some((c) => hasCreatureType(db, state, c, t)));
}

function spellOfChosenType(db: CardDb, state: GameState, self: CardInstance, spell: CardInstance | undefined, creatureOnly: boolean): boolean {
  if (!spell || !self.chosenType) return false;
  const card = cardData(db, spell);
  if (creatureOnly && !isCreature(card)) return false;
  return cardHasType(card, self.chosenType);
}

// ───────────────────────── Cascade ─────────────────────────

export function cascade(db: CardDb, state: GameState, player: number, mv: number) {
  const p = state.players[player];
  const exiled: string[] = [];
  let hit: string | null = null;
  while (p.library.length) {
    const iid = p.library[0];
    moveCard(state, iid, "exile");
    exiled.push(iid);
    const c = cardData(db, state.cards[iid]);
    if (!isLand(c) && c.cmc < mv) {
      hit = iid;
      break;
    }
  }
  const names = exiled.map((i) => state.cards[i].name);
  log(state, `Cascade : ${playerName(state, player)} exile ${names.length > 6 ? `${names.length} cartes` : names.join(", ") || "rien"}.`);
  if (!hit) {
    bottomRandom(state, player, exiled);
    return;
  }
  askYesNo(state, player, `Cascade : lancer ${state.cards[hit].name} sans payer son coût ?`, "cascadeCast", { iid: hit, rest: exiled.filter((i) => i !== hit) });
}

defineChoice("cascadeCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  const rest = data.rest as string[];
  const cast = answer.yes && castWithoutPaying(db, state, player, iid);
  bottomRandom(state, player, cast ? rest : [...rest, iid]);
});

defineKeywordAbility("cascade", {
  label: "Cascade",
  event: "cast",
  condition: () => false,
  resolve: ({ db, state, controller, event }) => {
    const spell = sourceCard(state, event.iid);
    if (!spell) return;
    cascade(db, state, controller, cardData(db, spell).cmc);
  },
});

defineCard("The First Sliver", {
  complete: true,
  triggered: [
    {
      label: "Cascade (sort de Sliver)",
      event: "cast",
      condition: (db, state, self, e) => {
        const spell = sourceCard(state, e.iid);
        if (!spell || e.player !== self.controller) return false;
        const card = cardData(db, spell);
        // Un sort qui a déjà la cascade la déclenche lui-même.
        return isSliverCard(card) && !card.keywords.includes("Cascade");
      },
      resolve: ({ db, state, controller, event }) => {
        const spell = sourceCard(state, event.iid);
        if (spell) cascade(db, state, controller, cardData(db, spell).cmc);
      },
    },
  ],
});

// ───────────────────────── Mana ─────────────────────────

for (const name of ["Path of Ancestry", "Arcane Signet", "Fellwar Stone", "Command Tower", "Exotic Orchard", "Mana Confluence"]) defineCard(name, { complete: true });

defineCard("Chromatic Lantern", {
  complete: true,
  statics: [{ label: "Vos terrains produisent du mana de toutes les couleurs", appliesTo: (db, _s, self, other) => other.zone === "battlefield" && other.controller === self.controller && isLand(cardData(db, other)), manaAny: true }],
});

defineCard("Sliver Hive", {
  complete: true,
  activated: [
    {
      label: "{5}, {T} : créer un jeton Sliver 1/1",
      cost: { mana: "{5}", tap: true },
      restriction: (db, state, inst) => (battlefieldOf(state, inst.controller).some((c) => isSliverCreature(db, state, c)) ? null : "Il faut contrôler un Sliver."),
      resolve: ({ state, controller }) => {
        createToken(state, controller, SLIVER_TOKEN, 1);
        log(state, `${playerName(state, controller)} crée un jeton Sliver 1/1.`);
      },
    },
  ],
});

defineCard("Cavern of Souls", { complete: true, etb: { chooseType: true } });

// ───────────────────────── Types de créature choisis ─────────────────────────

defineCard("Herald's Horn", {
  complete: true,
  etb: { chooseType: true },
  costReductions: [{ label: "Sorts de créature du type choisi : {1} de moins", amount: (db, state, self, spell) => (spellOfChosenType(db, state, self, spell, true) ? 1 : 0) }],
  triggered: [
    {
      label: "Regarder le dessus de la bibliothèque",
      event: "upkeep",
      condition: (_db, _s, self, e) => e.player === self.controller,
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top || !source) return;
        const inst = state.cards[top];
        if (spellOfChosenType(db, state, source, inst, true)) {
          moveCard(state, top, "hand");
          log(state, `${playerName(state, controller)} révèle ${inst.name} et le met dans sa main.`);
        } else log(state, `${playerName(state, controller)} regarde le dessus de sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Urza's Incubator", {
  complete: true,
  etb: { chooseType: true },
  costReductions: [{ label: "Sorts de créature du type choisi : {2} de moins", global: true, amount: (db, state, self, spell) => (spellOfChosenType(db, state, self, spell, true) ? 2 : 0) }],
});

defineCard("Morophon, the Boundless", {
  complete: true,
  etb: { chooseType: true },
  costReductions: [
    {
      label: "Sorts du type choisi : {W}{U}{B}{R}{G} de moins",
      amount: () => 0,
      colored: (db, state, self, spell) => (spellOfChosenType(db, state, self, spell, false) ? ["W", "U", "B", "R", "G"] : []),
    },
  ],
  statics: [
    {
      label: "Autres créatures du type choisi : +1/+1",
      appliesTo: (db, state, self, other) =>
        !!self.chosenType && other.iid !== self.iid && other.zone === "battlefield" && other.controller === self.controller && isCreature(cardData(db, other)) && hasCreatureType(db, state, other, self.chosenType),
      power: 1,
      toughness: 1,
    },
  ],
});

defineCard("Realmwalker", {
  complete: true,
  etb: { chooseType: true },
  statics: [
    {
      label: "Lancer les créatures du type choisi depuis le dessus de la bibliothèque",
      appliesTo: (db, _s, self, other) => other.zone === "library" && other.owner === self.controller && spellOfChosenType(db, _s, self, other, true),
      castFromTop: true,
    },
  ],
});

defineCard("Kindred Discovery", {
  complete: true,
  etb: { chooseType: true },
  triggered: (["etb", "attacks"] as const).map(
    (ev): TriggeredAbility => ({
      label: ev === "etb" ? "Une créature du type choisi arrive : piocher" : "Une créature du type choisi attaque : piocher",
      event: ev,
      condition: (db, state, self, e) => {
        const c = sourceCard(state, e.iid);
        return !!c && !!self.chosenType && c.controller === self.controller && c.zone === "battlefield" && isCreature(cardData(db, c)) && hasCreatureType(db, state, c, self.chosenType);
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    }),
  ),
});

defineCard("Reflections of Littjara", {
  complete: true,
  etb: { chooseType: true },
  triggered: [
    {
      label: "Copier le sort du type choisi",
      event: "cast",
      condition: (db, state, self, e) => e.player === self.controller && spellOfChosenType(db, state, self, sourceCard(state, e.iid), false),
      resolve: ({ state, controller, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid);
        if (item) copySpell(state, item, controller);
      },
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Thrumming Hivepool", {
  complete: true,
  selfReduction: (db, state, player) => battlefieldOf(state, player).filter((c) => isSliverCreature(db, state, c)).length,
  statics: [{ label: "Vos Slivers ont la double initiative et la célérité", appliesTo: yourSlivers, keywords: ["Double strike", "Haste"] }],
  triggered: [
    {
      label: "Créer deux jetons Sliver 1/1",
      event: "upkeep",
      condition: (_db, _s, self, e) => e.player === self.controller,
      resolve: ({ state, controller }) => {
        createToken(state, controller, SLIVER_TOKEN, 2);
        log(state, `${playerName(state, controller)} crée deux jetons Sliver 1/1.`);
      },
    },
  ],
});

// ───────────────────────── Slivers ─────────────────────────

/** « Chaque fois qu'un Sliver inflige des blessures de combat à un joueur… » */
function sliverHitsPlayer(label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility {
  return {
    label,
    event: "combatDamagePlayer",
    condition: (db, state, _self, e) => damageBySliver(db, state, e),
    resolve,
  };
}

defineCard("Brood Sliver", {
  complete: true,
  triggered: [
    sliverHitsPlayer("Créer un jeton Sliver 1/1", ({ state, event }) => {
      const who = sourceCard(state, event.iid)?.controller ?? event.snapshot?.controller;
      if (who === undefined) return;
      createToken(state, who, SLIVER_TOKEN, 1);
      log(state, `${playerName(state, who)} crée un jeton Sliver 1/1.`);
    }),
  ],
});

defineCard("Synapse Sliver", {
  complete: true,
  triggered: [
    sliverHitsPlayer("Piocher une carte", ({ state, event }) => {
      const who = sourceCard(state, event.iid)?.controller ?? event.snapshot?.controller;
      if (who !== undefined) drawCards(state, who, 1);
    }),
  ],
});

defineCard("Virulent Sliver", {
  complete: true,
  triggered: [
    sliverHitsPlayer("Toxicité 1 : un marqueur poison", ({ state, event, controller }) => {
      if (event.player === undefined) return;
      addPoison(state, event.player, controller, 1);
      log(state, `${playerName(state, event.player)} reçoit un marqueur poison.`);
    }),
  ],
});

defineCard("Essence Sliver", {
  complete: true,
  triggered: [
    {
      label: "Le contrôleur du Sliver gagne autant de PV",
      event: "damage",
      condition: (db, state, _self, e) => damageBySliver(db, state, e),
      resolve: ({ state, event }) => {
        if (event.controller === undefined || !event.amount) return;
        gainLife(state, event.controller, event.amount);
        log(state, `${playerName(state, event.controller)} gagne ${event.amount} PV.`);
      },
    },
  ],
});

defineCard("Constricting Sliver", {
  complete: true,
  statics: [
    {
      label: "Vos Slivers exilent une créature adverse en arrivant",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Exiler une créature adverse jusqu'à ce que ce Sliver parte",
          event: "etb",
          condition: entersSelf,
          targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
          resolve: ({ state, source, targets }) => {
            const t = targets[0];
            if (!source || source.zone !== "battlefield" || t?.kind !== "card" || state.cards[t.iid]?.zone !== "battlefield") return;
            moveCard(state, t.iid, "exile");
            if (state.cards[t.iid]) {
              state.cards[t.iid].exiledBy = source.iid;
              log(state, `${state.cards[t.iid].name} est exilé tant que ${source.name} reste en jeu.`);
            }
          },
        },
      ],
    },
  ],
});

defineCard("Crypt Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent régénérer un Sliver",
      appliesTo: allSlivers,
      activated: [
        {
          label: "{T} : régénérer un Sliver ciblé",
          cost: { tap: true },
          targets: [{ kind: "sliver", label: "Cible : un Sliver" }],
          resolve: ({ state, targets }) => {
            const t = targets[0];
            if (t?.kind !== "card" || !state.cards[t.iid]) return;
            state.cards[t.iid].regen = (state.cards[t.iid].regen ?? 0) + 1;
            log(state, `${state.cards[t.iid].name} sera régénéré s'il doit être détruit ce tour-ci.`);
          },
        },
      ],
    },
  ],
});

defineCard("Crystalline Sliver", { complete: true, statics: [{ label: "Les Slivers ont la défense talismanique", appliesTo: allSlivers, keywords: ["Shroud"] }] });

defineCard("Shifting Sliver", {
  complete: true,
  statics: [{ label: "Les Slivers ne peuvent être bloqués que par des Slivers", appliesTo: allSlivers, keywords: ["Blockable only by Slivers"] }],
});

defineCard("Gemhide Sliver", { complete: true, statics: [{ label: "Les Slivers produisent du mana", appliesTo: allSlivers, manaAny: true }] });
defineCard("Manaweft Sliver", { complete: true, statics: [{ label: "Vos Slivers produisent du mana", appliesTo: yourSlivers, manaAny: true }] });

defineCard("Diffusion Sliver", {
  complete: true,
  triggered: [
    {
      label: "Contrecarrer à moins de payer {2}",
      event: "targeted",
      condition: (db, state, self, e) => {
        const t = sourceCard(state, e.iid);
        return !!t && e.controller !== undefined && isOpponent(state, self.controller, e.controller) && t.controller === self.controller && isSliverCreature(db, state, t);
      },
      resolve: ({ state, event }) => {
        const item = state.stack.find((s) => s.id === event.item);
        if (!item) return;
        askYesNo(state, item.controller, `Diffusion Sliver : payer {2} pour que « ${item.label} » ne soit pas contrecarré ?`, "payOrCounter", { item: item.id, cost: "{2}" });
      },
    },
  ],
});

defineChoice("payOrCounter", (db, state, player, answer, data) => {
  const item = state.stack.find((s) => s.id === data.item);
  if (!item) return;
  const life = data.life as number | undefined;
  if (answer.yes && life && state.players[player].life >= life && !state.players[player].protectedUntilNextTurn) {
    payLife(state, player, life);
    log(state, `${playerName(state, player)} paie ${life} PV.`);
    return;
  }
  if (answer.yes && !life && autoPay(db, state, player, data.cost as string)) {
    log(state, `${playerName(state, player)} paie ${data.cost as string}.`);
    return;
  }
  counterItem(db, state, item);
});

defineCard("Harmonic Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers détruisent un artefact ou un enchantement en arrivant",
      appliesTo: allSlivers,
      triggered: [
        {
          label: "Détruire un artefact ou un enchantement",
          event: "etb",
          condition: entersSelf,
          targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
          resolve: ({ db, state, targets }) => {
            const t = targets[0];
            const name = t?.kind === "card" ? state.cards[t.iid]?.name : undefined;
            if (t?.kind === "card" && destroy(state, db, t.iid)) log(state, `${name} est détruit.`);
          },
        },
      ],
    },
  ],
});

defineCard("Hatchery Sliver", { complete: true }); // réplique : gérée au lancement (game.ts)
defineCard("Root Sliver", { complete: true }); // aucun contresort hors Diffusion Sliver, qui en tient compte

defineCard("Hibernation Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent retourner en main",
      appliesTo: allSlivers,
      activated: [
        {
          label: "Payer 2 PV : retourner dans la main",
          cost: { life: 2 },
          resolve: ({ state, source }) => {
            if (source?.zone !== "battlefield") return;
            moveCard(state, source.iid, "hand");
            log(state, `${source.name} retourne dans la main de ${playerName(state, source.owner)}.`);
          },
        },
      ],
    },
  ],
});

/** Slivercyclage {3} : {3}, défausser cette carte : chercher une carte de Sliver (révélée, en main). */
const slivercycling: ActivatedAbility = {
  label: "Slivercyclage {3}",
  zone: "hand",
  cost: { mana: "{3}", discardSelf: true },
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isSliverCard(c), { to: "hand", reveal: true, prompt: "Choisis une carte de Sliver." }),
};

defineCard("Homing Sliver", {
  complete: true,
  // Slivercyclage imprimé sur la carte : utilisable depuis la main, même sans Homing Sliver en jeu.
  activated: [slivercycling],
  statics: [
    {
      label: "Slivercyclage {3}",
      // Les autres cartes de Sliver en main (la capacité ne s'ajoute qu'une fois, même avec plusieurs Homing Sliver en jeu).
      appliesTo: (db, state, self, other) =>
        other.zone === "hand" &&
        isSliverCard(cardData(db, other)) &&
        cardData(db, other).name !== "Homing Sliver" &&
        state.battlefield.find((i) => state.cards[i] && cardData(db, state.cards[i]).name === "Homing Sliver" && !abilitiesLost(db, state, state.cards[i])) === self.iid,
      activated: [slivercycling],
    },
  ],
});

defineCard("Lavabelly Sliver", {
  complete: true,
  statics: [
    {
      label: "Vos Slivers infligent 1 blessure en arrivant",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "1 blessure à un joueur ou planeswalker, et gagner 1 PV",
          event: "etb",
          condition: entersSelf,
          targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" }],
          resolve: ({ db, state, source, controller, targets }) => {
            if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
            gainLife(state, controller, 1);
          },
        },
      ],
    },
  ],
});

defineCard("Necrotic Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent détruire un permanent",
      appliesTo: allSlivers,
      activated: [
        {
          label: "{3}, se sacrifier : détruire un permanent ciblé",
          cost: { mana: "{3}", sacrificeSelf: true },
          targets: [{ kind: "permanent", label: "Cible : un permanent" }],
          resolve: ({ db, state, targets }) => {
            const t = targets[0];
            const name = t?.kind === "card" ? state.cards[t.iid]?.name : undefined;
            if (t?.kind === "card" && destroy(state, db, t.iid)) log(state, `${name} est détruit.`);
          },
        },
      ],
    },
  ],
});

defineCard("Quick Sliver", {
  complete: true,
  statics: [{ label: "Les sorts de Sliver ont le flash", appliesTo: (db, _s, _self, other) => other.zone !== "battlefield" && isSliverCard(cardData(db, other)), flash: true }],
});

defineCard("Spiteful Sliver", {
  complete: true,
  statics: [
    {
      label: "Vos Slivers renvoient les blessures subies",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Infliger autant de blessures à un joueur ou planeswalker",
          event: "damage",
          condition: (_db, _s, self, e) => e.target === self.iid,
          targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" }],
          resolve: ({ db, state, source, targets, event }) => {
            if (targets[0] && event.amount) dealDamage(state, db, source ?? null, targets[0], event.amount);
          },
        },
      ],
    },
  ],
});

defineCard("Sliver Legion", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par autre Sliver en jeu",
      appliesTo: allSlivers,
      power: (db, state) => state.battlefield.filter((i) => isSliverCreature(db, state, state.cards[i])).length - 1,
      toughness: (db, state) => state.battlefield.filter((i) => isSliverCreature(db, state, state.cards[i])).length - 1,
    },
  ],
});

defineCard("Sliver Queen", {
  complete: true,
  activated: [
    {
      label: "{2} : créer un jeton Sliver 1/1",
      cost: { mana: "{2}" },
      resolve: ({ state, controller }) => {
        createToken(state, controller, SLIVER_TOKEN, 1);
        log(state, `${playerName(state, controller)} crée un jeton Sliver 1/1.`);
      },
    },
  ],
});

defineCard("Sliver Overlord", {
  complete: true,
  activated: [
    {
      label: "{3} : chercher une carte de Sliver",
      cost: { mana: "{3}" },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isSliverCard(c), { to: "hand", reveal: true, prompt: "Choisis une carte de Sliver." }),
    },
    {
      label: "{3} : prendre le contrôle d'un Sliver",
      cost: { mana: "{3}" },
      targets: [{ kind: "sliver", label: "Cible : un Sliver" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "card") return;
        const inst = state.cards[t.iid];
        if (!inst || inst.zone !== "battlefield" || inst.controller === controller) return;
        inst.controller = controller;
        inst.sick = true;
        log(state, `${playerName(state, controller)} prend le contrôle de ${inst.name}.`);
      },
    },
  ],
});

/** Encore : un jeton copie par adversaire, qui l'attaque, avec la célérité, sacrifié à la fin du tour. */
function encore(db: CardDb, state: GameState, player: number, name: string) {
  const card = cardData(db, { name } as CardInstance);
  for (const opp of opponents(state, player)) {
    const [tok] = createToken(state, player, card, 1);
    const inst = state.cards[tok];
    inst.grants.push("Haste");
    inst.sacrificeAtEnd = true;
    inst.mustAttack = opp;
  }
  log(state, `Encore : ${playerName(state, player)} crée des copies de ${name}.`);
}

const encoreAbility = (fixed?: string): ActivatedAbility => ({
  label: fixed ? `Encore ${fixed}` : "Encore (sa valeur de mana)",
  zone: "graveyard",
  sorcery: true,
  cost: { mana: fixed ?? "{0}", exileSelf: true },
  costFor: fixed ? undefined : (db, _s, inst) => ({ mana: `{${cardData(db, inst).cmc}}`, exileSelf: true }),
  resolve: ({ db, state, controller, item }) => encore(db, state, controller, item.name),
});

defineCard("Sliver Gravemother", {
  complete: true,
  activated: [encoreAbility("{5}")],
  statics: [
    {
      label: "Les cartes de créature Sliver de votre cimetière ont l'encore",
      appliesTo: (db, _s, self, other) =>
        other.zone === "graveyard" && other.owner === self.controller && other.name !== "Sliver Gravemother" && isCreature(cardData(db, other)) && isSliverCard(cardData(db, other)),
      activated: [encoreAbility()],
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Descendants' Path", {
  complete: true,
  triggered: [
    {
      label: "Révéler le dessus de la bibliothèque",
      event: "upkeep",
      condition: (_db, _s, self, e) => e.player === self.controller,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const inst = state.cards[top];
        log(state, `${playerName(state, controller)} révèle ${inst.name}.`);
        if (isCreature(cardData(db, inst)) && sharesTypeWithYourCreature(db, state, controller, inst)) {
          askYesNo(state, controller, `Descendants' Path : lancer ${inst.name} sans payer son coût ?`, "descendantsCast", { iid: top });
        } else moveCard(state, top, "library", "bottom");
      },
    },
  ],
});

defineChoice("descendantsCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && castWithoutPaying(db, state, player, iid)) return;
  moveCard(state, iid, "library", "bottom");
});

defineCard("Guardian Project", {
  complete: true,
  triggered: [
    {
      label: "Nouvelle créature : piocher",
      event: "etb",
      condition: (db, state, self, e) => {
        const c = sourceCard(state, e.iid);
        if (!c || c.isToken || c.controller !== self.controller || !isCreature(cardData(db, c))) return false;
        const sameOnField = battlefieldOf(state, self.controller).some((o) => o.iid !== c.iid && o.name === c.name && isCreature(cardData(db, o)));
        const sameInYard = state.players[self.controller].graveyard.some((g) => state.cards[g].name === c.name);
        return !sameOnField && !sameInYard;
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Rhystic Study", {
  complete: true,
  triggered: [
    {
      label: "Piocher à moins que l'adversaire paie {1}",
      event: "cast",
      condition: (_db, _s, self, e) => e.player !== undefined && e.player !== self.controller,
      resolve: ({ state, controller, event }) => {
        askYesNo(state, event.player!, `Rhystic Study : payer {1} pour que ${playerName(state, controller)} ne pioche pas ?`, "rhystic", { drawer: controller });
      },
    },
  ],
});

defineChoice("rhystic", (db, state, player, answer, data) => {
  if (answer.yes && autoPay(db, state, player, "{1}")) {
    log(state, `${playerName(state, player)} paie {1}.`);
    return;
  }
  drawCards(state, data.drawer as number, 1);
  log(state, `${playerName(state, data.drawer as number)} pioche une carte (Rhystic Study).`);
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

defineCard("Cyclonic Rift", {
  complete: true,
  spell: {
    targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain que tu ne contrôles pas" }],
    alt: [{ key: "overload", label: "Surcharge {6}{U}", cost: "{6}{U}", targets: [] }],
    summary: "Renvoie un permanent adverse (ou tous, en surcharge) dans la main de son propriétaire.",
    resolve: ({ db, state, item, controller }) => {
      const overload = item.iid ? state.cards[item.iid]?.castMode === "overload" : false;
      const ids = overload
        ? state.battlefield.filter((i) => state.cards[i].controller !== controller && !isLand(cardData(db, state.cards[i])))
        : item.targets.flatMap((t) => (t.kind === "card" ? [t.iid] : []));
      for (const iid of ids) if (state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "hand");
      log(state, `${ids.length} permanent(s) retourne(nt) dans la main de leur propriétaire.`);
    },
  },
});

defineCard("Heroic Intervention", {
  complete: true,
  spell: {
    targets: [],
    summary: "Tes permanents gagnent la défense talismanique et l'indestructible jusqu'à la fin du tour.",
    resolve: ({ state, controller }) => {
      for (const inst of battlefieldOf(state, controller)) inst.grants.push("Hexproof", "Indestructible");
      log(state, `Les permanents de ${playerName(state, controller)} deviennent indestructibles et intouchables ce tour-ci.`);
    },
  },
});

defineCard("Teferi's Protection", {
  complete: true,
  spell: {
    targets: [],
    summary: "Protection contre tout jusqu'à ton prochain tour ; tes permanents passent hors phase.",
    resolve: ({ state, controller, item }) => {
      const p = state.players[controller];
      p.protectedUntilNextTurn = true;
      const mine = state.battlefield.filter((i) => state.cards[i].controller === controller);
      state.battlefield = state.battlefield.filter((i) => !mine.includes(i));
      state.phased.push(...mine);
      if (state.combat) {
        state.combat.attacks = state.combat.attacks.filter((a) => !mine.includes(a.attacker));
        state.combat.blocks = state.combat.blocks.filter((b) => !mine.includes(b.blocker));
      }
      log(state, `${p.name} a la protection contre tout ; ${mine.length} permanent(s) passent hors phase jusqu'à son prochain tour.`);
      if (item.iid && state.cards[item.iid]) moveCard(state, item.iid, "exile");
    },
  },
});

defineCard("Demonic Tutor", {
  complete: true,
  spell: {
    targets: [],
    summary: "Cherche une carte et la met dans ta main.",
    resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Choisis une carte." }),
  },
});

const fetchSpell = (what: string, tapped: boolean) => ({
  complete: true,
  spell: {
    targets: [],
    summary: `Cherche un ${what} et le met sur le champ de bataille${tapped ? " engagé" : ""}.`,
    resolve: ({ db, state, controller }: { db: CardDb; state: GameState; controller: number }) =>
      searchLibrary(db, state, controller, landFilter(what), { to: "battlefield", tapped, prompt: `Choisis un terrain (${what.replace(/, or | or /g, " ou ")}).` }),
  },
});
defineCard("Farseek", fetchSpell("Plains, Island, Swamp, or Mountain", true));
defineCard("Nature's Lore", fetchSpell("Forest", false));
defineCard("Three Visits", fetchSpell("Forest", false));

defineCard("Kindred Dominance", {
  complete: true,
  spell: {
    targets: [],
    summary: "Choisis un type de créature : détruis toutes les créatures qui ne sont pas de ce type.",
    resolve: ({ db, state, controller }) => askCreatureType(db, state, controller, "Kindred Dominance : quel type de créature épargner ?", "kindredDominance", {}),
  },
});

defineChoice("kindredDominance", (db, state, _player, answer, data) => {
  const type = (data.modes as string[])[answer.mode ?? 0];
  log(state, `Type épargné : ${type}.`);
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (inst && isCreature(cardData(db, inst)) && !hasCreatureType(db, state, inst, type)) destroy(state, db, iid);
  }
});

defineCard("Patriarch's Bidding", {
  complete: true,
  spell: {
    targets: [],
    summary: "Chaque joueur choisit un type ; les créatures de ces types reviennent des cimetières.",
    resolve: ({ db, state, controller }) => {
      const order = [controller, ...opponents(state, controller)];
      askCreatureType(db, state, order[0], "Patriarch's Bidding : choisis un type de créature.", "patriarch", { order, chosen: [] });
    },
  },
});

defineChoice("patriarch", (db, state, _player, answer, data) => {
  const order = data.order as number[];
  const chosen = [...(data.chosen as string[]), (data.modes as string[])[answer.mode ?? 0]];
  if (chosen.length < order.length) {
    askCreatureType(db, state, order[chosen.length], "Patriarch's Bidding : choisis un type de créature.", "patriarch", { order, chosen });
    return;
  }
  log(state, `Types choisis : ${chosen.join(", ")}.`);
  for (const p of state.players) {
    for (const iid of [...p.graveyard]) {
      const card = cardData(db, state.cards[iid]);
      if (isCreature(card) && chosen.some((t) => cardHasType(card, t))) moveCard(state, iid, "battlefield");
    }
  }
});
