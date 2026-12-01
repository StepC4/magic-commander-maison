// Cartes du deck Arcades, the Strategist : murs (défenseur), blessures égales à l'endurance,
// accélération de terrains et protections.
// Les règles générales des murs (attaquer malgré le défenseur, blessures égales à l'endurance,
// prévention des blessures, Tetsuko) sont dans le moteur (characteristics.ts, game.ts, ops.ts).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasDefender, hasKeyword, isCreature, isInstant, isLand, isLegendary, isSorcery, power, toughness } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, counterItem } from "../game.ts";
import { createToken, destroy, drawCards, gainLife, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { convoke } from "./animar.ts";
import { choose, delay, scry } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;

const WALL = tokenDef("Wall", "Token Creature — Wall", 1, 3, ["W"], ["Defender"]);
const BIRD = tokenDef("Bird", "Token Creature — Bird", 1, 1, ["W"], ["Flying"]);

function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
const defendersOf = (db: CardDb, state: GameState, player: number) => creaturesOf(db, state, player).filter((i) => hasKeyword(db, state, i, "Defender"));

function make(state: GameState, player: number, def: Card, n = 1) {
  if (n <= 0) return;
  createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${def.name}.`);
}

/** Met des cartes sur le champ de bataille sous le contrôle de leur propriétaire. */
function putOntoBattlefield(db: CardDb, state: GameState, iids: string[]) {
  for (const iid of iids) {
    moveCard(state, iid, "battlefield");
    applyEtbRules(db, state, iid, 0);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i].name).join(", ")} arrive(nt) sur le champ de bataille.`);
}

/** Créature arrivée sous le contrôle de `me`, avec le défenseur. */
const defenderEnters: TriggeredAbility["condition"] = (db, state, me, e) => {
  const inst = e.iid ? state.cards[e.iid] : undefined;
  return !!inst && inst.zone === "battlefield" && inst.controller === me.controller && isCreature(cardData(db, inst)) && hasKeyword(db, state, inst, "Defender");
};

const isBasicLand = (c: Card) => isLand(c) && c.typeLine.includes("Basic");
const greatestToughness = (db: CardDb, state: GameState, player: number) => Math.max(0, ...creaturesOf(db, state, player).map((i) => toughness(db, state, i)));
const controlsCommander = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).some((i) => i.isCommander && isCreature(cardData(db, i)));

const defenderSpec = { kind: "creature" as const, label: "Cible : une créature avec le défenseur", where: (state: GameState, db: CardDb, iid: string) => hasDefender(db, state.cards[iid]) };

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

// ───────────────────────── Commandant et seigneurs des murs ─────────────────────────

defineCard("Arcades, the Strategist", {
  complete: true, // blessures égales à l'endurance et attaque malgré le défenseur : gérées par le moteur
  triggered: [
    {
      label: "Une créature avec le défenseur arrive : piocher une carte",
      event: "etb",
      condition: defenderEnters,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        log(state, `${playerName(state, controller)} pioche une carte (Arcades).`);
      },
    },
  ],
});

defineCard("High Alert", {
  complete: true,
  activated: [
    {
      label: "{2}{W}{U} : dégager une créature",
      cost: { mana: "{2}{W}{U}" },
      targets: [{ kind: "creature", label: "Cible : une créature à dégager" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.tapped = false;
        log(state, `${t.name} se dégage.`);
      },
    },
  ],
});

defineCard("Assault Formation", {
  complete: true,
  activated: [
    {
      label: "{G} : une créature avec le défenseur peut attaquer ce tour-ci",
      cost: { mana: "{G}" },
      targets: [defenderSpec],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "CanAttackDefender");
        log(state, `${t.name} peut attaquer ce tour-ci malgré le défenseur.`);
      },
    },
    {
      label: "{2}{G} : tes créatures gagnent +0/+1 jusqu'à la fin du tour",
      cost: { mana: "{2}{G}" },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) pump(state, c.iid, 0, 1);
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +0/+1.`);
      },
    },
  ],
});

defineCard("Ghalta the Immovable", {
  complete: true,
  selfReduction: (db, state, player) => greatestToughness(db, state, player),
});

defineCard("Stalwart Shield-Bearers", {
  complete: true,
  statics: [
    {
      label: "Les autres créatures avec le défenseur ont +0/+2",
      appliesTo: (db, _s, me, other) => other.iid !== me.iid && other.controller === me.controller && other.zone === "battlefield" && isCreature(cardData(db, other)) && hasDefender(db, other),
      toughness: 2,
    },
  ],
});

defineCard("The Walls of Ba Sing Se", {
  complete: true,
  statics: [
    {
      label: "Les autres permanents ont l'indestructible",
      appliesTo: (_db, _s, me, other) => other.iid !== me.iid && other.controller === me.controller && other.zone === "battlefield",
      keywords: ["Indestructible"],
    },
  ],
});

defineCard("Fecund Greenshell", {
  complete: true,
  statics: [
    {
      label: "Dix terrains ou plus : tes créatures ont +2/+2",
      appliesTo: (db, state, me, other) =>
        other.controller === me.controller && other.zone === "battlefield" && isCreature(cardData(db, other)) && battlefieldOf(state, me.controller).filter((i) => isLand(cardData(db, i))).length >= 10,
      power: 2,
      toughness: 2,
    },
  ],
  triggered: [
    {
      label: "Une créature d'endurance supérieure à sa force arrive : regarder le dessus de la bibliothèque",
      event: "etb",
      condition: (db, state, me, e) => {
        const inst = e.iid ? state.cards[e.iid] : undefined;
        return !!inst && inst.zone === "battlefield" && inst.controller === me.controller && isCreature(cardData(db, inst)) && toughness(db, state, inst) > power(db, state, inst);
      },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const card = cardData(db, state.cards[top]);
        if (isLand(card)) askYesNo(state, controller, `Fecund Greenshell : mettre ${card.name} sur le champ de bataille engagé (sinon il reste dessus) ?`, "arcGreenshell", { iid: top });
        else {
          moveCard(state, top, "hand");
          log(state, `${playerName(state, controller)} met la carte du dessus de sa bibliothèque dans sa main.`);
        }
      },
    },
  ],
});
defineChoice("arcGreenshell", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "library") return;
  putOntoBattlefield(db, state, [iid]);
  state.cards[iid].tapped = true;
  void player;
});

defineCard("Sunscape Familiar", {
  complete: true,
  costReductions: [
    {
      label: "Les sorts verts et bleus coûtent {1} de moins",
      amount: (db, _s, me, spell) => (spell.owner === me.controller && cardData(db, spell).colors.some((c) => c === "G" || c === "U") ? 1 : 0),
    },
  ],
});

defineCard("The Pride of Hull Clade", {
  complete: true,
  selfReduction: (db, state, player) => creaturesOf(db, state, player).reduce((n, i) => n + Math.max(0, toughness(db, state, i)), 0),
  activated: [
    {
      label: "{2}{U}{U} : +1/+0, peut attaquer, et pioche égale à son endurance s'il blesse un joueur",
      cost: { mana: "{2}{U}{U}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        pump(state, t.iid, 1, 0);
        grantUntilEndOfTurn(state, t.iid, "CanAttackDefender", "PrideDraw");
        log(state, `${t.name} gagne +1/+0 et peut attaquer malgré le défenseur.`);
      },
    },
  ],
  triggered: [
    {
      label: "Blessures de combat à un joueur : piocher autant que son endurance",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => {
        const src = e.iid ? state.cards[e.iid] : undefined;
        return !!src && src.controller === me.controller && src.grants.includes("PrideDraw");
      },
      resolve: ({ db, state, controller, event }) => {
        const src = event.iid ? state.cards[event.iid] : undefined;
        const n = src && src.zone === "battlefield" ? Math.max(0, toughness(db, state, src)) : 0;
        drawCards(state, controller, n);
        log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
      },
    },
  ],
});

defineCard("Plagon, Lord of the Beach", {
  complete: true,
  triggered: [
    {
      label: "Piocher une carte par créature d'endurance supérieure à sa force",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const n = creaturesOf(db, state, controller).filter((i) => toughness(db, state, i) > power(db, state, i)).length;
        drawCards(state, controller, n);
        log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
      },
    },
  ],
  activated: [
    {
      label: "{W/U} : une créature inflige ses blessures de combat égales à son endurance",
      cost: { mana: "{W/U}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "AssignsToughness");
        log(state, `${t.name} inflige ses blessures de combat égales à son endurance ce tour-ci.`);
      },
    },
  ],
});

defineCard("Walking Bulwark", {
  complete: true,
  activated: [
    {
      label: "{2} : une créature avec le défenseur gagne la célérité, peut attaquer et blesse selon son endurance",
      cost: { mana: "{2}" },
      sorcery: true,
      targets: [defenderSpec],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "Haste", "CanAttackDefender", "AssignsToughness");
        log(state, `${t.name} peut attaquer ce tour-ci et inflige des blessures égales à son endurance.`);
      },
    },
  ],
});

// ───────────────────────── Murs ─────────────────────────

// Gérés par le moteur : prévention (Fog Bank, Guard Gomazoa, Crystal Barricade), Tetsuko, Thought Vessel.
for (const name of ["Fog Bank", "Guard Gomazoa", "Crystal Barricade", "Tetsuko Umezawa, Fugitive", "Thought Vessel", "Axebane Guardian"]) defineCard(name, { complete: true });

defineCard("Crashing Drawbridge", {
  complete: true,
  activated: [
    {
      label: "{T} : tes créatures gagnent la célérité jusqu'à la fin du tour",
      cost: { tap: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Haste");
        log(state, `Les créatures de ${playerName(state, controller)} gagnent la célérité.`);
      },
    },
  ],
});

defineCard("Gatecreeper Vine", {
  complete: true,
  triggered: [
    {
      label: "Chercher un terrain de base ou une Porte",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => isBasicLand(c) || (isLand(c) && c.typeLine.includes("Gate")), { to: "hand", reveal: true, prompt: "Gatecreeper Vine : choisis un terrain de base ou une Porte (facultatif)." }),
    },
  ],
});

defineCard("Jeskai Barricade", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer une autre de tes créatures dans la main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = creaturesOf(db, state, controller)
          .filter((i) => i.iid !== source?.iid)
          .map((i) => i.iid);
        choose(state, controller, "Jeskai Barricade : quelle autre créature renvoyer dans la main de son propriétaire ? (facultatif)", options, 0, 1, "arcBounce");
      },
    },
  ],
});
defineChoice("arcBounce", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "battlefield") continue;
    moveCard(state, iid, "hand");
    log(state, `${state.cards[iid].name} retourne dans la main de son propriétaire.`);
  }
});

defineCard("Mnemonic Wall", {
  complete: true,
  triggered: [
    {
      label: "Reprendre un éphémère ou un rituel du cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const options = state.players[controller].graveyard.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isInstant(c) || isSorcery(c);
        });
        choose(state, controller, "Mnemonic Wall : quel éphémère ou rituel reprendre en main ? (facultatif)", options, 0, 1, "arcToHand");
      },
    },
  ],
});
defineChoice("arcToHand", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "graveyard") continue;
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} reprend ${state.cards[iid].name} en main.`);
  }
});

defineCard("Perimeter Captain", {
  complete: true,
  triggered: [
    {
      label: "Une créature avec le défenseur bloque : gagner 2 PV",
      event: "blocks",
      condition: (db, state, me, e) => {
        const b = e.iid ? state.cards[e.iid] : undefined;
        return !!b && b.controller === me.controller && hasKeyword(db, state, b, "Defender");
      },
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 2);
        log(state, `${playerName(state, controller)} gagne 2 PV (Perimeter Captain).`);
      },
    },
  ],
});

defineCard("Rampart Architect", {
  complete: true,
  triggered: [
    { label: "Créer un Mur 1/3 avec le défenseur", event: "etb", condition: self, resolve: ({ state, controller }) => make(state, controller, WALL) },
    { label: "Attaque : créer un Mur 1/3 avec le défenseur", event: "attacks", condition: self, resolve: ({ state, controller }) => make(state, controller, WALL) },
    {
      label: "Une de tes créatures avec le défenseur meurt : chercher un terrain de base",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) && hasDefender(db, e.snapshot),
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, isBasicLand, { to: "battlefield", tapped: true, prompt: "Rampart Architect : choisis un terrain de base (facultatif), il arrive engagé." }),
    },
  ],
});

defineCard("Resolute Watchdog", {
  complete: true,
  activated: [
    {
      label: "{1}, se sacrifier : une de tes créatures gagne l'indestructible",
      cost: { mana: "{1}", sacrificeSelf: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "Indestructible");
        log(state, `${t.name} gagne l'indestructible jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Wall of Frost", {
  complete: true,
  triggered: [
    {
      label: "La créature bloquée ne se dégagera pas au prochain dégagement",
      event: "blocks",
      condition: self,
      resolve: ({ state, source }) => {
        for (const b of state.combat?.blocks ?? []) {
          if (b.blocker !== source?.iid) continue;
          const a = alive(state, b.attacker);
          if (!a) continue;
          a.frozen = true;
          log(state, `${a.name} ne se dégagera pas lors du prochain dégagement de son contrôleur.`);
        }
      },
    },
  ],
});

defineCard("Wall of Junk", {
  complete: true,
  triggered: [
    {
      label: "Bloque : retourne dans la main à la fin du combat",
      event: "blocks",
      condition: self,
      resolve: ({ state, source }) => {
        if (!alive(state, source?.iid)) return;
        source!.grants.push("ReturnAtEndOfCombat");
      },
    },
  ],
});

defineCard("Wall of Roots", {
  complete: true,
  activated: [
    {
      label: "Marqueur -0/-1 : ajouter {G} (une fois par tour)",
      cost: {},
      isMana: true,
      oncePerTurn: true,
      resolve: ({ state, controller, source }) => {
        if (!alive(state, source?.iid)) return;
        source!.counters["-0/-1"] = (source!.counters["-0/-1"] ?? 0) + 1;
        state.players[controller].manaPool.G++;
        log(state, `${source!.name} reçoit un marqueur -0/-1 et ajoute {G}.`);
      },
    },
  ],
});

defineCard("Wall of Runes", {
  complete: true,
  triggered: [{ label: "Regard 1", event: "etb", condition: self, resolve: ({ state, controller }) => scry(state, controller, 1) }],
});

defineCard("Weathered Sentinels", {
  complete: true, // attaque des joueurs qui l'ont attaqué : gérée par le moteur
  triggered: [
    {
      label: "Attaque : +3/+3 et indestructible jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ state, source }) => {
        if (!alive(state, source?.iid)) return;
        pump(state, source!.iid, 3, 3);
        grantUntilEndOfTurn(state, source!.iid, "Indestructible");
        log(state, `${source!.name} gagne +3/+3 et l'indestructible.`);
      },
    },
  ],
});

defineCard("Wingmantle Chaplain", {
  complete: true,
  triggered: [
    {
      label: "Créer un Oiseau 1/1 volant par créature avec le défenseur",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => make(state, controller, BIRD, defendersOf(db, state, controller).length),
    },
    {
      label: "Une autre créature avec le défenseur arrive : créer un Oiseau 1/1 volant",
      event: "etb",
      condition: (db, state, me, e) => e.iid !== me.iid && defenderEnters(db, state, me, e),
      resolve: ({ state, controller }) => make(state, controller, BIRD),
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Alchemist's Refuge", {
  complete: true,
  activated: [
    {
      label: "{G}{U}, {T} : tu peux lancer tes sorts comme s'ils avaient le flash ce tour-ci",
      cost: { mana: "{G}{U}", tap: true },
      resolve: ({ state, controller }) => {
        state.players[controller].flashTurn = state.turn;
        log(state, `${playerName(state, controller)} peut lancer ses sorts comme s'ils avaient le flash ce tour-ci.`);
      },
    },
  ],
});

defineCard("Otawara, Soaring City", {
  complete: true,
  activated: [
    {
      label: "Canalisation {3}{U} : renvoyer un artefact, une créature, un enchantement ou un planeswalker",
      zone: "hand",
      cost: { mana: "{3}{U}", discardSelf: true },
      costFor: (db, state, inst) => {
        const legends = battlefieldOf(state, inst.owner).filter((i) => isCreature(cardData(db, i)) && isLegendary(cardData(db, i))).length;
        const generic = Math.max(0, 3 - legends);
        return { mana: `${generic ? `{${generic}}` : ""}{U}`, discardSelf: true };
      },
      targets: [{ kind: "nonland", label: "Cible : un artefact, une créature, un enchantement ou un planeswalker" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de son propriétaire.`);
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const willMode1 = ({ db, state, controller }: Parameters<SpellScript["resolve"]>[0]) => {
  for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Flying", "Vigilance", "Double strike");
  log(state, `Les créatures de ${playerName(state, controller)} gagnent le vol, la vigilance et la double initiative.`);
};
const willMode2 = ({ db, state, controller }: Parameters<SpellScript["resolve"]>[0]) => {
  for (const c of creaturesOf(db, state, controller))
    grantUntilEndOfTurn(state, c.iid, "Lifelink", "Indestructible", "Protection from white, from blue, from black, from red, and from green");
  log(state, `Les créatures de ${playerName(state, controller)} gagnent le lien de vie, l'indestructible et la protection contre chaque couleur.`);
};
spell("Akroma's Will", {
  targets: [],
  summary: "Mode 1 : vol, vigilance et double initiative. Mode 2 : lien de vie, indestructible, protection contre chaque couleur. Les deux si tu contrôles ton commandant.",
  alt: [
    { key: "mode2", label: "Lancer (mode 2 : lien de vie, indestructible, protection)", cost: "{3}{W}", targets: [], instant: true, resolve: willMode2 },
    {
      key: "both",
      label: "Lancer avec les deux modes (tu contrôles ton commandant)",
      cost: "{3}{W}",
      targets: [],
      instant: true,
      available: (db, state, player) => controlsCommander(db, state, player),
      resolve: (ctx) => {
        willMode1(ctx);
        willMode2(ctx);
      },
    },
  ],
  resolve: willMode1,
});

const counterNoncreature = { kind: "spell" as const, label: "Cible : un sort non-créature", where: (state: GameState, db: CardDb, iid: string) => !isCreature(cardData(db, state.cards[iid])) };
const fierceResolve: SpellScript["resolve"] = ({ db, state, targets }) => {
  const iid = targetCard(targets[0]);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (item) counterItem(db, state, item);
};
spell("Fierce Guardianship", {
  targets: [counterNoncreature],
  summary: "Contrecarre un sort non-créature. Gratuit si tu contrôles ton commandant.",
  alt: [
    {
      key: "free",
      label: "Lancer sans payer son coût (tu contrôles ton commandant)",
      cost: "",
      targets: [counterNoncreature],
      instant: true,
      available: (db, state, player) => controlsCommander(db, state, player),
      resolve: fierceResolve,
    },
  ],
  resolve: fierceResolve,
});

spell("Eerie Interlude", {
  targets: [],
  summary: "Exile autant de tes créatures que tu veux ; elles reviennent au début de la prochaine étape de fin.",
  resolve: ({ db, state, controller }) =>
    choose(
      state,
      controller,
      "Eerie Interlude : quelles créatures exiler jusqu'à la prochaine étape de fin ?",
      creaturesOf(db, state, controller).map((i) => i.iid),
      0,
      99,
      "arcInterlude",
    ),
});
defineChoice("arcInterlude", (_db, state, player, answer) => {
  const back: string[] = [];
  for (const iid of answer.iids ?? []) {
    const inst = state.cards[iid];
    if (inst?.zone !== "battlefield") continue;
    const token = !!inst.token;
    moveCard(state, iid, "exile");
    if (!token) back.push(iid);
  }
  if (!answer.iids?.length) return;
  log(state, `${playerName(state, player)} exile ${answer.iids.length} créature(s) jusqu'à la prochaine étape de fin.`);
  if (back.length) delay(state, "arcInterludeBack", player, { iids: back });
});
defineChoice("arcInterludeBack", (db, state, _p, _a, data) => {
  const iids = (data.iids as string[]).filter((i) => state.cards[i]?.zone === "exile");
  putOntoBattlefield(db, state, iids);
});

spell("Fell the Mighty", {
  targets: [{ kind: "creature", label: "Cible : une créature (les créatures plus fortes qu'elle sont détruites)" }],
  summary: "Détruit toutes les créatures de force supérieure à celle de la créature ciblée.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const p = power(db, state, t);
    const victims = state.battlefield.map((i) => state.cards[i]).filter((i) => i && isCreature(cardData(db, i)) && power(db, state, i) > p);
    const dead = victims.filter((v) => destroy(state, db, v.iid));
    log(state, `Fell the Mighty détruit ${dead.map((v) => v.name).join(", ") || "aucune créature"}.`);
  },
});

spell("Dusk // Dawn", {
  targets: [],
  summary: "Dusk : détruit toutes les créatures de force 3 ou plus. Dawn (suite, depuis le cimetière) : reprend en main les créatures de force 2 ou moins.",
  alt: [
    {
      key: "dawn",
      label: "Lancer Dawn depuis le cimetière (suite) {3}{W}{W}",
      cost: "{3}{W}{W}",
      targets: [],
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        const p = state.players[controller];
        const back = p.graveyard.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isCreature(c) && parseInt(c.power ?? "0", 10) <= 2;
        });
        for (const iid of back) moveCard(state, iid, "hand");
        log(state, `Dawn : ${playerName(state, controller)} reprend en main ${back.map((i) => state.cards[i].name).join(", ") || "aucune carte"}.`);
      },
    },
  ],
  resolve: ({ db, state }) => {
    const victims = state.battlefield.map((i) => state.cards[i]).filter((i) => i && isCreature(cardData(db, i)) && power(db, state, i) >= 3);
    const dead = victims.filter((v) => destroy(state, db, v.iid));
    log(state, `Dusk détruit ${dead.map((v) => v.name).join(", ") || "aucune créature"}.`);
  },
});

spell("Tower Defense", {
  targets: [],
  summary: "Tes créatures gagnent +0/+5 et la portée jusqu'à la fin du tour.",
  resolve: ({ db, state, controller }) => {
    for (const c of creaturesOf(db, state, controller)) {
      pump(state, c.iid, 0, 5);
      grantUntilEndOfTurn(state, c.iid, "Reach");
    }
    log(state, `Les créatures de ${playerName(state, controller)} gagnent +0/+5 et la portée.`);
  },
});

/** Cultivate, Kodama's Reach : deux terrains de base, l'un en jeu engagé, l'autre en main. */
const twoBasics: SpellScript["resolve"] = ({ db, state, controller }) => {
  const p = state.players[controller];
  state.events.push({ kind: "search", player: controller });
  const options = p.library.filter((i) => isBasicLand(cardData(db, state.cards[i])));
  if (!options.length) {
    log(state, `${playerName(state, controller)} ne trouve aucun terrain de base.`);
    shuffle(state, p.library);
    return;
  }
  choose(state, controller, "Choisis jusqu'à deux terrains de base.", options, 0, 2, "arcTwoBasics");
};
defineChoice("arcTwoBasics", (db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  if (iids.length) log(state, `${playerName(state, player)} révèle ${iids.map((i) => state.cards[i].name).join(" et ")}.`);
  if (iids.length === 2) {
    choose(state, player, "Lequel mettre sur le champ de bataille engagé ? (l'autre va dans ta main)", iids, 1, 1, "arcBasicField", { iids });
    return;
  }
  placeBasics(db, state, player, iids[0], []);
});
defineChoice("arcBasicField", (db, state, player, answer, data) => {
  const field = answer.iids?.[0] ?? (data.iids as string[])[0];
  placeBasics(db, state, player, field, (data.iids as string[]).filter((i) => i !== field));
});
function placeBasics(db: CardDb, state: GameState, player: number, field: string | undefined, hand: string[]) {
  if (field && state.cards[field]?.zone === "library") {
    putOntoBattlefield(db, state, [field]);
    state.cards[field].tapped = true;
  }
  for (const iid of hand) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "hand");
  if (hand.length) log(state, `${playerName(state, player)} met ${hand.map((i) => state.cards[i].name).join(", ")} dans sa main.`);
  shuffle(state, state.players[player].library);
}
spell("Cultivate", { targets: [], summary: "Cherche deux terrains de base : l'un sur le champ de bataille engagé, l'autre en main.", resolve: twoBasics });
spell("Kodama's Reach", { targets: [], summary: "Cherche deux terrains de base : l'un sur le champ de bataille engagé, l'autre en main.", resolve: twoBasics });

spell("Rampant Growth", {
  targets: [],
  summary: "Cherche un terrain de base et le met sur le champ de bataille engagé.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isBasicLand, { to: "battlefield", tapped: true, prompt: "Choisis un terrain de base, il arrive engagé." }),
});

spell("Last March of the Ents", {
  targets: [],
  summary: "Ne peut pas être contrecarré. Pioche autant que la plus grande endurance de tes créatures, puis met des créatures de ta main sur le champ de bataille.",
  resolve: ({ db, state, controller }) => {
    const n = greatestToughness(db, state, controller);
    drawCards(state, controller, n);
    log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
    const options = state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i])));
    choose(state, controller, "Last March of the Ents : quelles créatures de ta main mettre sur le champ de bataille ?", options, 0, options.length, "arcPutCreatures");
  },
});
defineChoice("arcPutCreatures", (db, state, _p, answer) => {
  putOntoBattlefield(
    db,
    state,
    (answer.iids ?? []).filter((i) => ["hand", "graveyard"].includes(state.cards[i]?.zone)),
  );
});

spell("Raise the Past", {
  targets: [],
  summary: "Renvoie sur le champ de bataille toutes les créatures de valeur de mana 2 ou moins de ton cimetière.",
  resolve: ({ db, state, controller }) => {
    const back = state.players[controller].graveyard.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return isCreature(c) && c.cmc <= 2;
    });
    putOntoBattlefield(db, state, back);
    if (!back.length) log(state, "Aucune créature à renvoyer.");
  },
});

spell(
  "Return to the Ranks",
  {
    targets: [],
    summary: "Convocation. Renvoie sur le champ de bataille X créatures de valeur de mana 2 ou moins de ton cimetière.",
    resolve: ({ db, state, controller, item }) => {
      const options = state.players[controller].graveyard.filter((i) => {
        const c = cardData(db, state.cards[i]);
        return isCreature(c) && c.cmc <= 2;
      });
      choose(state, controller, `Return to the Ranks : choisis jusqu'à ${item.x} créature(s) de valeur de mana 2 ou moins.`, options, 0, item.x, "arcPutCreatures");
    },
  },
  { activated: [convoke] },
);

spell("Reunion of the House", {
  targets: [],
  summary: "Renvoie sur le champ de bataille des créatures de ton cimetière de force totale 10 ou moins, puis s'exile.",
  resolve: ({ db, state, controller, item }) => {
    askReunion(db, state, controller);
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});
function askReunion(db: CardDb, state: GameState, player: number, again = false) {
  const options = state.players[player].graveyard.filter((i) => isCreature(cardData(db, state.cards[i])));
  choose(
    state,
    player,
    `${again ? "Force totale supérieure à 10, recommence. " : ""}Reunion of the House : choisis des créatures de force totale 10 ou moins.`,
    options,
    0,
    options.length,
    "arcReunion",
  );
}
defineChoice("arcReunion", (db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "graveyard");
  const total = iids.reduce((n, i) => n + Math.max(0, parseInt(cardData(db, state.cards[i]).power ?? "0", 10) || 0), 0);
  if (total > 10) return askReunion(db, state, player, true);
  putOntoBattlefield(db, state, iids);
});

defineCard("Overgrown Battlement", { complete: true }); // {G} par créature avec le défenseur : dans le moteur (manaOptions)
