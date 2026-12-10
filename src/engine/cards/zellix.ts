// Cartes du deck « Zellix, Sanity Flayer » de Stéphane (ajout du 2026-12-10) : meule, vol de contrôle, réanimation.
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : mill() (événement « milled »), événement « lifeLost », cartes mises au cimetière ce tour-ci (Fraying Sanity),
//   Scion of Halaster (la première pioche de chaque tour d'un commandant-créature est remplacée), drawCards(…, then) ;
// - game.ts : contrôle « tant que » (controlSource : Mind Flayer, Sower of Temptation, Silumgar, Control Magic, Treachery),
//   événement « permanentUntapped » (Mesmeric Orb), dieux avec dévotion (Phenax), Necromancy (flash, nettoyage),
//   Dance of the Dead (ne se dégage pas), du mana de n'importe quel type pour Hostage Taker (Playable.anyMana),
//   effets retardés « prochain entretien » (Arcane Denial), force des sacrifiés (costPower, Altar of Dementia) ;
// - characteristics.ts : intimidation, couleurs ajoutées (Grave Betrayal).
import { isActive, isOpponent } from "../teams.ts";
import { lookupCard, type Card, type CardDb } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, defineKeywordAbility, type AltCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand, toughness } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, counterItem, planManaPayment } from "../game.ts";
import { addCounters, cardsToGraveyardThisTurn, createToken, destroy, drawCards, gainLife, lifeLostThisTurn, log, loseLife, mill, moveCard, opponents, playerName, random, sacrifice, shuffle, tokenDef, winGame } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, StackItem, Target } from "../types.ts";
import { alive, karoo, onHost, self, targetCard } from "./brago.ts";
import { choose, delay, orderCards, scry } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const HORROR = tokenDef("Horror", "Token Creature — Horror", 1, 1, ["B"]);
/** Face cachée : une créature Horreur 2/2 sans nom, sans couleur et sans capacités (Illithid Harvester). */
const FACE_DOWN: Card = {
  id: "facedown-horror",
  name: "Horror",
  manaCost: "",
  cmc: 0,
  typeLine: "Creature — Horror",
  oracleText: "",
  colors: [],
  colorIdentity: [],
  power: "2",
  toughness: "2",
  keywords: [],
  layout: "normal",
  legal: { commander: true, duel: true },
};

const isCreatureCard = (db: CardDb, state: GameState, iid: string) => !!state.cards[iid] && isCreature(cardData(db, state.cards[iid]));
const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const controlsType = (type: string) => (db: CardDb, state: GameState, ctrl: number) => battlefieldOf(state, ctrl).some((i) => cardData(db, i).typeLine.includes(type));
const creatureInGraveyard: TargetSpec["where"] = (state, db, iid) => isCreature(cardData(db, state.cards[iid]));

/** Le sort (pas une capacité) ciblé sur la pile. */
function targetSpell(state: GameState, t: Target | undefined): StackItem | undefined {
  const iid = targetCard(t);
  return iid ? state.stack.find((s) => s.iid === iid && !s.ability) : undefined;
}
const ANY_SPELL: TargetSpec = { kind: "spell", label: "Cible : un sort" };

/** Mène l'événement d'arrivée de la carte au bon contrôleur (la carte arrive d'abord chez son propriétaire). */
function fixEtbController(state: GameState, iid: string, player: number) {
  for (const e of state.events) if (e.kind === "etb" && e.iid === iid) e.player = player;
}

/**
 * Met une carte de n'importe quel cimetière sur le champ de bataille sous le contrôle de `player`.
 * Renvoie la carte, ou null si elle n'est plus au cimetière.
 */
export function reanimate(db: CardDb, state: GameState, iid: string | null | undefined, player: number, opts: { tapped?: boolean } = {}): CardInstance | null {
  if (!iid || state.cards[iid]?.zone !== "graveyard") return null;
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return null;
  inst.controller = player;
  fixEtbController(state, iid, player);
  applyEtbRules(db, state, iid, 0, opts.tapped);
  if (opts.tapped) inst.tapped = true;
  log(state, `${inst.name} arrive sur le champ de bataille sous le contrôle de ${playerName(state, player)}.`);
  return inst;
}

/** Prend le contrôle d'un permanent tant qu'une source reste en jeu (voir CardInstance.controlSource). */
export function takeControl(state: GameState, inst: CardInstance, player: number, sourceIid: string, opts: { aura?: boolean; whileControlled?: boolean } = {}) {
  if (inst.controller !== player) {
    inst.controller = player;
    inst.sick = true;
    log(state, `${playerName(state, player)} prend le contrôle de ${inst.name}.`);
  }
  inst.controlSource = { iid: sourceIid, player, ...opts };
}

/** Dévotion : symboles de mana de ces couleurs dans le coût des permanents du joueur. */
function devotion(db: CardDb, state: GameState, player: number, symbol: RegExp): number {
  return battlefieldOf(state, player).reduce((n, c) => n + ((c.copied?.manaCost ?? c.token?.manaCost ?? lookupCard(db, c.name)?.manaCost ?? "").match(symbol)?.length ?? 0), 0);
}

/** Pioche puis exécute `key` une fois toutes les pioches faites (une pioche peut être remplacée par Scion of Halaster). */
function drawThen(db: CardDb, state: GameState, player: number, n: number, key: string, data: Record<string, unknown> = {}) {
  const interrupted = drawCards(state, player, n, { key, data });
  if (!interrupted) choiceHandler(key)?.(db, state, player, {}, data);
}

/** « Enchant player » : se lance en ciblant un joueur, puis l'enchante. */
function playerAura(summary: string): SpellScript {
  return {
    targets: [{ kind: "player", label: "Cible : un joueur à enchanter" }],
    summary,
    resolve: ({ state, item, targets }) => {
      const t = targets[0];
      const aura = item.iid ? state.cards[item.iid] : undefined;
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "player") return;
      aura.enchantedPlayer = t.player;
      log(state, `${aura.name} enchante ${playerName(state, t.player)}.`);
    },
  };
}

// ───────────────────────── Scion of Halaster et Zellix ─────────────────────────

defineCard("Scion of Halaster", { complete: true }); // le remplacement de pioche est dans le moteur (ops.drawCards)

defineChoice("scionDraw", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  if (pick && state.cards[pick]?.zone === "library") {
    moveCard(state, pick, "graveyard");
    log(state, `${playerName(state, player)} met ${state.cards[pick].name} au cimetière (Scion of Halaster), puis pioche.`);
  }
  const then = data.then as { key: string; data?: Record<string, unknown> } | null;
  const interrupted = drawCards(state, player, 1 + ((data.rest as number) ?? 0), then ?? undefined);
  if (!interrupted && then) choiceHandler(then.key)?.(db, state, player, {}, then.data ?? {});
});

defineCard("Zellix, Sanity Flayer", {
  complete: true, // « Choisir un Arrière-plan » : le second commandant se choisit à la construction du deck
  triggered: [
    {
      label: "Un joueur meule une ou plusieurs créatures : créer un Horreur 1/1 noir",
      event: "milled",
      condition: (db, state, _me, e) => !!e.iids?.some((i) => isCreatureCard(db, state, i)),
      resolve: ({ state, controller }) => void createToken(state, controller, HORROR, 1),
    },
  ],
  activated: [
    {
      label: "{1}, {T} : un joueur meule trois cartes",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") mill(state, t.player, 3);
      },
    },
  ],
});

// ───────────────────────── Meule ─────────────────────────

defineCard("Hedron Crab", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : un joueur meule trois cartes",
      event: "landfall",
      condition: yourLandfall,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") mill(state, t.player, 3);
      },
    },
  ],
});

defineCard("Ruin Crab", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : chaque adversaire meule trois cartes",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) mill(state, o, 3);
      },
    },
  ],
});

defineCard("Maddening Cacophony", {
  complete: true,
  spell: {
    targets: [],
    summary: "Chaque adversaire meule huit cartes. Avec le kicker {3}{U} : la moitié de sa bibliothèque, arrondie au supérieur.",
    alt: [{ key: "kicked", label: "Avec kicker {3}{U}", cost: "{4}{U}{U}", targets: [] } satisfies AltCost],
    resolve: ({ state, item, controller }) => {
      const kicked = !!item.iid && state.cards[item.iid]?.castMode === "kicked";
      for (const o of opponents(state, controller)) mill(state, o, kicked ? Math.ceil(state.players[o].library.length / 2) : 8);
    },
  },
});

defineCard("Traumatize", {
  complete: true,
  spell: {
    targets: [{ kind: "player", label: "Cible : un joueur" }],
    summary: "Un joueur meule la moitié de sa bibliothèque, arrondie à l'inférieur.",
    resolve: ({ state, targets }) => {
      const t = targets[0];
      if (t?.kind === "player") mill(state, t.player, Math.floor(state.players[t.player].library.length / 2));
    },
  },
});

defineCard("Mesmeric Orb", {
  complete: true,
  triggered: [
    {
      label: "Un permanent se dégage : son contrôleur meule une carte",
      event: "permanentUntapped",
      condition: (_db, _s, _me, e) => e.player !== undefined,
      resolve: ({ state, event }) => {
        if (event.player !== undefined && !state.players[event.player]?.lost) mill(state, event.player, 1);
      },
    },
  ],
});

defineCard("Mindcrank", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire perd des PV : il meule autant de cartes",
      event: "lifeLost",
      condition: (_db, state, me, e) => e.player !== undefined && (e.amount ?? 0) > 0 && isOpponent(state, me.controller, e.player),
      resolve: ({ state, event }) => {
        if (event.player !== undefined && !state.players[event.player]?.lost) mill(state, event.player, event.amount ?? 0);
      },
    },
  ],
});

defineCard("Fraying Sanity", {
  complete: true,
  spell: playerAura("Aura (enchanter un joueur)"),
  triggered: [
    {
      label: "Début de chaque étape de fin : le joueur enchanté meule autant de cartes que de cartes mises dans son cimetière ce tour-ci",
      event: "endStep",
      condition: (_db, _s, me) => me.enchantedPlayer !== undefined,
      resolve: ({ state, source }) => {
        const p = source?.enchantedPlayer;
        if (p === undefined || state.players[p]?.lost) return;
        mill(state, p, cardsToGraveyardThisTurn(state, p));
      },
    },
  ],
});

/** Deux cartes non-terrain qui partagent une couleur. */
const shareColor = (db: CardDb, state: GameState, iids: string[]) => {
  if (iids.length < 2) return false;
  const [a, b] = iids.slice(0, 2).map((i) => cardData(db, state.cards[i]));
  return !isLand(a) && !isLand(b) && a.colors.some((c) => b.colors.includes(c));
};

defineCard("Sphinx's Tutelage", {
  complete: true,
  triggered: [
    {
      label: "Tu piocher une carte : un adversaire meule deux cartes (on recommence si deux cartes non-terrain partagent une couleur)",
      event: "draw",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (let guard = 0; guard < 100; guard++) {
          const milled = mill(state, t.player, 2);
          if (!shareColor(db, state, milled)) break;
          log(state, "Sphinx's Tutelage : deux cartes non-terrain partagent une couleur, on recommence.");
        }
      },
    },
  ],
  activated: [
    {
      label: "{5}{U} : piocher une carte, puis défausser une carte",
      cost: { mana: "{5}{U}" },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        ask(state, { kind: "discard", player: controller, count: 1 });
      },
    },
  ],
});

defineCard("Psychic Corrosion", {
  complete: true,
  triggered: [
    {
      label: "Tu piochez une carte : chaque adversaire meule deux cartes",
      event: "draw",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) mill(state, o, 2);
      },
    },
  ],
});

defineCard("Altar of Dementia", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : un joueur meule autant de cartes que sa force",
      cost: { sacrifice: { n: 1, label: "une créature", filter: (db, _s, inst) => isCreature(cardData(db, inst)) } },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets, item }) => {
        const t = targets[0];
        const n = ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0;
        if (t?.kind === "player") mill(state, t.player, Math.max(0, n));
      },
    },
  ],
});

defineCard("Phenax, God of Deception", {
  complete: true, // « n'est pas une créature » sous sept de dévotion : dans le moteur (updatePainter)
  statics: [
    {
      label: "Tes créatures ont « {T} : un joueur meule X cartes, X étant l'endurance de cette créature »",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      activated: [
        {
          label: "{T} : un joueur meule X cartes (X = l'endurance de cette créature)",
          cost: { tap: true },
          targets: [{ kind: "player", label: "Cible : un joueur" }],
          resolve: ({ db, state, targets, source }) => {
            const t = targets[0];
            if (t?.kind === "player" && source) mill(state, t.player, Math.max(0, toughness(db, state, source)));
          },
        },
      ],
    },
  ],
});

defineCard("Geth, Lord of the Vault", {
  complete: true, // intimidation : dans le moteur (canBlock)
  activated: [
    {
      label: "{X}{B} : reprendre un artefact ou une créature de valeur de mana X du cimetière d'un adversaire (engagé) ; il meule X cartes",
      cost: { mana: "{X}{B}" },
      targets: [
        {
          kind: "graveyardCard",
          label: "Cible : un artefact ou une créature dans le cimetière d'un adversaire",
          where: (state, db, iid, src) => {
            const c = state.cards[iid];
            const me = src ? state.cards[src] : undefined;
            const card = cardData(db, c);
            return !!me && isOpponent(state, me.controller, c.owner) && (isArtifact(card) || isCreature(card));
          },
        },
      ],
      checkTargets: (db, state, _inst, targets, x) => {
        const iid = targetCard(targets[0]);
        return iid && cardData(db, state.cards[iid]).cmc === x ? null : "La valeur de mana de la carte doit être égale à X.";
      },
      resolve: ({ db, state, controller, targets, x }) => {
        const iid = targetCard(targets[0]);
        const inst = iid ? state.cards[iid] : undefined;
        if (!inst || inst.zone !== "graveyard" || cardData(db, inst).cmc !== x) return;
        const owner = inst.owner;
        reanimate(db, state, iid, controller, { tapped: true });
        mill(state, owner, x);
      },
    },
  ],
});

// ───────────────────────── Vol de contrôle ─────────────────────────

defineCard("Mind Flayer", {
  complete: true,
  triggered: [
    {
      label: "Domination : prendre le contrôle d'une créature tant que tu contrôles Mind Flayer",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && source?.zone === "battlefield" && source.controller === controller) takeControl(state, t, controller, source.iid, { whileControlled: true });
      },
    },
  ],
});

defineCard("Sower of Temptation", {
  complete: true,
  triggered: [
    {
      label: "Arrive : prendre le contrôle d'une créature tant que Sower of Temptation reste en jeu",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && source?.zone === "battlefield") takeControl(state, t, controller, source.iid);
      },
    },
  ],
});

defineCard("Dragonlord Silumgar", {
  complete: true,
  triggered: [
    {
      label: "Arrive : prendre le contrôle d'une créature ou d'un planeswalker tant que tu contrôles Dragonlord Silumgar",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && source?.zone === "battlefield" && source.controller === controller) takeControl(state, t, controller, source.iid, { whileControlled: true });
      },
    },
  ],
});

/** Aura « Vous contrôlez la créature enchantée ». */
function controlAura(summary: string): SpellScript {
  return {
    targets: [{ kind: "creature", label: "Cible : une créature à enchanter" }],
    summary,
    resolve: ({ state, item }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const host = alive(state, targetCard(item.targets[0]));
      if (aura?.zone !== "battlefield" || !host) return;
      aura.attachedTo = host.iid;
      takeControl(state, host, aura.controller, aura.iid, { aura: true });
      log(state, `${aura.name} enchante ${host.name}.`);
    },
  };
}

defineCard("Control Magic", { complete: true, spell: controlAura("Aura : tu contrôles la créature enchantée.") });

defineCard("Treachery", {
  complete: true,
  spell: controlAura("Aura : tu contrôles la créature enchantée. À l'arrivée, dégage jusqu'à cinq terrains."),
  triggered: [
    {
      label: "Arrive : dégager jusqu'à cinq terrains",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = battlefieldOf(state, controller).filter((i) => i.tapped && isLand(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Treachery : dégage jusqu'à cinq terrains.", lands, 0, 5, "treacheryUntap");
      },
    },
  ],
});
defineChoice("treacheryUntap", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "battlefield") state.cards[iid].tapped = false;
  log(state, `${playerName(state, player)} dégage ${(answer.iids ?? []).length} terrain(s) (Treachery).`);
});

defineCard("Hostage Taker", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exiler une autre créature ou un autre artefact jusqu'à ce que Hostage Taker parte ; tu peux lancer cette carte",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifactOrCreature", label: "Cible : une autre créature ou un autre artefact", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        // Si Hostage Taker a déjà quitté le champ de bataille, la carte n'est pas exilée du tout (610.3c).
        if (!t || source?.zone !== "battlefield") return;
        moveCard(state, t.iid, "exile");
        const after = state.cards[t.iid];
        if (!after || after.zone !== "exile") return;
        after.exiledBy = source.iid;
        after.playable = { player: controller, anyMana: true };
        log(state, `${after.name} est exilé jusqu'à ce que Hostage Taker parte ; ${playerName(state, controller)} peut le lancer (mana de n'importe quel type).`);
      },
    },
  ],
});

// ───────────────────────── Réanimation ─────────────────────────

const creatureCardInYard = (label = "Cible : une carte de créature dans un cimetière"): TargetSpec => ({ kind: "graveyardCard", label, where: creatureInGraveyard });

defineCard("Reanimate", {
  complete: true,
  spell: {
    targets: [creatureCardInYard()],
    summary: "Une carte de créature d'un cimetière arrive sous ton contrôle ; tu perds autant de PV que sa valeur de mana.",
    resolve: ({ db, state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      if (!iid || state.cards[iid]?.zone !== "graveyard") return;
      const mv = cardData(db, state.cards[iid]).cmc;
      reanimate(db, state, iid, controller);
      loseLife(state, controller, mv);
      log(state, `${playerName(state, controller)} perd ${mv} PV (Reanimate).`);
    },
  },
});

defineCard("Beacon of Unrest", {
  complete: true,
  spell: {
    targets: [{ kind: "graveyardCard", label: "Cible : un artefact ou une créature dans un cimetière", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) || isCreature(cardData(db, state.cards[iid])) }],
    summary: "Un artefact ou une créature d'un cimetière arrive sous ton contrôle. Beacon of Unrest est mélangé dans la bibliothèque de son propriétaire.",
    resolve: ({ db, state, controller, targets, item }) => {
      reanimate(db, state, targetCard(targets[0]), controller);
      const me = item.iid ? state.cards[item.iid] : undefined;
      if (me && me.zone === "stack") {
        const owner = me.owner;
        moveCard(state, me.iid, "library");
        shuffle(state, state.players[owner].library);
        log(state, `Beacon of Unrest est mélangé dans la bibliothèque de ${playerName(state, owner)}.`);
      }
    },
  },
});

defineCard("Rise of the Dark Realms", {
  complete: true,
  spell: {
    targets: [],
    summary: "Toutes les cartes de créature de tous les cimetières arrivent sous ton contrôle.",
    resolve: ({ db, state, controller }) => {
      const all = state.players.flatMap((p) => p.graveyard).filter((i) => isCreatureCard(db, state, i));
      for (const iid of all) reanimate(db, state, iid, controller);
    },
  },
});

defineCard("Necromantic Selection", {
  complete: true,
  spell: {
    targets: [],
    summary: "Détruit toutes les créatures, puis une carte de créature ainsi mise au cimetière arrive sous ton contrôle (Zombie noir en plus). Exilé.",
    resolve: ({ db, state, controller, item }) => {
      const dead: string[] = [];
      for (const iid of [...state.battlefield]) {
        const c = state.cards[iid];
        if (!c || !isCreature(cardData(db, c))) continue;
        const token = c.isToken;
        if (destroy(state, db, iid) && !token && state.cards[iid]?.zone === "graveyard") dead.push(iid);
      }
      // Exilé (même si le choix est encore en attente).
      const me = item.iid ? state.cards[item.iid] : undefined;
      if (me && me.zone === "stack") moveCard(state, me.iid, "exile");
      choose(state, controller, "Necromantic Selection : quelle carte de créature détruite revient sous ton contrôle ?", dead, 1, 1, "necroSelection");
    },
  },
});
defineChoice("necroSelection", (db, state, player, answer) => {
  const c = reanimate(db, state, answer.iids?.[0], player);
  if (c) makeZombie(c);
});

/** Un Zombie noir en plus de ses autres couleurs et types. */
function makeZombie(inst: CardInstance) {
  inst.extraTypes = [...new Set([...(inst.extraTypes ?? []), "Zombie"])];
  inst.extraColors = [...new Set([...(inst.extraColors ?? []), "B"])];
}

defineCard("Sepulchral Primordial", {
  complete: true, // intimidation : dans le moteur (canBlock)
  triggered: [
    {
      label: "Arrive : pour chaque adversaire, tu peux reprendre une carte de créature de son cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => sepulchralNext(db, state, controller, opponents(state, controller)),
    },
  ],
});
function sepulchralNext(db: CardDb, state: GameState, player: number, left: number[]) {
  const [opp, ...rest] = left;
  if (opp === undefined) return;
  const options = state.players[opp].graveyard.filter((i) => isCreatureCard(db, state, i));
  if (!options.length) return sepulchralNext(db, state, player, rest);
  choose(state, player, `Sepulchral Primordial : jusqu'à une carte de créature du cimetière de ${playerName(state, opp)} arrive sous ton contrôle.`, options, 0, 1, "sepulchralPick", { rest });
}
defineChoice("sepulchralPick", (db, state, player, answer, data) => {
  reanimate(db, state, answer.iids?.[0], player);
  sepulchralNext(db, state, player, (data.rest as number[]) ?? []);
});

defineCard("Ancient Brass Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : lancer un d20, puis reprendre des créatures de valeur de mana totale au plus égale au résultat",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const roll = Math.floor(random(state) * 20) + 1;
        log(state, `${playerName(state, controller)} lance un d20 : ${roll}.`);
        brassPick(db, state, controller, roll, []);
      },
    },
  ],
});
function brassPick(db: CardDb, state: GameState, player: number, left: number, picked: string[]) {
  const options = state.players
    .flatMap((p) => p.graveyard)
    .filter((i) => isCreatureCard(db, state, i) && !picked.includes(i) && cardData(db, state.cards[i]).cmc <= left);
  if (!options.length) return brassFinish(db, state, player, picked);
  choose(state, player, `Ancient Brass Dragon : une carte de créature de plus (valeur de mana ${left} ou moins) ? Passe pour terminer.`, options, 0, 1, "brassPick", { left, picked });
}
function brassFinish(db: CardDb, state: GameState, player: number, picked: string[]) {
  for (const iid of picked) reanimate(db, state, iid, player);
}
defineChoice("brassPick", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  const picked = (data.picked as string[]) ?? [];
  if (!pick || !state.cards[pick]) return brassFinish(db, state, player, picked);
  brassPick(db, state, player, (data.left as number) - cardData(db, state.cards[pick]).cmc, [...picked, pick]);
});

defineCard("Puppeteer Clique", {
  complete: true,
  triggered: [
    {
      label: "Arrive : reprendre une créature du cimetière d'un adversaire (célérité) ; elle est exilée au début de ta prochaine étape de fin",
      event: "etb",
      condition: self,
      targets: [
        {
          kind: "graveyardCard",
          label: "Cible : une carte de créature dans le cimetière d'un adversaire",
          where: (state, db, iid, src) => !!src && !!state.cards[src] && isOpponent(state, state.cards[src].controller, state.cards[iid].owner) && isCreature(cardData(db, state.cards[iid])),
        },
      ],
      resolve: ({ db, state, controller, targets }) => {
        const c = reanimate(db, state, targetCard(targets[0]), controller);
        if (!c) return;
        c.grants.push("Haste");
        delay(state, "cliqueExile", controller, { iid: c.iid });
      },
    },
    {
      label: "Persistance : revient avec un marqueur -1/-1 si elle n'en avait pas",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !((e.snapshot?.counters["-1/-1"] ?? 0) > 0) && !e.snapshot?.isToken,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        const inst = iid ? state.cards[iid] : undefined;
        if (!iid || inst?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const back = state.cards[iid];
        if (back?.zone !== "battlefield") return;
        fixEtbController(state, iid, back.owner);
        applyEtbRules(db, state, iid, 0);
        addCounters(state, iid, "-1/-1", 1);
        log(state, `${back.name} revient avec un marqueur -1/-1 (persistance).`);
      },
    },
  ],
});
defineChoice("cliqueExile", (_db, state, player, _answer, data) => {
  // « Au début de ta prochaine étape de fin » : si ce n'est pas encore ton tour, on attend le suivant.
  if (!isActive(state, player)) return delay(state, "cliqueExile", player, data);
  const c = alive(state, data.iid as string);
  if (!c) return;
  moveCard(state, c.iid, "exile");
  log(state, `${c.name} est exilé (Puppeteer Clique).`);
});

defineCard("Grave Betrayal", {
  complete: true,
  triggered: [
    {
      label: "Une créature que tu ne contrôles pas meurt : elle revient sous ton contrôle au début de la prochaine étape de fin",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && !e.snapshot.isToken && isCreature(cardData(db, e.snapshot)) && e.snapshot.controller !== me.controller,
      resolve: ({ controller, state, event }) => {
        if (event.iid) delay(state, "graveBetrayal", controller, { iid: event.iid });
      },
    },
  ],
});
defineChoice("graveBetrayal", (db, state, player, _answer, data) => {
  const c = reanimate(db, state, data.iid as string, player);
  if (!c) return;
  addCounters(state, c.iid, "+1/+1", 1);
  makeZombie(c);
});

// Auras de réanimation : Animate Dead, Dance of the Dead, Necromancy.
function reanimationAura(name: string, opts: { tapped?: boolean }): SpellScript {
  return {
    targets: [creatureCardInYard("Cible : une carte de créature dans un cimetière")],
    summary: `Aura : ${name} ramène la créature au cimetière sous ton contrôle et l'enchante ; elle est sacrifiée quand l'aura part.`,
    resolve: ({ db, state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      if (aura?.zone !== "battlefield") return;
      const c = reanimate(db, state, targetCard(targets[0]), aura.controller, opts);
      if (c) aura.attachedTo = c.iid;
    },
  };
}
/** Quand l'aura part, le contrôleur de la créature la sacrifie. */
const sacrificeHostOnLeave: TriggeredAbility = {
  label: "En partant : le contrôleur de la créature enchantée la sacrifie",
  event: "leaves",
  condition: self,
  fromGraveyard: true,
  resolve: ({ state, event }) => {
    const host = alive(state, event.snapshot?.attachedTo);
    if (host) sacrifice(state, host.iid);
  },
};

defineCard("Animate Dead", {
  complete: true,
  spell: reanimationAura("Animate Dead", {}), // « Enchanted creature gets -1/-0. » : reconnu par le compilateur
  triggered: [sacrificeHostOnLeave],
});

defineCard("Dance of the Dead", {
  complete: true, // ne se dégage pas : dans le moteur (étape de dégagement)
  spell: reanimationAura("Dance of the Dead", { tapped: true }),
  statics: [{ label: "La créature enchantée a +1/+1", appliesTo: onHost, power: 1, toughness: 1 }],
  triggered: [
    sacrificeHostOnLeave,
    {
      label: "Entretien du contrôleur de la créature enchantée : il peut payer {1}{B} pour la dégager",
      event: "upkeep",
      condition: (_db, state, me, e) => !!me.attachedTo && state.cards[me.attachedTo]?.controller === e.player,
      resolve: ({ db, state, source }) => {
        const host = alive(state, source?.attachedTo);
        if (!host || !host.tapped) return;
        if (!planManaPayment(db, state, host.controller, "{1}{B}", 0)) return;
        askYesNo(state, host.controller, `Dance of the Dead : payer {1}{B} pour dégager ${host.name} ?`, "danceUntap", { iid: host.iid });
      },
    },
  ],
});
defineChoice("danceUntap", (db, state, player, answer, data) => {
  const host = alive(state, data.iid as string);
  if (!answer.yes || !host || !autoPay(db, state, player, "{1}{B}")) return;
  host.tapped = false;
  log(state, `${playerName(state, player)} paie {1}{B} : ${host.name} se dégage.`);
});

defineCard("Necromancy", {
  complete: true, // flash : dans le moteur (hasFlash) ; « sacrifiée au nettoyage » : dans le moteur (sacrificeAtCleanup)
  triggered: [
    {
      label: "Arrive : devient une Aura, ramène une carte de créature d'un cimetière sous ton contrôle et l'enchante",
      event: "etb",
      condition: self,
      targets: [creatureCardInYard()],
      resolve: ({ db, state, controller, source, targets }) => {
        if (source?.zone !== "battlefield") return;
        // Lancé à un moment où l'on n'aurait pas pu lancer un rituel : son contrôleur la sacrifie au début du prochain nettoyage.
        if (source.offTiming) source.sacrificeAtCleanup = true;
        const c = reanimate(db, state, targetCard(targets[0]), controller);
        source.extraTypes = [...new Set([...(source.extraTypes ?? []), "Aura"])];
        if (c) source.attachedTo = c.iid;
      },
    },
    sacrificeHostOnLeave,
  ],
});

// ───────────────────────── Tuteurs et cartes de jeu ─────────────────────────

defineCard("Thassa's Oracle", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regarder les X cartes du dessus (X = dévotion au bleu) ; si X ≥ cartes de la bibliothèque, tu gagnes la partie",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = devotion(db, state, controller, /\{[^}]*U[^}]*\}/g);
        const lib = state.players[controller].library;
        const top = lib.slice(0, x);
        log(state, `Thassa's Oracle : dévotion au bleu = ${x}, bibliothèque = ${lib.length} carte(s).`);
        if (top.length) choose(state, controller, `Thassa's Oracle : mets jusqu'à une carte parmi les ${top.length} du dessus sur le dessus ; les autres vont au-dessous, dans un ordre aléatoire.`, top, 0, 1, "oracleTop", { top });
        else arrangeOracle(state, controller, [], []);
        if (x >= lib.length) winGame(state, controller, "Thassa's Oracle");
      },
    },
  ],
});
function arrangeOracle(state: GameState, player: number, top: string[], chosen: string[]) {
  const p = state.players[player];
  const rest = top.filter((i) => !chosen.includes(i) && p.library.includes(i));
  shuffle(state, rest);
  for (const iid of rest) p.library.splice(p.library.indexOf(iid), 1);
  p.library.push(...rest);
  for (const iid of [...chosen].reverse()) if (p.library.includes(iid)) p.library.unshift(...p.library.splice(p.library.indexOf(iid), 1));
}
defineChoice("oracleTop", (_db, state, player, answer, data) => arrangeOracle(state, player, (data.top as string[]) ?? [], answer.iids ?? []));

function pactStep(state: GameState, player: number, seen: string[]) {
  const top = state.players[player].library[0];
  if (!top) return;
  const name = state.cards[top].name;
  moveCard(state, top, "exile");
  log(state, `${playerName(state, player)} exile ${name} (Tainted Pact).`);
  if (seen.includes(name)) {
    log(state, "Tainted Pact : deux cartes de même nom sont exilées, on s'arrête.");
    return;
  }
  askYesNo(state, player, `Tainted Pact : mettre ${name} dans ta main ? Sinon, on continue.`, "taintedPact", { iid: top, seen: [...seen, name] });
}
defineChoice("taintedPact", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "exile") {
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} met ${state.cards[iid].name} dans sa main (Tainted Pact).`);
    return;
  }
  pactStep(state, player, (data.seen as string[]) ?? []);
});
defineCard("Tainted Pact", {
  complete: true,
  spell: { targets: [], summary: "Exile la carte du dessus ; tu peux la mettre dans ta main sauf si elle porte le même nom qu'une autre carte ainsi exilée. Recommence jusqu'à en prendre une ou à exiler deux cartes de même nom.", resolve: ({ state, controller }) => pactStep(state, controller, []) },
});

defineCard("Demonic Consultation", {
  complete: true,
  spell: {
    targets: [],
    summary: "Choisis un nom de carte. Exile les six cartes du dessus, puis révèle des cartes jusqu'à ce nom : elle va dans ta main, les autres révélées sont exilées.",
    resolve: ({ state, controller }) => {
      const names = [...new Set(Object.values(state.cards).filter((c) => !c.isToken && c.zone !== "stack").map((c) => c.name))].sort((a, b) => a.localeCompare(b));
      ask(state, { kind: "chooseMode", player: controller, prompt: "Demonic Consultation : quel nom de carte ?", modes: names, key: "consultName", data: { names } });
    },
  },
});
defineChoice("consultName", (_db, state, player, answer, data) => {
  const name = (data.names as string[])[answer.mode ?? 0];
  const p = state.players[player];
  log(state, `${p.name} nomme ${name} (Demonic Consultation).`);
  for (const iid of p.library.slice(0, 6)) moveCard(state, iid, "exile");
  let found: string | null = null;
  const exiled: string[] = [];
  while (p.library.length) {
    const iid = p.library[0];
    if (state.cards[iid].name === name) {
      found = iid;
      break;
    }
    exiled.push(iid);
    moveCard(state, iid, "exile");
  }
  if (found) {
    moveCard(state, found, "hand");
    log(state, `${p.name} prend ${name} dans sa main ; ${exiled.length + 6} carte(s) exilée(s).`);
  } else log(state, `${name} n'est pas dans la bibliothèque de ${p.name} : toute sa bibliothèque est exilée.`);
});

defineCard("Vampiric Tutor", {
  complete: true,
  spell: {
    targets: [],
    summary: "Cherche une carte, mélange et la met sur le dessus de ta bibliothèque. Tu perds 2 PV.",
    resolve: ({ db, state, controller }) => {
      searchLibrary(db, state, controller, () => true, { to: "library-top", prompt: "Vampiric Tutor : choisis une carte à mettre sur le dessus." });
      loseLife(state, controller, 2);
    },
  },
});

// ───────────────────────── Pioche ─────────────────────────

defineCard("Brainstorm", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pioche trois cartes, puis mets deux cartes de ta main sur le dessus de ta bibliothèque, dans l'ordre de ton choix.",
    resolve: ({ db, state, controller }) => drawThen(db, state, controller, 3, "brainstormPut"),
  },
});
defineChoice("brainstormPut", (_db, state, player) => {
  const hand = state.players[player].hand;
  choose(state, player, "Brainstorm : choisis deux cartes de ta main à mettre sur le dessus de ta bibliothèque.", [...hand], Math.min(2, hand.length), Math.min(2, hand.length), "brainstormBack");
});
defineChoice("brainstormBack", (_db, state, player, answer) => {
  const chosen = answer.iids ?? [];
  for (const iid of chosen) moveCard(state, iid, "library", "top");
  log(state, `${playerName(state, player)} remet ${chosen.length} carte(s) sur sa bibliothèque.`);
  orderCards(state, player, chosen, "top");
});

defineCard("Ponder", {
  complete: true,
  spell: {
    targets: [],
    summary: "Regarde les trois cartes du dessus, remets-les dans l'ordre de ton choix. Tu peux mélanger. Pioche une carte.",
    resolve: ({ state, controller }) => {
      const top = state.players[controller].library.slice(0, 3);
      askYesNo(state, controller, "Ponder : mélanger ta bibliothèque ? (sinon tu ranges les trois cartes du dessus)", "ponderShuffle", { top });
    },
  },
});
defineChoice("ponderShuffle", (_db, state, player, answer, data) => {
  if (answer.yes) {
    shuffle(state, state.players[player].library);
    log(state, `${playerName(state, player)} mélange sa bibliothèque.`);
    drawCards(state, player, 1);
    return;
  }
  const top = ((data.top as string[]) ?? []).filter((i) => state.players[player].library.includes(i));
  // Le rangement se fait carte par carte ; la pioche vient ensuite.
  orderCards(state, player, top, "top", { draw: 1 });
});

defineCard("Night's Whisper", {
  complete: true,
  spell: {
    targets: [],
    summary: "Tu piochez deux cartes et perds 2 PV.",
    resolve: ({ state, controller }) => {
      drawCards(state, controller, 2);
      loseLife(state, controller, 2);
    },
  },
});

defineCard("Fact or Fiction", {
  complete: true,
  spell: {
    targets: [],
    summary: "Révèle les cinq cartes du dessus. Un adversaire les sépare en deux piles ; tu en prends une dans ta main, l'autre va au cimetière.",
    resolve: ({ state, controller }) => {
      const top = state.players[controller].library.slice(0, 5);
      if (!top.length) return;
      log(state, `${playerName(state, controller)} révèle : ${top.map((i) => state.cards[i].name).join(", ")}.`);
      const opps = opponents(state, controller);
      if (!opps.length) return;
      if (opps.length === 1) return fofSplit(state, opps[0], controller, top);
      ask(state, { kind: "chooseMode", player: controller, prompt: "Fact or Fiction : quel adversaire sépare les cartes ?", modes: opps.map((o) => playerName(state, o)), key: "fofOpponent", data: { opps, top } });
    },
  },
});
function fofSplit(state: GameState, opponent: number, caster: number, top: string[]) {
  choose(state, opponent, "Fact or Fiction : choisis les cartes de la première pile (les autres forment la seconde).", top, 0, top.length, "fofSplit", { top, caster });
}
defineChoice("fofOpponent", (_db, state, player, answer, data) => fofSplit(state, (data.opps as number[])[answer.mode ?? 0], player, data.top as string[]));
defineChoice("fofSplit", (_db, state, _player, answer, data) => {
  const a = answer.iids ?? [];
  const b = (data.top as string[]).filter((i) => !a.includes(i));
  const names = (l: string[]) => (l.length ? l.map((i) => state.cards[i]?.name).join(", ") : "aucune carte");
  const caster = data.caster as number;
  ask(state, { kind: "chooseMode", player: caster, prompt: "Fact or Fiction : quelle pile prends-tu dans ta main ? L'autre va au cimetière.", modes: [`Pile 1 : ${names(a)}`, `Pile 2 : ${names(b)}`], key: "fofPick", data: { a, b } });
});
defineChoice("fofPick", (_db, state, player, answer, data) => {
  const [hand, yard] = answer.mode === 1 ? [data.b as string[], data.a as string[]] : [data.a as string[], data.b as string[]];
  for (const iid of hand) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "hand");
  for (const iid of yard) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} prend ${hand.length} carte(s) dans sa main ; ${yard.length} vont au cimetière.`);
});

// ───────────────────────── Contresorts et retraits ─────────────────────────

defineCard("Counterspell", {
  complete: true,
  spell: {
    targets: [ANY_SPELL],
    summary: "Contrecarre un sort.",
    resolve: ({ db, state, targets }) => {
      const item = targetSpell(state, targets[0]);
      if (item) counterItem(db, state, item);
    },
  },
});

defineCard("Arcane Denial", {
  complete: true,
  spell: {
    targets: [ANY_SPELL],
    summary: "Contrecarre un sort. Son contrôleur peut piocher jusqu'à deux cartes au début du prochain entretien ; tu piocheras une carte.",
    resolve: ({ db, state, controller, targets }) => {
      const item = targetSpell(state, targets[0]);
      if (!item) return;
      const victim = item.controller;
      counterItem(db, state, item);
      (state.upkeepDelayed ??= []).push({ key: "arcaneDenialOpp", controller: victim, data: {} });
      (state.upkeepDelayed ??= []).push({ key: "arcaneDenialSelf", controller, data: {} });
    },
  },
});
defineChoice("arcaneDenialOpp", (_db, state, player) => {
  if (state.players[player]?.lost) return;
  ask(state, { kind: "chooseMode", player, prompt: "Arcane Denial : combien de cartes piocher (jusqu'à deux) ?", modes: ["0", "1", "2"], key: "arcaneDenialDraw", data: {} });
});
defineChoice("arcaneDenialDraw", (_db, state, player, answer) => {
  const n = answer.mode ?? 0;
  if (n > 0) drawCards(state, player, n);
});
defineChoice("arcaneDenialSelf", (_db, state, player) => {
  if (state.players[player]?.lost) return;
  drawCards(state, player, 1);
  log(state, `${playerName(state, player)} pioche une carte (Arcane Denial).`);
});

defineCard("Go for the Throat", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature non-artefact", where: (state, db, iid) => !isArtifact(cardData(db, state.cards[iid])) }],
    summary: "Détruit une créature non-artefact.",
    resolve: ({ db, state, targets }) => {
      const iid = targetCard(targets[0]);
      if (iid) destroy(state, db, iid);
    },
  },
});

defineCard("Infernal Grasp", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Détruit une créature. Tu perds 2 PV.",
    resolve: ({ db, state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      if (iid) destroy(state, db, iid);
      loseLife(state, controller, 2);
    },
  },
});

defineCard("Tasha's Hideous Laughter", {
  complete: true,
  spell: {
    targets: [],
    summary: "Chaque adversaire exile des cartes du dessus de sa bibliothèque jusqu'à une valeur de mana totale de 20 ou plus.",
    resolve: ({ db, state, controller }) => {
      for (const o of opponents(state, controller)) {
        let total = 0;
        let n = 0;
        const lib = state.players[o].library;
        while (total < 20 && lib.length) {
          total += cardData(db, state.cards[lib[0]]).cmc;
          moveCard(state, lib[0], "exile");
          n++;
        }
        log(state, `${playerName(state, o)} exile ${n} carte(s) (valeur de mana totale ${total}).`);
      }
    },
  },
});

// ───────────────────────── Duskmantle Guildmage ─────────────────────────

defineCard("Duskmantle Guildmage", {
  complete: true,
  activated: [
    {
      label: "{1}{U}{B} : ce tour-ci, chaque carte mise dans le cimetière d'un adversaire lui fait perdre 1 PV",
      cost: { mana: "{1}{U}{B}" },
      resolve: ({ state, controller, source }) => {
        (state.guildmageWatch ??= []).push({ controller, turn: state.turn, source: source?.iid ?? "" });
        log(state, `Duskmantle Guildmage : jusqu'à la fin du tour, chaque carte mise dans le cimetière d'un adversaire de ${playerName(state, controller)} lui fait perdre 1 PV.`);
      },
    },
    {
      label: "{2}{U}{B} : un joueur meule deux cartes",
      cost: { mana: "{2}{U}{B}" },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") mill(state, t.player, 2);
      },
    },
  ],
});
defineKeywordAbility("guildmageDrain", {
  label: "Duskmantle Guildmage : perdre 1 PV",
  event: "toGraveyard",
  condition: () => false,
  resolve: ({ state, event }) => {
    if (event.player !== undefined && !state.players[event.player]?.lost) loseLife(state, event.player, 1);
  },
});

// ───────────────────────── Illithid Harvester // Plant Tadpoles ─────────────────────────

defineCard("Illithid Harvester // Plant Tadpoles", {
  complete: true,
  spell: {
    targets: [],
    summary: "Créature ; Plant Tadpoles {X}{U}{U} : engage X créatures ciblées, qui ne se dégagent pas à leur prochain dégagement.",
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Plant Tadpoles {X}{U}{U}",
        cost: "{X}{U}{U}",
        targets: [],
        resolve: ({ db, state, controller, x }) => {
          const options = state.battlefield.filter((i) => state.cards[i] && isCreature(cardData(db, state.cards[i])) && creatureTargetable(db, state, i, controller));
          const n = Math.min(x, options.length);
          choose(state, controller, `Plant Tadpoles : engage ${n} créature(s) ; elles ne se dégageront pas lors du prochain dégagement de leur contrôleur.`, options, n, n, "tadpolesTap");
        },
      } satisfies AltCost,
    ],
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Arrive : retourner face cachée des créatures non-jeton engagées (Horreurs 2/2)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = state.battlefield.filter((i) => state.cards[i] && state.cards[i].tapped && !state.cards[i].isToken && isCreature(cardData(db, state.cards[i])) && creatureTargetable(db, state, i, controller));
        choose(state, controller, "Illithid Harvester : retourne face cachée autant de créatures non-jeton engagées que tu veux (Horreurs 2/2).", options, 0, options.length, "ceremorphosis");
      },
    },
  ],
});
/** La créature peut-elle être ciblée (défense talismanique, protection) par le contrôleur ? */
function creatureTargetable(db: CardDb, state: GameState, iid: string, controller: number): boolean {
  const inst = state.cards[iid];
  if (!inst) return false;
  if (isOpponent(state, controller, inst.controller)) {
    const keywords = cardData(db, inst).keywords;
    if (keywords.includes("Hexproof") || keywords.includes("Shroud")) return false;
  }
  return true;
}
defineChoice("tadpolesTap", (_db, state, _player, answer) => {
  for (const iid of answer.iids ?? []) {
    const c = state.cards[iid];
    if (c?.zone !== "battlefield") continue;
    c.tapped = true;
    c.frozen = true;
    log(state, `${c.name} est engagé et ne se dégagera pas lors du prochain dégagement de son contrôleur.`);
  }
});
defineChoice("ceremorphosis", (_db, state, _player, answer) => {
  for (const iid of answer.iids ?? []) {
    const c = state.cards[iid];
    if (c?.zone !== "battlefield") continue;
    log(state, `${c.name} est retourné face cachée : une Horreur 2/2.`);
    c.copied = FACE_DOWN;
  }
});

// ───────────────────────── The Scarab God ─────────────────────────

defineCard("The Scarab God", {
  complete: true,
  triggered: [
    {
      label: "Entretien : chaque adversaire perd X PV et tu regardes X cartes (X = cartes de créature dans ton cimetière)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const x = state.players[controller].graveyard.filter((i) => isCreatureCard(db, state, i)).length;
        if (x <= 0) return;
        for (const o of opponents(state, controller)) loseLife(state, o, x);
        log(state, `The Scarab God : chaque adversaire perd ${x} PV.`);
        scry(state, controller, x);
      },
    },
    {
      label: "Meurt : revient dans la main de son propriétaire au début de la prochaine étape de fin",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, event }) => {
        if (event.iid) delay(state, "scarabReturn", state.cards[event.iid]?.owner ?? 0, { iid: event.iid });
      },
    },
  ],
  activated: [
    {
      label: "{2}{U}{B} : exiler une carte de créature d'un cimetière et créer un jeton copie, mais un Zombie noir 4/4",
      cost: { mana: "{2}{U}{B}" },
      targets: [creatureCardInYard()],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        const inst = iid ? state.cards[iid] : undefined;
        if (!inst || inst.zone !== "graveyard") return;
        const base = structuredClone(cardData(db, inst));
        const front = base.typeLine.split(" // ")[0].split(" — ")[0];
        const def: Card = { ...base, typeLine: `${front} — Zombie`, power: "4", toughness: "4", colors: ["B"], layout: "copy" };
        moveCard(state, inst.iid, "exile");
        const ids = createToken(state, controller, def, 1);
        for (const id of ids) applyEtbRules(db, state, id, 0);
        log(state, `${playerName(state, controller)} exile ${inst.name} et crée un jeton copie : un Zombie noir 4/4.`);
      },
    },
  ],
});
defineChoice("scarabReturn", (_db, state, _player, _answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "graveyard") return;
  moveCard(state, c.iid, "hand");
  log(state, `${c.name} retourne dans la main de ${playerName(state, c.owner)}.`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Castle Vantress", {
  complete: true,
  etb: { tapped: true, untappedIf: controlsType("Island") },
  activated: [
    {
      label: "{2}{U}{U}, {T} : regard 2",
      cost: { mana: "{2}{U}{U}", tap: true },
      resolve: ({ state, controller }) => scry(state, controller, 2),
    },
  ],
});
defineCard("Choked Estuary", { complete: true, etb: { reveal: ["Island", "Swamp"] } });
karoo("Dimir Aqueduct");
defineCard("Morphic Pool", { complete: true, etb: { tapped: true, untappedIf: (_db, state, ctrl) => opponents(state, ctrl).length >= 2 } });
defineCard("Temple of Deceit", {
  complete: true,
  triggered: [{ label: "Arrive : regard 1", event: "etb", condition: self, resolve: ({ state, controller }) => scry(state, controller, 1) }],
});

// ───────────────────────── Ajouts de la liste modifiée (Archidekt, 13h UTC) ─────────────────────────

defineCard("Culling the Weak", {
  complete: true,
  spell: {
    targets: [],
    additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
    summary: "Coût supplémentaire : sacrifier une créature. Ajoute {B}{B}{B}{B}.",
    resolve: ({ state, controller }) => {
      state.players[controller].manaPool.B += 4;
      log(state, `${playerName(state, controller)} ajoute {B}{B}{B}{B}.`);
    },
  },
});

defineCard("Bloodchief Ascension", {
  complete: true,
  triggered: [
    {
      label: "Début de chaque étape de fin : si un adversaire a perdu 2 PV ou plus ce tour-ci, tu peux mettre un marqueur quête",
      event: "endStep",
      condition: (_db, state, me) => opponents(state, me.controller).some((o) => lifeLostThisTurn(state, o) >= 2),
      resolve: ({ state, controller, source }) => {
        // « Si » intervenant : la condition est revérifiée à la résolution.
        if (!source || !opponents(state, controller).some((o) => lifeLostThisTurn(state, o) >= 2)) return;
        askYesNo(state, controller, "Bloodchief Ascension : mettre un marqueur quête ?", "ascensionCounter", { iid: source.iid });
      },
    },
    {
      label: "Une carte arrive dans le cimetière d'un adversaire (trois marqueurs quête ou plus) : tu peux lui faire perdre 2 PV et gagner 2 PV",
      event: "toGraveyard",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && (me.counters.quest ?? 0) >= 3,
      resolve: ({ state, controller, source, event }) => {
        if (!source || (source.counters.quest ?? 0) < 3 || event.player === undefined || state.players[event.player]?.lost) return;
        askYesNo(state, controller, `Bloodchief Ascension : ${playerName(state, event.player)} perd 2 PV et tu gagnes 2 PV ?`, "ascensionDrain", { victim: event.player });
      },
    },
  ],
});
defineChoice("ascensionCounter", (_db, state, _player, answer, data) => {
  if (answer.yes && alive(state, data.iid as string)) addCounters(state, data.iid as string, "quest", 1);
});
defineChoice("ascensionDrain", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const lost = loseLife(state, data.victim as number, 2);
  if (lost > 0) gainLife(state, player, 2);
});
