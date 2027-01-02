// Cartes du deck chatterfang (bracket 3, Archidekt).
// Règles ajoutées au moteur : Chatterfang et Peregrin Took (ops.ts, jetons en plus), « sacrifiez / engagez X »
// (cost.sacrifice.any), sacrifice facultatif au lancement (sacrificeAny), Osteomancer Adept (game/costs.ts),
// Hazel's Brewmaster (game/abilities.ts et lands.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, subtypes } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { copySpell } from "../game.ts";
import { addCounters, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, copyTokens, createTreasures, make, reanimate, scry, self, spell, targetCard } from "./lib/index.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const SQUIRREL = tokenDef("Squirrel", "Token Creature — Squirrel", 1, 1, ["G"]);
const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const CLUE = tokenDef("Clue", "Token Artifact — Clue", null, null, [], [], "{2}, Sacrifice this artifact: Draw a card.");
const BLOOD = tokenDef("Blood", "Token Artifact — Blood", null, null, [], [], "{1}, {T}, Discard a card, Sacrifice this token: Draw a card.");
const MAP = tokenDef("Map", "Token Artifact — Map", null, null, [], [], "{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.");
const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W"]);
const FISH = tokenDef("Fish", "Token Creature — Fish", 1, 1, ["U"]);
const HORROR = tokenDef("Eldrazi Horror", "Token Creature — Eldrazi Horror", 3, 2, []);
const GOAT = tokenDef("Goat", "Token Creature — Goat", 0, 1, ["W"]);
const PLANT = tokenDef("Plant", "Token Creature — Plant", 0, 1, ["G"]);
const DECAYED = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"], ["Decayed"], "This token can't block.");
const MANA: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const isSquirrel = (db: CardDb, state: GameState, c: CardInstance) => hasCreatureType(db, state, c, "Squirrel");
const isFood = (db: CardDb, c: CardInstance) => subtypes(cardData(db, c)).includes("Food");

/** « Une fois par tour » : vrai au premier appel du tour. */
const once = (state: GameState, me: CardInstance, key: string) => {
  const k = `${key}${state.turn}`;
  if (me.activations[k]) return false;
  me.activations[k] = 1;
  return true;
};

/** Ajouter n manas parmi ces couleurs, un choix par mana. */
function addAny(state: GameState, player: number, n: number, colors: ManaColor[]) {
  if (n <= 0) return;
  ask(state, { kind: "chooseMode", player, prompt: `Quelle couleur de mana ? (reste ${n})`, modes: colors.map((c) => COLOR_NAMES[MANA.indexOf(c)]), key: "cfMana", data: { n, colors } });
}
defineChoice("cfMana", (_db, state, player, answer, data) => {
  const colors = data.colors as ManaColor[];
  state.players[player].manaPool[colors[answer.mode ?? 0]]++;
  addAny(state, player, (data.n as number) - 1, colors);
});

const onEtbSelf = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({ label, event: "etb", condition: self, resolve });
const deaths = (label: string, condition: TriggeredAbility["condition"], resolve: TriggeredAbility["resolve"], extra: Partial<TriggeredAbility> = {}): TriggeredAbility => ({ label, event: "dies", condition, resolve, ...extra });
/** La créature morte (instantané) était une créature. */
const deadCreature = (db: CardDb, e: { snapshot?: CardInstance }) => !!e.snapshot && isCreature(cardData(db, e.snapshot));

// ───────────────────────── Créatures ─────────────────────────

defineCard("Chatterfang, Squirrel General", {
  complete: true, // les Écureuils en plus : ops.ts (createToken)
  activated: [
    {
      label: "{B}, sacrifier X Écureuils : la créature ciblée gagne +X/-X",
      cost: { mana: "{B}", sacrifice: { n: 1, any: true, label: "un ou plusieurs Écureuils (X)", filter: (db, state, i) => isSquirrel(db, state, i) } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets, item }) => {
        const t = alive(state, targetCard(targets[0]));
        const x = ((item.data?.costChoices as string[] | undefined) ?? []).length;
        if (!t) return;
        t.boost[0] += x;
        t.boost[1] -= x;
      },
    },
  ],
});

defineCard("Al Bhed Salvagers", {
  complete: true,
  triggered: [
    deaths(
      "Une créature ou un artefact à toi meurt : un adversaire perd 1 PV, tu en gagnes 1",
      (db, _state, me, e) => !!e.snapshot && (e.iid === me.iid || (me.zone === "battlefield" && e.snapshot.controller === me.controller && (isCreature(cardData(db, e.snapshot)) || isArtifact(cardData(db, e.snapshot))))),
      ({ state, controller, targets }) => {
        if (targets[0]?.kind !== "player") return;
        loseLife(state, targets[0].player, 1);
        gainLife(state, controller, 1);
      },
      { fromGraveyard: true, targets: [{ kind: "opponent", label: "Cible : un adversaire" }] },
    ),
  ],
});

defineCard("Deep Forest Hermit", {
  complete: true,
  etb: { withCounters: { time: 3 } },
  triggered: [
    onEtbSelf("Arrive : quatre Écureuils 1/1", ({ state, controller }) => void make(state, controller, SQUIRREL, 4)),
    {
      label: "Disparition : retirer un marqueur de temps (le dernier retiré : la sacrifier)",
      event: "upkeep",
      condition: (_db, _state, me, e) => e.player === me.controller && (me.counters.time ?? 0) > 0,
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield" || !(source.counters.time > 0)) return;
        source.counters.time--;
        log(state, `${source.name} : un marqueur de temps retiré (${source.counters.time}).`);
        if (!source.counters.time) sacrifice(state, source.iid);
      },
    },
  ],
  statics: [{ label: "Les Écureuils que tu contrôles gagnent +1/+1", appliesTo: (db, state, me, o) => o.controller === me.controller && isSquirrel(db, state, o), power: 1, toughness: 1 }],
});

defineCard("Emrakul's Evangel", {
  complete: true,
  activated: [
    {
      label: "{T}, la sacrifier avec d'autres créatures non-Eldrazi : autant d'Horreurs eldrazi 3/2",
      cost: { tap: true, sacrificeSelf: true, sacrifice: { n: 0, any: true, label: "d'autres créatures non-Eldrazi", filter: (db, state, i, src) => i.iid !== src?.iid && isCreature(cardData(db, i)) && !hasCreatureType(db, state, i, "Eldrazi") } },
      resolve: ({ state, controller, item }) => void make(state, controller, HORROR, 1 + ((item.data?.costChoices as string[] | undefined) ?? []).length),
    },
  ],
});

defineCard("Freestrider Lookout", {
  complete: true,
  triggered: [
    {
      label: "Tu commets un crime : un terrain parmi les cinq cartes du dessus (une fois par tour)",
      event: "targeted",
      condition: (_db, state, me, e) => {
        if (e.controller !== me.controller) return false;
        const foes = opponents(state, me.controller);
        const card = e.iid ? state.cards[e.iid] : undefined;
        const spellTarget = e.iid ? state.stack.find((s) => s.iid === e.iid || s.id === e.iid) : undefined;
        const who = e.player ?? spellTarget?.controller ?? (card ? (card.zone === "battlefield" ? card.controller : card.owner) : undefined);
        return who !== undefined && foes.includes(who) && once(state, me, "crime");
      },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 5);
        const lands = top.filter((i) => isLand(cardData(db, state.cards[i])));
        if (lands.length) choose(state, controller, "Freestrider Lookout : un terrain à mettre sur le champ de bataille engagé (ou aucun)", lands, 0, 1, "cfLookout", { top });
        else toBottom(state, controller, top);
      },
    },
  ],
});
/** Le reste au-dessous de la bibliothèque, dans un ordre aléatoire. */
function toBottom(state: GameState, player: number, iids: string[]) {
  const rest = iids.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  const lib = state.players[player].library;
  state.players[player].library = [...lib.filter((i) => !rest.includes(i)), ...rest];
}
defineChoice("cfLookout", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) {
    moveCard(state, iid, "battlefield");
    state.cards[iid].tapped = true;
    log(state, `Freestrider Lookout : ${state.cards[iid].name} arrive engagé.`);
  }
  toBottom(state, player, data.top as string[]);
});

defineCard("Gala Greeters", {
  complete: true,
  triggered: [
    {
      label: "Alliance : marqueur +1/+1, Trésor engagé ou 2 PV (pas deux fois le même dans un tour)",
      event: "etb",
      condition: (db, state, me, e) => e.iid !== me.iid && !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, source }) => {
        if (!source) return;
        const left = [0, 1, 2].filter((m) => !source.activations[`gala${state.turn}m${m}`]);
        if (!left.length) return;
        const names = ["Un marqueur +1/+1 sur Gala Greeters", "Un Trésor engagé", "Gagner 2 PV"];
        ask(state, { kind: "chooseMode", player: controller, prompt: "Gala Greeters : quel effet ?", modes: left.map((m) => names[m]), key: "cfGala", data: { left, iid: source.iid } });
      },
    },
  ],
});
defineChoice("cfGala", (_db, state, player, answer, data) => {
  const m = (data.left as number[])[answer.mode ?? 0];
  const me = state.cards[data.iid as string];
  if (m === undefined || !me) return;
  me.activations[`gala${state.turn}m${m}`] = 1;
  if (m === 0 && me.zone === "battlefield") addCounters(state, me.iid, "+1/+1", 1);
  else if (m === 1) createTreasures(state, player, 1, true);
  else if (m === 2) gainLife(state, player, 2);
});

defineCard("Generous Ent", {
  complete: true,
  triggered: [onEtbSelf("Arrive : une Nourriture", ({ state, controller }) => void make(state, controller, FOOD))],
  activated: [
    {
      label: "Cyclage de Forêt {1}",
      zone: "hand",
      cost: { mana: "{1}", discardSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bForest\b/.test(c.typeLine), { to: "hand", reveal: true, prompt: "Cyclage de Forêt : cherche une carte de Forêt." }),
    },
  ],
});

defineCard("Hazel of the Rootbloom", {
  complete: true,
  activated: [
    {
      label: "{T}, payer 2 PV, engager X jetons : X manas de n'importe quelles couleurs",
      isMana: true,
      cost: { tap: true, life: 2, tapCreatures: { n: 1, any: true, label: "un ou plusieurs jetons dégagés (X)", filter: (_db, _state, i) => !!i.isToken } },
      resolve: ({ state, controller, item }) => addAny(state, controller, ((item.data?.costChoices as string[] | undefined) ?? []).length, MANA),
    },
  ],
  triggered: [
    {
      label: "Étape de fin : copier un jeton que tu contrôles (deux fois si c'est un Écureuil)",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && battlefieldOf(state, me.controller).some((c) => c.isToken),
      targets: [{ kind: "permanent", label: "Cible : un jeton que tu contrôles", where: (state, _db, iid, src) => !!state.cards[iid].isToken && state.cards[iid].controller === state.cards[src ?? ""]?.controller }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) copyTokens(db, state, controller, t, isSquirrel(db, state, t) ? 2 : 1);
      },
    },
  ],
});

/** Exiler jusqu'à une carte d'un cimetière, puis créer une Nourriture. */
const brew = viaChoice("cfBrew", ({ source }) => ({ src: source?.iid }));
const BREW_TARGETS: TriggeredAbility["anyTargets"] = { spec: { kind: "graveyardCard", label: "Cible : une carte d'un cimetière" }, prompt: "Hazel's Brewmaster : exiler jusqu'à une carte d'un cimetière", max: 1 };
defineChoice("cfBrew", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const src = state.cards[data.src as string];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "exile");
    if (src?.zone === "battlefield") src.linked = [...(src.linked ?? []), iid];
  }
  make(state, player, FOOD);
});
defineCard("Hazel's Brewmaster", {
  complete: true, // capacités données aux Nourritures : game/abilities.ts et lands.ts
  triggered: [{ ...onEtbSelf("Arrive : exiler une carte d'un cimetière et créer une Nourriture", brew), anyTargets: BREW_TARGETS }, { label: "Attaque : exiler une carte d'un cimetière et créer une Nourriture", event: "attacks", condition: self, anyTargets: BREW_TARGETS, resolve: brew }],
});

defineCard("Morbid Opportunist", {
  complete: true,
  triggered: [
    deaths(
      "D'autres créatures meurent : piocher (une fois par tour)",
      (db, state, me, e) => e.iid !== me.iid && me.zone === "battlefield" && deadCreature(db, e) && once(state, me, "morbid"),
      ({ state, controller }) => drawCards(state, controller, 1),
    ),
  ],
});

defineCard("Osteomancer Adept", {
  complete: true, // lancement en fourrageant : game/costs.ts
  activated: [
    {
      label: "{T} : ce tour-ci, lancer des créatures de ton cimetière en fourrageant",
      cost: { tap: true },
      resolve: ({ state, controller }) => void (state.players[controller].forageTurn = state.turn),
    },
  ],
});

defineCard("Peregrin Took", {
  complete: true, // la Nourriture en plus : ops.ts (createToken)
  activated: [
    {
      label: "Sacrifier trois Nourritures : piocher une carte",
      cost: { sacrifice: { n: 3, label: "trois Nourritures", filter: (db, _state, i) => isFood(db, i) } },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Priest of Forgotten Gods", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier deux autres créatures : des joueurs perdent 2 PV et sacrifient une créature, {B}{B}, piocher",
      cost: { tap: true, sacrifice: { n: 2, label: "deux autres créatures", filter: (db, _state, i, src) => i.iid !== src?.iid && isCreature(cardData(db, i)) } },
      resolve: ({ state, controller }) => {
        const foes = opponents(state, controller);
        const who = [...foes, controller];
        ask(state, { kind: "chooseMode", player: controller, prompt: "Priest of Forgotten Gods : quels joueurs visés ?", modes: ["Tous les adversaires", ...who.map((p) => playerName(state, p)), "Aucun"], key: "cfPriest", data: { who, foes } });
      },
    },
  ],
});
defineChoice("cfPriest", (db, state, player, answer, data) => {
  const who = data.who as number[];
  const m = answer.mode ?? 0;
  const chosen = m === 0 ? (data.foes as number[]) : m <= who.length ? [who[m - 1]] : [];
  for (const p of chosen) {
    loseLife(state, p, 2);
    const own = battlefieldOf(state, p).filter((c) => isCreature(cardData(db, c))).map((c) => c.iid);
    if (own.length) choose(state, p, "Priest of Forgotten Gods : sacrifie une créature.", own, 1, 1, "cfSacrifice");
  }
  state.players[player].manaPool.B += 2;
  drawCards(state, player, 1);
});
defineChoice("cfSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

defineCard("Thornvault Forager", {
  complete: true, // {T} : {G} — lu par le moteur
  activated: [
    ...(
      [
        ["sacrifier une Nourriture", { sacrifice: { n: 1, label: "une Nourriture", filter: (db: CardDb, _s: GameState, i: CardInstance) => isFood(db, i) } }],
        ["exiler trois cartes de ton cimetière", { exileFromGraveyard: 3 }],
      ] as const
    ).map(([how, cost]): ActivatedAbility => ({ label: `{T}, fourrager (${how}) : deux manas de n'importe quelles couleurs`, isMana: true, cost: { tap: true, ...cost }, resolve: ({ state, controller }) => addAny(state, controller, 2, MANA) })),
    {
      label: "{3}{G}, {T} : chercher une carte d'Écureuil",
      cost: { mana: "{3}{G}", tap: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bSquirrel\b/.test(c.typeLine) || c.keywords.includes("Changeling"), { to: "hand", reveal: true, prompt: "Thornvault Forager : cherche une carte d'Écureuil." }),
    },
  ],
});

defineCard("Tireless Tracker", {
  complete: true,
  triggered: [
    {
      label: "Un terrain arrive sous ton contrôle : enquêter",
      event: "landfall",
      condition: (_db, state, me, e) => (e.player ?? (e.iid ? state.cards[e.iid]?.controller : undefined)) === me.controller,
      resolve: ({ state, controller }) => void make(state, controller, CLUE),
    },
    {
      label: "Tu sacrifies un Indice : marqueur +1/+1",
      event: "sacrificed",
      condition: (db, _state, me, e) => e.player === me.controller && !!e.snapshot && subtypes(cardData(db, e.snapshot)).includes("Clue"),
      resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1)),
    },
  ],
});

defineCard("Vinereap Mentor", {
  complete: true,
  triggered: [
    onEtbSelf("Arrive : une Nourriture", ({ state, controller }) => void make(state, controller, FOOD)),
    deaths("Meurt : une Nourriture", (_db, _state, me, e) => e.iid === me.iid, ({ state, controller }) => void make(state, controller, FOOD), { fromGraveyard: true }),
  ],
});

defineCard("Vraan, Executioner Thane", {
  complete: true,
  triggered: [
    deaths(
      "D'autres créatures à toi meurent : chaque adversaire perd 2 PV, tu en gagnes 2 (une fois par tour)",
      (db, state, me, e) => e.iid !== me.iid && me.zone === "battlefield" && deadCreature(db, e) && e.snapshot!.controller === me.controller && once(state, me, "vraan"),
      ({ state, controller }) => {
        for (const p of opponents(state, controller)) loseLife(state, p, 2);
        gainLife(state, controller, 2);
      },
    ),
  ],
});

const woeEscape = { targets: [], fromGraveyard: true, escape: 4 };
defineCard("Woe Strider", {
  complete: true,
  etb: { counters: (_db, _state, inst) => (inst.castMode === "escape" ? 2 : 0) },
  spell: {
    targets: [],
    summary: "Créature. Évasion {3}{B}{B}.",
    resolve: () => {},
    alt: [{ key: "escape", label: "Évasion {3}{B}{B}, exiler quatre autres cartes de ton cimetière", cost: "{3}{B}{B}", ...woeEscape, available: (_db, state, player, inst) => state.players[player].graveyard.filter((i) => i !== inst.iid).length >= 4 }],
  },
  triggered: [onEtbSelf("Arrive : une Chèvre 0/1", ({ state, controller }) => void make(state, controller, GOAT))],
  activated: [
    {
      label: "Sacrifier une autre créature : regard 1",
      cost: { sacrifice: { n: 1, label: "une autre créature", filter: (db, _state, i, src) => i.iid !== src?.iid && isCreature(cardData(db, i)) } },
      resolve: ({ state, controller }) => scry(state, controller, 1),
    },
  ],
});

defineCard("Jadar, Ghoulcaller of Nephalia", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de fin, aucune créature avec la décomposition : un Zombie 2/2",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && !battlefieldOf(state, me.controller).some((c) => c.token?.keywords.includes("Decayed") || c.grants.includes("Decayed")),
      resolve: ({ state, controller }) => {
        if (!battlefieldOf(state, controller).some((c) => c.token?.keywords.includes("Decayed") || c.grants.includes("Decayed"))) make(state, controller, DECAYED);
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Insidious Roots", {
  complete: true,
  statics: [{ label: "Les jetons de créature ont « {T} : un mana de n'importe quelle couleur »", appliesTo: (db, _state, me, o) => !!o.isToken && o.controller === me.controller && isCreature(cardData(db, o)), manaAny: true }],
  triggered: [
    {
      label: "Des cartes de créature quittent ton cimetière : une Plante 0/1 et un marqueur sur chaque Plante",
      event: "graveyardLeft",
      // « Une ou plusieurs » : un seul déclenchement pour des cartes qui partent ensemble.
      condition: (db, state, me, e) => e.player === me.controller && !!e.snapshot && isCreature(cardData(db, e.snapshot)) && !state.triggers.some((t) => t.source === me.iid),
      resolve: ({ db, state, controller }) => {
        make(state, controller, PLANT);
        for (const c of battlefieldOf(state, controller)) if (hasCreatureType(db, state, c, "Plant")) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Squirrel Nest", {
  complete: true,
  spell: {
    targets: [{ kind: "land", label: "Cible : un terrain à enchanter" }],
    summary: "Aura (terrain) : « {T} : créez un Écureuil 1/1 ».",
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = targets[0];
      if (aura?.zone === "battlefield" && t?.kind === "card") aura.attachedTo = t.iid;
    },
  },
  statics: [
    {
      label: "Le terrain enchanté a « {T} : créez un Écureuil »",
      appliesTo: (_db, _state, me, o) => me.attachedTo === o.iid,
      activated: [{ label: "{T} : un Écureuil 1/1", cost: { tap: true }, resolve: ({ state, controller }) => void make(state, controller, SQUIRREL) }],
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Fountainport", {
  complete: true,
  activated: [
    { label: "{2}, {T}, sacrifier un jeton : piocher", cost: { mana: "{2}", tap: true, sacrifice: { n: 1, label: "un jeton", filter: (_db, _s, i) => !!i.isToken } }, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
    { label: "{3}, {T}, payer 1 PV : un Poisson 1/1", cost: { mana: "{3}", tap: true, life: 1 }, resolve: ({ state, controller }) => void make(state, controller, FISH) },
    { label: "{4}, {T} : un Trésor", cost: { mana: "{4}", tap: true }, resolve: ({ state, controller }) => createTreasures(state, controller, 1) },
  ],
});

defineCard("Great Arashin City", {
  complete: true,
  etb: { tapped: false, untappedIf: (db, state, controller) => battlefieldOf(state, controller).some((c) => isLand(cardData(db, c)) && /\b(Forest|Plains)\b/.test(cardData(db, c).typeLine)) },
  activated: [
    {
      label: "{1}{B}, {T}, exiler une carte de créature de ton cimetière : un Esprit 1/1",
      cost: { mana: "{1}{B}", tap: true, exileFromGraveyard: 1, exileFromGraveyardFilter: (db, _state, i) => isCreature(cardData(db, i)) },
      resolve: ({ state, controller }) => void make(state, controller, SPIRIT),
    },
  ],
});

defineCard("Swarmyard", {
  complete: true,
  activated: [
    {
      label: "{T} : régénérer un Insecte, un Rat, une Araignée ou un Écureuil",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : un Insecte, Rat, Araignée ou Écureuil", where: (state, db, iid) => ["Insect", "Rat", "Spider", "Squirrel"].some((t) => hasCreatureType(db, state, state.cards[iid], t)) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.regen = (t.regen ?? 0) + 1;
      },
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

const CREATURE_PW: TargetSpec = { kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" };
const exileTarget: SpellScript["resolve"] = ({ state, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (t) moveCard(state, t.iid, "exile");
};
spell("Baleful Mastery", {
  targets: [CREATURE_PW],
  summary: "Exile une créature ou un planeswalker (pour {1}{B} : un adversaire pioche).",
  resolve: exileTarget,
  alt: [
    {
      key: "cheap",
      label: "{1}{B} (un adversaire pioche une carte)",
      cost: "{1}{B}",
      instant: true,
      targets: [CREATURE_PW],
      resolve: (ctx) => {
        const foes = opponents(ctx.state, ctx.controller);
        if (foes.length) ask(ctx.state, { kind: "chooseMode", player: ctx.controller, prompt: "Baleful Mastery : quel adversaire pioche ?", modes: foes.map((p) => playerName(ctx.state, p)), key: "cfDraw", data: { foes } });
        exileTarget(ctx);
      },
    },
  ],
});
defineChoice("cfDraw", (_db, state, _p, answer, data) => drawCards(state, (data.foes as number[])[answer.mode ?? 0], 1));

spell("Cache Grab", {
  targets: [],
  summary: "Meule 4, une carte de permanent meulée en main ; une Nourriture si Écureuil.",
  resolve: ({ db, state, controller }) => {
    const milled = mill(state, controller, 4);
    const perms = milled.filter((i) => state.cards[i].zone === "graveyard" && !/Instant|Sorcery/.test(cardData(db, state.cards[i]).typeLine.split(" // ")[0]));
    const squirrel = battlefieldOf(state, controller).some((c) => isSquirrel(db, state, c));
    if (perms.length) choose(state, controller, "Cache Grab : une carte de permanent à reprendre (ou aucune)", perms, 0, 1, "cfCache", { squirrel });
    else if (squirrel) make(state, controller, FOOD);
  },
});
defineChoice("cfCache", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  let squirrel = data.squirrel as boolean;
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "hand");
    squirrel ||= isSquirrel(db, state, state.cards[iid]);
  }
  if (squirrel) make(state, player, FOOD);
});

const chatter: SpellScript["resolve"] = ({ state, controller }) => void make(state, controller, SQUIRREL);
spell("Chatter of the Squirrel", {
  targets: [],
  summary: "Un Écureuil 1/1. Flashback {1}{G}.",
  resolve: chatter,
  alt: [{ key: "flashback", label: "Flashback {1}{G} (depuis le cimetière)", cost: "{1}{G}", targets: [], fromGraveyard: true, resolve: chatter }],
});

spell("Chatterstorm", { targets: [], summary: "Un Écureuil 1/1. Tempête.", resolve: chatter }, {
  triggered: [
    {
      label: "Tempête : une copie par sort lancé avant lui ce tour-ci",
      event: "cast",
      condition: (_db, state, me, e) => {
        if (e.iid !== me.iid) return false;
        e.amount = state.players.reduce((n, p) => n + p.spellsCast, 0) - 1;
        return true;
      },
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => {
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        for (let i = 0; original && i < (event.amount ?? 0); i++) copySpell(state, original, controller);
      },
    },
  ],
});

spell("Culling Ritual", {
  targets: [],
  summary: "Détruit les permanents non-terrain de valeur de mana 2 ou moins ; un {B} ou {G} par permanent détruit.",
  resolve: ({ db, state, controller }) => {
    const doomed = state.battlefield.filter((i) => !isLand(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= 2);
    let n = 0;
    for (const i of doomed) if (destroy(state, db, i)) n++;
    addAny(state, controller, n, ["B", "G"]);
  },
});

spell("Fanatical Offering", {
  targets: [],
  additional: { label: "un artefact ou une créature à sacrifier", zone: "battlefield", filter: (db, _state, i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i)) },
  summary: "Sacrifier un artefact ou une créature : piocher deux cartes, une Carte (Map).",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    make(state, controller, MAP);
  },
});

spell("Many Partings", {
  targets: [],
  summary: "Chercher un terrain de base ; une Nourriture.",
  resolve: ({ db, state, controller }) => {
    searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "hand", reveal: true, prompt: "Many Partings : cherche un terrain de base." });
    make(state, controller, FOOD);
  },
});

spell("Plumb the Forbidden", {
  targets: [],
  sacrificeAny: { label: "des créatures", filter: (db, _state, i) => isCreature(cardData(db, i)) },
  summary: "Piocher une carte et perdre 1 PV, une copie de plus par créature sacrifiée.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 1);
    loseLife(state, controller, 1);
  },
}, {
  triggered: [
    {
      label: "Une copie par créature sacrifiée",
      event: "cast",
      condition: (_db, state, me, e) => e.iid === me.iid && !!state.stack.find((s) => s.iid === me.iid && s.data?.sacrificed),
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => {
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        for (let i = 0; original && i < ((original.data?.sacrificed as number) ?? 0); i++) copySpell(state, original, controller);
      },
    },
  ],
});

spell("Pointed Discussion", {
  targets: [],
  summary: "Piocher deux, perdre 2 PV, un jeton Sang.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    loseLife(state, controller, 2);
    make(state, controller, BLOOD);
  },
});

spell("Putrefy", {
  targets: [{ kind: "permanent", label: "Cible : un artefact ou une créature", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) || isCreature(cardData(db, state.cards[iid])) }],
  summary: "Détruit un artefact ou une créature, sans régénération.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) destroy(state, db, t.iid, true);
  },
});

spell("Swarmyard Massacre", {
  targets: [],
  summary: "Deux Écureuils, puis les autres créatures gagnent -1/-1 par Insecte, Rat, Araignée ou Écureuil à toi.",
  resolve: ({ db, state, controller }) => {
    make(state, controller, SQUIRREL, 2);
    const swarm = (c: CardInstance) => ["Insect", "Rat", "Spider", "Squirrel"].some((t) => hasCreatureType(db, state, c, t));
    const all = state.battlefield.map((i) => state.cards[i]).filter((c) => isCreature(cardData(db, c)));
    const x = all.filter((c) => c.controller === controller && swarm(c)).length;
    for (const c of all) if (!swarm(c)) {
      c.boost[0] -= x;
      c.boost[1] -= x;
    }
  },
});

spell("Unearth", {
  targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature (valeur 3 ou moins) de ton cimetière", where: (state, db, iid, src) => state.cards[iid].owner === state.cards[src ?? ""]?.owner && isCreature(cardData(db, state.cards[iid])) && cardData(db, state.cards[iid]).cmc <= 3 }],
  summary: "Renvoie une créature de valeur 3 ou moins de ton cimetière.",
  resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
});
