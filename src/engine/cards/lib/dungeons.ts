// Bibliothèque commune : s'aventurer dans un donjon.
import type { CardDb } from "../../../shared/cards.ts";
import { defineChoice } from "../../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand } from "../../characteristics.ts";
import { ask } from "../../effects.ts";
import { castWithoutPaying } from "../../game.ts";
import { addCounters, createToken, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, tokenDef } from "../../ops.ts";
import type { GameState } from "../../types.ts";
import { alive, make, targetOptions } from "./base.ts";
import { choose, createTreasures } from "./base.ts";
import { scry } from "./library.ts";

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
