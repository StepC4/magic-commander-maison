// Cartes du deck Brago, King Eternal : faire clignoter ses permanents (exil puis retour),
// monarque, présage, suspension, Classe, véhicule, donjon et terrains Azorius.
// Les règles générales (monarque, tours supplémentaires, Panharmonicon, présage, suspension,
// marqueurs de vase) sont dans le moteur (game.ts, ops.ts, events.ts, characteristics.ts).
import { isActive } from "../teams.ts";
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isPlaneswalker, isSorcery, power, subtypes } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, castWithoutPaying, counterItem, isSorcerySpeed } from "../game.ts";
import { addCounters, becomeMonarch, createToken, dealDamage, destroy, drawCards, gainEnergy, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isValidTarget, possibleTargets, type TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, ManaColor, Target } from "../types.ts";
import { warpSpell } from "./animar.ts";
import { choose, createTreasures, delay, scry, surveil } from "./urdragon.ts";

// ───────────────────────── Aides (aussi utilisées par animar-anthony) ─────────────────────────

export const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;

export function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

export function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

export const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));

export function make(state: GameState, player: number, def: Card, n = 1): string[] {
  if (n <= 0) return [];
  const ids = createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${def.name}.`);
  return ids;
}

/** Cibles possibles d'une spec, en identifiants de cartes (pour les choix « jusqu'à N cibles »). */
export function targetOptions(db: CardDb, state: GameState, spec: TargetSpec, player: number, sourceIid?: string): string[] {
  return possibleTargets(state, db, spec, player, sourceIid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
}

/** Exile des permanents puis les renvoie sur le champ de bataille (sous le contrôle de leur propriétaire, ou de `under`). */
export function flicker(db: CardDb, state: GameState, iids: string[], under?: number): string[] {
  const back: string[] = [];
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") continue;
    inst.flickering = true;
    moveCard(state, iid, "exile");
    const after = state.cards[iid];
    if (!after) continue; // un jeton exilé disparaît
    delete after.flickering;
    if (after.zone !== "exile") continue;
    moveCard(state, iid, "battlefield");
    if (under !== undefined) after.controller = under;
    applyEtbRules(db, state, iid, 0);
    back.push(iid);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i]?.name ?? "un jeton").join(", ")} : exilé(s) puis renvoyé(s) sur le champ de bataille.`);
  return back;
}

/** Exile des permanents jusqu'au début de la prochaine étape de fin. */
export function exileUntilEnd(state: GameState, player: number, iids: string[], data: Record<string, unknown> = {}) {
  const back: string[] = [];
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") continue;
    inst.flickering = true;
    moveCard(state, iid, "exile");
    const after = state.cards[iid];
    if (!after) continue;
    delete after.flickering;
    if (after.zone === "exile") back.push(iid);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i]?.name ?? "un jeton").join(", ")} : exilé(s) jusqu'à la prochaine étape de fin.`);
  if (back.length) delay(state, "returnFromExile", player, { ...data, iids: back });
}

defineChoice("returnFromExile", (db, state, player, _a, data) => {
  const iids = ((data.iids as string[]) ?? []).filter((i) => state.cards[i]?.zone === "exile");
  for (const iid of iids) {
    moveCard(state, iid, "battlefield");
    if (data.under === "you") state.cards[iid].controller = player;
    applyEtbRules(db, state, iid, 0);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i].name).join(", ")} revien(nen)t sur le champ de bataille.`);
  // Phelia : si la carte revient sous ton contrôle, un marqueur +1/+1 sur Phelia.
  const phelia = alive(state, data.phelia as string | undefined);
  if (phelia && iids.some((i) => state.cards[i].controller === phelia.controller)) addCounters(state, phelia.iid, "+1/+1", 1);
});

/** Bouclier « présage » : {2}, exiler cette carte de sa main face cachée pendant son tour. */
export const foretell: ActivatedAbility = {
  label: "Présager ({2} : exiler face cachée, à lancer plus tard pour son coût de présage)",
  zone: "hand",
  cost: { mana: "{2}" },
  immediate: true,
  restriction: (_db, state, inst) => (isActive(state, inst.owner) ? null : "On présage seulement pendant son tour."),
  resolve: ({ state, source }) => {
    if (!source || source.zone !== "hand") return;
    foretellCard(state, source.iid);
  },
};

export function foretellCard(state: GameState, iid: string) {
  moveCard(state, iid, "exile");
  const c = state.cards[iid];
  c.foretoldTurn = state.turn;
  log(state, `${playerName(state, c.owner)} présage une carte (exilée face cachée).`);
}

/** Suspension N—coût : exiler la carte de sa main avec N marqueurs de temps. */
export function suspend(n: number, cost: string): ActivatedAbility {
  return {
    label: `Suspendre ${n} — ${cost}`,
    zone: "hand",
    cost: { mana: cost },
    immediate: true,
    restriction: (db, state, inst) => (isInstant(cardData(db, inst)) || isSorcerySpeed(state, inst.owner) ? null : "On suspend seulement quand on pourrait lancer la carte."),
    resolve: ({ state, source }) => {
      if (!source || source.zone !== "hand") return;
      moveCard(state, source.iid, "exile");
      const c = state.cards[source.iid];
      c.counters.time = n;
      c.suspendedBy = c.owner;
      log(state, `${playerName(state, c.owner)} suspend ${c.name} (${n} marqueurs de temps).`);
    },
  };
}

/** Équipement : attacher à une créature qu'on contrôle. */
export function equip(cost: string): ActivatedAbility {
  return {
    label: `Équiper ${cost}`,
    cost: { mana: cost },
    sorcery: true,
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    resolve: ({ state, source, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!source || source.zone !== "battlefield" || !t) return;
      source.attachedTo = t.iid;
      log(state, `${source.name} est attaché à ${t.name}.`);
    },
  };
}

/** Bonus d'un équipement ou d'une aura à la créature qu'il équipe / enchante. */
export const onHost = (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid;

/** Classe : passer au niveau suivant (rituel). */
export const classLevel = (inst: CardInstance | undefined) => inst?.classLevel ?? 1;
export function levelUp(level: number, cost: string): ActivatedAbility {
  return {
    label: `Niveau ${level} (${cost})`,
    cost: { mana: cost },
    sorcery: true,
    restriction: (_db, _s, inst) => (classLevel(inst) === level - 1 ? null : `Il faut être au niveau ${level - 1}.`),
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.classLevel = level;
      log(state, `${source.name} passe au niveau ${level}.`);
    },
  };
}

/** Animer un permanent jusqu'à la fin du tour (terrains qui deviennent des créatures, véhicules). */
export function becomeCreature(label: string, mana: string, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
  return {
    label,
    cost: { mana },
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.animated = { ...a };
      log(state, `${source.name} devient une créature ${a.power}/${a.toughness} jusqu'à la fin du tour.`);
    },
  };
}

/** Équipage N : engager des créatures de force totale N ou plus. */
export function crew(n: number, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
  return {
    label: `Équipage ${n} (engager une créature de force ${n} ou plus)`,
    cost: { tapCreatures: { n: 1, label: `une créature de force ${n} ou plus`, filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= n } },
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.animated = { ...a };
      log(state, `${source.name} est piloté : c'est une créature artefact ${a.power}/${a.toughness} jusqu'à la fin du tour.`);
    },
  };
}

/** Le contrôleur de `me` a-t-il ce permanent sous son contrôle (créature qui arrive, etc.) ? */
const mine = (state: GameState, me: CardInstance, iid?: string) => !!iid && state.cards[iid]?.controller === me.controller;

const yourCreatureEnters: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = alive(state, e.iid);
  return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c));
};

const counterSpell = (where: (c: Card) => boolean, label: string): TargetSpec => ({ kind: "spell", label, where: (state, db, iid) => where(cardData(db, state.cards[iid])) });

function counterTarget(db: CardDb, state: GameState, targets: Target[]) {
  const iid = targetCard(targets[0]);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (item && counterItem(db, state, item)) return item;
  return null;
}

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const GOLEM = tokenDef("Golem", "Token Artifact Creature — Golem", 3, 3, []);
const MAP = tokenDef("Map", "Token Artifact — Map", null, null, [], [], "{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.");

// ───────────────────────── Donjons (s'aventurer) ─────────────────────────
// Lost Mine of Phandelver, Tomb of Annihilation et Dungeon of the Mad Mage.

type DungeonId = "mine" | "tomb" | "madmage";
interface Dungeon {
  name: string;
  rooms: string[];
  next: Record<number, number[]>;
}
const DUNGEONS: Record<DungeonId, Dungeon> = {
  mine: {
    name: "Lost Mine of Phandelver",
    rooms: ["Cave Entrance (regard 1)", "Goblin Lair (Gobelin 1/1)", "Mine Tunnels (Trésor)", "Storeroom (+1/+1)", "Dark Pool (drain 1)", "Fungi Cavern (-4/-0)", "Temple of Dumathoin (pioche)"],
    next: { [-1]: [0], 0: [1, 2], 1: [3, 4], 2: [4, 5], 3: [6], 4: [6], 5: [6], 6: [] },
  },
  tomb: {
    name: "Tomb of Annihilation",
    rooms: [
      "Trapped Entry (chaque joueur perd 1 PV)",
      "Veils of Fear (chaque joueur perd 2 PV sauf s'il défausse une carte)",
      "Oubliette (défausser une carte, sacrifier un artefact, une créature et un terrain)",
      "Sandfall Cell (chaque joueur perd 2 PV sauf s'il sacrifie un artefact, une créature ou un terrain)",
      "Cradle of the Death God (Dieu Horreur 4/4 contact mortel)",
    ],
    next: { [-1]: [0], 0: [1, 2], 1: [3], 2: [4], 3: [4], 4: [] },
  },
  madmage: {
    name: "Dungeon of the Mad Mage",
    rooms: [
      "Yawning Portal (gagner 1 PV)",
      "Dungeon Level (regard 1)",
      "Goblin Bazaar (un Trésor)",
      "Twisted Caverns (une créature ne peut pas attaquer)",
      "Lost Level (regard 2)",
      "Runestone Caverns (exiler 2 cartes, jouables)",
      "Muiral's Graveyard (deux Squelettes 1/1)",
      "Deep Mines (regard 3)",
      "Mad Wizard's Lair (piocher 3, en lancer une gratuitement)",
    ],
    next: { [-1]: [0], 0: [1], 1: [2, 3], 2: [4], 3: [4], 4: [5, 6], 5: [7], 6: [7], 7: [8], 8: [] },
  },
};
const DUNGEON_IDS: DungeonId[] = ["mine", "tomb", "madmage"];
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const GOD_HORROR = tokenDef("God", "Token Creature — God Horror", 4, 4, ["B"], ["Deathtouch"], "Deathtouch");
const DUNGEON_SKELETON = tokenDef("Skeleton", "Token Creature — Skeleton", 1, 1, ["B"]);

/** S'aventurer dans le donjon : on choisit un donjon s'il n'y en a pas en cours, puis la salle suivante. */
export function venture(db: CardDb, state: GameState, player: number) {
  const p = state.players[player];
  if (p.dungeonRoom === undefined || !p.dungeon) {
    ask(state, { kind: "chooseMode", player, prompt: "S'aventurer : dans quel donjon entrer ?", modes: DUNGEON_IDS.map((d) => DUNGEONS[d].name), key: "dungeonPick", data: {} });
    return;
  }
  ventureIn(db, state, player);
}

defineChoice("dungeonPick", (db, state, player, answer) => {
  const p = state.players[player];
  const id = DUNGEON_IDS[answer.mode ?? 0];
  p.dungeon = id;
  p.dungeonRoom = -1;
  log(state, `${p.name} entre dans ${DUNGEONS[id].name}.`);
  ventureIn(db, state, player);
});

function ventureIn(db: CardDb, state: GameState, player: number) {
  const p = state.players[player];
  const d = DUNGEONS[p.dungeon as DungeonId];
  const next = d.next[p.dungeonRoom ?? -1] ?? [];
  if (next.length === 1) return enterDungeonRoom(db, state, player, next[0]);
  ask(state, { kind: "chooseMode", player, prompt: `${d.name} : quelle salle ?`, modes: next.map((r) => d.rooms[r]), key: "mineRoom", data: { next } });
}

defineChoice("mineRoom", (db, state, player, answer, data) => enterDungeonRoom(db, state, player, (data.next as number[])[answer.mode ?? 0]));

function enterDungeonRoom(db: CardDb, state: GameState, player: number, room: number) {
  const p = state.players[player];
  const id = (p.dungeon ?? "mine") as DungeonId;
  const d = DUNGEONS[id];
  p.dungeonRoom = room;
  log(state, `${p.name} entre dans la salle : ${d.rooms[room]}.`);
  roomEffect(db, state, player, id, room);
  // Dernière salle atteinte : le donjon est terminé (on en choisira un nouveau à la prochaine aventure).
  if (!(d.next[room] ?? []).length) {
    p.dungeonsDone = (p.dungeonsDone ?? 0) + 1;
    delete p.dungeonRoom;
    delete p.dungeon;
    log(state, `${p.name} termine ${d.name}.`);
  }
}

function roomEffect(db: CardDb, state: GameState, player: number, id: DungeonId, room: number) {
  const creatures = () => targetOptions(db, state, { kind: "creature", label: "" }, player);
  if (id === "mine") return enterMineRoom(db, state, player, room);
  if (id === "tomb") {
    const living = state.players.filter((q) => !q.lost).map((q) => q.id);
    switch (room) {
      case 0:
        for (const q of living) loseLife(state, q, 1);
        log(state, "Chaque joueur perd 1 PV.");
        return;
      case 1:
        for (const q of living) {
          const hand = state.players[q].hand;
          if (!hand.length) loseLife(state, q, 2);
          else choose(state, q, "Veils of Fear : défausse une carte pour ne pas perdre 2 PV (aucune = perdre 2 PV).", [...hand], 0, 1, "veilsOfFear");
        }
        return;
      case 2: {
        const hand = state.players[player].hand;
        if (hand.length) choose(state, player, "Oubliette : choisis une carte à défausser.", [...hand], 1, 1, "oublietteDiscard");
        for (const [kind, label] of [["artifact", "un artefact"], ["creature", "une créature"], ["land", "un terrain"]] as const) {
          const opts = battlefieldOf(state, player)
            .filter((c) => (kind === "artifact" ? isArtifact(cardData(db, c)) : kind === "creature" ? isCreature(cardData(db, c)) : isLand(cardData(db, c))))
            .map((c) => c.iid);
          if (opts.length) choose(state, player, `Oubliette : choisis ${label} à sacrifier.`, opts, 1, 1, "oublietteSac");
        }
        return;
      }
      case 3:
        for (const q of living) {
          const opts = battlefieldOf(state, q)
            .filter((c) => isArtifact(cardData(db, c)) || isCreature(cardData(db, c)) || isLand(cardData(db, c)))
            .map((c) => c.iid);
          if (!opts.length) loseLife(state, q, 2);
          else choose(state, q, "Sandfall Cell : sacrifie un artefact, une créature ou un terrain pour ne pas perdre 2 PV (aucun = perdre 2 PV).", opts, 0, 1, "sandfallCell");
        }
        return;
      case 4:
        createToken(state, player, GOD_HORROR, 1);
        return;
    }
    return;
  }
  switch (room) {
    case 0:
      return void gainLife(state, player, 1);
    case 1:
      return scry(state, player, 1);
    case 2:
      return createTreasures(state, player, 1);
    case 3:
      return choose(state, player, "Twisted Caverns : quelle créature ne peut pas attaquer jusqu'à ton prochain tour ?", creatures(), 1, 1, "twistedCaverns");
    case 4:
      return scry(state, player, 2);
    case 5:
      for (let i = 0; i < 2; i++) {
        const top = state.players[player].library[0];
        if (!top) break;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player };
        log(state, `${playerName(state, player)} exile ${state.cards[top].name} : jouable.`);
      }
      return;
    case 6:
      createToken(state, player, DUNGEON_SKELETON, 2);
      return;
    case 7:
      return scry(state, player, 3);
    case 8: {
      const before = new Set(state.players[player].hand);
      drawCards(state, player, 3);
      const drawn = state.players[player].hand.filter((i) => !before.has(i));
      if (drawn.length) log(state, `${playerName(state, player)} révèle ${drawn.map((i) => state.cards[i].name).join(", ")}.`);
      const castable = drawn.filter((i) => !isLand(cardData(db, state.cards[i])));
      if (castable.length) choose(state, player, "Mad Wizard's Lair : lancer une de ces cartes sans payer son coût de mana ? (aucune = non)", castable, 0, 1, "madWizard");
      return;
    }
  }
}

defineChoice("veilsOfFear", (_db, state, player, answer) => {
  const c = answer.iids?.[0];
  if (c && state.cards[c]?.zone === "hand") {
    moveCard(state, c, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[c].name}.`);
  } else loseLife(state, player, 2);
});
defineChoice("oublietteDiscard", (_db, state, player, answer) => {
  const c = answer.iids?.[0];
  if (c && state.cards[c]?.zone === "hand") {
    moveCard(state, c, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[c].name}.`);
  }
});
defineChoice("oublietteSac", (_db, state, _player, answer) => {
  const c = answer.iids?.[0];
  if (c) sacrifice(state, c);
});
defineChoice("sandfallCell", (_db, state, player, answer) => {
  const c = answer.iids?.[0];
  if (c && state.cards[c]?.zone === "battlefield") sacrifice(state, c);
  else loseLife(state, player, 2);
});
defineChoice("twistedCaverns", (_db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  t.lasting = { until: player, keywords: [...(t.lasting?.keywords ?? []), "CantAttack"], boost: t.lasting?.boost };
  log(state, `${t.name} ne peut pas attaquer jusqu'au prochain tour de ${playerName(state, player)}.`);
});
defineChoice("madWizard", (db, state, player, answer) => {
  const c = answer.iids?.[0];
  if (c && state.cards[c]?.zone === "hand") castWithoutPaying(db, state, player, c);
});

function enterMineRoom(db: CardDb, state: GameState, player: number, room: number) {
  switch (room) {
    case 0:
      return scry(state, player, 1);
    case 1:
      return void make(state, player, GOBLIN);
    case 2:
      return createTreasures(state, player, 1);
    case 3:
      return choose(state, player, "Storeroom : quelle créature reçoit un marqueur +1/+1 ?", targetOptions(db, state, { kind: "creature", label: "" }, player), 1, 1, "mineCounter");
    case 4:
      for (const o of opponents(state, player)) loseLife(state, o, 1);
      gainLife(state, player, 1);
      log(state, `Chaque adversaire perd 1 PV, ${playerName(state, player)} gagne 1 PV.`);
      return;
    case 5:
      return choose(state, player, "Fungi Cavern : quelle créature a -4/-0 jusqu'à ton prochain tour ?", targetOptions(db, state, { kind: "creature", label: "" }, player), 1, 1, "mineFungi");
    case 6:
      drawCards(state, player, 1);
      return;
  }
}

defineChoice("mineCounter", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) addCounters(state, t.iid, "+1/+1", 1);
});
defineChoice("mineFungi", (_db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  // -4/-0 jusqu'au prochain tour du joueur qui s'aventure.
  const prev = t.lasting?.until === player ? t.lasting : undefined;
  t.lasting = { until: player, keywords: prev?.keywords ?? [], boost: [(prev?.boost?.[0] ?? 0) - 4, prev?.boost?.[1] ?? 0] };
  log(state, `${t.name} a -4/-0 jusqu'au prochain tour de ${playerName(state, player)}.`);
});

// ───────────────────────── Explorer (jeton Carte) ─────────────────────────

export function explore(db: CardDb, state: GameState, iid: string) {
  const inst = alive(state, iid);
  if (!inst) return;
  const p = state.players[inst.controller];
  const top = p.library[0];
  if (!top) return;
  const card = cardData(db, state.cards[top]);
  log(state, `${inst.name} explore : ${card.name}.`);
  if (isLand(card)) {
    moveCard(state, top, "hand");
    return;
  }
  addCounters(state, iid, "+1/+1", 1);
  askYesNo(state, inst.controller, `Explorer : mettre ${card.name} au cimetière (sinon elle reste sur le dessus) ?`, "exploreYard", { iid: top });
}
defineChoice("exploreYard", (_db, state, _p, answer, data) => {
  if (answer.yes && state.cards[data.iid as string]?.zone === "library") moveCard(state, data.iid as string, "graveyard");
});

defineCard("Map", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifier : une créature que tu contrôles explore",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, targets }) => explore(db, state, targetCard(targets[0])!),
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

const flickerChoice = (key: string) =>
  defineChoice(key, (db, state, _p, answer) => {
    flicker(db, state, answer.iids ?? []);
  });
flickerChoice("bragoFlicker");

defineCard("Brago, King Eternal", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat : exiler puis renvoyer tes permanents non-terrain",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Brago : quels permanents non-terrain exiler puis renvoyer ?", targetOptions(db, state, { kind: "nonlandPermanentYouControl", label: "" }, controller, source?.iid), 0, 99, "bragoFlicker"),
    },
  ],
});

defineCard("Abdel Adrian, Gorion's Ward", {
  complete: true, // « Choisir un Historique » : sans effet en partie
  triggered: [
    {
      label: "Exiler d'autres permanents non-terrain jusqu'à son départ, un Soldat 1/1 pour chacun",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(
          state,
          controller,
          "Abdel Adrian : quels autres permanents non-terrain exiler (ils reviennent quand il part) ?",
          battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && !isLand(cardData(db, i))).map((i) => i.iid),
          0,
          99,
          "abdelExile",
          { source: source?.iid },
        ),
    },
  ],
});
defineChoice("abdelExile", (_db, state, player, answer, data) => {
  const src = alive(state, data.source as string);
  let n = 0;
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "battlefield") continue;
    moveCard(state, iid, "exile");
    n++;
    const ex = state.cards[iid] as CardInstance | undefined;
    if (src && ex && (ex.zone as string) === "exile") ex.exiledBy = src.iid;
  }
  make(state, player, SOLDIER, n);
});

defineCard("Agent of Treachery", {
  complete: true,
  triggered: [
    {
      label: "Prendre le contrôle d'un permanent",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.controller = controller;
        t.sick = true;
        delete t.stolenBy;
        log(state, `${playerName(state, controller)} prend le contrôle de ${t.name}.`);
      },
    },
    {
      label: "Fin de tour : pioche 3 si tu contrôles 3 permanents qui ne t'appartiennent pas",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && battlefieldOf(state, me.controller).filter((i) => i.owner !== me.controller).length >= 3,
      resolve: ({ state, controller }) => drawCards(state, controller, 3),
    },
  ],
});

defineCard("Angel of Finality", {
  complete: true,
  triggered: [
    {
      label: "Exiler le cimetière d'un joueur",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const yard = [...state.players[t.player].graveyard];
        for (const iid of yard) moveCard(state, iid, "exile");
        log(state, `Le cimetière de ${playerName(state, t.player)} est exilé (${yard.length} cartes).`);
      },
    },
  ],
});

defineCard("Restoration Angel", {
  complete: true,
  triggered: [
    {
      label: "Exiler puis renvoyer une de tes créatures non-Ange",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(
          state,
          controller,
          "Restoration Angel : quelle créature non-Ange exiler puis renvoyer ? (jusqu'à une)",
          targetOptions(db, state, { kind: "creatureYouControl", label: "", where: (s, d, iid) => !hasCreatureType(d, s, s.cards[iid], "Angel") }, controller, source?.iid),
          0,
          1,
          "restoFlicker",
        ),
    },
  ],
});
defineChoice("restoFlicker", (db, state, player, answer) => flicker(db, state, answer.iids ?? [], player));

defineCard("Angel of Serenity", {
  complete: true,
  triggered: [
    {
      label: "Exiler jusqu'à trois créatures ou cartes de créature des cimetières",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const onField = targetOptions(db, state, { kind: "creature", label: "" }, controller, source?.iid).filter((i) => i !== source?.iid);
        const inYards = state.players.flatMap((p) => p.graveyard).filter((i) => isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Angel of Serenity : exiler jusqu'à trois créatures (champ de bataille ou cimetières)", [...onField, ...inYards], 0, 3, "serenityExile", { source: source?.iid });
      },
    },
    {
      label: "En partant : les cartes exilées retournent dans la main de leurs propriétaires",
      event: "leaves",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, event }) => {
        for (const iid of event.snapshot?.linked ?? []) if (state.cards[iid]?.zone === "exile") moveCard(state, iid, "hand");
        if (event.snapshot?.linked?.length) log(state, "Les cartes exilées par Angel of Serenity retournent dans la main de leurs propriétaires.");
      },
    },
  ],
});
defineChoice("serenityExile", (_db, state, _p, answer, data) => {
  const src = alive(state, data.source as string);
  const exiled: string[] = [];
  for (const iid of answer.iids ?? []) {
    moveCard(state, iid, "exile");
    if (state.cards[iid]) exiled.push(iid);
  }
  if (src) src.linked = [...(src.linked ?? []), ...exiled];
  else for (const iid of exiled) moveCard(state, iid, "hand"); // l'Ange est déjà parti
  log(state, `Angel of Serenity exile ${exiled.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
});

defineCard("Archaeomancer", {
  complete: true,
  triggered: [
    {
      label: "Reprendre un éphémère ou un rituel de ton cimetière",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (s, db, iid) => isInstant(cardData(db, s.cards[iid])) || isSorcery(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") {
          moveCard(state, iid, "hand");
          log(state, `${state.cards[iid].name} retourne en main.`);
        }
      },
    },
  ],
});

defineCard("Soulherder", {
  complete: true,
  triggered: [
    {
      label: "Une créature est exilée du champ de bataille : marqueur +1/+1",
      event: "leaves",
      condition: (db, _s, _me, e) => e.from === "exile" && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Fin de ton tour : exiler puis renvoyer une autre de tes créatures",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Soulherder : quelle autre créature exiler puis renvoyer ? (jusqu'à une)", targetOptions(db, state, { kind: "creatureYouControl", label: "" }, controller, source?.iid).filter((i) => i !== source?.iid), 0, 1, "bragoFlicker"),
    },
  ],
});

defineCard("Riptide Gearhulk", {
  complete: true, // double initiative et prouesse : gérées par le moteur
  triggered: [
    {
      label: "Pour chaque adversaire : un permanent non-terrain en troisième position de la bibliothèque",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const opts = opponents(state, controller).flatMap((o) => targetOptions(db, state, { kind: "nonlandPermanentOpponent", label: "" }, controller, source?.iid).filter((i) => state.cards[i].controller === o));
        choose(state, controller, "Riptide Gearhulk : jusqu'à un permanent non-terrain par adversaire (troisième position de la bibliothèque)", opts, 0, opponents(state, controller).length, "gearhulkTuck");
      },
    },
  ],
});
defineChoice("gearhulkTuck", (_db, state, _p, answer) => {
  const seen = new Set<number>();
  for (const iid of answer.iids ?? []) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield" || seen.has(inst.controller)) continue;
    seen.add(inst.controller);
    const owner = state.players[inst.owner];
    const name = inst.name;
    moveCard(state, iid, "library");
    if (state.cards[iid]) {
      owner.library.splice(owner.library.indexOf(iid), 1);
      owner.library.splice(Math.min(2, owner.library.length), 0, iid);
    }
    log(state, `${name} est mis en troisième position de la bibliothèque de ${owner.name}.`);
  }
});

defineCard("Cavalier of Dawn", {
  complete: true,
  triggered: [
    {
      label: "Détruire jusqu'à un permanent non-terrain ; son contrôleur crée un Golem 3/3",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Cavalier of Dawn : détruire jusqu'à un permanent non-terrain", targetOptions(db, state, { kind: "nonlandPermanent", label: "" }, controller, source?.iid), 0, 1, "cavalierDestroy"),
    },
    {
      label: "En mourant : reprendre un artefact ou un enchantement de ton cimetière",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un artefact ou un enchantement de ton cimetière", where: (s, db, iid) => isArtifact(cardData(db, s.cards[iid])) || isEnchantment(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});
defineChoice("cavalierDestroy", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  const ctrl = t.controller;
  if (destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
  make(state, ctrl, GOLEM);
});

defineCard("Displacer Kitten", {
  complete: true,
  triggered: [
    {
      label: "Sort non-créature : exiler puis renvoyer un de tes permanents non-terrain",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Displacer Kitten : quel permanent non-terrain exiler puis renvoyer ? (jusqu'à un)", targetOptions(db, state, { kind: "nonlandPermanentYouControl", label: "" }, controller, source?.iid), 0, 1, "bragoFlicker"),
    },
  ],
});

defineCard("Stonehorn Dignitary", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire passe sa prochaine phase de combat",
      event: "etb",
      condition: self,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const p = state.players[t.player];
        p.skipCombat = (p.skipCombat ?? 0) + 1;
        log(state, `${p.name} passera sa prochaine phase de combat.`);
      },
    },
  ],
});

defineCard("Whirler Rogue", {
  complete: true,
  triggered: [{ label: "Deux Thopters 1/1 volants", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, THOPTER, 2) }],
  activated: [
    {
      label: "Engager deux artefacts : une créature ne peut pas être bloquée ce tour",
      cost: { tapCreatures: { n: 2, label: "deux artefacts dégagés", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Unblockable");
      },
    },
  ],
});

defineCard("Guide of Souls", {
  complete: true,
  triggered: [
    {
      label: "Une autre de tes créatures arrive : 1 PV et une énergie",
      event: "etb",
      condition: yourCreatureEnters,
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 1);
        const p = state.players[controller];
        gainEnergy(state, controller, 1);
        log(state, `${p.name} a ${p.energy} énergie.`);
      },
    },
    {
      label: "Tu attaques : payer {E}{E}{E} pour renforcer un attaquant",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && (state.players[me.controller].energy ?? 0) >= 3,
      resolve: ({ state, controller }) => {
        const attackers = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i) => alive(state, i));
        if (!attackers.length) return;
        choose(state, controller, "Guide of Souls : payer 3 énergies pour donner deux marqueurs +1/+1 et un marqueur de vol à quel attaquant ? (aucun = ne pas payer)", attackers, 0, 1, "guideOfSouls");
      },
    },
  ],
});
defineChoice("guideOfSouls", (_db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  const p = state.players[player];
  if (!t || (p.energy ?? 0) < 3) return;
  p.energy! -= 3;
  addCounters(state, t.iid, "+1/+1", 2);
  addCounters(state, t.iid, "flying", 1);
  log(state, `${t.name} reçoit deux marqueurs +1/+1 et un marqueur de vol (c'est aussi un Ange).`);
});

const heroCount = (inst: CardInstance) => Object.values(inst.counters).reduce((a, b) => a + b, 0);
defineCard("Hero of Bretagard", {
  complete: true,
  triggered: [
    {
      label: "Un de tes effets exile un permanent : marqueur +1/+1",
      event: "leaves",
      condition: (_db, _s, me, e) => e.from === "exile" && e.controller === me.controller && e.iid !== me.iid,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Une carte de ta main est exilée : marqueur +1/+1",
      event: "exiled",
      condition: (_db, _s, me, e) => e.from === "hand" && e.player === me.controller,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
  statics: [
    { label: "Cinq marqueurs ou plus : vol", appliesTo: (_db, _s, me, o) => me.iid === o.iid && heroCount(me) >= 5, keywords: ["Flying"] },
    { label: "Dix marqueurs ou plus : indestructible", appliesTo: (_db, _s, me, o) => me.iid === o.iid && heroCount(me) >= 10, keywords: ["Indestructible"] },
  ],
});

const returnOwnCreature = (key: string, prompt: string) => ({
  label: "Renvoyer une de tes créatures dans la main de son propriétaire",
  event: "etb" as const,
  condition: self,
  resolve: ({ db, state, controller }: Parameters<TriggeredAbility["resolve"]>[0]) => choose(state, controller, prompt, creaturesOf(db, state, controller).map((i) => i.iid), 1, 1, key),
});
defineChoice("bounceOwn", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  moveCard(state, t.iid, "hand");
  log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
});
defineCard("Whitemane Lion", { complete: true, triggered: [returnOwnCreature("bounceOwn", "Whitemane Lion : quelle créature renvoyer dans la main ?")] });

defineCard("Loran of the Third Path", {
  complete: true,
  triggered: [
    {
      label: "Détruire jusqu'à un artefact ou un enchantement",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Loran : détruire jusqu'à un artefact ou un enchantement", targetOptions(db, state, { kind: "artifactOrEnchantment", label: "" }, controller, source?.iid), 0, 1, "loranDestroy"),
    },
  ],
  activated: [
    {
      label: "{T} : toi et un adversaire piochez une carte",
      cost: { tap: true },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        drawCards(state, controller, 1);
        if (targets[0]?.kind === "player") drawCards(state, targets[0].player, 1);
      },
    },
  ],
});
defineChoice("loranDestroy", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
});

defineCard("Exclusion Mage", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer une créature adverse dans la main",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
      },
    },
  ],
});

/** « Une ou plusieurs » : un seul déclenchement par lot d'événements (même étape, rien entre deux). */
function oncePerBatch(state: GameState, me: CardInstance, key: string): boolean {
  const mark = state.log.length;
  if (me.activations[key] === mark + 1) return false;
  me.activations[key] = mark + 1;
  return true;
}

defineCard("Midnight Pathlighter", {
  complete: true,
  statics: [{ label: "Tes créatures ne peuvent être bloquées que par des créatures légendaires", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), keywords: ["Blockable only by legendary creatures"] }],
  triggered: [
    {
      label: "Tes créatures infligent des blessures de combat à un joueur : s'aventurer dans le donjon",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => mine(state, me, e.iid) && oncePerBatch(state, me, "pathlighter"),
      resolve: ({ db, state, controller }) => venture(db, state, controller),
    },
  ],
});

defineCard("Palace Jailer", {
  complete: true,
  triggered: [
    { label: "Tu deviens le monarque", event: "etb", condition: self, resolve: ({ state, controller }) => becomeMonarch(state, controller) },
    {
      label: "Exiler une créature adverse jusqu'à ce qu'un adversaire devienne le monarque",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "exile");
        const after = state.cards[t.iid];
        if (after?.zone === "exile") after.jailedBy = controller;
        log(state, `${t.name} est exilé jusqu'à ce qu'un adversaire devienne le monarque.`);
      },
    },
  ],
});

defineCard("Riftwing Cloudskate", {
  complete: true,
  activated: [suspend(3, "{1}{U}")],
  triggered: [
    {
      label: "Renvoyer un permanent dans la main de son propriétaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
      },
    },
  ],
});

defineCard("Phelia, Exuberant Shepherd", {
  complete: true,
  triggered: [
    {
      label: "Attaque : exiler jusqu'à un autre permanent non-terrain jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Phelia : exiler jusqu'à un autre permanent non-terrain (il revient à la fin du tour)", targetOptions(db, state, { kind: "nonlandPermanent", label: "" }, controller, source?.iid).filter((i) => i !== source?.iid), 0, 1, "pheliaExile", { phelia: source?.iid }),
    },
  ],
});
defineChoice("pheliaExile", (_db, state, player, answer, data) => exileUntilEnd(state, player, answer.iids ?? [], { phelia: data.phelia }));

defineCard("Dour Port-Mage", {
  complete: true,
  triggered: [
    {
      label: "Tes autres créatures quittent le champ de bataille sans mourir : pioche une carte",
      event: "leaves",
      condition: (db, state, me, e) => e.iid !== me.iid && e.from !== "graveyard" && e.snapshot?.controller === me.controller && isCreature(cardData(db, e.snapshot)) && oncePerBatch(state, me, "portmage"),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{1}{U}, {T} : renvoyer une autre de tes créatures dans la main",
      cost: { mana: "{1}{U}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
      },
    },
  ],
});

defineCard("Circuit Mender", {
  complete: true,
  triggered: [{ label: "En partant : pioche une carte", event: "leaves", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Solemn Simulacrum", {
  complete: true,
  triggered: [
    {
      label: "Chercher un terrain de base (engagé)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Solemn Simulacrum : choisis un terrain de base." }),
    },
    { label: "En mourant : pioche une carte", event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
  ],
});

defineCard("Sunblast Angel", {
  complete: true,
  triggered: [
    {
      label: "Détruire toutes les créatures engagées",
      event: "etb",
      condition: self,
      resolve: ({ db, state }) => {
        const victims = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.tapped && isCreature(cardData(db, c)));
        const dead = victims.filter((v) => destroy(state, db, v.iid));
        log(state, `Sunblast Angel détruit ${dead.map((v) => v.name).join(", ") || "aucune créature"}.`);
      },
    },
  ],
});

const sunTitan: Omit<TriggeredAbility, "event" | "condition" | "label"> = {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de valeur de mana 3 ou moins de ton cimetière", where: (s, db, iid) => isPermanentCardData(cardData(db, s.cards[iid])) && cardData(db, s.cards[iid]).cmc <= 3 }],
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid || state.cards[iid]?.zone !== "graveyard") return;
    moveCard(state, iid, "battlefield");
    applyEtbRules(db, state, iid, 0);
    log(state, `${state.cards[iid].name} revient sur le champ de bataille.`);
  },
};
const isPermanentCardData = (c: Card) => isCreature(c) || isArtifact(c) || isEnchantment(c) || isLand(c) || isPlaneswalker(c) || c.typeLine.includes("Battle");
defineCard("Sun Titan", {
  complete: true,
  triggered: [
    { label: "Arrive : ramener un permanent de valeur 3 ou moins", event: "etb", condition: self, ...sunTitan },
    { label: "Attaque : ramener un permanent de valeur 3 ou moins", event: "attacks", condition: self, ...sunTitan },
  ],
});

const valkyrie: TriggeredAbility["resolve"] = ({ state, controller }) => {
  drawCards(state, controller, 1);
  const hand = state.players[controller].hand;
  choose(state, controller, "Ethereal Valkyrie : quelle carte de ta main exiler face cachée (présagée) ?", [...hand], 1, 1, "valkyrieForetell");
};
defineChoice("valkyrieForetell", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") foretellCard(state, iid);
});
defineCard("Ethereal Valkyrie", {
  complete: true,
  triggered: [
    { label: "Arrive : pioche, puis présage une carte", event: "etb", condition: self, resolve: valkyrie },
    { label: "Attaque : pioche, puis présage une carte", event: "attacks", condition: self, resolve: valkyrie },
  ],
});

const sludge: TriggeredAbility["resolve"] = ({ db, state, controller, source }) =>
  choose(state, controller, "Sludge Monster : mettre un marqueur de vase sur jusqu'à une autre créature", targetOptions(db, state, { kind: "creature", label: "" }, controller, source?.iid).filter((i) => i !== source?.iid), 0, 1, "sludgeCounter");
defineChoice("sludgeCounter", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  addCounters(state, t.iid, "slime", 1);
  log(state, `${t.name} reçoit un marqueur de vase.`);
});
defineCard("Sludge Monster", {
  complete: true, // l'effet des marqueurs de vase est dans le moteur (characteristics.ts)
  triggered: [
    { label: "Arrive : marqueur de vase", event: "etb", condition: self, resolve: sludge },
    { label: "Attaque : marqueur de vase", event: "attacks", condition: self, resolve: sludge },
  ],
});

defineCard("Anticausal Vestige", {
  complete: true,
  spell: warpSpell("{4}", "Eldrazi 7/5 ; distorsion {4}."),
  triggered: [
    {
      label: "En partant : pioche, puis peut mettre un permanent de ta main sur le champ de bataille",
      event: "leaves",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
        const opts = state.players[controller].hand.filter((i) => isPermanentCardData(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= lands);
        choose(state, controller, `Anticausal Vestige : mettre un permanent de valeur ${lands} ou moins de ta main sur le champ de bataille engagé ? (jusqu'à un)`, opts, 0, 1, "vestigePut");
      },
    },
  ],
});
defineChoice("vestigePut", (db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].tapped = true;
  applyEtbRules(db, state, iid, 0, true);
  log(state, `${state.cards[iid].name} arrive sur le champ de bataille engagé.`);
});

defineCard("Flickerwisp", {
  complete: true,
  triggered: [
    {
      label: "Exiler un autre permanent jusqu'au début de la prochaine étape de fin",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un autre permanent", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid) exileUntilEnd(state, controller, [iid]);
      },
    },
  ],
});

defineCard("The Wanderer", {
  complete: true, // prévention des blessures non-combat : dans le moteur (ops.ts)
  activated: [
    {
      label: "−2 : exiler une créature de force 4 ou plus",
      cost: { loyalty: -2 },
      sorcery: true,
      targets: [{ kind: "creature", label: "Cible : une créature de force 4 ou plus", where: (s, db, iid) => power(db, s, s.cards[iid]) >= 4 }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "exile");
        log(state, `${t.name} est exilé.`);
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Dovin's Veto", {
  targets: [counterSpell((c) => !isCreature(c), "Cible : un sort non-créature")],
  summary: "Ne peut pas être contrecarré. Contrecarre un sort non-créature.",
  resolve: ({ db, state, targets }) => void counterTarget(db, state, targets),
});

spell(
  "Cosmic Intervention",
  {
    targets: [],
    summary: "Ce tour-ci, tes permanents qui iraient au cimetière sont exilés et reviennent à la prochaine étape de fin.",
    resolve: ({ state, controller }) => {
      state.players[controller].cosmicTurn = state.turn;
      log(state, `${playerName(state, controller)} : ce tour-ci, ses permanents qui iraient au cimetière seront exilés puis renvoyés.`);
    },
  },
  { activated: [foretell] },
);

spell("An Offer You Can't Refuse", {
  targets: [counterSpell((c) => !isCreature(c), "Cible : un sort non-créature")],
  summary: "Contrecarre un sort non-créature ; son contrôleur crée deux Trésors.",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (!item) return;
    const ctrl = item.controller;
    if (counterItem(db, state, item)) createTreasures(state, ctrl, 2);
  },
});

spell("Capture of Jingzhou", {
  targets: [],
  summary: "Joue un tour supplémentaire après celui-ci.",
  resolve: ({ state, controller }) => {
    (state.extraTurns ??= []).unshift(controller);
    log(state, `${playerName(state, controller)} jouera un tour supplémentaire.`);
  },
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Altar of the Brood", {
  complete: true,
  triggered: [
    {
      label: "Un autre de tes permanents arrive : chaque adversaire meule une carte",
      event: "etb",
      condition: (_db, state, me, e) => e.iid !== me.iid && mine(state, me, e.iid),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller).map((i) => state.players[i])) {
          const top = o.library[0];
          if (top) moveCard(state, top, "graveyard");
        }
        log(state, "Chaque adversaire meule une carte (Altar of the Brood).");
      },
    },
  ],
});

defineCard("Gold Pan", {
  complete: true,
  triggered: [{ label: "Arrive : un Trésor", event: "etb", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
});

defineCard("Swiftfoot Boots", {
  complete: true,
  activated: [],
  statics: [{ label: "La créature équipée a la défense talismanique et la célérité", appliesTo: onHost, keywords: ["Hexproof", "Haste"] }],
});

defineCard("Whispersilk Cloak", {
  complete: true,
  statics: [{ label: "La créature équipée ne peut pas être bloquée et a la défense totale", appliesTo: onHost, keywords: ["Unblockable", "Shroud"] }],
});

/** Signets et terrains « {1}, {T} : Ajoutez {W}{U} ». */
export function filterMana(label: string, mana: string, colors: ManaColor[]): ActivatedAbility {
  return {
    label,
    cost: { mana, tap: true },
    isMana: true,
    resolve: ({ state, controller }) => {
      for (const c of colors) state.players[controller].manaPool[c]++;
    },
  };
}
defineCard("Azorius Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {W}{U}", "{1}", ["W", "U"])] });

defineCard("Key to the City", {
  complete: true,
  activated: [
    {
      label: "{T}, défausser une carte : jusqu'à une créature ne peut pas être bloquée ce tour",
      cost: { tap: true, discard: 1 },
      resolve: ({ db, state, controller }) => choose(state, controller, "Key to the City : quelle créature ne peut pas être bloquée ce tour ? (jusqu'à une)", targetOptions(db, state, { kind: "creature", label: "" }, controller), 0, 1, "keyUnblockable"),
    },
  ],
  triggered: [
    {
      label: "Se dégage : tu peux payer {2} pour piocher une carte",
      event: "untapped",
      condition: self,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Key to the City : payer {2} pour piocher une carte ?", "keyDraw", {}),
    },
  ],
});
defineChoice("keyUnblockable", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) grantUntilEndOfTurn(state, t.iid, "Unblockable");
});
defineChoice("keyDraw", (db, state, player, answer) => {
  if (!answer.yes) return;
  if (!payGeneric(db, state, player, 2)) {
    log(state, "Pas assez de mana disponible pour payer {2}.");
    return;
  }
  drawCards(state, player, 1);
});

/** Paie N mana générique avec la réserve (puis le mana des terrains dégagés, automatiquement). */
export function payGeneric(db: CardDb, state: GameState, player: number, n: number): boolean {
  const pool = state.players[player].manaPool;
  const total = Object.values(pool).reduce((a, b) => a + b, 0);
  if (total < n) return false;
  let left = n;
  for (const c of ["C", "W", "U", "B", "R", "G"] as const) {
    const take = Math.min(left, pool[c]);
    pool[c] -= take;
    left -= take;
  }
  void db;
  return true;
}

const BASIC_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
defineCard("Elsewhere Flask", {
  complete: true,
  triggered: [{ label: "Arrive : pioche une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
  activated: [
    {
      label: "Sacrifier : tes terrains deviennent du type de base choisi jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Elsewhere Flask : quel type de terrain de base ?", modes: ["Plaine", "Île", "Marais", "Montagne", "Forêt"], key: "flaskType", data: {} }),
    },
  ],
});
defineChoice("flaskType", (db, state, player, answer) => {
  const type = BASIC_TYPES[answer.mode ?? 0];
  for (const inst of battlefieldOf(state, player)) if (isLand(cardData(db, inst))) grantUntilEndOfTurn(state, inst.iid, `LandType:${type}`);
  log(state, `Les terrains de ${playerName(state, player)} sont des ${type} jusqu'à la fin du tour.`);
});

defineCard("Hedron Archive", {
  complete: true,
  activated: [{ label: "{2}, {T}, sacrifier : pioche deux cartes", cost: { mana: "{2}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 2) }],
});

defineCard("Knight Paladin", {
  complete: true,
  activated: [crew(1, { power: 6, toughness: 6, type: "Vehicle", keywords: [], artifact: true })],
  triggered: [
    {
      label: "Arrive : 4 blessures à chaque adversaire",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 4);
      },
    },
  ],
});

defineCard("Panharmonicon", { complete: true }); // dans le moteur (events.ts)

defineCard("Mind Stone", {
  complete: true,
  activated: [{ label: "{1}, {T}, sacrifier : pioche une carte", cost: { mana: "{1}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Bender's Waterskin", { complete: true }); // se dégage pendant le dégagement des autres : dans le moteur

defineCard("Ichor Wellspring", {
  complete: true,
  triggered: [
    { label: "Arrive : pioche une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
    { label: "Va au cimetière : pioche une carte", event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Reality Acid", {
  complete: true,
  spell: {
    targets: [{ kind: "permanent", label: "Cible : un permanent à enchanter" }],
    summary: "Aura (disparition 3) : quand elle part, le contrôleur du permanent enchanté le sacrifie.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      const host = alive(state, targetCard(item.targets[0]));
      if (inst?.zone !== "battlefield" || !host) return;
      inst.attachedTo = host.iid;
      inst.counters.time = 3;
      log(state, `Reality Acid enchante ${host.name} (3 marqueurs de temps).`);
    },
  },
  triggered: [
    {
      label: "Disparition : retirer un marqueur de temps (sacrifier au dernier)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.counters.time = Math.max(0, (me.counters.time ?? 0) - 1);
        if (me.counters.time === 0) {
          moveCard(state, me.iid, "graveyard");
          log(state, "Reality Acid est sacrifiée (dernier marqueur de temps).");
        }
      },
    },
    {
      label: "En partant : le permanent enchanté est sacrifié",
      event: "leaves",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, event }) => {
        const host = alive(state, event.snapshot?.attachedTo);
        if (!host) return;
        moveCard(state, host.iid, "graveyard");
        log(state, `${host.name} est sacrifié (Reality Acid).`);
      },
    },
  ],
});

defineCard("Omen of the Sea", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regard 2, puis pioche une carte",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        scry(state, controller, 2, { draw: 1 });
      },
    },
  ],
  activated: [{ label: "{2}{U}, sacrifier : regard 2", cost: { mana: "{2}{U}", sacrificeSelf: true }, resolve: ({ state, controller }) => scry(state, controller, 2) }],
});

defineCard("Tale of Tinúviel", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "I — une de tes créatures gagne l'indestructible tant que tu contrôles cette saga",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.lore ?? 0) === 1,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !source) return;
        source.linked = [t.iid];
        log(state, `${t.name} a l'indestructible tant que Tale of Tinúviel reste en jeu.`);
      },
    },
    {
      label: "II — ramener une carte de créature de ton cimetière sur le champ de bataille",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.lore ?? 0) === 2,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        applyEtbRules(db, state, iid, 0);
        log(state, `${state.cards[iid].name} revient sur le champ de bataille.`);
      },
    },
    {
      label: "III — jusqu'à deux de tes créatures gagnent le lien de vie",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.lore ?? 0) === 3,
      resolve: ({ db, state, controller }) => choose(state, controller, "Tale of Tinúviel : jusqu'à deux créatures gagnent le lien de vie", targetOptions(db, state, { kind: "creatureYouControl", label: "" }, controller), 0, 2, "tinuvielLifelink"),
    },
  ],
  statics: [{ label: "Indestructible tant que tu contrôles cette saga", appliesTo: (_db, _s, me, o) => !!me.linked?.includes(o.iid) && o.controller === me.controller, keywords: ["Indestructible"] }],
});
defineChoice("tinuvielLifelink", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) grantUntilEndOfTurn(state, iid, "Lifelink");
});

const hostColor = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance, color: string) => me.attachedTo === o.iid && cardData(db, o).colors.includes(color as never);
defineCard("Steel of the Godhead", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature à enchanter" }],
    summary: "Aura : blanche → +1/+1 et lien de vie ; bleue → +1/+1 et ne peut pas être bloquée.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      const host = alive(state, targetCard(item.targets[0]));
      if (inst?.zone === "battlefield" && host) inst.attachedTo = host.iid;
    },
  },
  statics: [
    { label: "Blanche : +1/+1 et lien de vie", appliesTo: (db, s, me, o) => hostColor(db, s, me, o, "W"), power: 1, toughness: 1, keywords: ["Lifelink"] },
    { label: "Bleue : +1/+1 et ne peut pas être bloquée", appliesTo: (db, s, me, o) => hostColor(db, s, me, o, "U"), power: 1, toughness: 1, keywords: ["Unblockable"] },
  ],
});

defineCard("Gossip's Talent", {
  complete: true,
  activated: [levelUp(2, "{1}{U}"), levelUp(3, "{3}{U}")],
  triggered: [
    { label: "Une de tes créatures arrive : surveillance 1", event: "etb", condition: yourCreatureEnters, resolve: ({ state, controller }) => surveil(state, controller, 1) },
    {
      label: "Niveau 2 — tu attaques : un attaquant de force 3 ou moins ne peut pas être bloqué",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && classLevel(me) >= 2,
      resolve: ({ db, state, controller }) => {
        const opts = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i) => alive(state, i) && power(db, state, state.cards[i]) <= 3);
        choose(state, controller, "Gossip's Talent : quel attaquant de force 3 ou moins ne peut pas être bloqué ?", opts, 1, 1, "keyUnblockable");
      },
    },
    {
      label: "Niveau 3 — une de tes créatures blesse un joueur : tu peux l'exiler puis la renvoyer",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => classLevel(me) >= 3 && mine(state, me, e.iid),
      resolve: ({ state, controller, event }) => {
        if (alive(state, event.iid)) choose(state, controller, `Gossip's Talent : exiler puis renvoyer ${state.cards[event.iid!].name} ?`, [event.iid!], 0, 1, "bragoFlicker");
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

const twoOtherLands = (db: CardDb, state: GameState, controller: number) => battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length >= 3;
for (const name of ["Deserted Beach", "Dreamroot Cascade", "Stormcarved Coast", "Rockfall Vale"]) defineCard(name, { complete: true, etb: { tapped: true, untappedIf: twoOtherLands } });

export const karoo = (name: string) =>
  defineCard(name, {
    complete: true,
    triggered: [
      {
        label: "Arrive : renvoyer un terrain que tu contrôles dans ta main",
        event: "etb",
        condition: self,
        resolve: ({ db, state, controller }) => choose(state, controller, `${name} : quel terrain renvoyer dans ta main ?`, battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => i.iid), 1, 1, "bounceOwnLand"),
      },
    ],
  });
defineChoice("bounceOwnLand", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) moveCard(state, t.iid, "hand");
});
["Azorius Chancery", "Izzet Boilerworks", "Gruul Turf"].forEach(karoo);

for (const name of ["Temple of Enlightenment", "Temple of Abandon", "Temple of Epiphany"]) {
  defineCard(name, { complete: true, triggered: [{ label: "Arrive : regard 1", event: "etb", condition: self, resolve: ({ state, controller }) => scry(state, controller, 1) }] });
}
defineCard("Tranquil Cove", { complete: true, triggered: [{ label: "Arrive : gagne 1 PV", event: "etb", condition: self, resolve: ({ state, controller }) => gainLife(state, controller, 1) }] });
defineCard("Reliquary Tower", { complete: true }); // pas de taille maximale de main : dans le moteur

defineCard("Skycloud Expanse", { complete: true, activated: [filterMana("{1}, {T} : ajouter {W}{U}", "{1}", ["W", "U"])] });

defineCard("Lake-town", {
  complete: true,
  activated: [
    {
      label: "{2}{W}{U}, {T}, sacrifier : deux marqueurs +1/+1 sur un de tes Humains",
      cost: { mana: "{2}{W}{U}", tap: true, sacrificeSelf: true },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : un Humain que tu contrôles", where: (s, db, iid) => hasCreatureType(db, s, s.cards[iid], "Human") }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 2);
      },
    },
  ],
});

defineCard("Celestial Colonnade", {
  complete: true,
  activated: [becomeCreature("{3}{W}{U} : devient un Élémental 4/4 volant et vigilant", "{3}{W}{U}", { power: 4, toughness: 4, type: "Elemental", keywords: ["Flying", "Vigilance"], colors: ["W", "U"] })],
});

defineCard("Restless Anchorage", {
  complete: true,
  activated: [becomeCreature("{1}{W}{U} : devient un Oiseau 2/3 volant", "{1}{W}{U}", { power: 2, toughness: 3, type: "Bird", keywords: ["Flying"], colors: ["W", "U"] })],
  triggered: [{ label: "Attaque : crée un jeton Carte", event: "attacks", condition: self, resolve: ({ state, controller }) => void make(state, controller, MAP) }],
});

defineCard("Restless Vinestalk", {
  complete: true,
  activated: [becomeCreature("{3}{G}{U} : devient une Plante 5/5 avec le piétinement", "{3}{G}{U}", { power: 5, toughness: 5, type: "Plant", keywords: ["Trample"], colors: ["G", "U"] })],
  triggered: [
    {
      label: "Attaque : jusqu'à une autre créature a une force et une endurance de base de 3/3",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => choose(state, controller, "Restless Vinestalk : quelle autre créature devient 3/3 de base jusqu'à la fin du tour ? (jusqu'à une)", targetOptions(db, state, { kind: "creature", label: "" }, controller, source?.iid).filter((i) => i !== source?.iid), 0, 1, "vinestalk33"),
    },
  ],
});
defineChoice("vinestalk33", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  const card = cardData(db, t);
  t.animated = { power: 3, toughness: 3, type: subtypes(card).join(" "), keywords: [] };
  log(state, `${t.name} a une force et une endurance de base de 3/3 jusqu'à la fin du tour.`);
});

export const thriving = (name: string, own: ManaColor) =>
  defineCard(name, {
    complete: true,
    etb: { tapped: true },
    triggered: [
      {
        label: "Arrive : choisir une couleur",
        event: "etb",
        condition: self,
        resolve: ({ state, controller, source }) => {
          const colors = (["W", "U", "B", "R", "G"] as ManaColor[]).filter((c) => c !== own);
          ask(state, { kind: "chooseMode", player: controller, prompt: `${name} : quelle couleur ?`, modes: colors.map((c) => ({ W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert" })[c as "W"]), key: "thrivingColor", data: { iid: source?.iid, colors } });
        },
      },
    ],
  });
defineChoice("thrivingColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (inst) inst.chosenColor = (data.colors as ManaColor[])[answer.mode ?? 0];
});
thriving("Thriving Heath", "W");
thriving("Thriving Isle", "U");

defineCard("Shire Terrace", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifier : chercher un terrain de base (engagé)",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Shire Terrace : choisis un terrain de base." }),
    },
  ],
});

defineCard("Skybridge Towers", {
  complete: true,
  activated: [{ label: "{2}{W}{U}, {T}, sacrifier : pioche une carte", cost: { mana: "{2}{W}{U}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Hobbit Hole", {
  complete: true,
  activated: [
    {
      label: "Cyclage de Halfelin {4} : chercher une carte de Halfelin",
      zone: "hand",
      cost: { mana: "{4}", discardSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Halfling"), { to: "hand", reveal: true, prompt: "Hobbit Hole : choisis une carte de Halfelin." }),
    },
  ],
});

defineCard("Fortified Beachhead", {
  complete: true,
  etb: {
    tapped: true,
    untappedIf: (db, state, controller) =>
      state.players[controller].hand.some((i) => cardData(db, state.cards[i]).typeLine.includes("Soldier")) || battlefieldOf(state, controller).some((i) => hasCreatureType(db, state, i, "Soldier")),
  },
  activated: [
    {
      label: "{5}, {T} : tes Soldats gagnent +1/+1 jusqu'à la fin du tour",
      cost: { mana: "{5}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) if (hasCreatureType(db, state, c, "Soldier")) c.boost = [c.boost[0] + 1, c.boost[1] + 1];
      },
    },
  ],
});

defineCard("Vineglimmer Snarl", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, controller) => state.players[controller].hand.some((i) => /\b(Forest|Island)\b/.test(cardData(db, state.cards[i]).typeLine)) },
});

defineCard("Cascade Bluffs", {
  complete: true,
  activated: [
    filterMana("{U/R}, {T} : ajouter {U}{U}", "{U/R}", ["U", "U"]),
    filterMana("{U/R}, {T} : ajouter {U}{R}", "{U/R}", ["U", "R"]),
    filterMana("{U/R}, {T} : ajouter {R}{R}", "{U/R}", ["R", "R"]),
  ],
});

void isLegendary;
void isValidTarget;
