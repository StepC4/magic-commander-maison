// Cartes du deck « Organic Free-Range Aristocrats » (commandant Uugguu, the Omniplasm) de Stéphane (ajout du 2026-12-18) :
// clones et Oozes, sacrifices, réanimation, Salles, Classe, terrains.
// Règles générales ajoutées au moteur pour ces cartes :
// - events.ts : Fractured Realm (« une capacité déclenchée d'un de tes permanents se déclenche une fois de plus ») ;
// - lib/common.ts : enterAsCopy accepte aussi les artefacts (Waxen Shapethief) ;
// - clones « sauf qu'il a cette capacité » : CardInstance.mutatedNames donne au clone les capacités de la carte nommée.
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type EffectCtx, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isInstant, isLand, isLegendary, isSorcery, power, toughness, nameOf } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askCreatureType, askYesNo, creatureTypesFor } from "../game.ts";
import { addCounters, createToken, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, self, spell, targetCard } from "./lib/base.ts";
import { modalSpell, enterAsCopy } from "./lib/common.ts";
import { connive, copyTokens } from "./lib/actions.ts";
import { convoke, levelUp, classLevel, onCast } from "./lib/keywords.ts";
import { filterMana } from "./lib/lands.ts";
import { orderCards, surveil } from "./lib/library.ts";
import { doorOpen, roomEntersUnlocked, unlockDoor, whenUnlocked } from "./lib/rooms.ts";
import { reanimate } from "./lib/zones.ts";

// ───────────────────────── Aides ─────────────────────────

const isCreatureInst = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));
const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
const creatureCards = (db: CardDb, state: GameState, player: number) => state.players[player].graveyard.filter((i) => isCreature(cardData(db, state.cards[i])));
const addType = (card: Card, type: string) => {
  if (card.typeLine.split(" — ")[1]?.split(" ").includes(type)) return;
  card.typeLine = card.typeLine.includes("—") ? `${card.typeLine} ${type}` : `${card.typeLine} — ${type}`;
};
const grantAbilitiesOf = (inst: CardInstance, name: string) => {
  if (!(inst.mutatedNames ?? []).includes(name)) inst.mutatedNames = [...(inst.mutatedNames ?? []), name];
};

/** Un permanent devient une copie d'un autre (jusqu'à la fin du tour ou pour de bon), avec ces exceptions éventuelles. */
function becomeCopy(db: CardDb, state: GameState, inst: CardInstance, model: CardInstance, opts: { untilEnd?: boolean; modify?: (card: Card) => void; ability?: string } = {}) {
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  opts.modify?.(card);
  inst.copied = card;
  if (opts.untilEnd && !inst.grants.includes("CopyUntilEndOfTurn")) inst.grants.push("CopyUntilEndOfTurn");
  if (opts.ability && card.name !== opts.ability) grantAbilitiesOf(inst, opts.ability);
  log(state, `${inst.name} devient une copie de ${model.name}${opts.untilEnd ? " jusqu'à la fin du tour" : ""}.`);
}

/** Jetons copies d'une créature au cimetière ou sur le champ de bataille, avec force et endurance imposées. */
function copyTokensWith(db: CardDb, state: GameState, controller: number, model: CardInstance, n: number, opts: { power?: number; toughness?: number; notLegendary?: boolean; modify?: (card: Card) => void }): string[] {
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  if (opts.power !== undefined) card.power = String(opts.power);
  if (opts.toughness !== undefined) card.toughness = String(opts.toughness);
  if (opts.notLegendary) card.typeLine = card.typeLine.replace("Legendary ", "");
  opts.modify?.(card);
  const def: Card = { ...card, layout: card.layout === "token" ? "token" : "copy" };
  const ids = createToken(state, controller, def, n);
  for (const iid of ids) applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, controller)} crée ${ids.length} jeton(s) copie(s) de ${model.name}.`);
  return ids;
}

// ───────────────────────── Uugguu, the Omniplasm (commandant) ─────────────────────────

defineCard("Uugguu, the Omniplasm", {
  complete: true,
  triggered: [
    {
      label: "Un autre Ooze non-jeton que tu contrôles meurt : deux jetons copies, 2/2 et non légendaires",
      event: "dies",
      fromGraveyard: true,
      condition: (db, state, me, e) => {
        if (e.iid === me.iid || !e.snapshot || e.snapshot.isToken || e.snapshot.controller !== me.controller) return false;
        const snap = e.snapshot;
        return isCreature(cardData(db, snap)) && hasCreatureType(db, state, snap, "Ooze");
      },
      resolve: ({ db, state, controller, event }) => {
        if (event.snapshot) copyTokensWith(db, state, controller, event.snapshot, 2, { power: 2, toughness: 2, notLegendary: true });
      },
    },
  ],
});

// ───────────────────────── Clones ─────────────────────────

const anyCreature = () => true;

defineCard("Copycrook", {
  complete: true,
  spell: enterAsCopy("Copycrook", {
    filter: anyCreature,
    prompt: "Copycrook : quelle créature copier ?",
    modify: (_card, me) => grantAbilitiesOf(me, "Copycrook"),
    summary: "Peut arriver en tant que copie d'une créature, avec « Chaque fois que cette créature attaque, elle conniver ».",
  }),
  triggered: [{ label: "Attaque : elle conniver", event: "attacks", condition: self, resolve: ({ state, controller, source }) => (source ? connive(state, controller, source.iid) : undefined) }],
});

defineCard("Stunt Double", {
  complete: true, // flash : dans le moteur
  spell: enterAsCopy("Stunt Double", { filter: anyCreature, prompt: "Stunt Double : quelle créature copier ?", summary: "Peut arriver en tant que copie d'une créature." }),
});

defineCard("Waxen Shapethief", {
  complete: true, // flash et cyclage : compilateur
  spell: enterAsCopy("Waxen Shapethief", {
    filter: (db, _s, model, me) => model.controller === me.controller && (isArtifact(cardData(db, model)) || isCreature(cardData(db, model))),
    includeArtifacts: true,
    prompt: "Waxen Shapethief : quel artefact ou quelle créature que tu contrôles copier ?",
    summary: "Peut arriver en tant que copie d'un artefact ou d'une créature que tu contrôles.",
  }),
});

defineCard("Omni-Changeling", {
  complete: true, // changelin : compilateur
  activated: [convoke],
  spell: enterAsCopy("Omni-Changeling", {
    filter: anyCreature,
    prompt: "Omni-Changeling : quelle créature copier ? (elle gagne le changelin)",
    modify: (card) => {
      if (!card.keywords.includes("Changeling")) card.keywords = [...card.keywords, "Changeling"];
    },
    summary: "Convocation. Peut arriver en tant que copie d'une créature, avec le changelin.",
  }),
});

defineCard("Pirated Copy", {
  complete: true,
  spell: enterAsCopy("Pirated Copy", {
    filter: anyCreature,
    prompt: "Pirated Copy : quelle créature copier ? (c'est aussi un Pirate)",
    modify: (card, me) => {
      addType(card, "Pirate");
      grantAbilitiesOf(me, "Pirated Copy");
    },
    summary: "Peut arriver en tant que copie d'une créature (en plus Pirate), qui pioche quand elle ou une créature de même nom blesse un joueur en combat.",
  }),
  triggered: [
    {
      label: "Cette créature ou une autre de même nom blesse un joueur en combat : piocher une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && !!state.cards[e.iid] && nameOf(db, state.cards[e.iid]) === nameOf(db, me),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Naga Fleshcrafter", {
  complete: true,
  spell: enterAsCopy("Naga Fleshcrafter", { filter: anyCreature, prompt: "Naga Fleshcrafter : quelle créature copier ?", summary: "Peut arriver en tant que copie d'une créature. Renouveau {2}{U}." }),
  activated: [
    {
      label: "Renouveau {2}{U} : exile cette carte ; un marqueur +1/+1 sur une créature non légendaire, tes autres créatures en deviennent des copies jusqu'à la fin du tour",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{2}{U}", exileSelf: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature non légendaire que tu contrôles", where: (state, db, iid) => !isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        addCounters(state, t.iid, "+1/+1", 1);
        for (const c of creaturesOf(db, state, controller)) if (c.iid !== t.iid) becomeCopy(db, state, c, t, { untilEnd: true });
      },
    },
  ],
});

defineCard("Vizier of Many Faces", {
  complete: true,
  spell: vizierCopy(),
  activated: [
    {
      label: "Embaumer {3}{U}{U} : exile cette carte ; un jeton copie blanc, Zombie, sans coût de mana",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{3}{U}{U}", exileSelf: true },
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const [id] = copyTokensWith(db, state, controller, source, 1, {
          modify: (card) => {
            card.colors = ["W"];
            card.manaCost = "";
            card.cmc = 0;
            addType(card, "Zombie");
          },
        });
        if (id) vizierCopy().resolve({ db, state, controller, item: { iid: id } as never, source: state.cards[id], targets: [], x: 0 });
      },
    },
  ],
});
function vizierCopy() {
  return enterAsCopy("Vizier of Many Faces", {
    filter: anyCreature,
    prompt: "Vizier of Many Faces : quelle créature copier ?",
    modify: (card, me) => {
      if (me.isToken) {
        // Embaumé : le jeton n'a pas de coût de mana, il est blanc et c'est un Zombie en plus.
        card.colors = ["W"];
        card.manaCost = "";
        card.cmc = 0;
        addType(card, "Zombie");
      }
    },
    summary: "Peut arriver en tant que copie d'une créature. Embaumer {3}{U}{U}.",
  });
}

defineCard("Glasspool Mimic // Glasspool Shore", {
  complete: true,
  spell: enterAsCopy("Glasspool Mimic", {
    filter: (_db, _s, model, me) => model.controller === me.controller,
    prompt: "Glasspool Mimic : quelle créature que tu contrôles copier ? (c'est aussi un Métamorphe Voyou)",
    modify: (card) => {
      addType(card, "Shapeshifter");
      addType(card, "Rogue");
    },
    summary: "Peut arriver en tant que copie d'une créature que tu contrôles, en plus Métamorphe et Voyou.",
  }),
});

defineCard("Cryptoplasm", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : tu peux en faire une copie d'une autre créature ciblée, avec cette capacité",
      event: "upkeep",
      condition: (_db, state, me) => state.activePlayer === me.controller,
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, source, targets }) => {
        const t = targetCard(targets[0]);
        if (!alive(state, source?.iid) || !alive(state, t)) return;
        askYesNo(state, controller, `Cryptoplasm : devenir une copie de ${state.cards[t!].name} ?`, "cryptoplasmCopy", { iid: source!.iid, model: t });
      },
    },
  ],
});
defineChoice("cryptoplasmCopy", (db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const model = alive(state, data.model as string);
  if (!answer.yes || !me || !model) return;
  becomeCopy(db, state, me, model, { ability: "Cryptoplasm" });
});

defineCard("Cytoshape", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Choisis une créature non légendaire sur le champ de bataille : la créature ciblée en devient une copie jusqu'à la fin du tour.",
    resolve: ({ db, state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && !isLegendary(cardData(db, state.cards[i])));
      choose(state, controller, "Cytoshape : quelle créature non légendaire copier ?", options, 1, 1, "cytoshapeModel", { target: t.iid });
    },
  },
});
defineChoice("cytoshapeModel", (db, state, _p, answer, data) => {
  const t = alive(state, data.target as string);
  const model = alive(state, answer.iids?.[0]);
  if (t && model) becomeCopy(db, state, t, model, { untilEnd: true });
});

defineCard("Cackling Counterpart", {
  complete: true,
  spell: {
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    summary: "Crée un jeton copie de la créature ciblée. Flashback {5}{U}{U}.",
    resolve: ({ db, state, controller, targets }) => counterpart(db, state, controller, targets),
    alt: [
      {
        key: "flashback",
        label: "Flashback {5}{U}{U} (depuis le cimetière)",
        cost: "{5}{U}{U}",
        targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
        fromGraveyard: true,
        instant: true,
        resolve: ({ db, state, controller, targets }) => counterpart(db, state, controller, targets),
      },
    ],
  },
});
function counterpart(db: CardDb, state: GameState, controller: number, targets: Target[]) {
  const t = alive(state, targetCard(targets[0]));
  if (t) copyTokens(db, state, controller, t, 1);
}

defineCard("Three Steps Ahead", spreeSpell());
function spreeSpell() {
  const copyTargets: Target[] = [];
  void copyTargets;
  const m = modalSpell({
    cost: "{U}",
    pick: "any",
    instant: true,
    summary: "Spree : {1}{U} — contrecarre un sort ; {3} — jeton copie d'un artefact ou d'une créature que tu contrôles ; {2} — pioche deux cartes, puis défausse une carte.",
    combos: [[0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]],
    costOf: (combo) => {
      const generic = combo.reduce((n, i) => n + [0, 3, 2][i], 0);
      const blue = 1 + (combo.includes(0) ? 1 : 0);
      return `{${generic + (combo.includes(0) ? 1 : 0)}}${"{U}".repeat(blue)}`.replace("{0}", "");
    },
    modes: [
      {
        name: "contrecarrer un sort",
        targets: [{ kind: "spell", label: "Cible : un sort" }],
        run: ({ db, state }, t) => {
          const iid = targetCard(t[0]);
          const item = state.stack.find((s) => s.iid === iid && !s.ability);
          if (item) counterItem(db, state, item);
        },
      },
      {
        name: "jeton copie d'un artefact ou d'une créature",
        targets: [{ kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" }],
        run: ({ db, state, controller }, t) => {
          const a = alive(state, targetCard(t[0]));
          if (a) copyTokens(db, state, controller, a, 1);
        },
      },
      {
        name: "piocher deux cartes, puis défausser une carte",
        targets: [],
        run: ({ state, controller }) => {
          drawCards(state, controller, 2);
          choose(state, controller, "Three Steps Ahead : défausse une carte.", [...state.players[controller].hand], 1, 1, "discardOne");
        },
      },
    ],
  });
  return { complete: true, spell: m };
}
defineChoice("discardOne", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "hand") continue;
    moveCard(state, i, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[i].name}.`);
  }
});
import { counterItem } from "../game.ts";

defineCard("Mirror Room // Fractured Realm", {
  complete: true,
  spell: {
    targets: [],
    summary: "Salle : lance la moitié de ton choix ; l'autre porte se déverrouille plus tard, comme un rituel, en payant son coût.",
    alt: [{ key: "gallery", label: "Lancer Fractured Realm {5}{U}{U}", cost: "{5}{U}{U}", targets: [] }],
    resolve: () => {},
  },
  activated: [unlockDoor(0, "{2}{U}", "Mirror Room"), unlockDoor(1, "{5}{U}{U}", "Fractured Realm")],
  triggered: [
    roomEntersUnlocked,
    {
      ...whenUnlocked(0, "Mirror Room : jeton copie d'une créature que tu contrôles, en plus Reflet", ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) copyTokensWith(db, state, controller, t, 1, { modify: (card) => addType(card, "Reflection") });
      }),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    },
  ],
});

defineCard("Season of Weaving", seasonOfWeaving());
function seasonOfWeaving() {
  // Choisis jusqu'à cinq {P} de modes (un même mode plusieurs fois) : 1 = piocher, 2 = copier, 3 = rendre les permanents non-terrains non-jetons.
  const PIPS = [1, 2, 3];
  const combos: number[][] = [];
  const rec = (start: number, acc: number[], pips: number) => {
    if (acc.length) combos.push([...acc]);
    for (let i = start; i < 3; i++) if (pips + PIPS[i] <= 5) rec(i, [...acc, i], pips + PIPS[i]);
  };
  rec(0, [], 0);
  const sp = modalSpell({
    cost: "{4}{U}{U}",
    pick: "any",
    repeat: true,
    combos,
    summary: "Choisis jusqu'à cinq {P} de modes : {P} piocher une carte ; {P}{P} un jeton copie d'un artefact ou d'une créature que tu contrôles ; {P}{P}{P} renvoie dans leur main les permanents non-terrains non-jetons.",
    modes: [
      { name: "{P} : piocher une carte", targets: [], run: ({ state, controller }) => void drawCards(state, controller, 1) },
      {
        name: "{P}{P} : jeton copie d'un artefact ou d'une créature que tu contrôles",
        targets: [],
        run: ({ db, state, controller }) => {
          const options = battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i))).map((i) => i.iid);
          choose(state, controller, "Season of Weaving : quel artefact ou quelle créature copier ?", options, 1, 1, "seasonCopy");
        },
      },
      {
        name: "{P}{P}{P} : renvoyer dans leur main tous les permanents non-terrains non-jetons",
        targets: [],
        run: ({ db, state }) => {
          for (const iid of [...state.battlefield]) {
            const c = state.cards[iid];
            if (c && !c.isToken && !isLand(cardData(db, c))) moveCard(state, iid, "hand");
          }
        },
      },
    ],
  });
  if (sp.modal) sp.modal.max = 5;
  return { complete: true, spell: sp };
}
defineChoice("seasonCopy", (db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) copyTokens(db, state, player, t, 1);
});

defineCard("Shore Leave Planet", {
  complete: true, // arrive engagé, mana : compilateur
  activated: [
    {
      label: "{4}{U} : devient une copie d'une créature que tu contrôles jusqu'à la fin du tour (non légendaire, en plus Robot artefact)",
      cost: { mana: "{4}{U}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || source?.zone !== "battlefield") return;
        becomeCopy(db, state, source, t, {
          untilEnd: true,
          modify: (card) => {
            card.typeLine = card.typeLine.replace("Legendary ", "");
            if (!card.typeLine.includes("Artifact")) card.typeLine = `Artifact ${card.typeLine}`;
            addType(card, "Robot");
          },
        });
      },
    },
  ],
});

// ───────────────────────── Créatures changeantes de taille et de type ─────────────────────────

/** Jusqu'à la fin du tour : force et endurance de base 4/4, tous les types de créature (et éventuellement le vol). */
function makeFour(state: GameState, iid: string, flying: boolean) {
  const c = state.cards[iid];
  if (!c) return;
  c.baseXY = 4;
  if (!c.grants.includes("AllTypes")) c.grants.push("AllTypes");
  if (flying) grantUntilEndOfTurn(state, iid, "Flying");
  log(state, `${c.name} a une force et une endurance de base de 4/4 et tous les types de créature jusqu'à la fin du tour.`);
}

defineCard("Wings of Velis Vel", {
  complete: true, // changelin : compilateur
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Jusqu'à la fin du tour, la créature ciblée a une force et une endurance de base de 4/4, tous les types de créature et le vol.",
    resolve: ({ state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t) makeFour(state, t.iid, true);
    },
  },
});

defineCard("Glamer Gifter", {
  complete: true, // flash, vol : compilateur
  triggered: [
    {
      label: "Arrive : jusqu'à une autre créature ciblée a une force et une endurance de base de 4/4 et tous les types jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : jusqu'à une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) makeFour(state, t.iid, false);
      },
    },
  ],
});

defineCard("Undercover Skrull", {
  complete: true, // mana de n'importe quelle couleur : moteur
  statics: [
    {
      label: "Deux cartes de créature ou plus dans ton cimetière : +2/+2 et tous les types de créature",
      appliesTo: (db, state, me, o) => o.iid === me.iid && creatureCards(db, state, me.controller).length >= 2,
      power: 2,
      toughness: 2,
      keywords: ["Changeling"],
    },
  ],
});

defineCard("Titan of Littjara", {
  complete: true,
  etb: { chooseType: true },
  triggered: [
    {
      label: "Arrive ou attaque : tu peux piocher une carte par autre créature qui partage un type avec lui ; si tu le fais, défausse une carte",
      event: "etb",
      condition: self,
      resolve: (ctx) => titanDraw(ctx),
    },
    { label: "Attaque : tu peux piocher une carte par autre créature qui partage un type avec lui ; si tu le fais, défausse une carte", event: "attacks", condition: self, resolve: (ctx) => titanDraw(ctx) },
  ],
  // Il est du type choisi en plus de ses autres types : characteristics.ts (hasCreatureType).
});
function titanDraw({ db, state, controller, source }: EffectCtx) {
  const me = alive(state, source?.iid);
  if (!me) return;
  const n = creaturesOf(db, state, controller).filter((c) => c.iid !== me.iid && sharesType(db, state, me, c)).length;
  if (n > 0) askYesNo(state, controller, `Titan of Littjara : piocher ${n} carte(s), puis défausser une carte ?`, "titanDraw", { n });
}
defineChoice("titanDraw", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  drawCards(state, player, data.n as number);
  choose(state, player, "Titan of Littjara : défausse une carte.", [...state.players[player].hand], 1, 1, "discardOne");
});
function sharesType(db: CardDb, state: GameState, a: CardInstance, b: CardInstance): boolean {
  const types = (inst: CardInstance) => {
    const set = new Set(cardData(db, inst).typeLine.split(" — ")[1]?.split(" ") ?? []);
    if (inst.chosenType) set.add(inst.chosenType);
    return set;
  };
  if (hasCreatureType(db, state, a, "Changeling") && cardData(db, a).keywords.includes("Changeling")) return true;
  if (cardData(db, b).keywords.includes("Changeling")) return true;
  const ta = types(a);
  return [...types(b)].some((t) => ta.has(t));
}

defineCard("Selfless Safewright", {
  complete: true, // flash : compilateur
  activated: [convoke],
  triggered: [
    {
      label: "Arrive : choisis un type de créature ; tes autres permanents de ce type ont le défi (hexproof) et l'indestructibilité jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => askCreatureType(db, state, controller, "Selfless Safewright : choisis un type de créature.", "safewrightType", { iid: source?.iid }),
    },
  ],
});
defineChoice("safewrightType", (db, state, player, answer, data) => {
  const type = (data.modes as string[])[answer.mode ?? 0];
  for (const c of battlefieldOf(state, player)) {
    if (c.iid === data.iid || !hasCreatureType(db, state, c, type)) continue;
    grantUntilEndOfTurn(state, c.iid, "Hexproof", "Indestructible");
  }
  log(state, `Les autres permanents ${type} de ${playerName(state, player)} ont le défi (hexproof) et l'indestructibilité jusqu'à la fin du tour.`);
});

defineCard("Umori, the Collector", {
  complete: true, // compagnon : règle de construction de deck
  triggered: [
    {
      label: "Arrive : choisis un type de carte",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        ask(state, { kind: "chooseMode", player: controller, prompt: "Umori : choisis un type de carte (tes sorts de ce type coûtent {1} de moins).", modes: UMORI_TYPES, key: "umoriType", data: { iid: source?.iid } });
      },
    },
  ],
  costReductions: [
    {
      label: "Tes sorts du type choisi coûtent {1} de moins",
      amount: (db, _state, me, sp) => (me.chosenName && sp.controller === me.controller && cardData(db, sp).typeLine.split(" — ")[0].split(" ").includes(me.chosenName) ? 1 : 0),
    },
  ],
});
const UMORI_TYPES = ["Artifact", "Creature", "Enchantment", "Instant", "Sorcery", "Planeswalker", "Land"];
defineChoice("umoriType", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  if (me) {
    me.chosenName = UMORI_TYPES[answer.mode ?? 0];
    log(state, `Umori : type choisi : ${me.chosenName}.`);
  }
});

defineCard("Keruga, the Macrosage", {
  complete: true, // compagnon : règle de construction de deck
  triggered: [
    {
      label: "Arrive : piocher une carte par autre permanent de valeur de mana 3 ou plus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const n = battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && cardData(db, i).cmc >= 3).length;
        if (n) drawCards(state, controller, n);
      },
    },
  ],
});

defineCard("Ultimecia, Temporal Threat", {
  complete: true,
  triggered: [
    {
      label: "Arrive : engager toutes les créatures de tes adversaires",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) for (const c of creaturesOf(db, state, o)) if (!c.tapped) {
          c.tapped = true;
          state.events.push({ kind: "tapped", iid: c.iid, player: o });
        }
      },
    },
    {
      label: "Une de tes créatures blesse un joueur en combat : piocher une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Mister Fantastic, Reed Richards", {
  complete: true, // portée : compilateur
  triggered: [
    {
      label: "Un ou plusieurs jetons arrivent sous ton contrôle : tu peux piocher une carte",
      event: "tokensCreated",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Mister Fantastic : piocher une carte ?", "fantasticDraw", {}),
    },
  ],
});
defineChoice("fantasticDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

// ───────────────────────── Sacrifices, destruction, réanimation ─────────────────────────

/** Remet des cartes de la bibliothèque sous celle-ci, dans un ordre aléatoire. */
function bottomRandom(state: GameState, player: number, iids: string[]) {
  const rest = [...iids];
  shuffle(state, rest);
  const lib = state.players[player].library;
  for (const iid of rest) {
    const at = lib.indexOf(iid);
    if (at >= 0) lib.splice(at, 1);
    lib.push(iid);
  }
}

defineCard("Birthing Ritual", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : si tu contrôles une créature, regarde les sept premières cartes ; tu peux sacrifier une créature pour mettre en jeu une créature de valeur de mana inférieure ou égale à 1 + la sienne",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && creaturesOf(db, state, me.controller).length > 0,
      resolve: ({ db, state, controller }) => {
        if (!creaturesOf(db, state, controller).length) return;
        const top = state.players[controller].library.slice(0, 7);
        log(state, `${playerName(state, controller)} regarde ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        choose(state, controller, "Birthing Ritual : sacrifier une créature ? (aucune : rien ne se passe)", creaturesOf(db, state, controller).map((i) => i.iid), 0, 1, "ritualSacrifice", { top });
      },
    },
  ],
});
defineChoice("ritualSacrifice", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const victim = alive(state, answer.iids?.[0]);
  if (!victim || !canSac(victim)) return bottomRandom(state, player, top);
  const mv = cardData(db, victim).cmc;
  sacrifice(state, victim.iid);
  const options = top.filter((i) => state.players[player].library.includes(i) && isCreature(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= mv + 1);
  if (!options.length) return bottomRandom(state, player, top);
  choose(state, player, `Birthing Ritual : mettre une créature de valeur de mana ${mv + 1} ou moins sur le champ de bataille ?`, options, 0, 1, "ritualPut", { top });
});
const canSac = (inst: CardInstance) => !inst.noSacrifice;
defineChoice("ritualPut", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const pick = answer.iids?.[0];
  if (pick && state.players[player].library.includes(pick)) {
    moveCard(state, pick, "battlefield");
    if (state.cards[pick].zone === "battlefield") applyEtbRules(db, state, pick, 0);
  }
  bottomRandom(state, player, top.filter((i) => i !== pick));
});

spell("Come Back Wrong", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit la créature ; si une carte de créature va au cimetière ainsi, elle revient sous ton contrôle et est sacrifiée au début de ta prochaine étape de fin.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const iid = t.iid;
    const wasToken = t.isToken;
    destroy(state, db, iid);
    if (wasToken || state.cards[iid]?.zone !== "graveyard" || !isCreature(cardData(db, state.cards[iid]))) return;
    const back = reanimate(db, state, iid, controller);
    if (back) back.sacrificeAtEnd = true;
  },
});

spell("Saw in Half", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit la créature. Si elle meurt ainsi, son contrôleur crée deux jetons copies, de force et endurance moitié (arrondies à l'unité supérieure).",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const model = structuredClone(t);
    const ctrl = t.controller;
    const p = power(db, state, t);
    const th = toughness(db, state, t);
    destroy(state, db, t.iid);
    if (state.cards[t.iid]?.zone === "battlefield") return;
    copyTokensWith(db, state, ctrl, model, 2, { power: Math.ceil(p / 2), toughness: Math.ceil(th / 2) });
  },
});

defineCard("Wight of the Reliquary", {
  complete: true, // vigilance : compilateur
  statics: [
    {
      label: "+1/+1 par carte de créature dans ton cimetière",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => creatureCards(db, state, me.controller).length,
      toughness: (db, state, me) => creatureCards(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "{T}, sacrifier une autre créature : cherche un terrain et mets-le engagé sur le champ de bataille",
      cost: { tap: true, sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, i, src) => isCreature(cardData(db, i)) && i.iid !== src?.iid } },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c), { to: "battlefield", tapped: true, prompt: "Wight of the Reliquary : choisis un terrain." }),
    },
  ],
});

spell(
  "Perplexing Test",
  modalSpell({
    cost: "{3}{U}{U}",
    pick: 1,
    instant: true,
    summary: "Au choix : renvoie tous les jetons de créature dans la main de leur propriétaire ; ou renvoie toutes les créatures non-jetons.",
    modes: [
      {
        name: "renvoyer tous les jetons de créature",
        targets: [],
        run: ({ db, state }) => {
          for (const iid of [...state.battlefield]) if (state.cards[iid]?.isToken && isCreature(cardData(db, state.cards[iid]))) moveCard(state, iid, "hand");
        },
      },
      {
        name: "renvoyer toutes les créatures non-jetons",
        targets: [],
        run: ({ db, state }) => {
          for (const iid of [...state.battlefield]) if (state.cards[iid] && !state.cards[iid].isToken && isCreature(cardData(db, state.cards[iid]))) moveCard(state, iid, "hand");
        },
      },
    ],
  }),
);

defineCard("Acidic Slime", {
  complete: true, // contact mortel : compilateur
  triggered: [
    {
      label: "Arrive : détruit un artefact, un enchantement ou un terrain ciblé",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un artefact, un enchantement ou un terrain", where: (state, db, iid) => ((c) => isArtifact(c) || c.typeLine.includes("Enchantment") || isLand(c))(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
    },
  ],
});

defineCard("Gelatinous Cube", {
  complete: true,
  triggered: [
    {
      label: "Engloutir : exile une créature non-Ooze adverse ciblée jusqu'à ce que le Cube quitte le champ de bataille",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature non-Ooze d'un adversaire", where: (state, db, iid) => !hasCreatureType(db, state, state.cards[iid], "Ooze") }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !alive(state, source?.iid)) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && ex.zone === "exile") ex.exiledBy = source!.iid;
      },
    },
  ],
  activated: [
    {
      label: "Dissoudre {X}{B} : met une carte de créature de valeur de mana X exilée avec lui dans le cimetière de son propriétaire",
      cost: { mana: "{X}{B}" },
      anyTargets: {
        spec: { kind: "exileCard", label: "Cible : une carte de créature exilée avec le Cube", where: (s, d, iid, src) => s.cards[iid].exiledBy === src && isCreature(cardData(d, s.cards[iid])) },
        specFor: (item) => ({ kind: "exileCard", label: `Cible : une carte de créature de valeur de mana ${item.x} exilée avec le Cube`, where: (s, d, iid, src) => s.cards[iid].exiledBy === src && isCreature(cardData(d, s.cards[iid])) && cardData(d, s.cards[iid]).cmc === item.x }),
        prompt: "Gelatinous Cube : quelle carte de créature de valeur de mana X mettre dans le cimetière ?",
        min: 1,
        max: 1,
      },
      checkTargets: (_db, _s, _i, targets) => (targets.length ? null : "Aucune carte de créature de cette valeur de mana exilée avec le Cube."),
      resolve: viaChoice("cubeDissolve"),
    },
  ],
});
defineChoice("cubeDissolve", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  delete state.cards[iid].exiledBy;
  moveCard(state, iid, "graveyard");
});

defineCard("Graveshifter", {
  complete: true, // changelin : compilateur
  triggered: [
    {
      label: "Arrive : tu peux renvoyer une carte de créature de ton cimetière dans ta main",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});

defineCard("Corrupted Zendikon", {
  complete: true,
  hostEffect: { animated: { power: 3, toughness: 3, type: "Ooze", keywords: [], colors: ["B"], lasting: true } },
  triggered: [
    {
      label: "Le terrain enchanté meurt : renvoyer cette carte dans la main de son propriétaire",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iid && e.iid === me.attachedTo,
      resolve: ({ state, event }) => {
        if (event.iid && state.cards[event.iid]?.zone === "graveyard") moveCard(state, event.iid, "hand");
      },
    },
  ],
});

defineCard("South Wind Avatar", {
  complete: true, // contact mortel : compilateur
  triggered: [
    {
      label: "Une autre créature que tu contrôles meurt : gagne autant de PV que son endurance",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.iid !== me.iid && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller, event }) => {
        if (event.snapshot) gainLife(state, controller, Math.max(0, toughness(db, state, event.snapshot)));
      },
    },
    {
      label: "Tu gagnes des PV : chaque adversaire perd 1 PV",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});

defineCard("Grave Venerations", {
  complete: true,
  triggered: [
    { label: "Arrive : tu deviens le monarque", event: "etb", condition: self, resolve: ({ state, controller }) => becomeMonarch(state, controller) },
    {
      label: "Étape de fin : si tu es le monarque, renvoie jusqu'à une carte de créature de ton cimetière dans ta main",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.monarch === me.controller,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : jusqu'à une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
    drainOnDeath("Une de tes créatures meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV"),
  ],
});
import { becomeMonarch } from "../ops.ts";

function drainOnDeath(label: string): TriggeredAbility {
  return {
    label,
    event: "dies",
    condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
    resolve: ({ state, controller }) => drain(state, controller),
  };
}
function drain(state: GameState, controller: number) {
  for (const o of opponents(state, controller)) loseLife(state, o, 1);
  gainLife(state, controller, 1);
}

defineCard("Nadier's Nightblade", {
  complete: true,
  triggered: [
    {
      label: "Un jeton que tu contrôles quitte le champ de bataille : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "leaves",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.snapshot && e.snapshot.isToken && e.snapshot.controller === me.controller,
      resolve: ({ state, controller }) => drain(state, controller),
    },
  ],
});

defineCard("Funeral Room // Awakening Hall", {
  complete: true,
  spell: {
    targets: [],
    summary: "Salle : lance la moitié de ton choix ; l'autre porte se déverrouille plus tard, comme un rituel, en payant son coût.",
    alt: [{ key: "gallery", label: "Lancer Awakening Hall {6}{B}{B}", cost: "{6}{B}{B}", targets: [] }],
    resolve: () => {},
  },
  activated: [unlockDoor(0, "{2}{B}", "Funeral Room"), unlockDoor(1, "{6}{B}{B}", "Awakening Hall")],
  triggered: [
    roomEntersUnlocked,
    { ...drainOnDeath("Funeral Room : une de tes créatures meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV"), condition: (db, s, me, e) => doorOpen(me, 0) && !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) },
    whenUnlocked(1, "Awakening Hall : ramène toutes les cartes de créature de ton cimetière sur le champ de bataille", ({ db, state, controller }) => {
      for (const iid of creatureCards(db, state, controller)) reanimate(db, state, iid, controller);
    }),
  ],
});

defineCard("Ohran Frostfang", {
  complete: true, // contact mortel des attaquants : compilateur
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur en combat : piocher une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Classe : Ninja Teen ─────────────────────────

const SNEAK_COST = "{3}{B}";
/** Furtivité {3}{B} donnée par Ninja Teen niveau 3 : renvoie dans ta main une créature attaquante non bloquée ; cette carte arrive engagée et attaquante. */
const sneak: ActivatedAbility = {
  label: `Furtivité ${SNEAK_COST} : renvoie une créature attaquante non bloquée dans ta main ; cette carte arrive engagée et attaquante`,
  zone: "graveyard",
  cost: { mana: SNEAK_COST },
  restriction: (_db, state, inst) => (unblockedAttackers(state, inst.owner).length ? (state.step === "declareBlockers" ? null : "Seulement à l'étape des bloqueurs.") : "Il faut une créature attaquante non bloquée que tu contrôles."),
  resolve: ({ state, controller, source }) => {
    if (!source || source.zone !== "graveyard") return;
    const options = unblockedAttackers(state, controller);
    if (!options.length) return;
    choose(state, controller, `Furtivité : quelle créature attaquante non bloquée renvoyer dans ta main pour mettre ${source.name} en jeu ?`, options, 1, 1, "sneakReturn", { iid: source.iid });
  },
};
function unblockedAttackers(state: GameState, player: number): string[] {
  const c = state.combat;
  if (!c || state.step !== "declareBlockers") return [];
  return c.attacks.filter((a) => state.cards[a.attacker]?.controller === player && state.cards[a.attacker]?.zone === "battlefield" && !c.blocks.some((b) => b.attacker === a.attacker)).map((a) => a.attacker);
}
defineChoice("sneakReturn", (db, state, player, answer, data) => {
  const back = alive(state, answer.iids?.[0]);
  const card = state.cards[data.iid as string];
  const atk = back && state.combat?.attacks.find((a) => a.attacker === back.iid);
  if (!back || !atk || !card || card.zone !== "graveyard") return;
  moveCard(state, back.iid, "hand");
  state.combat!.attacks = state.combat!.attacks.filter((a) => a.attacker !== back.iid);
  moveCard(state, card.iid, "battlefield");
  const now = state.cards[card.iid];
  if (now?.zone !== "battlefield") return;
  now.controller = player;
  applyEtbRules(db, state, card.iid, 0, true);
  now.tapped = true;
  state.combat!.attacks.push({ attacker: now.iid, defender: atk.defender, ...(atk.planeswalker ? { planeswalker: atk.planeswalker } : {}) });
  log(state, `${now.name} arrive engagée et attaquante (furtivité) ; ${back.name} retourne dans la main.`);
});

defineCard("Ninja Teen", {
  complete: true,
  activated: [levelUp(2, "{1}{B}"), levelUp(3, "{B}")],
  triggered: [
    {
      label: "Une de tes créatures quitte le champ de bataille : chaque adversaire perd 1 PV",
      event: "leaves",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
  statics: [
    {
      label: "Niveau 2 : tes créatures ont +1/+0 et la menace (menace)",
      appliesTo: (db, state, me, o) => classLevel(me) >= 2 && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      power: 1,
      keywords: ["Menace"],
    },
    {
      label: "Niveau 3 : tes cartes de créature au cimetière ont la furtivité {3}{B} et peuvent se lancer ainsi",
      appliesTo: (db, state, me, o) => classLevel(me) >= 3 && o.zone === "graveyard" && o.owner === me.controller && isCreature(cardData(db, o)),
      activated: [sneak],
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

import { karoo } from "./lib/lands.ts";
karoo("Simic Growth Chamber");

defineCard("Mortuary Mire", {
  complete: true, // arrive engagé, mana : compilateur
  triggered: [
    {
      label: "Arrive : tu peux mettre une carte de créature de ton cimetière sur le dessus de ta bibliothèque",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library", "top");
      },
    },
  ],
});

defineCard("Twilight Mire", {
  complete: true,
  activated: [filterMana("{B/G}, {T} : ajoute {B}{B}", "{B/G}", ["B", "B"]), filterMana("{B/G}, {T} : ajoute {B}{G}", "{B/G}", ["B", "G"]), filterMana("{B/G}, {T} : ajoute {G}{G}", "{B/G}", ["G", "G"])],
});

defineCard("Darkwater Catacombs", { complete: true, activated: [filterMana("{1}, {T} : ajoute {U}{B}", "{1}", ["U", "B"])] });

defineCard("Unclaimed Territory", { complete: true, etb: { chooseType: true } });
defineCard("Secluded Courtyard", { complete: true, etb: { chooseType: true } });

defineCard("Forbidden Orchard", {
  complete: true, // mana de n'importe quelle couleur : moteur
  triggered: [
    {
      label: "Tu l'engages pour du mana : un adversaire ciblé crée un jeton Esprit 1/1 incolore",
      event: "manaTapped",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") {
          createToken(state, t.player, SPIRIT, 1);
          log(state, `${playerName(state, t.player)} crée un jeton Esprit 1/1.`);
        }
      },
    },
  ],
});
const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, []);

defineCard("Thran Quarry", {
  complete: true, // mana de n'importe quelle couleur : moteur
  triggered: [
    {
      label: "Début de l'étape de fin : si tu ne contrôles aucune créature, sacrifie ce terrain",
      event: "endStep",
      condition: (db, state, me) => !creaturesOf(db, state, me.controller).length,
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (me && !creaturesOf(db, state, me.controller).length) sacrifice(state, me.iid);
        void db;
      },
    },
  ],
});

defineCard("The Unicomplex", {
  complete: true, // arrive engagé, mana : compilateur
  triggered: [
    {
      label: "Arrive dégagé : choisis un mode (une créature du cimetière sur le dessus de la bibliothèque, ou regard 1... surveiller 1)",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      modes: [
        { name: "Mettre une carte de créature ciblée de ton cimetière sur le dessus de ta bibliothèque", targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }] },
        { name: "Surveiller 1" },
      ],
      resolve: ({ state, controller, item, targets }) => {
        if (item.data?.mode === 1) return surveil(state, controller, 1);
        const iid = targetCard(targets[0]);
        if (item.data?.mode === 0 && iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library", "top");
      },
    },
  ],
});
defineCard("Soulstone Sanctuary", {
  complete: true, // mana incolore : compilateur
  activated: [becomeCreature("{4} : devient une créature 3/3 avec la vigilance et tous les types de créature jusqu'à la fin du tour", "{4}", { power: 3, toughness: 3, type: "", keywords: ["Vigilance", "Changeling"] })],
});
import { becomeCreature } from "./lib/keywords.ts";

// ───────────────────────── Mana de créatures ─────────────────────────

const anyColorMana = (state: GameState, player: number, who: string) =>
  ask(state, { kind: "chooseMode", player, prompt: `${who} : quelle couleur de mana ?`, modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "addColor", data: {} });

defineCard("Jaspera Sentinel", {
  complete: true, // portée : compilateur
  activated: [
    {
      label: "{T}, engager une autre créature dégagée que tu contrôles : un mana de n'importe quelle couleur",
      cost: { tap: true, tapCreatures: { n: 1, label: "une autre créature dégagée", filter: (db, _s, i, src) => isCreature(cardData(db, i)) && i.iid !== src?.iid } },
      isMana: true,
      resolve: ({ state, controller }) => anyColorMana(state, controller, "Jaspera Sentinel"),
    },
  ],
});

defineCard("Bugenhagen, Wise Elder", {
  complete: true, // portée, mana de n'importe quelle couleur : compilateur et moteur
  triggered: [
    {
      label: "Ton entretien : si tu contrôles une créature de force 7 ou plus, piocher une carte",
      event: "upkeep",
      condition: (db, state, me) => state.activePlayer === me.controller && creaturesOf(db, state, me.controller).some((c) => power(db, state, c) >= 7),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Repaire (hideaway) : Mosswort Bridge ─────────────────────────

defineCard("Mosswort Bridge", {
  complete: true, // arrive engagé, mana {G} : compilateur
  triggered: [
    {
      label: "Repaire 4 : regarder les quatre cartes du dessus, en exiler une face cachée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 4);
        if (top.length) choose(state, controller, "Mosswort Bridge (repaire 4) : quelle carte exiler face cachée ? (les autres vont au-dessous dans un ordre aléatoire)", top, 1, 1, "hideaway", { top, src: source?.iid });
      },
    },
  ],
  activated: [
    {
      label: "{G}, {T} : jouer la carte exilée sans payer son coût (si tes créatures ont une force totale de 10 ou plus)",
      cost: { mana: "{G}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        const hidden = (me?.linked ?? []).find((i) => state.cards[i]?.zone === "exile");
        if (!hidden) return log(state, "Mosswort Bridge : aucune carte exilée.");
        const total = creaturesOf(db, state, controller).reduce((n, c) => n + Math.max(0, power(db, state, c)), 0);
        if (total < 10) return log(state, "Mosswort Bridge : tes créatures n'ont pas une force totale de 10 ou plus.");
        askYesNo(state, controller, `Mosswort Bridge : jouer ${state.cards[hidden].name} sans payer son coût ?`, "hideawayPlay", { iid: hidden });
      },
    },
  ],
});

// ───────────────────────── Tuteurs, récupération, sorts divers ─────────────────────────

defineCard("Lively Dirge", { complete: true, spell: spreeBase() });
function spreeBase() {
  const sp = modalSpell({
    cost: "{1}{B}",
    pick: "any",
    combos: [[0], [1], [0, 1]],
    costOf: (combo) => ({ "0": "{2}{B}", "1": "{3}{B}", "0,1": "{4}{B}" })[combo.join(",")] ?? null,
    summary: "Spree : {1} — cherche une carte et mets-la dans ton cimetière ; {2} — ramène jusqu'à deux cartes de créature de ton cimetière de valeur de mana totale 4 ou moins sur le champ de bataille.",
    modes: [
      {
        name: "chercher une carte et la mettre dans le cimetière",
        targets: [],
        run: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "graveyard", prompt: "Lively Dirge : choisis une carte à mettre dans ton cimetière." }),
      },
      {
        name: "réanimer jusqu'à deux créatures de valeur de mana totale 4 ou moins",
        targets: [],
        run: ({ db, state, controller }) => {
          const options = creatureCards(db, state, controller);
          if (options.length) choose(state, controller, "Lively Dirge : jusqu'à deux cartes de créature de valeur de mana totale 4 ou moins.", options, 0, 2, "dirgeReanimate");
        },
      },
    ],
  });
  return { targets: sp.targets, summary: sp.summary, resolve: sp.resolve, modal: sp.modal, alt: sp.alt, baseCost: sp.baseCost } as import("../cardScripts.ts").SpellScript;
}
defineChoice("dirgeReanimate", (db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "graveyard");
  const total = ids.reduce((n, i) => n + cardData(db, state.cards[i]).cmc, 0);
  if (total > 4) return void log(state, "Lively Dirge : la valeur de mana totale dépasse 4 : aucune créature ne revient.");
  for (const i of ids) reanimate(db, state, i, player);
});

defineCard("Varragoth, Bloodsky Sire", {
  complete: true, // contact mortel : compilateur
  activated: [
    {
      label: "Vantardise {1}{B} : un joueur ciblé cherche une carte, mélange sa bibliothèque et met cette carte sur le dessus",
      cost: { mana: "{1}{B}" },
      oncePerTurn: true,
      restriction: (_db, state, inst) => (inst.attackedTurn === state.turn ? null : "Seulement si cette créature a attaqué ce tour-ci."),
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        searchLibrary(db, state, t.player, () => true, { to: "library-top", prompt: "Varragoth : choisis une carte à mettre sur le dessus de ta bibliothèque." });
      },
    },
  ],
});

spell("Mythos of Brokkos", {
  targets: [],
  summary: "Si {U}{B} ont été dépensés, cherche une carte et mets-la dans ton cimetière. Puis ramène jusqu'à deux cartes de permanent de ton cimetière dans ta main.",
  resolve: ({ db, state, controller, item }) => {
    const spent = (item.iid && state.cards[item.iid]?.manaSpent) || {};
    const then = { key: "mythosReturn", data: {} };
    if ((spent.U ?? 0) > 0 && (spent.B ?? 0) > 0) searchLibrary(db, state, controller, () => true, { to: "graveyard", prompt: "Mythos of Brokkos : choisis une carte à mettre dans ton cimetière.", then });
    else mythosReturn(db, state, controller);
  },
});
function mythosReturn(db: CardDb, state: GameState, player: number) {
  const options = state.players[player].graveyard.filter((i) => ((c) => !isInstant(c) && !isSorcery(c))(cardData(db, state.cards[i])));
  if (options.length) choose(state, player, "Mythos of Brokkos : jusqu'à deux cartes de permanent à ramener dans ta main.", options, 0, 2, "mythosTake");
}
defineChoice("mythosReturn", (db, state, player) => mythosReturn(db, state, player));
defineChoice("mythosTake", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
});

defineCard("Waterlogged Teachings // Inundated Archive", {
  complete: true,
  spell: {
    targets: [],
    summary: "Cherche un éphémère ou une carte avec le flash, révèle-la, mets-la dans ta main.",
    resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isInstant(c) || c.keywords.includes("Flash"), { to: "hand", reveal: true, prompt: "Waterlogged Teachings : choisis un éphémère ou une carte avec le flash." }),
  },
});

defineCard("Parcelbeast", {
  complete: true,
  spell: { targets: [], summary: "Mutation {G}{U}.", alt: [mutateAlt("{G}{U}")], resolve: () => undefined },
  activated: [
    {
      label: "{1}, {T} : regarde la première carte de ta bibliothèque ; si c'est un terrain, tu peux le mettre sur le champ de bataille, sinon (ou si tu ne le fais pas) elle va dans ta main",
      cost: { mana: "{1}", tap: true },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        if (isLand(cardData(db, state.cards[top]))) askYesNo(state, controller, `Parcelbeast : mettre ${state.cards[top].name} sur le champ de bataille (sinon, dans ta main) ?`, "parcelbeastLand", { iid: top });
        else {
          moveCard(state, top, "hand");
          log(state, `${playerName(state, controller)} met ${state.cards[top].name} dans sa main.`);
        }
      },
    },
  ],
});
import { mutateAlt } from "./anthony.ts";
defineChoice("parcelbeastLand", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "library") return;
  moveCard(state, iid, answer.yes ? "battlefield" : "hand");
  if (answer.yes && (state.cards[iid].zone as string) === "battlefield") {
    state.cards[iid].controller = player;
    applyEtbRules(db, state, iid, 0);
  }
});

defineCard("Disruptor of Currents", {
  complete: true, // flash : compilateur
  activated: [convoke],
  triggered: [
    {
      label: "Arrive : renvoie jusqu'à un autre permanent non-terrain ciblé dans la main de son propriétaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanent", label: "Cible : jusqu'à un autre permanent non-terrain", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) moveCard(state, t.iid, "hand");
      },
    },
  ],
});

defineCard("Hoarding Broodlord", {
  complete: true, // vol : compilateur
  activated: [convoke],
  statics: [
    {
      label: "Tes sorts lancés depuis l'exil ont la convocation",
      appliesTo: (_db, _s, me, o) => o.zone === "exile" && o.owner === me.controller && o.playable?.player === me.controller,
      activated: [{ ...convoke, zone: "exile" }],
    },
  ],
  triggered: [
    {
      label: "Arrive : cherche une carte, exile-la face cachée, mélange ; tant qu'elle reste exilée, tu peux la jouer",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const lib = state.players[controller].library;
        if (!lib.length) return;
        choose(state, controller, "Hoarding Broodlord : choisis une carte à exiler face cachée (tu pourras la jouer).", [...lib], 1, 1, "broodlordExile");
      },
    },
  ],
});
defineChoice("broodlordExile", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") {
    moveCard(state, iid, "exile");
    state.cards[iid].playable = { player };
    log(state, `${playerName(state, player)} exile une carte face cachée de sa bibliothèque ; il pourra la jouer.`);
  }
  shuffle(state, state.players[player].library);
});

defineCard("Ecological Appreciation", {
  complete: true,
  spell: {
    targets: [],
    summary: "Cherche dans ta bibliothèque et ton cimetière jusqu'à quatre créatures de noms différents de valeur de mana X ou moins ; un adversaire en choisit deux, mélangées dans ta bibliothèque ; les autres arrivent en jeu. Exile ce sort.",
    resolve: ({ db, state, controller, item, x }) => {
      if (item.iid && state.cards[item.iid]) state.cards[item.iid].exileInstead = true;
      const p = state.players[controller];
      const options = [...p.library, ...p.graveyard].filter((i) => isCreature(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= x);
      if (!options.length) return void shuffle(state, p.library);
      choose(state, controller, `Ecological Appreciation : jusqu'à quatre créatures de noms différents (valeur de mana ${x} ou moins).`, options, 0, 4, "ecoPick");
    },
  },
});
defineChoice("ecoPick", (_db, state, player, answer) => {
  const seen = new Set<string>();
  const picked = (answer.iids ?? []).filter((i) => state.cards[i] && !seen.has(state.cards[i].name) && seen.add(state.cards[i].name));
  log(state, `${playerName(state, player)} révèle ${picked.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
  if (!picked.length) return void shuffle(state, state.players[player].library);
  const opp = opponents(state, player)[0];
  const two = Math.min(2, picked.length);
  if (opp === undefined) return void ecoFinish(state, player, picked, picked.slice(0, two));
  choose(state, opp, `Ecological Appreciation : choisis ${two} carte(s) qui seront mélangées dans la bibliothèque de ${playerName(state, player)}.`, picked, two, two, "ecoOpp", { picked, owner: player });
});
defineChoice("ecoOpp", (_db, state, _p, answer, data) => ecoFinish(state, data.owner as number, data.picked as string[], answer.iids ?? []));
function ecoFinish(state: GameState, player: number, picked: string[], shuffled: string[]) {
  const p = state.players[player];
  for (const i of shuffled) {
    if (state.cards[i].zone === "graveyard") moveCard(state, i, "library");
  }
  shuffle(state, p.library);
  for (const i of picked.filter((x) => !shuffled.includes(x))) {
    if (state.cards[i]?.zone === "library" || state.cards[i]?.zone === "graveyard") {
      moveCard(state, i, "battlefield");
      state.cards[i].controller = player;
    }
  }
  log(state, `${playerName(state, player)} met ${picked.filter((x) => !shuffled.includes(x)).map((x) => state.cards[x].name).join(", ") || "rien"} sur le champ de bataille.`);
}

defineCard("Green Slime", {
  complete: true, // flash : compilateur
  activated: [foretell],
  triggered: [
    {
      label: "Arrive : contrecarre une capacité activée ou déclenchée d'une source artefact ou enchantement ; si elle l'est, détruit ce permanent",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const items = state.stack.filter((s) => s.ability && s.source && state.cards[s.source] && ((c) => isArtifact(c) || c.typeLine.includes("Enchantment"))(cardData(db, state.cards[s.source])));
        if (!items.length) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Green Slime : quelle capacité contrecarrer ?", modes: items.map((s) => s.label), key: "slimeCounter", data: { ids: items.map((s) => s.id) } });
      },
    },
  ],
});
import { foretell } from "./lib/zones.ts";
import { viaChoice } from "./lib/abilityTargets.ts";
defineChoice("slimeCounter", (db, state, _p, answer, data) => {
  const id = (data.ids as string[])[answer.mode ?? 0];
  const item = state.stack.find((s) => s.id === id);
  if (!item) return;
  const src = item.source;
  state.stack = state.stack.filter((s) => s !== item);
  log(state, `${item.label} est contrecarré (Green Slime).`);
  if (src && state.cards[src]?.zone === "battlefield") destroy(state, db, src);
});

defineCard("Artificial Evolution", {
  complete: true,
  spell: {
    targets: [{ kind: "spellOrPermanent", label: "Cible : un sort ou un permanent" }],
    summary: "Remplace, dans le texte et la ligne de types du sort ou du permanent ciblé, un type de créature par un autre (jamais Mur).",
    resolve: ({ db, state, controller, targets }) => {
      const t = targetCard(targets[0]);
      const inst = t ? state.cards[t] : undefined;
      if (!inst) return;
      const card = cardData(db, inst);
      const known = new Set<string>(card.typeLine.split(" — ")[1]?.split(" ") ?? []);
      for (const w of card.oracleText.matchAll(/\b([A-Z][a-z]+)s?\b/g)) if (creatureTypesFor(db, state, controller).includes(w[1]) || creatureTypesFor(db, state, inst.owner).includes(w[1])) known.add(w[1]);
      const olds = [...known].filter((x) => !["Legendary", "Artifact", "Creature", "Enchantment", "Land", "Instant", "Sorcery", "Basic", "Snow", "Aura", "Equipment", "Vehicle"].includes(x));
      if (!olds.length) return void log(state, "Artificial Evolution : aucun type de créature à remplacer.");
      ask(state, { kind: "chooseMode", player: controller, prompt: `Artificial Evolution : quel type remplacer sur ${inst.name} ?`, modes: olds, key: "evoFrom", data: { iid: inst.iid, olds } });
    },
  },
});
defineChoice("evoFrom", (db, state, player, answer, data) => {
  const from = (data.olds as string[])[answer.mode ?? 0];
  const types = creatureTypesFor(db, state, player).filter((x) => x !== from && x !== "Wall");
  ask(state, { kind: "chooseMode", player, prompt: `Artificial Evolution : remplacer ${from} par quel type ?`, modes: types, key: "evoTo", data: { iid: data.iid, from, types } });
});
defineChoice("evoTo", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  const to = (data.types as string[])[answer.mode ?? 0];
  if (!inst || !to) return;
  (inst.typeSwaps ??= []).push([data.from as string, to]);
  log(state, `${playerName(state, player)} : ${inst.name} : ${data.from} devient ${to}.`);
});

defineCard("Poison-Tip Archer", {
  complete: true, // portée, contact mortel : compilateur
  triggered: [
    {
      label: "Une autre créature meurt : chaque adversaire perd 1 PV",
      event: "dies",
      condition: (db, _s, me, e) => e.iid !== me.iid && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});

// ───────────────────────── Ajouts du 2026-12-18 (liste de Stéphane) ─────────────────────────

defineCard("Inga and Esika", {
  complete: true,
  statics: [
    {
      label: "Tes créatures ont la vigilance et « {T} : ajoute un mana de la couleur de ton choix, à dépenser seulement pour lancer un sort de créature »",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)),
      keywords: ["Vigilance"],
      manaCreatureOnly: true,
    },
  ],
  triggered: [
    {
      label: "Tu lances un sort de créature : si au moins trois manas de créatures ont été dépensés, pioche une carte",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])) && (e.creatureMana ?? 0) >= 3,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

/** Polymorphous Rush : « strive » — {1}{U} de plus par cible au-delà de la première ; un mode de lancement par nombre de cibles. */
const rushCost = (n: number) => `{${n + 1}}${"{U}".repeat(n)}`;
const rushTargets = (n: number) => Array.from({ length: n }, () => ({ kind: "creatureYouControl" as const, label: "Cible : une créature que tu contrôles" }));
const rushResolve = ({ db, state, controller, targets }: EffectCtx) => {
  const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
  const mine = targets.map((t) => targetCard(t)).filter((i): i is string => !!i);
  if (!options.length) return;
  choose(state, controller, "Polymorphous Rush : choisis une créature sur le champ de bataille, que les créatures ciblées deviennent.", options, 1, 1, "rushModel", { targets: mine });
};
defineCard("Polymorphous Rush", {
  complete: true,
  spell: {
    targets: rushTargets(1),
    summary: "Strive : coûte {1}{U} de plus par cible au-delà de la première. Choisis une créature sur le champ de bataille : n'importe quel nombre de créatures ciblées que tu contrôles en deviennent une copie jusqu'à la fin du tour.",
    resolve: rushResolve,
    alt: [0, 2, 3, 4, 5, 6].map((n) => ({
      key: `targets${n}`,
      label: `Strive : ${n} cible(s) pour ${n === 0 ? "{2}{U}" : rushCost(n)}`,
      cost: n === 0 ? "{2}{U}" : rushCost(n),
      targets: rushTargets(n),
      instant: true,
      resolve: rushResolve,
    })),
  },
});
defineChoice("rushModel", (db, state, _p, answer, data) => {
  const model = alive(state, answer.iids?.[0]);
  if (!model) return;
  for (const iid of (data.targets as string[]) ?? []) {
    const t = alive(state, iid);
    if (t) becomeCopy(db, state, t, model, { untilEnd: true });
  }
});

/** Choix d'un type de créature, appliqué à des créatures jusqu'à la fin du tour. */
function chooseTypeForTurn(db: CardDb, state: GameState, player: number, prompt: string, iids: string[]) {
  const types = creatureTypesFor(db, state, player).filter((x) => x !== "Wall");
  ask(state, { kind: "chooseMode", player, prompt, modes: types, key: "typeForTurn", data: { iids, types } });
}
defineChoice("typeForTurn", (_db, state, player, answer, data) => {
  const type = (data.types as string[])[answer.mode ?? 0];
  if (!type) return;
  for (const iid of (data.iids as string[]) ?? []) {
    const t = alive(state, iid);
    if (!t) continue;
    t.grants = t.grants.filter((g) => !g.startsWith("TypeSet:"));
    t.grants.push(`TypeSet:${type}`);
  }
  log(state, `${playerName(state, player)} : les créatures concernées deviennent des ${type} jusqu'à la fin du tour.`);
});

spell("Standardize", {
  targets: [],
  summary: "Choisis un type de créature autre que Mur. Chaque créature devient de ce type jusqu'à la fin du tour.",
  resolve: ({ db, state, controller }) => chooseTypeForTurn(db, state, controller, "Standardize : choisis un type de créature (autre que Mur).", state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))),
});

defineCard("Trickery Charm", {
  complete: true,
  spell: modalSpell({
    cost: "{U}",
    pick: 1,
    instant: true,
    summary: "Choisis un mode : une créature gagne le vol jusqu'à la fin du tour ; une créature devient du type de créature de ton choix jusqu'à la fin du tour ; regarde les quatre cartes du dessus de ta bibliothèque, puis remets-les dans l'ordre de ton choix.",
    modes: [
      {
        name: "une créature gagne le vol jusqu'à la fin du tour",
        targets: [{ kind: "creature", label: "Cible : une créature" }],
        run: ({ state }, targets) => {
          const t = targetCard(targets[0]);
          if (t && alive(state, t)) grantUntilEndOfTurn(state, t, "Flying");
        },
      },
      {
        name: "une créature devient du type de créature de ton choix jusqu'à la fin du tour",
        targets: [{ kind: "creature", label: "Cible : une créature" }],
        run: ({ db, state, controller }, targets) => {
          const t = targetCard(targets[0]);
          if (t && alive(state, t)) chooseTypeForTurn(db, state, controller, "Trickery Charm : choisis un type de créature.", [t]);
        },
      },
      {
        name: "regarde les quatre cartes du dessus de ta bibliothèque, puis remets-les dans l'ordre de ton choix",
        targets: [],
        run: ({ state, controller }) => {
          const top = state.players[controller].library.slice(0, 4);
          log(state, `${playerName(state, controller)} regarde ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
          orderCards(state, controller, top, "top");
        },
      },
    ],
  }),
});
