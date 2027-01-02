// Cartes du deck « Doran, Besieged by Time » (sylvins), ajout du 2026-12-22.
// Règles ajoutées au moteur pour ces cartes : endurance au combat (characteristics.ts : Doran, the Siege Tower),
// endurance de base fixée (baseToughness : Tree of Perdition), blocage supplémentaire (combat.ts : Brave the Sands),
// dragage (ops.ts : The Necrobloom), mana vert conservé (turns.ts : Fangorn), coût « exiler une carte de ce type »
// (abilities.ts), mana du type choisi (lands.ts : Eclipsed Realms), capacités de terrain depuis le cimetière (events.ts).
import type { CardDb } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isLand, isPermanentCard, power, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay, castWithoutPaying } from "../game.ts";
import { DREDGE, addCounters, destroy, drawCards, gainLife, lifeGainedThisTurn, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import type { GameEvent } from "../cardScripts.ts";
import { alive, choose, creaturesOf, make, self, spell, targetCard } from "./lib/base.ts";
import { fight } from "./lib/common.ts";
import { becomeCreature, putOnto } from "./lib/keywords.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const SAPROLING = tokenDef("Saproling", "Token Creature — Saproling", 1, 1, ["G"]);
const TREEFOLK_SHAMAN = tokenDef("Treefolk Shaman", "Token Creature — Treefolk Shaman", 2, 5, ["G"]);
const TREEFOLK_REACH = tokenDef("Treefolk", "Token Creature — Treefolk", 3, 4, ["G"], ["Reach"]);
const PLANT = tokenDef("Plant", "Token Creature — Plant", 0, 1, ["G"]);
const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);

/** Carte dont les capacités écrites ici remplacent celles reconnues automatiquement. */
const own = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { complete: true, ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);
const card = (db: CardDb, state: GameState, iid: string) => cardData(db, state.cards[iid]);
const isType = (db: CardDb, state: GameState, i: CardInstance, type: string) => hasCreatureType(db, state, i, type);
const isTreefolk = (db: CardDb, state: GameState, i: CardInstance) => isType(db, state, i, "Treefolk");
const mine = (me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield";
const entered = (state: GameState, iid: string | undefined) => (iid ? state.cards[iid] : undefined);
const printed = (v: string | undefined) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isForestCard = (c: { typeLine: string }) => /\bForest\b/.test(c.typeLine);
const isBasicLand = (c: { typeLine: string }) => /^Basic\b.*Land/.test(c.typeLine);
const searchBasics = (db: CardDb, state: GameState, player: number, max: number, name: string) =>
  searchLibrary(db, state, player, isBasicLand, { to: "battlefield", tapped: true, max, prompt: `${name} : cherche ${max > 1 ? `jusqu'à ${max} terrains de base` : "un terrain de base"}.` });

const shuffleLibrary = (state: GameState, player: number) => shuffle(state, state.players[player].library);

// ───────────────────────── Commandants et seigneurs ─────────────────────────

/** +X/+X où X est la différence entre force et endurance. */
const besieged = (event: "attacks" | "blocks"): TriggeredAbility => ({
  label: `Une créature à toi ${event === "attacks" ? "attaque" : "bloque"} : +X/+X (différence force/endurance)`,
  event,
  condition: (_db, state, me, e) => {
    const c = entered(state, e.iid);
    return !!c && c.controller === me.controller;
  },
  resolve: ({ db, state, event: e }) => {
    const c = alive(state, e.iid);
    if (!c) return;
    const x = Math.abs(power(db, state, c) - toughness(db, state, c));
    if (x) pump(state, c.iid, x, x);
  },
});

defineCard("Doran, Besieged by Time", {
  complete: true,
  costReductions: [
    {
      label: "Créatures d'endurance supérieure à leur force : {1} de moins",
      amount: (db, _s, me, s) => {
        const c = cardData(db, s);
        return s.controller === me.controller && isCreature(c) && printed(c.toughness) > printed(c.power) ? 1 : 0;
      },
    },
  ],
  triggered: [besieged("attacks"), besieged("blocks")],
});

defineCard("Doran, the Siege Tower", { complete: true }); // blessures selon l'endurance : characteristics.ts

defineCard("Bosk Banneret", {
  complete: true,
  costReductions: [{ label: "Sorts de Sylvin et de Chaman : {1} de moins", amount: (db, state, me, s) => (s.controller === me.controller && (isTreefolk(db, state, s) || isType(db, state, s, "Shaman")) ? 1 : 0) }],
});

defineCard("Timber Protector", {
  complete: true,
  statics: [
    { label: "Tes autres Sylvins +1/+1 et indestructibles", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && isTreefolk(db, state, o), power: 1, toughness: 1, keywords: ["Indestructible"] },
    { label: "Tes Forêts et Sylvins non-créatures sont indestructibles", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && !(isCreature(cardData(db, o)) && isTreefolk(db, state, o)) && (/\bForest\b/.test(cardData(db, o).typeLine) || isTreefolk(db, state, o)), keywords: ["Indestructible"] },
  ],
});

defineCard("Verdeloth the Ancient", {
  complete: true,
  spell: { targets: [], summary: "Kicker {X}.", alt: [{ key: "kicked", label: "Avec kicker {X}", cost: "{X}{4}{G}{G}", targets: [] }], resolve: () => undefined },
  statics: [{ label: "Saprolings et autres Sylvins +1/+1", appliesTo: (db, state, me, o) => o.zone === "battlefield" && isCreature(cardData(db, o)) && (isType(db, state, o, "Saproling") || (o.iid !== me.iid && isTreefolk(db, state, o))), power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Arrive (kické) : X jetons Saprolin 1/1",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "kicked" && (me.castX ?? 0) > 0,
      resolve: ({ state, source, controller }) => void make(state, controller, SAPROLING, source?.castX ?? 0),
    },
  ],
});

defineCard("Fangorn, Tree Shepherd", {
  complete: true,
  // « Tu ne perds pas le mana vert non dépensé » : game/turns.ts.
  statics: [{ label: "Tes Sylvins ont la vigilance", appliesTo: (db, state, me, o) => mine(me, o) && isCreature(cardData(db, o)) && isTreefolk(db, state, o), keywords: ["Vigilance"] }],
  triggered: [
    {
      label: "Tes Sylvins attaquent : ajoute {G}{G} par Sylvin attaquant",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && (e.iids ?? []).some((i) => state.cards[i] && isTreefolk(db, state, state.cards[i])),
      resolve: ({ db, state, controller, event }) => {
        const n = (event.iids ?? []).filter((i) => state.cards[i] && isTreefolk(db, state, state.cards[i])).length;
        state.players[controller].manaPool.G += 2 * n;
        log(state, `${playerName(state, controller)} ajoute ${2 * n} mana vert (Fangorn).`);
      },
    },
  ],
});

defineCard("Treebeard, Gracious Host", {
  complete: true,
  triggered: [
    { label: "Arrive : deux Nourritures", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, FOOD, 2) },
    {
      label: "Tu gagnes des PV : autant de marqueurs +1/+1 sur un Halfelin ou un Sylvin",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creature", label: "Cible : un Halfelin ou un Sylvin", where: (state, db, iid) => isTreefolk(db, state, state.cards[iid]) || isType(db, state, state.cards[iid], "Halfling") }],
      resolve: ({ state, targets, event }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", event.amount ?? 0);
      },
    },
  ],
});

defineCard("Quickbeam, Upstart Ent", {
  complete: true,
  triggered: [
    {
      label: "Quickbeam ou un Sylvin arrive : jusqu'à deux créatures +2/+2 et piétinement",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = entered(state, e.iid);
        return !!c && (c.iid === me.iid || (c.controller === me.controller && isTreefolk(db, state, c)));
      },
      resolve: ({ db, state, controller }) => {
        const all = state.battlefield.filter((i) => isCreature(card(db, state, i)));
        choose(state, controller, "Quickbeam : jusqu'à deux créatures gagnent +2/+2 et le piétinement.", all, 0, 2, "doQuickbeam");
      },
    },
  ],
});
defineChoice("doQuickbeam", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) {
    pump(state, iid, 2, 2);
    grantUntilEndOfTurn(state, iid, "Trample");
  }
});

defineCard("Colfenor, the Last Yew", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi meurt : reprends une carte de créature d'endurance inférieure",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && (e.iid === me.iid || (e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)))),
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une autre carte de créature de ton cimetière, d'endurance inférieure" },
        specFor: (item) => {
          const event = item.data?.event as GameEvent | undefined;
          return {
            kind: "yourGraveyardCard",
            label: "Cible : une autre carte de créature de ton cimetière, d'endurance inférieure",
            where: (s, d, iid) => !!event?.snapshot && iid !== event.iid && isCreature(card(d, s, iid)) && printed(card(d, s, iid).toughness) < toughness(d, s, { ...event.snapshot, zone: "battlefield" } as CardInstance),
          };
        },
        prompt: "Colfenor : reprendre une carte de créature d'endurance inférieure ? (aucune = non)",
        max: 1,
      },
      resolve: viaChoice("doReturnHand"),
    },
  ],
});
defineChoice("doReturnHand", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} reprend ${state.cards[iid].name} en main.`);
  }
});

defineCard("Sapling of Colfenor", {
  complete: true,
  triggered: [
    {
      label: "Attaque : révèle le dessus (créature : gagne son endurance, perds sa force, en main)",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const c = card(db, state, top);
        log(state, `${playerName(state, controller)} révèle ${c.name}.`);
        if (!isCreature(c)) return;
        gainLife(state, controller, printed(c.toughness));
        if (printed(c.power) > 0) loseLife(state, controller, printed(c.power));
        moveCard(state, top, "hand");
      },
    },
  ],
});

// ───────────────────────── Autres créatures ─────────────────────────

/** Domaine : traversée de chaque type de terrain de base que l'on contrôle. */
defineCard("Magnigoth Treefolk", {
  complete: true,
  statics: [
    {
      label: "Domaine : traversée",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      keywords: (db, state, me) => ["Plains", "Island", "Swamp", "Mountain", "Forest"].filter((t) => battlefieldOf(state, me.controller).some((i) => cardData(db, i).typeLine.includes(t))).map((t) => `${t}walk`),
    },
  ],
});

defineCard("Yavimaya Dryad", {
  complete: true,
  triggered: [
    {
      label: "Arrive : une Forêt de ta bibliothèque arrive engagée sous le contrôle d'un joueur ciblé",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const lib = state.players[controller].library;
        choose(state, controller, "Yavimaya Dryad : chercher une carte Forêt ? (aucune = non)", lib.filter((i) => isForestCard(card(db, state, i))), 0, 1, "doDryad", { who: t.player });
        if (!lib.some((i) => isForestCard(card(db, state, i)))) shuffleLibrary(state, controller);
      },
    },
  ],
});
defineChoice("doDryad", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") {
    putOnto(db, state, iid, data.who as number);
    state.cards[iid].tapped = true;
    log(state, `${state.cards[iid].name} arrive engagé sous le contrôle de ${playerName(state, data.who as number)}.`);
  }
  shuffleLibrary(state, player);
});

defineCard("Seedguide Ash", {
  complete: true,
  triggered: [{ label: "Meurt : jusqu'à trois Forêts, engagées", event: "dies", fromGraveyard: true, condition: self, resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isForestCard, { to: "battlefield", tapped: true, max: 3, prompt: "Seedguide Ash : jusqu'à trois cartes Forêt." }) }],
});

own("Ezzaroot Channeler", {
  costReductions: [{ label: "Sorts de créature : {X} de moins (X = PV gagnés ce tour)", amount: (db, state, me, s) => (s.controller === me.controller && isCreature(cardData(db, s)) ? lifeGainedThisTurn(state, me.controller) : 0) }],
  activated: [{ label: "{T} : gagne 2 PV", cost: { tap: true }, resolve: ({ state, controller }) => gainLife(state, controller, 2) }],
});

defineCard("Treefolk Harbinger", {
  complete: true,
  triggered: [
    {
      label: "Arrive : un Sylvin ou une Forêt sur le dessus de ta bibliothèque",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bTreefolk\b/.test(c.typeLine) || isForestCard(c) || c.keywords.includes("Changeling"), { to: "library-top", reveal: true, prompt: "Treefolk Harbinger : une carte Sylvin ou Forêt ? (aucune = non)" }),
    },
  ],
});

own("Wickerbough Elder", {
  etb: { withCounters: { "-1/-1": 1 } },
  activated: [
    {
      label: "{G}, retirer un marqueur -1/-1 : détruire un artefact ou un enchantement",
      cost: { mana: "{G}", removeCounters: { kind: "-1/-1", n: 1 } },
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

own("Black Poplar Shaman", {
  activated: [
    {
      label: "{2}{B} : régénérer un Sylvin",
      cost: { mana: "{2}{B}" },
      targets: [{ kind: "creature", label: "Cible : un Sylvin", where: (state, db, iid) => isTreefolk(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.regen = (t.regen ?? 0) + 1;
      },
    },
  ],
});

own("Tree of Perdition", {
  activated: [
    {
      label: "{T} : échanger les PV d'un adversaire avec l'endurance de cette créature",
      cost: { tap: true },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, source, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player" || source?.zone !== "battlefield") return;
        const life = state.players[t.player].life;
        const tough = toughness(db, state, source);
        if (tough > life) gainLife(state, t.player, tough - life);
        else if (tough < life) loseLife(state, t.player, life - tough);
        // Si son total ne peut pas changer, l'échange n'a pas lieu.
        if (state.players[t.player].life !== tough) return;
        source.baseToughness = life;
        log(state, `${source.name} a maintenant une endurance de base de ${life}.`);
      },
    },
  ],
});

defineCard("Arboreal Grazer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : mettre un terrain de ta main en jeu, engagé",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => choose(state, controller, "Arboreal Grazer : mettre un terrain de ta main en jeu, engagé ? (aucun = non)", state.players[controller].hand.filter((i) => isLand(card(db, state, i))), 0, 1, "doGrazer"),
    },
  ],
});
defineChoice("doGrazer", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") {
    putOnto(db, state, iid, player);
    state.cards[iid].tapped = true;
  }
});

defineCard("Orchard Warden", {
  complete: true,
  triggered: [
    {
      label: "Un autre Sylvin arrive : gagne autant de PV que son endurance ?",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = entered(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c)) && isTreefolk(db, state, c);
      },
      resolve: ({ db, state, controller, event }) => {
        const c = entered(state, event.iid);
        if (!c) return;
        const n = c.zone === "battlefield" ? toughness(db, state, c) : printed(cardData(db, c).toughness);
        askYesNo(state, controller, `Orchard Warden : gagner ${n} PV ?`, "doWarden", { n });
      },
    },
  ],
});
defineChoice("doWarden", (_db, state, player, answer, data) => {
  if (answer.yes) gainLife(state, player, data.n as number);
});

defineCard("Heartwood Storyteller", {
  complete: true,
  triggered: [
    {
      label: "Sort non-créature lancé : les adversaires de ce joueur peuvent piocher",
      event: "cast",
      condition: (db, state, _me, e) => !!e.iid && !!state.cards[e.iid] && !isCreature(card(db, state, e.iid)),
      resolve: ({ state, event }) => {
        for (const o of opponents(state, event.player!)) askYesNo(state, o, "Heartwood Storyteller : piocher une carte ?", "doMayDraw", {});
      },
    },
  ],
});
defineChoice("doMayDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Leaf-Crowned Elder", {
  complete: true,
  triggered: [
    {
      label: "Parenté : regarder le dessus, le jouer gratuitement s'il partage un type",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top || !source) return;
        const c = card(db, state, top);
        const shares = ["Treefolk", "Shaman"].some((t) => isType(db, state, state.cards[top], t));
        if (!shares) return log(state, `${playerName(state, controller)} regarde le dessus de sa bibliothèque (Parenté).`);
        askYesNo(state, controller, `Parenté : révéler ${c.name} et la jouer sans payer son coût ?`, "doKinship", { iid: top });
      },
    },
  ],
});
defineChoice("doKinship", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.players[player].library[0] !== iid) return;
  log(state, `${playerName(state, player)} révèle ${state.cards[iid].name} (Parenté).`);
  castWithoutPaying(db, state, player, iid);
});

defineCard("Weatherseed Treefolk", {
  complete: true,
  triggered: [
    {
      label: "Meurt : revient dans la main de son propriétaire",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

own("Everbark Shaman", {
  activated: [
    {
      label: "{T}, exiler une carte Sylvin de ton cimetière : jusqu'à deux Forêts, engagées",
      cost: { tap: true, exileFromGraveyard: 1, exileFromGraveyardFilter: (db, state, i) => isTreefolk(db, state, i) },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isForestCard, { to: "battlefield", tapped: true, max: 2, prompt: "Everbark Shaman : jusqu'à deux cartes Forêt." }),
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Mind's Eye", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche : payer {1} pour piocher ?",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && opponents(state, me.controller).includes(e.player),
      resolve: ({ state, controller }) => askYesNo(state, controller, "Mind's Eye : payer {1} pour piocher une carte ?", "doMindsEye", {}),
    },
  ],
});
defineChoice("doMindsEye", (db, state, player, answer) => {
  if (answer.yes && autoPay(db, state, player, "{1}")) drawCards(state, player, 1);
});

defineCard("Brave the Sands", {
  complete: true, // le blocage supplémentaire est dans game/combat.ts (maxBlocks)
  statics: [{ label: "Vigilance", appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)), keywords: ["Vigilance"] }],
});

defineCard("Primal Rage", { complete: true, statics: [{ label: "Piétinement", appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)), keywords: ["Trample"] }] });

defineCard("Elemental Bond", {
  complete: true,
  triggered: [
    {
      label: "Une créature de force 3 ou plus arrive : piocher",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = entered(state, e.iid);
        return !!c && c.controller === me.controller && isCreature(cardData(db, c)) && power(db, state, c) >= 3;
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Jaws of Defeat", {
  complete: true,
  triggered: [
    {
      label: "Une créature arrive : un adversaire perd la différence force/endurance",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = entered(state, e.iid);
        return !!c && c.controller === me.controller && isCreature(cardData(db, c));
      },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets, event }) => {
        const c = entered(state, event.iid);
        const t = targets[0];
        if (!c || t?.kind !== "player") return;
        const n = c.zone === "battlefield" ? Math.abs(power(db, state, c) - toughness(db, state, c)) : Math.abs(printed(cardData(db, c).power) - printed(cardData(db, c).toughness));
        if (n) loseLife(state, t.player, n);
      },
    },
  ],
});

defineCard("Fruit of the First Tree", {
  complete: true,
  triggered: [
    {
      label: "La créature enchantée meurt : gagne X PV et pioche X cartes (X = son endurance)",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid),
      resolve: ({ db, state, controller, event }) => {
        if (!event.snapshot) return;
        const x = toughness(db, state, { ...event.snapshot, zone: "battlefield" } as CardInstance);
        if (x <= 0) return;
        gainLife(state, controller, x);
        drawCards(state, controller, x);
      },
    },
  ],
});

own("Assemble the Entmoot", {
  statics: [{ label: "Portée", appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)), keywords: ["Reach"] }],
  activated: [
    {
      label: "Sacrifier : trois jetons Sylvin X/X engagés (X = PV gagnés ce tour)",
      cost: { sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        const x = lifeGainedThisTurn(state, controller);
        for (const iid of make(state, controller, tokenDef("Treefolk", "Token Creature — Treefolk", x, x, ["G"]), 3)) {
          if (!state.cards[iid]) continue;
          state.cards[iid].tapped = true;
          addCounters(state, iid, "reach", 1);
        }
      },
    },
  ],
});

own("Weatherseed Totem", {
  activated: [becomeCreature("{2}{G}{G}{G} : créature Sylvin 5/3 avec le piétinement", "{2}{G}{G}{G}", { power: 5, toughness: 3, type: "Artifact Creature — Treefolk", keywords: ["Trample"], colors: ["G"], artifact: true })],
  triggered: [
    {
      label: "Mis au cimetière alors qu'il était une créature : revient en main",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !!e.snapshot?.animated,
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

defineCard("The Necrobloom", {
  complete: true, // le dragage des terrains du cimetière est dans ops.ts (drawCards)
  triggered: [
    {
      label: "Atterrissage : une Plante 0/1 (ou un Zombie 2/2 avec sept terrains de noms différents)",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const names = new Set(battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => cardData(db, i).name));
        make(state, controller, names.size >= 7 ? ZOMBIE : PLANT);
      },
    },
  ],
});
defineChoice("doDredge", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const rest = data.rest as number;
  const then = data.then as { key: string; data?: Record<string, unknown> } | null;
  const dredged = !!iid && state.cards[iid]?.zone === "graveyard";
  if (dredged) {
    const n = DREDGE[state.cards[iid!].name] ?? 2;
    mill(state, player, n);
    moveCard(state, iid!, "hand");
    log(state, `${playerName(state, player)} drague ${state.cards[iid!].name} (${n} cartes meulées) au lieu de piocher.`);
  } else state.players[player].dredgeSkip = true;
  const interrupted = drawCards(state, player, rest + (dredged ? 0 : 1), then ?? undefined);
  if (!interrupted && then) choiceHandler(then.key)?.(db, state, player, {}, then.data ?? {});
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Fortified Village", { complete: true, etb: { reveal: ["Forest", "Plains"] } });

own("Grim Backwoods", {
  activated: [
    {
      label: "{2}{B}{G}, {T}, sacrifier une créature : piocher",
      cost: { mana: "{2}{B}{G}", tap: true, sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

own("Rogue's Passage", {
  activated: [
    {
      label: "{4}, {T} : la créature ciblée ne peut pas être bloquée ce tour-ci",
      cost: { mana: "{4}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Unblockable");
      },
    },
  ],
});

defineCard("Witch's Cottage", {
  complete: true,
  etb: { untappedIf: (db, state, controller) => battlefieldOf(state, controller).filter((i) => cardData(db, i).typeLine.includes("Swamp") && i.enteredTurn !== state.turn).length >= 3 },
  triggered: [
    {
      label: "Arrive dégagé : une carte de créature de ton cimetière sur le dessus de ta bibliothèque",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      resolve: ({ db, state, controller }) => choose(state, controller, "Witch's Cottage : quelle créature remettre sur le dessus ? (aucune = non)", state.players[controller].graveyard.filter((i) => isCreature(card(db, state, i))), 0, 1, "doCottage"),
    },
  ],
});
defineChoice("doCottage", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library", "top");
});

own("Oran-Rief, the Vastwood", {
  activated: [
    {
      label: "{T} : un marqueur +1/+1 sur chaque créature verte arrivée ce tour-ci",
      cost: { tap: true },
      resolve: ({ db, state }) => {
        for (const iid of [...state.battlefield]) {
          const i = state.cards[iid];
          if (i.enteredTurn === state.turn && isCreature(cardData(db, i)) && cardData(db, i).colors.includes("G" as never)) addCounters(state, iid, "+1/+1", 1);
        }
      },
    },
  ],
});

/** « En arrivant, choisissez Élémental, Elfe, Peuple fée, Géant, Gobelin, Kithkin, Ondin ou Sylvin. » */
const REALMS = ["Elemental", "Elf", "Faerie", "Giant", "Goblin", "Kithkin", "Merfolk", "Treefolk"];
defineCard("Eclipsed Realms", {
  complete: true,
  triggered: [
    {
      label: "Choisir un type",
      event: "etb",
      condition: self,
      resolve: ({ state, source, controller }) => {
        if (source) ask(state, { kind: "chooseMode", player: controller, prompt: "Eclipsed Realms : quel type ?", modes: REALMS, key: "doRealms", data: { iid: source.iid } });
      },
    },
  ],
});
defineChoice("doRealms", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenType = REALMS[answer.mode ?? REALMS.length - 1];
  log(state, `${playerName(state, player)} choisit le type ${inst.chosenType} (Eclipsed Realms).`);
});

// ───────────────────────── Sorts ─────────────────────────

spell("Ent's Fury", {
  targets: [
    { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
    { kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" },
  ],
  summary: "Marqueur si force 4+, +1/+1, puis combat.",
  resolve: ({ db, state, targets }) => {
    const a = alive(state, targetCard(targets[0]));
    if (!a) return;
    if (power(db, state, a) >= 4) addCounters(state, a.iid, "+1/+1", 1);
    pump(state, a.iid, 1, 1);
    fight(db, state, a.iid, targetCard(targets[1]));
  },
});

spell("Wrap in Vigor", {
  targets: [],
  summary: "Régénère tes créatures.",
  resolve: ({ db, state, controller }) => {
    for (const c of creaturesOf(db, state, controller)) c.regen = (c.regen ?? 0) + 1;
  },
});

spell("Dig Up", {
  targets: [],
  summary: "Cherche un terrain de base (clivage : n'importe quelle carte).",
  alt: [
    {
      key: "cleave",
      label: "Clivage {1}{B}{B}{G} : chercher n'importe quelle carte",
      cost: "{1}{B}{B}{G}",
      targets: [],
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Dig Up : n'importe quelle carte." }),
    },
  ],
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isBasicLand, { to: "hand", reveal: true, prompt: "Dig Up : un terrain de base." }),
});

spell("Eerie Ultimatum", {
  targets: [],
  summary: "Renvoie des cartes de permanent de noms différents de ton cimetière.",
  resolve: ({ db, state, controller }) => {
    const options = state.players[controller].graveyard.filter((i) => isPermanentCard(card(db, state, i)));
    choose(state, controller, "Eerie Ultimatum : cartes de permanent à renvoyer (une seule par nom).", options, 0, options.length, "doUltimatum");
  },
});
defineChoice("doUltimatum", (db, state, player, answer) => {
  const names = new Set<string>();
  for (const iid of answer.iids ?? []) {
    const c = state.cards[iid];
    if (c?.zone !== "graveyard" || names.has(c.name)) continue;
    names.add(c.name);
    putOnto(db, state, iid, player);
  }
});

spell("Entish Restoration", {
  targets: [],
  summary: "Sacrifie un terrain, cherche deux ou trois terrains de base.",
  resolve: ({ db, state, controller }) => {
    const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
    if (lands.length) choose(state, controller, "Entish Restoration : quel terrain sacrifier ?", lands, 1, 1, "doRestoration");
    else restore(db, state, controller);
  },
});
function restore(db: CardDb, state: GameState, player: number) {
  searchBasics(db, state, player, creaturesOf(db, state, player).some((c) => power(db, state, c) >= 4) ? 3 : 2, "Entish Restoration");
}
defineChoice("doRestoration", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
  restore(db, state, player);
});

spell("Shared Roots", { targets: [], summary: "Un terrain de base, engagé.", resolve: ({ db, state, controller }) => searchBasics(db, state, controller, 1, "Shared Roots") });

spell("Tend the Sprigs", {
  targets: [],
  summary: "Un terrain de base engagé ; puis un jeton Sylvin 3/4 avec sept terrains et/ou Sylvins.",
  resolve: ({ db, state, controller }) =>
    searchLibrary(db, state, controller, isBasicLand, { to: "battlefield", tapped: true, prompt: "Tend the Sprigs : un terrain de base.", then: { key: "doSprigs", data: {} } }),
});
defineChoice("doSprigs", (db, state, player, answer) => {
  // Le terrain choisi arrive après ce choix s'il n'est pas encore en jeu.
  const pending = (answer.iids ?? []).filter((i) => state.cards[i]?.zone !== "battlefield").length;
  const n = battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)) || isTreefolk(db, state, i)).length + pending;
  if (n >= 7) make(state, player, TREEFOLK_REACH);
});

spell(
  "Reach of Branches",
  { targets: [], summary: "Un jeton Sylvin Chaman 2/5.", resolve: ({ state, controller }) => void make(state, controller, TREEFOLK_SHAMAN) },
  {
    triggered: [
      {
        label: "Une Forêt arrive : reprendre Reach of Branches du cimetière ?",
        event: "landfall",
        fromGraveyard: true,
        condition: (db, state, me, e) => me.zone === "graveyard" && e.player === me.owner && !!e.iid && !!state.cards[e.iid] && cardData(db, state.cards[e.iid]).typeLine.includes("Forest"),
        resolve: ({ state, source, controller }) => {
          if (source?.zone === "graveyard") askYesNo(state, controller, "Reprendre Reach of Branches en main ?", "doReach", { iid: source.iid });
        },
      },
    ],
  },
);
defineChoice("doReach", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (answer.yes && c?.zone === "graveyard") moveCard(state, c.iid, "hand");
});
