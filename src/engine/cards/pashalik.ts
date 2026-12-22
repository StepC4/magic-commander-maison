// Cartes du deck « Pashalik Mons » (gobelins), ajout du 2026-12-22.
// Règles ajoutées au moteur pour ces cartes : traversée des terrains (characteristics.ts : canBlock), Anger (keywords),
// Torbran (ops.ts : modifyDamage), Squee the Immortal (costs.ts : playableBy), Conspicuous Snoop (abilities.ts, costs.ts),
// capacités « au début de votre entretien » depuis le cimetière (events.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, isPermanentCard, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { keywordTrigger } from "../events.ts";
import { askYesNo, autoPay } from "../game.ts";
import { copySpell } from "../game/stack.ts";
import { dealDamage, destroy, drawCards, log, moveCard, playerName, shuffle, sacrifice, tokenDef } from "../ops.ts";
import { isOpponent, nextTurnNumberOf } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, spell, targetCard } from "./lib/base.ts";
import { fight } from "./lib/common.ts";
import { orderCards } from "./lib/library.ts";
import { equip, putOnto } from "./lib/keywords.ts";

const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const HASTY_GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"], ["Haste"]);

const isGoblin = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Goblin");
const goblinCreatures = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)) && isGoblin(db, state, i));
const allGoblins = (db: CardDb, state: GameState) => state.battlefield.map((i) => state.cards[i]).filter((i) => isGoblin(db, state, i));
/** Carte dont les capacités activées remplacent celles reconnues automatiquement. */
const ownCard = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);
const mine = (me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield";
const goblinCost = { n: 1, label: "un Gobelin", filter: (db: CardDb, state: GameState, i: CardInstance) => isGoblin(db, state, i) };
const creatureCost = { n: 1, label: "une créature", filter: (db: CardDb, _s: GameState, i: CardInstance) => isCreature(cardData(db, i)) };

const otherGoblins = (p: number, t: number, controlledOnly: boolean, extra: string[] = []) => ({
  label: "Les autres Gobelins reçoivent un bonus",
  appliesTo: (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.iid !== me.iid && (!controlledOnly || o.controller === me.controller) && isCreature(cardData(db, o)) && isGoblin(db, state, o),
  power: p,
  toughness: t,
  keywords: extra,
});

/** Exile le dessus de la bibliothèque d'un joueur ; la carte reste jouable par `player` jusqu'au tour donné. */
function exileTop(state: GameState, from: number, player: number, n: number, until: number, extra: Record<string, unknown> = {}): string[] {
  const out: string[] = [];
  for (let k = 0; k < n; k++) {
    const top = state.players[from].library[0];
    if (!top) break;
    moveCard(state, top, "exile");
    state.cards[top].playable = { player, until, ...extra };
    out.push(top);
  }
  if (out.length) log(state, `${playerName(state, player)} exile ${out.map((i) => state.cards[i].name).join(", ")} : jouable${out.length > 1 ? "s" : ""}.`);
  return out;
}
const untilNextTurnEnd = (state: GameState, player: number) => nextTurnNumberOf(state, player);

/** « Vous pouvez mettre une carte Gobelin de votre main sur le champ de bataille » (Lackey, Instigator). */
function putGoblinFromHand(db: CardDb, state: GameState, player: number, filter: (i: CardInstance) => boolean) {
  const opts = state.players[player].hand.filter((i) => isGoblin(db, state, state.cards[i]) && filter(state.cards[i]));
  choose(state, player, "Mettre un Gobelin de ta main sur le champ de bataille ? (aucun = non)", opts, 0, 1, "pmPut");
}
defineChoice("pmPut", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") {
    log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille.`);
    putOnto(db, state, iid, player);
  }
});

// ───────────────────────── Commandant ─────────────────────────

const gobDied = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; snapshot?: CardInstance }) => {
  const s = e.snapshot;
  if (!s) return false;
  return e.iid === me.iid || (s.controller === me.controller && isGoblin(db, state, s));
};

defineCard("Pashalik Mons", {
  complete: true,
  triggered: [
    {
      label: "Un Gobelin à toi meurt : 1 blessure à n'importe quelle cible",
      event: "dies",
      fromGraveyard: true,
      condition: gobDied,
      targets: [{ kind: "any", label: "Cible : 1 blessure" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
  ],
  activated: [
    { label: "{3}{R}, sacrifier un Gobelin : deux jetons Gobelin 1/1", cost: { mana: "{3}{R}", sacrifice: goblinCost }, resolve: ({ state, controller }) => void make(state, controller, GOBLIN, 2) },
  ],
});

// ───────────────────────── Seigneurs et bonus ─────────────────────────

defineCard("Goblin King", { complete: true, statics: [otherGoblins(1, 1, false, ["Mountainwalk"])] });

defineCard("Goblin Trashmaster", {
  complete: true,
  statics: [otherGoblins(1, 1, true)],
  activated: [
    {
      label: "Sacrifier un Gobelin : détruire un artefact",
      cost: { sacrifice: goblinCost },
      targets: [{ kind: "artifact", label: "Cible : un artefact" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

defineCard("Rundvelt Hordemaster", {
  complete: true,
  statics: [otherGoblins(1, 1, true)],
  triggered: [
    {
      label: "Un Gobelin à toi meurt : exile le dessus de ta bibliothèque (créature Gobelin jouable)",
      event: "dies",
      fromGraveyard: true,
      condition: gobDied,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const ok = isCreature(cardData(db, state.cards[top])) && isGoblin(db, state, state.cards[top]);
        moveCard(state, top, "exile");
        if (ok) state.cards[top].playable = { player: controller, until: untilNextTurnEnd(state, controller), spellOnly: true };
        log(state, `${playerName(state, controller)} exile ${state.cards[top].name}${ok ? " : jouable jusqu'à la fin de son prochain tour" : ""}.`);
      },
    },
  ],
});

defineCard("Goblin Warchief", {
  complete: true,
  costReductions: [{ label: "Les sorts de Gobelin coûtent {1} de moins", amount: (db, state, me, s) => (s.controller === me.controller && isGoblin(db, state, s) ? 1 : 0) }],
  statics: [{ label: "Tes Gobelins ont la célérité", appliesTo: (db, state, me, o) => mine(me, o) && isCreature(cardData(db, o)) && isGoblin(db, state, o), keywords: ["Haste"] }],
});

defineCard("Torbran, Thane of Red Fell", { complete: true }); // +2 blessures : ops.ts (modifyDamage)

defineCard("Anger", { complete: true }); // célérité depuis le cimetière : characteristics.ts (keywords)

defineCard("Heraldic Banner", {
  complete: true,
  spell: {
    targets: [],
    summary: "Choisis une couleur.",
    resolve: ({ state, item, controller }) => {
      if (item.iid) ask(state, { kind: "chooseMode", player: controller, prompt: "Heraldic Banner : quelle couleur ?", modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "bannerColor", data: { iid: item.iid } });
    },
  },
  statics: [{ label: "+1/+0 aux créatures de la couleur choisie", appliesTo: (db, _s, me, o) => !!me.chosenColor && mine(me, o) && isCreature(cardData(db, o)) && cardData(db, o).colors.includes(me.chosenColor as never), power: 1 }],
});
defineChoice("bannerColor", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenColor = (["W", "U", "B", "R", "G"] as const)[answer.mode ?? 3];
  log(state, `${playerName(state, player)} choisit la couleur ${["blanche", "bleue", "noire", "rouge", "verte"][answer.mode ?? 3]} (Heraldic Banner).`);
});

// ───────────────────────── Équipements ─────────────────────────

const onEquipped = (keywords: string[], p = 0, t = 0) => ({
  label: keywords.join(", ") || "Bonus",
  appliesTo: (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid,
  keywords,
  power: p,
  toughness: t,
});

ownCard("Basilisk Collar", { complete: true, statics: [onEquipped(["Deathtouch", "Lifelink"])], activated: [equip("{2}")] });
ownCard("Gorgon's Head", { complete: true, statics: [onEquipped(["Deathtouch"])], activated: [equip("{2}")] });
ownCard("Sword of the Animist", {
  complete: true,
  statics: [onEquipped([], 1, 1)],
  activated: [equip("{2}")],
  triggered: [
    {
      label: "Attaque : chercher un terrain de base (arrive engagé)",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, prompt: "Sword of the Animist : un terrain de base ? (aucun = non)" }),
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

ownCard("Skirk Prospector", {
  complete: true,
  activated: [{ label: "Sacrifier un Gobelin : ajouter {R}", cost: { sacrifice: goblinCost }, isMana: true, resolve: ({ state, controller }) => void state.players[controller].manaPool.R++ }],
});

ownCard("Destructive Digger", {
  complete: true,
  activated: [
    {
      label: "{3}, {T}, sacrifier un artefact ou un terrain : piocher",
      cost: { mana: "{3}", tap: true, sacrifice: { n: 1, label: "un artefact ou un terrain", filter: (db, _s, i) => isArtifact(cardData(db, i)) || isLand(cardData(db, i)) } },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

const echo = (cost: string): TriggeredAbility => ({
  label: `Écho ${cost}`,
  event: "upkeep",
  condition: (_db, _s, me, e) => e.player === me.controller && me.echoPaid !== me.controller,
  resolve: ({ state, source, controller }) => {
    if (source?.zone !== "battlefield") return;
    source.echoPaid = controller;
    askYesNo(state, controller, `${source.name} : payer l'écho ${cost} ? (Non : elle est sacrifiée)`, "pmEcho", { iid: source.iid, cost });
  },
});
defineChoice("pmEcho", (db, state, player, answer, data) => {
  const inst = alive(state, data.iid as string);
  if (!inst) return;
  if (answer.yes && autoPay(db, state, player, data.cost as string)) log(state, `${playerName(state, player)} paie l'écho de ${inst.name}.`);
  else {
    log(state, `${inst.name} est sacrifié (écho non payé).`);
    sacrifice(state, inst.iid);
  }
});

const marshalToken: TriggeredAbility["resolve"] = ({ state, controller }) => void make(state, controller, GOBLIN);
defineCard("Mogg War Marshal", {
  complete: true,
  triggered: [
    echo("{1}{R}"),
    { label: "Arrive : un jeton Gobelin", event: "etb", condition: self, resolve: marshalToken },
    { label: "Meurt : un jeton Gobelin", event: "dies", fromGraveyard: true, condition: self, resolve: marshalToken },
  ],
});

defineCard("Goblin Matron", {
  complete: true,
  triggered: [{ label: "Arrive : chercher une carte Gobelin", event: "etb", condition: self, resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bGoblin\b/.test(c.typeLine) || c.keywords.includes("Changeling"), { to: "hand", reveal: true, prompt: "Goblin Matron : une carte Gobelin ? (aucune = non)" }) }],
});

defineCard("Goblin Lackey", {
  complete: true,
  triggered: [
    {
      label: "Blesse un joueur : mettre un permanent Gobelin de ta main en jeu",
      event: "damage",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.player !== undefined,
      resolve: ({ db, state, controller }) => putGoblinFromHand(db, state, controller, (i) => isPermanentCard(cardData(db, i))),
    },
  ],
});

defineCard("Warren Instigator", {
  complete: true,
  triggered: [
    {
      label: "Blesse un adversaire : mettre une créature Gobelin de ta main en jeu",
      event: "damage",
      condition: (_db, state, me, e) => e.iid === me.iid && e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ db, state, controller }) => putGoblinFromHand(db, state, controller, (i) => isCreature(cardData(db, i))),
    },
  ],
});

defineCard("Goblin Bushwhacker", {
  complete: true,
  spell: { targets: [], summary: "Kicker {R}.", alt: [{ key: "kicked", label: "Avec kicker {R}", cost: "{R}{R}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "Arrive (kické) : tes créatures +1/+0 et célérité",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "kicked",
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          pump(state, c.iid, 1, 0);
          grantUntilEndOfTurn(state, c.iid, "Haste");
        }
      },
    },
  ],
});

ownCard("Goblin Sharpshooter", {
  complete: true,
  // « Ne se dégage pas pendant votre étape de dégagement » : géré par le moteur.
  triggered: [{ label: "Une créature meurt : se dégage", event: "dies", condition: () => true, resolve: ({ state, source }) => { if (source?.zone === "battlefield") source.tapped = false; } }],
  activated: [
    {
      label: "{T} : 1 blessure à n'importe quelle cible",
      cost: { tap: true },
      targets: [{ kind: "any", label: "Cible : 1 blessure" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
  ],
});

defineCard("Grenzo, Havoc Raiser", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : provoquer une de ses créatures ou exiler le dessus de sa bibliothèque",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && e.player !== undefined,
      resolve: ({ db, state, controller, event }) => {
        const who = event.player!;
        const goadable = battlefieldOf(state, who).some((i) => isCreature(cardData(db, i)));
        ask(state, { kind: "chooseMode", player: controller, prompt: `Grenzo (${playerName(state, who)}) : quel mode ?`, modes: goadable ? ["Exiler le dessus de sa bibliothèque", "Provoquer une de ses créatures"] : ["Exiler le dessus de sa bibliothèque"], key: "grenzoMode", data: { who } });
      },
    },
  ],
});
defineChoice("grenzoMode", (db, state, player, answer, data) => {
  const who = data.who as number;
  if (answer.mode === 1) {
    choose(state, player, "Grenzo : quelle créature provoquer ?", battlefieldOf(state, who).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid), 1, 1, "grenzoGoad");
  } else exileTop(state, who, player, 1, state.turn, { anyMana: true, spellOnly: true });
});
defineChoice("grenzoGoad", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.goadedBy = player;
  log(state, `${c.name} est provoqué.`);
});

/** Mentor : marqueur sur une créature attaquante de force inférieure. */
const mentor: TriggeredAbility = {
  label: "Mentor",
  event: "attacks",
  condition: self,
  targets: [
    {
      kind: "creatureYouControl",
      label: "Cible : créature attaquante de force inférieure",
      where: (state, db, iid, src) => {
        const me = src ? state.cards[src] : undefined;
        const t = state.cards[iid];
        return !!me && !!t && !!state.combat?.attacks.some((a) => a.attacker === iid) && power(db, state, t) < power(db, state, me);
      },
    },
  ],
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) t.counters["+1/+1"] = (t.counters["+1/+1"] ?? 0) + 1;
  },
};

/** « Créez un jeton Gobelin au début du combat pendant votre tour ». */
const combatToken = (hasty: boolean, mustAttack: boolean): TriggeredAbility => ({
  label: "Début du combat : un jeton Gobelin 1/1",
  event: "beginCombat",
  condition: (_db, _s, me, e) => e.player === me.controller,
  resolve: ({ state, controller }) => {
    for (const iid of make(state, controller, hasty ? HASTY_GOBLIN : GOBLIN)) {
      if (!hasty) grantUntilEndOfTurn(state, iid, "Haste");
      if (mustAttack) grantUntilEndOfTurn(state, iid, "Attacks each combat if able");
    }
  },
});

defineCard("Legion Warboss", { complete: true, triggered: [mentor, combatToken(false, true)] });

defineCard("Goblin Rabblemaster", {
  complete: true,
  statics: [{ label: "Tes autres Gobelins attaquent à chaque combat", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && isGoblin(db, state, o), keywords: ["Attacks each combat if able"] }],
  triggered: [
    combatToken(true, false),
    {
      label: "Attaque : +1/+0 par autre Gobelin attaquant",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, source }) => {
        if (!source) return;
        const n = (state.combat?.attacks ?? []).filter((a) => a.attacker !== source.iid && state.cards[a.attacker] && isGoblin(db, state, state.cards[a.attacker])).length;
        if (n) pump(state, source.iid, n, 0);
      },
    },
  ],
});

defineCard("Goblin Piledriver", {
  complete: true,
  triggered: [
    {
      label: "Attaque : +2/+0 par autre Gobelin attaquant",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, source }) => {
        if (!source) return;
        const n = (state.combat?.attacks ?? []).filter((a) => a.attacker !== source.iid && state.cards[a.attacker] && isGoblin(db, state, state.cards[a.attacker])).length;
        if (n) pump(state, source.iid, 2 * n, 0);
      },
    },
  ],
});

defineCard("Conspicuous Snoop", {
  complete: true,
  // Capacités activées du dessus de la bibliothèque : game/abilities.ts ; carte révélée : game/costs.ts.
  statics: [{ label: "Sorts de Gobelin depuis le dessus de ta bibliothèque", appliesTo: (db, state, me, o) => o.zone === "library" && o.owner === me.controller && isGoblin(db, state, o), castFromTop: true }],
});

ownCard("Dark-Dweller Oracle", {
  complete: true,
  activated: [{ label: "{1}, sacrifier une créature : exiler le dessus (jouable ce tour)", cost: { mana: "{1}", sacrifice: creatureCost }, resolve: ({ state, controller }) => void exileTop(state, controller, controller, 1, state.turn) }],
});

defineCard("Muxus, Goblin Grandee", {
  complete: true,
  triggered: [
    {
      label: "Arrive : révèle six cartes, les créatures Gobelin de valeur 5 ou moins arrivent",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 6);
        log(state, `Muxus révèle : ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        const hits = top.filter((i) => { const c = cardData(db, state.cards[i]); return isCreature(c) && isGoblin(db, state, state.cards[i]) && c.cmc <= 5; });
        const rest = top.filter((i) => !hits.includes(i));
        shuffle(state, rest);
        for (const i of rest) moveCard(state, i, "library", "bottom");
        for (const i of hits) putOnto(db, state, i, controller);
      },
    },
    {
      label: "Attaque : +1/+1 par autre Gobelin",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, source, controller }) => {
        if (!source) return;
        const n = goblinCreatures(db, state, controller).filter((i) => i.iid !== source.iid).length;
        if (n) pump(state, source.iid, n, n);
      },
    },
  ],
});

ownCard("Krenko, Mob Boss", {
  complete: true,
  activated: [{ label: "{T} : X jetons Gobelin (X = tes Gobelins)", cost: { tap: true }, resolve: ({ db, state, controller }) => void make(state, controller, GOBLIN, battlefieldOf(state, controller).filter((i) => isGoblin(db, state, i)).length) }],
});

defineCard("Goblin Ringleader", {
  complete: true,
  triggered: [
    {
      label: "Arrive : révèle quatre cartes, les Gobelins vont en main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        log(state, `Goblin Ringleader révèle : ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        const hits = top.filter((i) => isGoblin(db, state, state.cards[i]));
        for (const i of hits) moveCard(state, i, "hand");
        orderCards(state, controller, top.filter((i) => !hits.includes(i)), "bottom");
      },
    },
  ],
});

ownCard("Goblin Bombardment", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : 1 blessure à n'importe quelle cible",
      cost: { sacrifice: creatureCost },
      targets: [{ kind: "any", label: "Cible : 1 blessure" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
  ],
});

ownCard("Brash Taunter", {
  complete: true,
  triggered: [
    {
      label: "Blessé : autant de blessures à un adversaire ciblé",
      event: "damage",
      condition: (_db, _s, me, e) => e.target === me.iid,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, source, targets, event }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], event.amount ?? 0);
      },
    },
  ],
  activated: [
    {
      label: "{2}{R}, {T} : se bat contre une autre créature",
      cost: { mana: "{2}{R}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ db, state, source, targets }) => void fight(db, state, source?.iid, targetCard(targets[0])),
    },
  ],
});

defineCard("Goblin Guide", {
  complete: true,
  triggered: [
    {
      label: "Attaque : le défenseur révèle le dessus (terrain : en main)",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, event }) => {
        const who = event.defender;
        const top = who === undefined ? undefined : state.players[who].library[0];
        if (!top || who === undefined) return;
        const land = isLand(cardData(db, state.cards[top]));
        log(state, `${playerName(state, who)} révèle ${state.cards[top].name}${land ? " : terrain, il va dans sa main" : ""}.`);
        if (land) moveCard(state, top, "hand");
      },
    },
  ],
});

defineCard("Foundry Street Denizen", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature rouge arrive : +1/+0",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c)) && cardData(db, c).colors.includes("R" as never);
      },
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") pump(state, source.iid, 1, 0);
      },
    },
  ],
});

defineCard("Volley Veteran", {
  complete: true,
  triggered: [
    {
      label: "Arrive : blessures égales au nombre de tes Gobelins à une créature adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature adverse" }],
      resolve: ({ db, state, source, targets, controller }) => {
        const t = targetCard(targets[0]);
        if (t) dealDamage(state, db, source ?? null, { kind: "card", iid: t }, battlefieldOf(state, controller).filter((i) => isGoblin(db, state, i)).length);
      },
    },
  ],
});

ownCard("Gempalm Incinerator", {
  complete: true,
  activated: [
    {
      label: "Cyclage {1}{R}",
      zone: "hand",
      cost: { mana: "{1}{R}", discardSelf: true },
      resolve: ({ state, controller, source }) => {
        drawCards(state, controller, 1);
        state.triggers.push(keywordTrigger(state, "gempalm", controller, "Gempalm Incinerator : blessures à une créature ciblée", { kind: "draw", player: controller }, source?.iid));
      },
    },
  ],
});
defineKeywordAbility("gempalm", {
  label: "Gempalm Incinerator",
  event: "draw",
  condition: () => false,
  targets: [{ kind: "creature", label: "Cible : une créature (tu peux ne rien infliger)" }],
  resolve: ({ db, state, targets, source }) => {
    const t = targetCard(targets[0]);
    if (t) dealDamage(state, db, source ?? null, { kind: "card", iid: t }, allGoblins(db, state).length);
  },
});

defineCard("Squee, the Immortal", { complete: true }); // lancement depuis le cimetière / l'exil : game/costs.ts (playableBy)

defineCard("Squee, Goblin Nabob", {
  complete: true,
  triggered: [
    {
      label: "Entretien : revenir du cimetière dans la main",
      event: "upkeep",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => me.zone === "graveyard" && e.player === me.owner,
      resolve: ({ state, source, controller }) => {
        if (source?.zone === "graveyard") askYesNo(state, controller, "Reprendre Squee, Goblin Nabob en main ?", "pmSquee", { iid: source.iid });
      },
    },
  ],
});
defineChoice("pmSquee", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (answer.yes && c?.zone === "graveyard") moveCard(state, c.iid, "hand");
});

ownCard("Hanweir Battlements", {
  complete: true,
  activated: [
    {
      label: "{R}, {T} : la créature ciblée acquiert la célérité",
      cost: { mana: "{R}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Haste");
      },
    },
    {
      // La fusion demande Hanweir Garrison (absente de l'application) : la capacité reste indisponible.
      label: "{3}{R}{R}, {T} : fusionner avec Hanweir Garrison",
      cost: { mana: "{3}{R}{R}", tap: true },
      restriction: () => "Il faut posséder et contrôler une créature nommée Hanweir Garrison.",
      resolve: () => undefined,
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

const impulse = (name: string) =>
  spell(name, { targets: [], summary: "Exile les deux cartes du dessus ; jouables jusqu'à la fin de ton prochain tour.", resolve: ({ state, controller }) => void exileTop(state, controller, controller, 2, untilNextTurnEnd(state, controller)) });
impulse("Wrenn's Resolve");
impulse("Reckless Impulse");

spell("Wild Guess", {
  targets: [],
  additional: { label: "une carte à défausser", zone: "hand", discard: true, filter: () => true },
  summary: "Défausse une carte, pioche deux cartes.",
  resolve: ({ state, controller }) => void drawCards(state, controller, 2),
});

spell(
  "Rob the Archives",
  {
    targets: [],
    summary: "Exile les deux cartes du dessus, jouables ce tour.",
    alt: [{ key: "casualty", label: "Casualty 1 : sacrifier une créature de force 1+ (le sort est copié)", cost: "{1}{R}", targets: [], additional: { label: "une créature de force 1 ou plus", zone: "battlefield", filter: (db, state, i) => isCreature(cardData(db, i)) && power(db, state, i) >= 1 } }],
    resolve: ({ state, controller }) => void exileTop(state, controller, controller, 2, state.turn),
  },
  {
    triggered: [
      {
        label: "Casualty : copie le sort",
        event: "cast",
        fromGraveyard: true,
        condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "casualty",
        resolve: ({ state, source, controller }) => {
          const item = state.stack.find((s) => s.iid === source?.iid && !s.ability);
          if (item) copySpell(state, item, controller);
        },
      },
    ],
  },
);

spell("Wild Magic Surge", {
  targets: [{ kind: "permanentOpponent", label: "Cible : un permanent adverse" }],
  summary: "Détruit un permanent adverse ; son contrôleur révèle jusqu'à un permanent partageant un type.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const who = t.controller;
    const types = cardData(db, t).typeLine.split("—")[0].match(/Artifact|Creature|Enchantment|Land|Planeswalker|Battle/g) ?? [];
    destroy(state, db, t.iid);
    const lib = state.players[who].library;
    const revealed: string[] = [];
    let found: string | undefined;
    for (const iid of lib) {
      revealed.push(iid);
      const c = cardData(db, state.cards[iid]);
      if (isPermanentCard(c) && types.some((ty) => c.typeLine.split("—")[0].includes(ty))) {
        found = iid;
        break;
      }
    }
    log(state, `${playerName(state, who)} révèle : ${revealed.map((i) => state.cards[i].name).join(", ")}.`);
    const rest = revealed.filter((i) => i !== found);
    shuffle(state, rest);
    for (const i of rest) moveCard(state, i, "library", "bottom");
    if (found) putOnto(db, state, found, who);
  },
});
