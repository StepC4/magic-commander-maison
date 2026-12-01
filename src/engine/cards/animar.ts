// Cartes du deck Animar, Soul of Elements : créatures à bas coût, recherches de créatures,
// évocation et distorsion, copies, contre-sorts et protections.
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type AltCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isPlaneswalker, isSorcery, power } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay, counterItem, stackItemSpecs } from "../game.ts";
import { addCounters, createToken, dealDamage, drawCards, gainLife, log, moveCard, playerName, tokenDef } from "../ops.ts";
import { isValidTarget } from "../targets.ts";
import type { CardInstance, GameState, ManaColor, StackItem, Target } from "../types.ts";
import { earthbend } from "./bristly.ts";
import { choose, delay } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const BIRD = tokenDef("Bird", "Token Creature — Bird", 1, 1, ["W"], ["Flying"]);
const SHAPESHIFTER = tokenDef("Shapeshifter", "Token Creature — Shapeshifter", 1, 1, [], ["Changeling"]);
const MUTAGEN = tokenDef("Mutagen", "Token Artifact — Mutagen", null, null, [], [], "{1}, {T}, Sacrifice this token: Put a +1/+1 counter on target creature. Activate only as a sorcery.");

function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));

/** Nombre de couleurs parmi les permanents que vous contrôlez (Vivid). */
function colorsAmong(db: CardDb, state: GameState, player: number): ManaColor[] {
  const set = new Set<string>();
  for (const i of battlefieldOf(state, player)) for (const c of cardData(db, i).colors) set.add(c);
  return WUBRG.filter((c) => set.has(c));
}

const powerOf = (c: Card) => {
  const n = parseInt(c.power ?? "0", 10);
  return Number.isNaN(n) ? 0 : n;
};

const toHandSearch = (db: CardDb, state: GameState, player: number, filter: (c: Card) => boolean, prompt: string) =>
  searchLibrary(db, state, player, filter, { to: "hand", reveal: true, prompt });

const costMv = (item: StackItem) => ((item.data?.costMv as number[] | undefined) ?? [])[0] ?? 0;

/** Évocation : sacrifiée en arrivant. */
const evokeSacrifice: TriggeredAbility = {
  label: "Évoquée : sacrifiée",
  event: "etb",
  condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "evoke",
  resolve: ({ state, source }) => {
    if (source?.zone !== "battlefield") return;
    moveCard(state, source.iid, "graveyard");
    log(state, `${source.name} (évoquée) est sacrifiée.`);
  },
};

/** Distorsion : lancée pour son coût de distorsion depuis la main, exilée à la prochaine étape de fin. */
export function warpSpell(cost: string, summary: string): SpellScript {
  return {
    targets: [],
    summary,
    alt: [{ key: "warp", label: `Distorsion ${cost}`, cost, targets: [], available: (_db, _s, _p, inst) => inst.zone === "hand" }],
    resolve: ({ state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield" && inst.castMode === "warp") delay(state, "warpExile", controller, { iid: inst.iid });
    },
  };
}

function cycling(cost: string): ActivatedAbility {
  return { label: `Cyclage ${cost}`, zone: "hand", cost: { mana: cost, discardSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) };
}

function spiritGuide(color: ManaColor): ActivatedAbility {
  return {
    label: `Exiler cette carte de ta main : ajouter {${color}}`,
    zone: "hand",
    cost: { exileSelf: true },
    isMana: true,
    resolve: ({ state, controller }) => {
      state.players[controller].manaPool[color]++;
    },
  };
}

/** Choix successifs de cibles « n'importe quelle cible » (joueurs, créatures, planeswalkers). */
function anyTargetOptions(db: CardDb, state: GameState, player: number, sourceIid?: string): string[] {
  const out: string[] = [];
  const spec = { kind: "any" as const, label: "" };
  for (const p of state.players) if (isValidTarget(state, db, spec, { kind: "player", player: p.id }, player, sourceIid)) out.push(`p:${p.id}`);
  for (const iid of state.battlefield) if (isValidTarget(state, db, spec, { kind: "card", iid }, player, sourceIid)) out.push(`c:${iid}`);
  return out;
}

function optionLabel(state: GameState, o: string): string {
  return o.startsWith("p:") ? playerName(state, parseInt(o.slice(2), 10)) : (state.cards[o.slice(2)]?.name ?? "?");
}

function optionTarget(o: string): Target {
  return o.startsWith("p:") ? { kind: "player", player: parseInt(o.slice(2), 10) } : { kind: "card", iid: o.slice(2) };
}

/** Batroc : jusqu'à N cibles différentes, chacune subit des blessures égales à la force de la source. */
function pickDamageTargets(db: CardDb, state: GameState, player: number, source: string, left: number, done: string[]) {
  if (left <= 0) return;
  const options = anyTargetOptions(db, state, player, source).filter((o) => !done.includes(o));
  if (!options.length) return;
  ask(state, {
    kind: "chooseMode",
    player,
    prompt: `${state.cards[source]?.name ?? "La source"} : quelle cible ? (encore ${left} possible(s))`,
    modes: ["Aucune autre cible", ...options.map((o) => optionLabel(state, o))],
    key: "damageTargets",
    data: { source, left, done, options },
  });
}

defineChoice("damageTargets", (db, state, player, answer, data) => {
  const mode = answer.mode ?? 0;
  if (mode === 0) return;
  const options = data.options as string[];
  const pick = options[mode - 1];
  const src = state.cards[data.source as string];
  if (pick && src) dealDamage(state, db, src, optionTarget(pick), power(db, state, src));
  pickDamageTargets(db, state, player, data.source as string, (data.left as number) - 1, [...(data.done as string[]), pick]);
});

/** Combat : chaque créature inflige des blessures égales à sa force à l'autre. */
function fight(db: CardDb, state: GameState, a: string, b: string, exileB = false) {
  const x = alive(state, a);
  const y = alive(state, b);
  if (!x || !y) return;
  if (exileB) y.exileIfDies = true;
  log(state, `${x.name} se bat contre ${y.name}.`);
  const px = power(db, state, x);
  const py = power(db, state, y);
  dealDamage(state, db, x, { kind: "card", iid: y.iid }, px);
  dealDamage(state, db, y, { kind: "card", iid: x.iid }, py);
}

defineChoice("fightWith", (db, state, _p, answer, data) => {
  const b = answer.iids?.[0];
  if (b) fight(db, state, data.a as string, b, !!data.exile);
});

const oppCreatures = (db: CardDb, state: GameState, player: number) =>
  state.battlefield.filter((i) => state.cards[i].controller !== player && isCreature(cardData(db, state.cards[i])) && isValidTarget(state, db, { kind: "creatureOpponent", label: "" }, { kind: "card", iid: i }, player));

/** Changer la cible d'un sort ou d'une capacité vers ce permanent (Spellskite, Hydroelectric Specimen). */
function redirect(db: CardDb, state: GameState, player: number, to: string, filter: (item: StackItem) => boolean, who: string) {
  // Seulement les sorts et capacités pour lesquels ce permanent serait une cible légale.
  const items = state.stack.filter((s) => s.targets.length > 0 && filter(s) && redirectIndex(db, state, s, to) >= 0);
  if (!items.length) {
    log(state, `${who} : aucun sort ou capacité à rediriger.`);
    return;
  }
  ask(state, {
    kind: "chooseMode",
    player,
    prompt: `${who} : quelle cible changer vers ${state.cards[to]?.name} ?`,
    modes: ["Aucune", ...items.map((s) => s.label)],
    key: "redirect",
    data: { to, items: items.map((s) => s.id) },
  });
}

defineChoice("redirect", (db, state, _p, answer, data) => {
  const id = (data.items as string[])[(answer.mode ?? 0) - 1];
  const item = state.stack.find((s) => s.id === id);
  const to = alive(state, data.to as string);
  if (!item || !to) return;
  const i = redirectIndex(db, state, item, to.iid);
  if (i < 0) {
    log(state, `${to.name} n'est pas une cible légale pour « ${item.name} » : la cible ne change pas.`);
    return;
  }
  item.targets[i] = { kind: "card", iid: to.iid };
  item.label = item.label.replace(/ → .*$/, ` → ${to.name}`);
  state.events.push({ kind: "targeted", iid: to.iid, controller: item.controller, item: item.id });
  log(state, `La cible de « ${item.name} » devient ${to.name}.`);
  void db;
});

/** Index de la cible qu'on peut remplacer par `to` (cible légale pour cette spec), ou -1. */
function redirectIndex(db: CardDb, state: GameState, item: StackItem, to: string): number {
  const specs = stackItemSpecs(db, state, item);
  const sourceIid = item.ability ? item.source : item.iid;
  return item.targets.findIndex((t, i) => {
    if (t.kind === "card" && t.iid === to) return false;
    const spec = specs[i];
    return !!spec && isValidTarget(state, db, spec, { kind: "card", iid: to }, item.controller, sourceIid);
  });
}

function singleTargetSpell(db: CardDb, state: GameState, item: StackItem): boolean {
  const c = item.iid && !item.ability ? state.cards[item.iid] : undefined;
  return !!c && item.targets.length === 1 && (isInstant(cardData(db, c)) || isSorcery(cardData(db, c)));
}

// ───────────────────────── Commandant ─────────────────────────

defineCard("Animar, Soul of Elements", {
  complete: true, // protection contre le blanc et le noir : lue dans le texte
  triggered: [
    {
      label: "Tu lances une créature : marqueur +1/+1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
  costReductions: [
    {
      label: "Les sorts de créature coûtent {1} de moins par marqueur +1/+1 sur Animar",
      amount: (db, _s, me, spell) => (isCreature(cardData(db, spell)) && spell.owner === me.controller ? (me.counters["+1/+1"] ?? 0) : 0),
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Abundant Countryside", {
  complete: true, // mana réservé aux créatures : géré par le moteur
  activated: [
    {
      label: "{6}, {T} : créer un Changeforme 1/1",
      cost: { mana: "{6}", tap: true },
      resolve: ({ state, controller }) => {
        createToken(state, controller, SHAPESHIFTER, 1);
        log(state, `${playerName(state, controller)} crée un Changeforme 1/1 (changelin).`);
      },
    },
  ],
});

const sacDraw: ActivatedAbility = { label: "{1}, {T}, sacrifier : piocher une carte", cost: { mana: "{1}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) };
defineCard("Fiery Islet", { complete: true, activated: [sacDraw] });
defineCard("Waterlogged Grove", { complete: true, activated: [sacDraw] });

defineCard("Starting Town", {
  complete: true,
  etb: {
    tapped: true,
    untappedIf: (_db, state, ctrl) => state.activePlayer === ctrl && Math.floor((state.turn - 1) / state.players.length) < 3,
  },
});

defineChoice("payLifeUntapped", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  const life = data.life as number;
  if (answer.yes && state.players[player].life >= life) {
    state.players[player].life -= life;
    log(state, `${playerName(state, player)} paie ${life} PV : ${inst.name} arrive dégagé.`);
  } else inst.tapped = true;
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Aether Channeler", {
  complete: true,
  triggered: [
    {
      label: "Choisir un mode : Oiseau, renvoyer un permanent ou piocher",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Aether Channeler : choisis un mode.",
          modes: ["Créer un Oiseau 1/1 volant", "Renvoyer un autre permanent non-terrain dans la main de son propriétaire", "Piocher une carte"],
          key: "channeler",
          data: { iid: source?.iid },
        }),
    },
  ],
});

defineChoice("channeler", (db, state, player, answer, data) => {
  const mode = answer.mode ?? 0;
  if (mode === 0) {
    createToken(state, player, BIRD, 1);
    log(state, `${playerName(state, player)} crée un Oiseau 1/1 volant.`);
  } else if (mode === 1) {
    const options = state.battlefield.filter((i) => i !== data.iid && !isLand(cardData(db, state.cards[i])) && isValidTarget(state, db, { kind: "nonlandPermanent", label: "" }, { kind: "card", iid: i }, player, data.iid as string));
    choose(state, player, "Aether Channeler : quel permanent renvoyer dans la main de son propriétaire ?", options, 1, 1, "toHand");
  } else drawCards(state, player, 1);
});

defineCard("Ancestral Statue", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer un permanent non-terrain que tu contrôles dans ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const options = battlefieldOf(state, controller).filter((i) => !isLand(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Ancestral Statue : quel permanent non-terrain renvoyer dans ta main ?", options, 1, 1, "toHand");
      },
    },
  ],
});

defineCard("Badgermole Cub", {
  complete: true, // {G} supplémentaire quand on engage une créature pour du mana : géré par le moteur
  triggered: [{ label: "Earthbend 1", event: "etb", condition: self, resolve: ({ db, state, controller }) => earthbend(db, state, controller, 1) }],
});

const kick = (n: number): AltCost => ({ key: `kick${n}`, label: `Multikicker ×${n}`, cost: `{${1 + 2 * n}}{R}`, targets: [] });
defineCard("Batroc the Leaper", {
  complete: true,
  spell: { targets: [], summary: "Multikicker {2} : un marqueur +1/+1 par kick, puis blessures à autant de cibles.", alt: [kick(1), kick(2), kick(3), kick(4)], resolve: () => undefined },
  etb: { counters: (_db, _s, inst) => (inst.castMode?.startsWith("kick") ? parseInt(inst.castMode.slice(4), 10) : 0) },
  triggered: [
    {
      label: "Blessures égales à sa force à jusqu'à X cibles",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.castMode?.startsWith("kick"),
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        pickDamageTargets(db, state, controller, source.iid, parseInt(source.castMode?.slice(4) ?? "0", 10), []);
      },
    },
  ],
});

const creatureFilter = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));

defineCard("Birthing Pod", {
  complete: true,
  activated: [
    {
      label: "{1}{G/P}, {T}, sacrifier une créature : chercher une créature de valeur de mana +1",
      cost: { mana: "{1}{G/P}", tap: true, sacrifice: { n: 1, label: "une créature", filter: creatureFilter } },
      sorcery: true,
      resolve: ({ db, state, controller, item }) => {
        const mv = costMv(item) + 1;
        searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc === mv, { to: "battlefield", prompt: `Choisis une créature de valeur de mana ${mv}.` });
      },
    },
  ],
});

defineCard("Bloom Tender", {
  complete: true,
  activated: [
    {
      label: "{T} : un mana de chaque couleur parmi tes permanents",
      cost: { tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) => {
        const colors = colorsAmong(db, state, controller);
        for (const c of colors) state.players[controller].manaPool[c]++;
        log(state, `${playerName(state, controller)} ajoute ${colors.map((c) => `{${c}}`).join("") || "rien"}.`);
      },
    },
  ],
});

defineCard("Broadside Bombardiers", {
  complete: true,
  activated: [
    {
      label: "Vantardise — sacrifier une autre créature ou un artefact : 2 + sa valeur de mana en blessures",
      cost: {
        sacrifice: { n: 1, label: "une autre créature ou un artefact", filter: (db, _s, inst) => inst.name !== "Broadside Bombardiers" && (isCreature(cardData(db, inst)) || isArtifact(cardData(db, inst))) },
      },
      oncePerTurn: true,
      restriction: (_db, state, inst) => (inst.attackedTurn === state.turn ? null : "Seulement si cette créature a attaqué ce tour-ci."),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets, item }) => dealDamage(state, db, source ?? null, targets[0], 2 + costMv(item)),
    },
  ],
});

defineCard("Cloud of Faeries", {
  complete: true,
  activated: [cycling("{2}")],
  triggered: [
    {
      label: "Dégager jusqu'à deux terrains",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = state.battlefield.filter((i) => state.cards[i].tapped && isLand(cardData(db, state.cards[i])));
        choose(state, controller, "Cloud of Faeries : quels terrains dégager (jusqu'à deux) ?", lands, 0, 2, "untapChosen");
      },
    },
  ],
});

defineChoice("untapChosen", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]) state.cards[iid].tapped = false;
});

defineCard("Destiny Spinner", {
  complete: true, // « ne peuvent pas être contrecarrés » : géré par le moteur
  activated: [
    {
      label: "{3}{G} : un terrain devient un Élémental X/X piétinement, célérité",
      cost: { mana: "{3}{G}" },
      targets: [{ kind: "land", label: "Cible : un terrain que tu contrôles", where: (state, _db, iid) => state.cards[iid].controller === state.priority }],
      resolve: ({ db, state, controller, targets }) => {
        const land = alive(state, targetCard(targets[0]));
        if (!land) return;
        const x = battlefieldOf(state, controller).filter((i) => isEnchantment(cardData(db, i))).length;
        land.animated = { power: x, toughness: x, type: "Elemental", keywords: ["Trample", "Haste"] };
        log(state, `${land.name} devient un Élémental ${x}/${x} avec le piétinement et la célérité.`);
      },
    },
  ],
});

defineCard("Drix Fatemaker", {
  complete: true,
  spell: warpSpell("{1}{G}", "Créature 3/2 ; distorsion {1}{G}."),
  statics: [
    {
      label: "Tes créatures avec un marqueur +1/+1 ont le piétinement",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && (o.counters["+1/+1"] ?? 0) > 0,
      keywords: ["Trample"],
    },
  ],
});

defineCard("Elvish Spirit Guide", { complete: true, activated: [spiritGuide("G")] });
defineCard("Simian Spirit Guide", { complete: true, activated: [spiritGuide("R")] });

defineCard("Explosive Prodigy", {
  complete: true,
  triggered: [
    {
      label: "X blessures à une créature adverse (X = couleurs parmi tes permanents)",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ db, state, controller, source, targets }) => dealDamage(state, db, source ?? null, targets[0], colorsAmong(db, state, controller).length),
    },
  ],
});

const discardCreature = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));
const tutorCreature: ActivatedAbility["resolve"] = ({ db, state, controller }) => toHandSearch(db, state, controller, (c) => isCreature(c), "Choisis une créature à mettre dans ta main.");

defineCard("Fauna Shaman", {
  complete: true,
  activated: [{ label: "{G}, {T}, défausser une créature : chercher une créature", cost: { mana: "{G}", tap: true, discard: 1, discardFilter: discardCreature }, resolve: tutorCreature }],
});

defineCard("Survival of the Fittest", {
  complete: true,
  activated: [{ label: "{G}, défausser une créature : chercher une créature", cost: { mana: "{G}", discard: 1, discardFilter: discardCreature }, resolve: tutorCreature }],
});

defineCard("Formidable Speaker", {
  complete: true,
  triggered: [
    {
      label: "Défausser une carte pour chercher une créature",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) =>
        choose(state, controller, "Formidable Speaker : défausser une carte pour chercher une créature ? (aucune = non)", state.players[controller].hand, 0, 1, "speakerDiscard"),
    },
  ],
  activated: [
    {
      label: "{1}, {T} : dégager un autre permanent",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "permanent", label: "Cible : un autre permanent", where: (state, _db, iid) => state.cards[iid].name !== "Formidable Speaker" }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.tapped = false;
      },
    },
  ],
});

defineChoice("speakerDiscard", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid) return;
  moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
  toHandSearch(db, state, player, (c) => isCreature(c), "Choisis une créature à mettre dans ta main.");
});

defineCard("Haywire Mite", {
  complete: true,
  triggered: [{ label: "Meurt : gagner 2 PV", event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => gainLife(state, controller, 2) }],
  activated: [
    {
      label: "{G}, sacrifier : exiler un artefact ou enchantement non-créature",
      cost: { mana: "{G}", sacrificeSelf: true },
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst) return;
        moveCard(state, inst.iid, "exile");
        log(state, `${inst.name} est exilé.`);
      },
    },
  ],
});

defineCard("Hexing Squelcher", {
  complete: true, // ne peut pas être contrecarré, ward (2 PV) : gérés par le moteur
  statics: [
    {
      label: "Tes autres créatures ont « Ward—Payez 2 PV »",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)),
      wardLife: 2,
    },
  ],
});

defineCard("Hydroelectric Specimen // Hydroelectric Laboratory", {
  complete: true, // face arrière (terrain) : gérée par le moteur
  triggered: [
    {
      label: "Changer la cible d'un éphémère ou rituel à cible unique vers cette créature",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.backFace,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        redirect(db, state, controller, source.iid, (s) => singleTargetSpell(db, state, s), "Hydroelectric Specimen");
      },
    },
  ],
});

defineCard("Imperial Recruiter", {
  complete: true,
  triggered: [
    {
      label: "Chercher une créature de force 2 ou moins",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => toHandSearch(db, state, controller, (c) => isCreature(c) && powerOf(c) <= 2, "Choisis une créature de force 2 ou moins."),
    },
  ],
});

/** Vorace : X marqueurs ; si X ≥ 5, on pioche. */
const ravenousDraw: TriggeredAbility = {
  label: "Vorace : piocher si X vaut 5 ou plus",
  event: "etb",
  condition: (_db, _s, me, e) => e.iid === me.iid && (me.castX ?? 0) >= 5,
  resolve: ({ state, controller }) => drawCards(state, controller, 1),
};

defineCard("Mawloc", {
  complete: true,
  etb: { counters: (_db, _s, _i, x) => x },
  triggered: [
    ravenousDraw,
    {
      label: "Se bat contre une créature adverse (exilée si elle meurt)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        choose(state, controller, "Mawloc : contre quelle créature adverse se battre ? (jusqu'à une)", oppCreatures(db, state, controller), 0, 1, "fightWith", { a: source.iid, exile: true });
      },
    },
  ],
});

defineCard("Zoanthrope", {
  complete: true, // vol, ward {2} : lus dans le texte
  etb: { counters: (_db, _s, _i, x) => x },
  triggered: [
    ravenousDraw,
    {
      label: "X blessures à n'importe quelle cible",
      event: "etb",
      condition: self,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], source?.castX ?? 0),
    },
  ],
});

defineCard("Michelangelo, Weirdness to 11", {
  complete: true, // marqueur supplémentaire : géré par le moteur (addCounters)
  triggered: [
    {
      label: "Créer un jeton Mutagène",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        createToken(state, controller, MUTAGEN, 1);
        log(state, `${playerName(state, controller)} crée un Mutagène.`);
      },
    },
  ],
});

defineCard("Mutagen", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifier : marqueur +1/+1 sur une créature",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      sorcery: true,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Mulldrifter", {
  complete: true,
  spell: { targets: [], summary: "Créature 2/2 volante, pioche 2 cartes ; évocation {2}{U}.", alt: [{ key: "evoke", label: "Évocation {2}{U}", cost: "{2}{U}", targets: [] }], resolve: () => undefined },
  triggered: [evokeSacrifice],
});

defineCard("Vibrance", {
  complete: true,
  spell: { targets: [], summary: "Élémental 4/4 ; effets selon le mana dépensé ; évocation {R/G}{R/G}.", alt: [{ key: "evoke", label: "Évocation {R/G}{R/G}", cost: "{R/G}{R/G}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "{R}{R} dépensé : 3 blessures à n'importe quelle cible",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.manaSpent?.R ?? 0) >= 2,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 3),
    },
    {
      label: "{G}{G} dépensé : chercher un terrain, gagner 2 PV",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.manaSpent?.G ?? 0) >= 2,
      resolve: ({ db, state, controller }) => {
        toHandSearch(db, state, controller, (c) => isLand(c), "Choisis un terrain.");
        gainLife(state, controller, 2);
      },
    },
    evokeSacrifice,
  ],
});

defineCard("Painter's Servant", {
  complete: true, // la couleur ajoutée à toutes les cartes : gérée par le moteur
  triggered: [
    {
      label: "Choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Painter's Servant : quelle couleur ?", modes: COLOR_NAMES, key: "sprawlColor", data: { iid: source?.iid } }),
    },
  ],
});

defineCard("Phyrexian Metamorph", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive comme une copie d'un artefact ou d'une créature (c'est aussi un artefact).",
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = state.battlefield.filter((i) => i !== inst.iid && (isArtifact(cardData(db, state.cards[i])) || isCreature(cardData(db, state.cards[i]))));
      if (!options.length) return;
      inst.copyPending = true;
      choose(state, controller, "Phyrexian Metamorph : quel artefact ou quelle créature copier ? (aucun = 0/0)", options, 0, 1, "metamorph", { iid: inst.iid });
    },
  },
});

defineChoice("metamorph", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  delete inst.copyPending;
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!model || inst.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  if (!card.typeLine.includes("Artifact")) card.typeLine = `Artifact ${card.typeLine}`;
  inst.copied = card;
  log(state, `${playerName(state, player)} : Phyrexian Metamorph devient une copie de ${card.name}.`);
  // Les capacités « quand … arrive » de la copie se déclenchent.
  state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
  if (isLand(card)) state.events.push({ kind: "landfall", iid: inst.iid, player: inst.controller });
});

defineCard("Phyrexian Revoker", {
  complete: true, // le blocage des capacités : géré par le moteur
  triggered: [
    {
      label: "Choisir un nom de carte non-terrain",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const names = [...new Set(Object.values(state.cards).filter((c) => c.zone === "battlefield" || c.zone === "command").map((c) => cardData(db, c)).filter((c) => !isLand(c)).map((c) => c.name))].sort();
        ask(state, { kind: "chooseMode", player: controller, prompt: "Phyrexian Revoker : quel nom de carte ?", modes: names, key: "revokerName", data: { iid: source?.iid, names } });
      },
    },
  ],
});

defineChoice("revokerName", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  const name = (data.names as string[])[answer.mode ?? 0];
  if (!inst || !name) return;
  inst.chosenName = name;
  log(state, `Phyrexian Revoker nomme ${name}.`);
});

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
function graveyardTypes(db: CardDb, state: GameState): number {
  const types = new Set<string>();
  for (const p of state.players) for (const iid of p.graveyard) for (const t of CARD_TYPES) if (cardData(db, state.cards[iid]).typeLine.split(" — ")[0].includes(t)) types.add(t);
  return types.size;
}

defineCard("Pyrogoyf", {
  complete: true,
  statics: [
    {
      label: "Force et endurance : types de cartes dans les cimetières",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state) => graveyardTypes(db, state),
      toughness: (db, state) => graveyardTypes(db, state),
    },
  ],
  triggered: [
    {
      label: "Un Lhurgoyf arrive : il inflige des blessures égales à sa force",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && (c.iid === me.iid || hasCreatureType(db, state, c, "Lhurgoyf"));
      },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, event, targets }) => {
        const c = alive(state, event.iid);
        if (c) dealDamage(state, db, c, targets[0], power(db, state, c));
      },
    },
  ],
});

defineCard("Quantum Riddler", { complete: true, spell: warpSpell("{1}{U}", "Sphinx 4/6 volant ; distorsion {1}{U}.") }); // pioche supplémentaire : gérée par le moteur
defineCard("Starfield Vocalist", { complete: true, spell: warpSpell("{1}{U}", "Barde 3/4 ; distorsion {1}{U}.") }); // déclenchements doublés : gérés par le moteur

defineCard("Samut, Hazoret's Champion", {
  complete: true,
  statics: [{ label: "Tes créatures ont la célérité", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), keywords: ["Haste"] }],
});

// Escouade {2} : payable autant de fois qu'on veut. X = nombre de copies, chaque copie coûte {2} (soit {X}{X}).
const squad: AltCost = { key: "squad", label: "Escouade : X copies (+{2} par copie)", cost: "{X}{X}{2}{U}", targets: [], instant: true };
defineCard("Sicarian Infiltrator", {
  complete: true,
  spell: { targets: [], summary: "Créature 1/2 flash, pioche une carte ; escouade {2}.", alt: [squad], resolve: () => undefined },
  triggered: [
    { label: "Piocher une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
    {
      label: "Escouade : créer des copies",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.isToken && !!me.castMode?.startsWith("squad"),
      resolve: ({ db, state, controller, source }) => {
        const n = source?.castX ?? 0;
        const card = source ? cardData(db, source) : undefined;
        if (!card || n <= 0) return;
        createToken(state, controller, card, n);
        log(state, `${playerName(state, controller)} crée ${n} copie(s) de ${card.name}.`);
      },
    },
  ],
});

defineCard("Spellskite", {
  complete: true,
  activated: [
    {
      label: "{U/P} : changer une cible d'un sort ou d'une capacité vers Spellskite",
      cost: { mana: "{U/P}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone === "battlefield") redirect(db, state, controller, source.iid, (s) => !s.targets.some((t) => t.kind === "card" && t.iid === source.iid), "Spellskite");
      },
    },
  ],
});

defineCard("Spider-Punk", {
  complete: true, // « ne peuvent pas être contrecarrés » : géré par le moteur ; aucune blessure n'est prévenue
  triggered: [
    {
      label: "Émeute : marqueur +1/+1 ou célérité",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && (c.iid === me.iid || hasCreatureType(db, state, c, "Spider"));
      },
      resolve: ({ state, controller, event }) => {
        const c = alive(state, event.iid);
        if (c) askYesNo(state, controller, `Émeute (${c.name}) : un marqueur +1/+1 ? (non = célérité)`, "riot", { iid: c.iid });
      },
    },
  ],
});

defineChoice("riot", (_db, state, _p, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!c) return;
  if (answer.yes) addCounters(state, c.iid, "+1/+1", 1);
  else c.lasting = { until: Number.MAX_SAFE_INTEGER, keywords: [...(c.lasting?.keywords ?? []), "Haste"] };
});

defineCard("Sunshower Druid", {
  complete: true,
  triggered: [
    {
      label: "Marqueur +1/+1 sur une créature, gagner 1 PV",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
        gainLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Supportive Parents", {
  complete: true,
  activated: [
    {
      label: "Engager deux créatures dégagées : un mana de n'importe quelle couleur",
      cost: { tapCreatures: { n: 2, label: "deux créatures dégagées", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      isMana: true,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Supportive Parents : quelle couleur de mana ?", modes: COLOR_NAMES, key: "addColor", data: {} }),
    },
  ],
});

defineCard("Sylvan Safekeeper", {
  complete: true,
  activated: [
    {
      label: "Sacrifier un terrain : une de tes créatures gagne la défense totale",
      cost: { sacrifice: { n: 1, label: "un terrain", filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.grants.push("Shroud");
      },
    },
  ],
});

defineCard("Tam, Mindful First-Year", {
  complete: true, // défense talismanique contre leurs couleurs : gérée par le moteur (targets.ts)
  activated: [
    {
      label: "{T} : une de tes créatures devient de toutes les couleurs",
      cost: { tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.grants.push("AllColors");
      },
    },
  ],
});

defineCard("The Wondrous Wasp", {
  complete: true,
  triggered: [
    {
      label: "Engager une créature, qui perd ses capacités",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, source, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst) return;
        inst.tapped = true;
        if (alive(state, source?.iid)) {
          inst.suppressed = true;
          inst.suppressedBy = source!.iid;
          log(state, `${inst.name} est engagé et perd ses capacités tant que The Wondrous Wasp reste en jeu.`);
        }
      },
    },
  ],
});

defineCard("Tinder Wall", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : ajouter {R}{R}",
      cost: { sacrificeSelf: true },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.R += 2;
      },
    },
    {
      label: "{R}, sacrifier : 2 blessures à une créature qu'il bloque",
      cost: { mana: "{R}", sacrificeSelf: true },
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature bloquée par Tinder Wall",
          where: (state, _db, iid) => !!state.combat?.blocks.some((b) => b.attacker === iid && state.cards[b.blocker]?.name === "Tinder Wall"),
        },
      ],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 2),
    },
  ],
});

defineCard("Tishana's Tidebinder", {
  complete: true,
  triggered: [
    {
      label: "Contrecarrer une capacité activée ou déclenchée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const items = state.stack.filter((s) => s.ability && !s.ability.startsWith("@"));
        if (!items.length) {
          log(state, "Tishana's Tidebinder : aucune capacité à contrecarrer.");
          return;
        }
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Tishana's Tidebinder : quelle capacité contrecarrer ?",
          modes: ["Aucune", ...items.map((s) => s.label)],
          key: "tidebinder",
          data: { iid: source?.iid, items: items.map((s) => s.id) },
        });
      },
    },
  ],
});

defineChoice("tidebinder", (db, state, _p, answer, data) => {
  const id = (data.items as string[])[(answer.mode ?? 0) - 1];
  const item = state.stack.find((s) => s.id === id);
  if (!item || !counterItem(db, state, item)) return;
  const src = alive(state, item.source);
  const binder = alive(state, data.iid as string);
  if (!src || !binder) return;
  const card = cardData(db, src);
  if (isArtifact(card) || isCreature(card) || isPlaneswalker(card)) {
    src.suppressed = true;
    src.suppressedBy = binder.iid;
    log(state, `${src.name} perd ses capacités tant que Tishana's Tidebinder reste en jeu.`);
  }
});

defineCard("Transit Mage", {
  complete: true,
  triggered: [
    {
      label: "Chercher un artefact de valeur de mana 4 ou 5",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => toHandSearch(db, state, controller, (c) => isArtifact(c) && (c.cmc === 4 || c.cmc === 5), "Choisis un artefact de valeur de mana 4 ou 5 (ou aucun)."),
    },
  ],
});

defineCard("Wan Shi Tong, Librarian", {
  complete: true,
  etb: { counters: (_db, _s, _i, x) => x },
  triggered: [
    { label: "Piocher la moitié de X", event: "etb", condition: self, resolve: ({ state, controller, source }) => drawCards(state, controller, Math.floor((source?.castX ?? 0) / 2)) },
    {
      label: "Un adversaire fouille sa bibliothèque : marqueur +1/+1 et piocher",
      event: "search",
      condition: (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller,
      resolve: ({ state, controller, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Yoshimaru, Scrappy Stray", {
  complete: true,
  triggered: [
    {
      label: "Une autre de tes créatures se bat contre une créature adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (state, _db, iid) => state.cards[iid].name !== "Yoshimaru, Scrappy Stray" }],
      resolve: ({ db, state, controller, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        if (a) choose(state, controller, `${a.name} se bat contre quelle créature adverse ? (jusqu'à une)`, oppCreatures(db, state, controller), 0, 1, "fightWith", { a: a.iid });
      },
    },
  ],
  activated: [
    {
      label: "{6} : marqueur +1/+1 sur une créature non légendaire",
      cost: { mana: "{6}" },
      targets: [{ kind: "creature", label: "Cible : une créature non légendaire", where: (state, db, iid) => !isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

/** Convocation : depuis la main, engager une créature ajoute un mana réservé à ce sort. */
export const convoke: ActivatedAbility = {
  label: "Convocation : engager une créature pour payer {1} ou un mana de sa couleur",
  zone: "hand",
  cost: { tapCreatures: { n: 1, label: "une créature dégagée", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
  isMana: true,
  resolve: ({ db, state, controller, item, source }) => {
    const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
    const creature = iid ? state.cards[iid] : undefined;
    if (!creature || !source) return;
    const colors = cardData(db, creature).colors as ManaColor[];
    // On prend de préférence une couleur dont le sort a besoin.
    const need = cardData(db, source).manaCost;
    const color: ManaColor = colors.find((c) => need.includes(`{${c}}`)) ?? colors[0] ?? "C";
    const p = state.players[controller];
    const only = `card:${source.iid}`;
    const entry = p.restricted.find((r) => r.color === color && r.only === only);
    if (entry) entry.n++;
    else p.restricted.push({ color, n: 1, only });
    log(state, `${playerName(state, controller)} engage ${creature.name} pour convoquer (${source.name}).`);
  },
};

spell(
  "Chord of Calling",
  {
    targets: [],
    summary: "Convocation. Cherche une créature de valeur de mana X ou moins et la met sur le champ de bataille.",
    resolve: ({ db, state, controller, item }) =>
      searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc <= item.x, { to: "battlefield", prompt: `Choisis une créature de valeur de mana ${item.x} ou moins.` }),
  },
  { activated: [convoke] },
);

const sacCreature = { label: "une créature à sacrifier", zone: "battlefield" as const, filter: (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst)) };

spell("Eldritch Evolution", {
  targets: [],
  additional: sacCreature,
  summary: "Coût supplémentaire : sacrifier une créature. Cherche une créature de valeur de mana ≤ 2 + la sienne.",
  resolve: ({ db, state, controller, item }) => {
    const mv = costMv(item) + 2;
    searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc <= mv, { to: "battlefield", prompt: `Choisis une créature de valeur de mana ${mv} ou moins.` });
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});

spell("Neoform", {
  targets: [],
  additional: sacCreature,
  summary: "Coût supplémentaire : sacrifier une créature. Cherche une créature de valeur de mana + 1, avec un marqueur +1/+1.",
  resolve: ({ db, state, controller, item }) => {
    const mv = costMv(item) + 1;
    searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc === mv, { to: "battlefield", counters: { "+1/+1": 1 }, prompt: `Choisis une créature de valeur de mana ${mv}.` });
  },
});

spell("Mental Misstep", {
  targets: [{ kind: "spell", label: "Cible : un sort de valeur de mana 1", where: (state, db, iid) => cardData(db, state.cards[iid]).cmc === 1 }],
  summary: "Contrecarre un sort de valeur de mana 1.",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (item) counterItem(db, state, item);
  },
});

const searchCreatureX = (label: string): SpellScript["resolve"] => ({ db, state, controller, item }) =>
  searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc <= item.x, { to: "battlefield", prompt: `${label} : choisis une créature de valeur de mana ${item.x} ou moins.` });

spell(
  "Nature's Rhythm",
  { targets: [], summary: "Cherche une créature de valeur de mana X ou moins et la met sur le champ de bataille. Harmonisation depuis le cimetière.", resolve: searchCreatureX("Nature's Rhythm") },
  {
    activated: [
      {
        label: "Harmonisation {X}{G}{G}{G}{G} (depuis le cimetière)",
        zone: "graveyard",
        sorcery: true,
        cost: { mana: "{X}{G}{G}{G}{G}", exileSelf: true },
        resolve: searchCreatureX("Harmonisation"),
      },
    ],
  },
);

spell("Summoner's Pact", {
  targets: [],
  summary: "Cherche une créature verte. À ton prochain entretien, paie {2}{G}{G} ou perds la partie.",
  resolve: ({ db, state, controller }) => {
    toHandSearch(db, state, controller, (c) => isCreature(c) && c.colors.includes("G"), "Choisis une créature verte.");
    state.players[controller].pacts = (state.players[controller].pacts ?? 0) + 1;
  },
});

defineKeywordAbility("pact", {
  label: "Summoner's Pact : payer {2}{G}{G}",
  event: "upkeep",
  condition: () => false,
  resolve: ({ state, controller }) => askYesNo(state, controller, "Summoner's Pact : payer {2}{G}{G} ? (sinon tu perds la partie)", "pactPay", {}),
});

defineChoice("pactPay", (db, state, player, answer) => {
  if (answer.yes && autoPay(db, state, player, "{2}{G}{G}")) {
    log(state, `${playerName(state, player)} paie le Pacte.`);
    return;
  }
  state.players[player].lostReason = "n'a pas payé Summoner's Pact";
});
