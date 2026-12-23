// Cartes du deck « Edgar Markov » (Vampires, bracket 3, Archidekt).
// Règles ajoutées au moteur : éminence à jetons et folie (events.ts, ops.ts), pioche sautée (Necropotence, turns.ts),
// Voldaren Estate (game/lands.ts), types choisis d'une arrivée (pending.ts : « typeChosen:<carte> »),
// préparé (CardInstance.prepared), Necropotence jouée par l'IA (ai/priority.ts).
import type { Card, CardDb } from "../../shared/cards.ts";
import { costOf, defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { abilityOf } from "../events.ts";
import { applyEtbRules, askCreatureType, askYesNo, autoPay, castWithoutPaying, copySpell, newInstance, offerNewTargets } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, lifeGainedThisTurn, log, loseLife, moveCard, payLife, playerName, sacrifice, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, delay, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { convoke } from "./lib/keywords.ts";

const VAMP_B = tokenDef("Vampire", "Token Creature — Vampire", 1, 1, ["B"]);
const VAMP_WB = tokenDef("Vampire", "Token Creature — Vampire", 1, 1, ["W", "B"], ["Lifelink"], "Lifelink");
const VAMP_W = tokenDef("Vampire", "Token Creature — Vampire", 1, 1, ["W"], ["Lifelink"], "Lifelink");
const VAMP_FLY = tokenDef("Vampire", "Token Creature — Vampire", 2, 2, ["B"], ["Flying"], "Flying");
const BLOOD = tokenDef("Blood", "Token Artifact — Blood", null, null, [], [], "{1}, {T}, Discard a card, Sacrifice this token: Draw a card.");

const isVamp = (db: CardDb, state: GameState, i: CardInstance | undefined) => !!i && hasCreatureType(db, state, i, "Vampire");
const vampCreature = (db: CardDb, state: GameState, i: CardInstance | undefined) => !!i && isCreature(cardData(db, i)) && isVamp(db, state, i);
const vampires = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((o) => isVamp(db, state, o)).map((o) => o.iid);
const myVamps = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield" && vampCreature(db, state, o);
const otherVamps = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && myVamps(db, state, me, o);
const lord = (n: number): StaticAbility => ({ label: `Les autres Vampires ont +${n}/+${n}`, power: n, toughness: n, appliesTo: otherVamps });
const yourUpkeep = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;
const foes = (state: GameState, p: number) => state.players.filter((q) => q.id !== p && !q.lost && !(state.teams && state.teams[q.id] === state.teams[p])).map((q) => q.id);
const counterEach = (db: CardDb, state: GameState, p: number) => vampires(db, state, p).filter((i) => isCreature(cardData(db, state.cards[i]))).forEach((i) => addCounters(state, i, "+1/+1", 1));
const transform = (state: GameState, iid: string, back: boolean) => {
  const c = state.cards[iid];
  if (back) c.transformed = true;
  else delete c.transformed;
  c.damage = c.damage ?? 0;
  log(state, `${c.name} se transforme.`);
};

// ───────────────────────── Commandant ─────────────────────────

defineKeywordAbility("edgarEminence", {
  label: "Éminence : un jeton Vampire 1/1",
  event: "cast",
  condition: () => false,
  resolve: ({ state, controller }) => void make(state, controller, VAMP_B),
});

defineCard("Edgar Markov", {
  complete: true,
  triggered: [
    {
      label: "Éminence : un autre sort de Vampire crée un jeton Vampire 1/1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && e.iid !== me.iid && !!e.iid && isVamp(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => void make(state, controller, VAMP_B),
    },
    {
      label: "Edgar attaque : un marqueur +1/+1 sur chaque Vampire",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => counterEach(db, state, controller),
    },
  ],
});

// ───────────────────────── Seigneurs et créatures ─────────────────────────

defineCard("Legion Lieutenant", { complete: true, statics: [lord(1)] });
defineCard("Markov Baron", { complete: true, statics: [lord(1)], activated: [convoke] });

defineKeywordAbility("madness", {
  label: "Folie : lancer pour {2}{B} ou mettre au cimetière",
  event: "exiled",
  condition: () => false,
  resolve: ({ state, controller, event }) => {
    const c = state.cards[event.iid ?? ""];
    if (c?.zone !== "exile") return;
    askYesNo(state, controller, `Folie : lancer ${c.name} pour {2}{B} ?`, "edMadness", { iid: c.iid });
  },
});
/** La convocation s'applique aussi à la folie : on choisit d'abord les créatures à engager. */
defineChoice("edMadness", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "exile") return;
  if (!answer.yes) return void moveCard(state, c.iid, "graveyard");
  const untapped = battlefieldOf(state, player).filter((o) => !o.tapped && isCreature(cardData(db, o))).map((o) => o.iid);
  if (untapped.length) choose(state, player, "Convocation : engager quelles créatures pour payer la folie ?", untapped, 0, Math.min(3, untapped.length), "edMadnessPay", { iid: c.iid });
  else payMadness(db, state, player, c.iid, []);
});
function payMadness(db: CardDb, state: GameState, player: number, iid: string, helpers: string[]) {
  let generic = 2;
  let black = 1;
  const used: string[] = [];
  for (const h of helpers) {
    const o = alive(state, h);
    if (!o || o.tapped) continue;
    if (black && cardData(db, o).colors.includes("B")) black--;
    else if (generic) generic--;
    else continue;
    used.push(h);
  }
  const cost = `${generic ? `{${generic}}` : ""}${"{B}".repeat(black)}`;
  if (cost && !autoPay(db, state, player, cost)) return void moveCard(state, iid, "graveyard");
  for (const h of used) state.cards[h].tapped = true;
  if (!castWithoutPaying(db, state, player, iid)) moveCard(state, iid, "graveyard");
}
defineChoice("edMadnessPay", (db, state, player, answer, data) => {
  if (state.cards[data.iid as string]?.zone === "exile") payMadness(db, state, player, data.iid as string, answer.iids ?? []);
});

defineCard("Captivating Vampire", {
  complete: true, // +1/+1 aux autres Vampires lu par le compilateur
  activated: [
    {
      label: "Engager cinq Vampires : prendre le contrôle d'une créature (elle devient un Vampire)",
      cost: { tapCreatures: { n: 5, label: "cinq Vampires dégagés", filter: (db, s, i) => vampCreature(db, s, i) } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        if (c.controller !== controller) {
          c.controller = controller;
          c.sick = true;
          log(state, `${playerName(state, controller)} prend le contrôle de ${c.name}.`);
        }
        c.extraTypes = [...(c.extraTypes ?? []), "Vampire"];
      },
    },
  ],
});

defineCard("Bloodline Keeper // Lord of Lineage", {
  complete: true,
  activated: [
    { label: "{T} : un Vampire 2/2 avec le vol", cost: { tap: true }, resolve: ({ state, controller }) => void make(state, controller, VAMP_FLY) },
    {
      label: "{B} : transformer (cinq Vampires ou plus)",
      cost: { mana: "{B}" },
      restriction: (db, state, me) => (vampires(db, state, me.controller).length >= 5 ? null : "Il faut contrôler cinq Vampires ou plus."),
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (me && !me.transformed && vampires(db, state, controller).length >= 5) transform(state, me.iid, true);
      },
    },
  ],
});
defineCard("Lord of Lineage", {
  complete: true, // +2/+2 aux autres Vampires lu par le compilateur
  activated: [{ label: "{T} : un Vampire 2/2 avec le vol", cost: { tap: true }, resolve: ({ state, controller }) => void make(state, controller, VAMP_FLY) }],
});

defineCard("Champion of Dusk", {
  complete: true,
  triggered: [
    {
      label: "Arrive : piocher X cartes et perdre X PV (X = tes Vampires)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = vampires(db, state, controller).length;
        drawCards(state, controller, x);
        loseLife(state, controller, x);
      },
    },
  ],
});

defineCard("Charismatic Conqueror", {
  complete: true,
  triggered: [
    {
      label: "Un artefact ou une créature adverse arrive dégagé : il est engagé ou tu crées un Vampire",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = state.cards[e.iid ?? ""];
        if (!o || o.zone !== "battlefield" || o.tapped || !foes(state, me.controller).includes(o.controller)) return false;
        const c = cardData(db, o);
        return isCreature(c) || isArtifact(c);
      },
      resolve: ({ state, controller, event }) => {
        const o = alive(state, event.iid);
        if (!o || o.tapped) return void make(state, controller, VAMP_W);
        askYesNo(state, o.controller, `Charismatic Conqueror : engager ${o.name} ? (Non : ${playerName(state, controller)} crée un Vampire)`, "edConqueror", { iid: o.iid, owner: controller });
      },
    },
  ],
});
defineChoice("edConqueror", (_db, state, _player, answer, data) => {
  const o = alive(state, data.iid as string);
  if (answer.yes && o && !o.tapped) o.tapped = true;
  else make(state, data.owner as number, VAMP_W);
});

defineCard("Cordial Vampire", {
  complete: true,
  triggered: [
    {
      label: "Cette créature ou une autre meurt : un marqueur +1/+1 sur chaque Vampire",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _state, me, e) => !!e.snapshot && isCreature(cardData(db, e.snapshot)) && (e.iid === me.iid || me.zone === "battlefield"),
      resolve: ({ db, state, controller }) => counterEach(db, state, controller),
    },
  ],
});

defineCard("Creeping Bloodsucker", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : 1 blessure à chaque adversaire, tu gagnes autant de PV",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ db, state, controller, source }) => {
        let dealt = 0;
        for (const f of foes(state, controller)) {
          const before = state.players[f].life;
          dealDamage(state, db, source ?? null, { kind: "player", player: f }, 1);
          dealt += Math.max(0, before - state.players[f].life);
        }
        if (dealt) gainLife(state, controller, dealt);
      },
    },
  ],
});

defineCard("Drana, Liberator of Malakir", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : un marqueur +1/+1 sur tes attaquants",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller }) => {
        for (const a of state.combat?.attacks ?? []) if (alive(state, a.attacker)?.controller === controller) addCounters(state, a.attacker, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Duskborne Skymarcher", {
  complete: true,
  activated: [
    {
      label: "{W}, {T} : un Vampire attaquant gagne +1/+1",
      cost: { mana: "{W}", tap: true },
      targets: [{ kind: "creature", label: "Cible : un Vampire attaquant", where: (s, db, iid) => isVamp(db, s, s.cards[iid]) && !!s.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => pump(state, targetCard(targets[0]) ?? "", 1, 1),
    },
  ],
});

defineCard("Indulgent Aristocrat", {
  complete: true,
  activated: [
    {
      label: "{2}, sacrifier une créature : un marqueur +1/+1 sur chaque Vampire",
      cost: { mana: "{2}", sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      resolve: ({ db, state, controller }) => counterEach(db, state, controller),
    },
  ],
});

defineCard("Marauding Blight-Priest", {
  complete: true,
  triggered: [
    {
      label: "Tu gagnes des PV : chaque adversaire perd 1 PV",
      event: "lifeGained",
      condition: yourUpkeep,
      resolve: ({ state, controller }) => foes(state, controller).forEach((f) => loseLife(state, f, 1)),
    },
  ],
});

const gainOnLoss: TriggeredAbility = {
  label: "Un adversaire perd des PV : tu en gagnes autant",
  event: "lifeLost",
  condition: (_db, state, me, e) => e.player !== undefined && foes(state, me.controller).concat(state.players.filter((p) => p.lost).map((p) => p.id)).includes(e.player) && e.player !== me.controller,
  resolve: ({ state, controller, event }) => gainLife(state, controller, event.amount ?? 0),
};
defineCard("Bloodthirsty Conqueror", { complete: true, triggered: [gainOnLoss] });
defineCard("Exquisite Blood", { complete: true, triggered: [gainOnLoss] });

const graveyardTypes = (db: CardDb, state: GameState, p: number) => {
  const types = new Set<string>();
  for (const f of foes(state, p))
    for (const iid of state.players[f].graveyard)
      for (const t of cardData(db, state.cards[iid]).typeLine.split("—")[0].split(/[^A-Za-z]+/))
        if (/^(Artifact|Battle|Creature|Enchantment|Instant|Land|Planeswalker|Sorcery|Kindred|Tribal)$/.test(t)) types.add(t);
  return types.size;
};
defineCard("Nighthawk Scavenger", {
  complete: true,
  statics: [{ label: "Force : 1 + types de cartes dans les cimetières adverses", power: (db, state, me) => graveyardTypes(db, state, me.controller), appliesTo: (_db, _s, me, o) => o.iid === me.iid }],
});

defineCard("Olivia's Bloodsworn", {
  complete: true, // « ne peut pas bloquer » lu par le moteur
  activated: [
    {
      label: "{R} : un Vampire gagne la célérité",
      cost: { mana: "{R}" },
      targets: [{ kind: "creature", label: "Cible : un Vampire", where: (s, db, iid) => isVamp(db, s, s.cards[iid]) }],
      resolve: ({ state, targets }) => grantUntilEndOfTurn(state, targetCard(targets[0]) ?? "", "Haste"),
    },
  ],
});

defineCard("Qarsi Revenant", {
  complete: true,
  activated: [
    {
      label: "Renouveau {2}{B} : marqueurs vol, contact mortel et lien de vie",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{2}{B}", exileSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) for (const k of ["flying", "deathtouch", "lifelink"]) addCounters(state, c.iid, k, 1);
      },
    },
  ],
});

defineCard("Ruthless Lawbringer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux sacrifier une autre créature pour détruire un permanent non-terrain",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = battlefieldOf(state, controller).filter((o) => o.iid !== source?.iid && isCreature(cardData(db, o))).map((o) => o.iid);
        if (options.length) choose(state, controller, "Ruthless Lawbringer : sacrifier quelle créature ? (aucune = non)", options, 0, 1, "edLawSac", { source: source?.iid });
      },
    },
  ],
});
defineChoice("edLawSac", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  sacrifice(state, c.iid);
  const options = targetOptions(db, state, { kind: "permanent", label: "permanent non-terrain", where: (s, d, iid) => !isLand(cardData(d, s.cards[iid])) }, player, data.source as string);
  options.sort((a, b) => Number(state.cards[a].controller === player) - Number(state.cards[b].controller === player));
  if (options.length) choose(state, player, "Détruire quel permanent non-terrain ?", options, 1, 1, "edLawDestroy");
});
defineChoice("edLawDestroy", (db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) destroy(state, db, c.iid);
});

defineCard("Sanctum Seeker", {
  complete: true,
  triggered: [
    {
      label: "Un Vampire attaque : chaque adversaire perd 1 PV, tu gagnes 1 PV",
      event: "attacks",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isVamp(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => {
        foes(state, controller).forEach((f) => loseLife(state, f, 1));
        gainLife(state, controller, 1);
      },
    },
  ],
});

// Préparé : une copie de Sign in Blood à lancer.
spell("Sign in Blood", {
  summary: "Le joueur ciblé pioche deux cartes et perd 2 PV.",
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  resolve: ({ state, targets }) => {
    const t = targets[0];
    if (t?.kind !== "player") return;
    drawCards(state, t.player, 2);
    loseLife(state, t.player, 2);
  },
});
defineCard("Scheming Silvertongue // Sign in Blood", {
  complete: true,
  triggered: [
    {
      label: "Deuxième phase principale : si tu as gagné 2 PV ce tour, elle devient préparée",
      event: "secondMain",
      condition: (_db, state, me, e) => e.player === me.controller && lifeGainedThisTurn(state, me.controller) >= 2,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) me.prepared = true;
      },
    },
  ],
  activated: [
    {
      label: "Préparé — lancer Sign in Blood ({B}{B})",
      cost: { mana: "{B}{B}" },
      sorcery: true,
      immediate: true,
      restriction: (_db, _s, me) => (me.prepared ? null : "Cette créature n'est pas préparée."),
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me?.prepared) return;
        delete me.prepared;
        const card = cardData(db, me);
        const face = card.faces![1];
        const copy: Card = { ...card, name: "Sign in Blood", manaCost: "{B}{B}", cmc: 2, typeLine: "Sorcery", oracleText: face.oracleText, colors: ["B"], keywords: [], faces: undefined, power: undefined, toughness: undefined, layout: "copy" };
        const iid = `t${state.nextId++}`;
        state.cards[iid] = { ...newInstance(iid, copy.name, controller, "exile", false), isToken: true, token: copy };
        state.players[controller].exile.push(iid);
        if (!castWithoutPaying(db, state, controller, iid)) {
          state.players[controller].exile = state.players[controller].exile.filter((i) => i !== iid);
          delete state.cards[iid];
        }
      },
    },
  ],
});

defineCard("Twilight Prophet", {
  complete: true, // ascension : game/stateBased.ts
  triggered: [
    {
      label: "Ton entretien avec le bénéfice de la cité : révéler, piocher cette carte, drainer sa valeur de mana",
      event: "upkeep",
      condition: (_db, state, me, e) => e.player === me.controller && !!state.players[me.controller].citysBlessing,
      resolve: ({ db, state, controller }) => {
        const iid = state.players[controller].library[0];
        if (!iid) return;
        const x = cardData(db, state.cards[iid]).cmc;
        log(state, `Twilight Prophet révèle ${state.cards[iid].name}.`);
        moveCard(state, iid, "hand");
        foes(state, controller).forEach((f) => loseLife(state, f, x));
        gainLife(state, controller, x);
      },
    },
  ],
});

defineCard("Vampire Nocturnus", {
  complete: true,
  statics: [
    {
      label: "Dessus de bibliothèque noir : +2/+1 et le vol",
      power: 2,
      toughness: 1,
      keywords: ["Flying"],
      appliesTo: (db, state, me, o) => {
        const top = state.players[me.controller].library[0];
        return myVamps(db, state, me, o) && !!top && cardData(db, state.cards[top]).colors.includes("B");
      },
    },
  ],
});

defineCard("Verrak, Warped Sengir", {
  complete: true,
  triggered: [
    {
      label: "Capacité payée avec des PV : tu peux les repayer pour la copier",
      event: "activated",
      condition: (db, state, me, e) => e.player === me.controller && lifePaid(db, state, e.item) > 0,
      resolve: ({ db, state, controller, event }) => {
        const n = lifePaid(db, state, event.item);
        if (n > 0 && state.players[controller].life >= n) askYesNo(state, controller, `Verrak : payer ${n} PV de plus pour copier la capacité ?`, "edVerrak", { item: event.item, n });
      },
    },
  ],
});
function lifePaid(db: CardDb, state: GameState, id: string | undefined): number {
  const item = state.stack.find((s) => s.id === id);
  const src = item?.source ? state.cards[item.source] : undefined;
  if (!item || !src) return 0;
  const ab = abilityOf(db, state, item) as ActivatedAbility | undefined;
  return ab && "cost" in ab ? (costOf(db, state, ab, src).life ?? 0) : 0;
}
defineChoice("edVerrak", (db, state, player, answer, data) => {
  const item = state.stack.find((s) => s.id === data.item);
  const n = data.n as number;
  if (!answer.yes || !item || state.players[player].life < n) return;
  payLife(state, player, n);
  const copy = copySpell(state, item, player);
  offerNewTargets(db, state, player, [copy.id]);
});

defineCard("Vito, Thorn of the Dusk Rose", {
  complete: true,
  triggered: [
    {
      label: "Tu gagnes des PV : un adversaire ciblé en perd autant",
      event: "lifeGained",
      condition: yourUpkeep,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, targets, event }) => {
        if (targets[0]?.kind === "player") loseLife(state, targets[0].player, event.amount ?? 0);
      },
    },
  ],
  activated: [
    {
      label: "{3}{B}{B} : tes créatures gagnent le lien de vie",
      cost: { mana: "{3}{B}{B}" },
      resolve: ({ db, state, controller }) => {
        for (const o of battlefieldOf(state, controller)) if (isCreature(cardData(db, o))) grantUntilEndOfTurn(state, o.iid, "Lifelink");
      },
    },
  ],
});

// ───────────────────────── Cartes à deux faces ─────────────────────────

defineCard("Edgar, Charmed Groom // Edgar Markov's Coffin", {
  complete: true,
  statics: [lord(1)],
  triggered: [
    {
      label: "Edgar meurt : il revient transformé",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, source }) => {
        const c = source ? state.cards[source.iid] : undefined;
        if (!c || c.zone !== "graveyard") return;
        moveCard(state, c.iid, "battlefield");
        c.controller = c.owner;
        c.transformed = true;
        applyEtbRules(db, state, c.iid, 0);
      },
    },
  ],
});
defineCard("Edgar Markov's Coffin", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : un Vampire et un marqueur lignée ; à trois, Edgar revient",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ state, controller, source }) => {
        make(state, controller, VAMP_WB);
        const me = alive(state, source?.iid);
        if (!me?.transformed) return;
        addCounters(state, me.iid, "bloodline", 1);
        if ((me.counters.bloodline ?? 0) >= 3) {
          delete me.counters.bloodline;
          transform(state, me.iid, false);
        }
      },
    },
  ],
});

defineCard("Legion's Landing // Adanto, the First Fort", {
  complete: true,
  triggered: [
    { label: "Arrive : un Vampire 1/1 avec le lien de vie", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, VAMP_W) },
    {
      label: "Tu attaques avec trois créatures ou plus : transformer",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && (e.iids?.length ?? 0) >= 3,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me && !me.transformed) transform(state, me.iid, true);
      },
    },
  ],
});
defineCard("Adanto, the First Fort", {
  complete: true,
  activated: [{ label: "{2}{W}, {T} : un Vampire 1/1 avec le lien de vie", cost: { mana: "{2}{W}", tap: true }, resolve: ({ state, controller }) => void make(state, controller, VAMP_W) }],
});

defineCard("Voldaren Bloodcaster // Bloodbat Summoner", {
  complete: true,
  triggered: [
    {
      label: "Cette créature ou une autre créature non-jeton meurt : un jeton Sang",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _state, me, e) => !!e.snapshot && (e.iid === me.iid || (me.zone === "battlefield" && !e.snapshot.isToken && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)))),
      resolve: ({ state, controller }) => void make(state, controller, BLOOD),
    },
    {
      label: "Cinq jetons Sang : transformer",
      event: "tokenCreated",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && state.cards[e.iid]?.name === "Blood" && bloods(db, state, me.controller).length >= 5,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me && !me.transformed) transform(state, me.iid, true);
      },
    },
  ],
});
const bloods = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((o) => o.isToken && cardData(db, o).name === "Blood").map((o) => o.iid);
defineCard("Bloodbat Summoner", {
  complete: true,
  triggered: [
    {
      label: "Début de ton combat : un jeton Sang devient une Chauve-souris 2/2 volante",
      event: "beginCombat",
      condition: yourUpkeep,
      resolve: ({ db, state, controller }) => {
        const options = bloods(db, state, controller).filter((i) => !isCreature(cardData(db, state.cards[i])));
        if (options.length) choose(state, controller, "Bloodbat Summoner : quel jeton Sang devient une Chauve-souris ? (aucun = non)", options, 0, 1, "edBat");
      },
    },
  ],
});
defineChoice("edBat", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) c.animated = { power: 2, toughness: 2, type: "Bat", keywords: ["Flying", "Haste"], colors: ["B"], lasting: true, artifact: true };
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Banner of Kinship", {
  complete: true,
  etb: { chooseType: true },
  statics: [
    {
      label: "Créatures du type choisi : +1/+1 par marqueur camaraderie",
      power: (_db, _s, me) => me.counters.fellowship ?? 0,
      toughness: (_db, _s, me) => me.counters.fellowship ?? 0,
      appliesTo: (db, state, me, o) => !!me.chosenType && o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, me.chosenType),
    },
  ],
});
defineChoice("typeChosen:Banner of Kinship", (db, state, _p, _a, data) => {
  const me = alive(state, data.iid as string);
  if (!me?.chosenType) return;
  const n = battlefieldOf(state, me.controller).filter((o) => isCreature(cardData(db, o)) && hasCreatureType(db, state, o, me.chosenType!)).length;
  if (n) addCounters(state, me.iid, "fellowship", n);
});

defineCard("Cover of Darkness", {
  complete: true,
  etb: { chooseType: true },
  statics: [{ label: "Les créatures du type choisi ont la peur", keywords: ["Fear"], appliesTo: (db, state, me, o) => !!me.chosenType && o.zone === "battlefield" && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, me.chosenType) }],
});

defineCard("Cathars' Crusade", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi arrive : un marqueur +1/+1 sur chaque créature à toi",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller }) => {
        for (const o of battlefieldOf(state, controller)) if (isCreature(cardData(db, o))) addCounters(state, o.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Necropotence", {
  complete: true, // pioche sautée : game/turns.ts
  triggered: [
    {
      label: "Tu défausses une carte : elle est exilée de ton cimetière",
      event: "toGraveyard",
      condition: (_db, _s, me, e) => e.player === me.controller && e.from === "hand",
      resolve: ({ state, event }) => {
        if (state.cards[event.iid ?? ""]?.zone === "graveyard") moveCard(state, event.iid!, "exile");
      },
    },
  ],
  activated: [
    {
      label: "Payer 1 PV : exiler la carte du dessus, en main à ta prochaine étape de fin",
      cost: { life: 1 },
      resolve: ({ state, controller }) => {
        const iid = state.players[controller].library[0];
        if (!iid) return;
        moveCard(state, iid, "exile");
        log(state, `${playerName(state, controller)} exile une carte face cachée (Necropotence).`);
        delay(state, "edNecro", controller, { iid });
      },
    },
  ],
});
defineChoice("edNecro", (_db, state, player, _a, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "exile") return;
  if (state.activePlayer !== player) return void delay(state, "edNecro", player, data);
  moveCard(state, c.iid, "hand");
});

defineCard("Tarnation Vista", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "En arrivant : choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        ask(state, { kind: "chooseMode", player: controller, prompt: "Tarnation Vista : choisis une couleur", modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "edColor", data: { iid: source?.iid } });
      },
    },
  ],
  activated: [
    {
      label: "{1}, {T} : un mana de chaque couleur de tes permanents monocolores",
      cost: { mana: "{1}", tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) => {
        const colors = new Set<ManaColor>();
        for (const o of battlefieldOf(state, controller)) {
          const c = cardData(db, o).colors;
          if (c.length === 1) colors.add(c[0] as ManaColor);
        }
        for (const c of colors) state.players[controller].manaPool[c]++;
      },
    },
  ],
});
defineChoice("edColor", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c) c.chosenColor = (["W", "U", "B", "R", "G"] as const)[answer.mode ?? 2];
});

defineCard("Voldaren Estate", {
  complete: true, // les deux capacités de mana sont lues par game/lands.ts
  activated: [
    {
      label: "{5}, {T} : un jeton Sang ({1} de moins par Vampire)",
      cost: { mana: "{5}", tap: true },
      costFor: (db, state, me) => {
        const n = Math.max(0, 5 - vampires(db, state, me.controller).length);
        return { mana: n ? `{${n}}` : "", tap: true };
      },
      resolve: ({ state, controller }) => void make(state, controller, BLOOD),
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

defineCard("Agadeem's Awakening // Agadeem, the Undercrypt", {
  complete: true,
  spell: {
    summary: "Renvoie de ton cimetière des cartes de créature de valeurs de mana différentes, chacune X ou moins.",
    targets: [],
    resolve: ({ db, state, controller, x }) => agadeem(db, state, controller, x, []),
  },
});
function agadeem(db: CardDb, state: GameState, player: number, x: number, picked: string[]) {
  const used = new Set(picked.map((i) => cardData(db, state.cards[i]).cmc));
  const options = state.players[player].graveyard.filter((i) => {
    const c = cardData(db, state.cards[i]);
    return !picked.includes(i) && isCreature(c) && c.cmc <= x && !used.has(c.cmc);
  });
  options.sort((a, b) => cardData(db, state.cards[b]).cmc - cardData(db, state.cards[a]).cmc);
  if (options.length) return void choose(state, player, "Agadeem's Awakening : quelle créature renvoyer ? (aucune = terminé)", options, 0, 1, "edAgadeem", { x, picked });
  // Elles reviennent ensemble.
  for (const iid of picked) moveCard(state, iid, "battlefield");
  for (const iid of picked) if (state.cards[iid]?.zone === "battlefield") applyEtbRules(db, state, iid, 0);
}
defineChoice("edAgadeem", (db, state, player, answer, data) => {
  const x = data.x as number;
  const picked = data.picked as string[];
  const iid = answer.iids?.[0];
  if (iid) return agadeem(db, state, player, x, [...picked, iid]);
  for (const i of picked) moveCard(state, i, "battlefield");
  for (const i of picked) if (state.cards[i]?.zone === "battlefield") applyEtbRules(db, state, i, 0);
});

const shrinkExcept = (db: CardDb, state: GameState, n: number, spare: (o: CardInstance) => boolean) => {
  const hit = state.battlefield.map((i) => state.cards[i]).filter((o) => isCreature(cardData(db, o)) && !spare(o)).map((o) => o.iid);
  for (const iid of hit) pump(state, iid, -n, -n);
};
spell("Olivia's Wrath", {
  summary: "Chaque créature non-Vampire a -X/-X, X étant le nombre de tes Vampires.",
  targets: [],
  resolve: ({ db, state, controller }) => shrinkExcept(db, state, vampires(db, state, controller).length, (o) => isVamp(db, state, o)),
});
spell("Crippling Fear", {
  summary: "Choisis un type de créature : les autres créatures ont -3/-3.",
  targets: [],
  resolve: ({ db, state, controller }) => askCreatureType(db, state, controller, "Crippling Fear : quel type épargner ?", "edFear", {}),
});
defineChoice("edFear", (db, state, _p, answer, data) => {
  const type = (data.modes as string[])[answer.mode ?? 0];
  shrinkExcept(db, state, 3, (o) => hasCreatureType(db, state, o, type));
});

spell("Pact of the Serpent", {
  summary: "Le joueur ciblé pioche X cartes et perd X PV, X étant ses créatures du type choisi.",
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  resolve: ({ db, state, controller, targets }) => {
    if (targets[0]?.kind === "player") askCreatureType(db, state, controller, "Pact of the Serpent : quel type ?", "edPact", { who: targets[0].player });
  },
});
defineChoice("edPact", (db, state, _p, answer, data) => {
  const type = (data.modes as string[])[answer.mode ?? 0];
  const who = data.who as number;
  const x = battlefieldOf(state, who).filter((o) => isCreature(cardData(db, o)) && hasCreatureType(db, state, o, type)).length;
  drawCards(state, who, x);
  loseLife(state, who, x);
});

spell("Painful Truths", {
  summary: "Convergence : pioche X cartes et perds X PV, X = couleurs de mana dépensées.",
  targets: [],
  resolve: ({ state, controller, item }) => {
    const spent = (item.iid ? state.cards[item.iid]?.manaSpent : undefined) ?? {};
    const x = Object.entries(spent).filter(([c, n]) => c !== "C" && (n ?? 0) > 0).length;
    drawCards(state, controller, x);
    loseLife(state, controller, x);
  },
});

spell("Stinging Study", {
  summary: "Pioche X cartes et perds X PV, X = valeur de mana d'un de tes commandants (champ de bataille ou zone de commandement).",
  targets: [],
  resolve: ({ db, state, controller }) => {
    const x = Math.max(0, ...Object.values(state.cards).filter((c) => c.isCommander && c.owner === controller && (c.zone === "battlefield" || c.zone === "command")).map((c) => cardData(db, c).cmc));
    drawCards(state, controller, x);
    loseLife(state, controller, x);
  },
});

spell("Ruinous Ultimatum", {
  summary: "Détruit tous les permanents non-terrain des adversaires.",
  targets: [],
  resolve: ({ db, state, controller }) => {
    const hit = state.battlefield.filter((i) => foes(state, controller).includes(state.cards[i].controller) && !isLand(cardData(db, state.cards[i])));
    for (const iid of hit) destroy(state, db, iid);
  },
});

const windsExile = (db: CardDb, state: GameState, iids: string[]) => {
  const count = new Map<number, number>();
  for (const iid of iids) {
    const c = alive(state, iid);
    if (!c) continue;
    count.set(c.controller, (count.get(c.controller) ?? 0) + 1);
    moveCard(state, iid, "exile");
  }
  for (const [p, n] of count) searchLibrary(db, state, p, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, max: n, prompt: "Winds of Abandon : cherche des terrains de base" });
};
spell("Winds of Abandon", {
  summary: "Exile une créature adverse (surcharge : toutes) ; son contrôleur cherche un terrain de base.",
  targets: [{ kind: "creature", label: "Cible : une créature que tu ne contrôles pas", where: (s, _db, iid, src) => !src || foes(s, s.cards[src].controller).includes(s.cards[iid].controller) }],
  resolve: ({ db, state, targets }) => windsExile(db, state, [targetCard(targets[0]) ?? ""]),
  alt: [
    {
      key: "overload",
      label: "Surcharge {4}{W}{W} : chaque créature que tu ne contrôles pas",
      cost: "{4}{W}{W}",
      targets: [],
      resolve: ({ db, state, controller }) => windsExile(db, state, state.battlefield.filter((i) => foes(state, controller).includes(state.cards[i].controller) && isCreature(cardData(db, state.cards[i])))),
    },
  ],
});

spell(
  "Insatiable Avarice",
  modalSpell({
    cost: "{B}",
    pick: "any",
    combos: [[0], [1], [0, 1]],
    costOf: (combo) => ({ "0": "{2}{B}", "1": "{B}{B}{B}", "0,1": "{2}{B}{B}{B}" })[combo.join(",")] ?? null,
    summary: "Spree : {2} — chercher une carte et la mettre au-dessus ; {B}{B} — un joueur pioche trois cartes et perd 3 PV.",
    modes: [
      {
        name: "chercher une carte (au-dessus)",
        targets: [],
        run: ({ db, state, controller, item, targets }) => {
          const both = item.iid ? state.cards[item.iid]?.castMode === "modes2" : false;
          const who = targets[0]?.kind === "player" ? targets[0].player : undefined;
          searchLibrary(db, state, controller, () => true, { to: "library-top", prompt: "Insatiable Avarice : choisis une carte", ...(both && who !== undefined ? { then: { key: "edAvarice", data: { who } } } : {}) });
        },
      },
      {
        name: "un joueur pioche trois cartes et perd 3 PV",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ state, item, targets }) => {
          // Avec les deux modes, la pioche suit la recherche (mode « chercher »).
          if (item.iid && state.cards[item.iid]?.castMode === "modes2") return;
          if (targets[0]?.kind === "player") avarice(state, targets[0].player);
        },
      },
    ],
  }),
);
function avarice(state: GameState, who: number) {
  drawCards(state, who, 3);
  loseLife(state, who, 3);
}
defineChoice("edAvarice", (_db, state, _p, _a, data) => avarice(state, data.who as number));

