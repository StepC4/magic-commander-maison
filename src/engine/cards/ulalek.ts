// Cartes du deck ulalek (bracket 3, Archidekt).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, power, subtypes, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { keywordTrigger } from "../events.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying, copySpell, counterItem, offerNewTargets, planManaPayment } from "../game.ts";
import { createToken, dealDamage, drawCards, gainLife, log, moveCard, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { myriadNext } from "./isshin.ts";
import { alive, choose, delay, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { manifest } from "./lib/facedown.ts";
import { annihilator, onCast } from "./lib/keywords.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this token: Add {C}.");
const SCION = tokenDef("Eldrazi Scion", "Token Creature — Eldrazi Scion", 1, 1, [], [], "Sacrifice this token: Add {C}.");

/** Script dont les capacités activées remplacent celles compilées. */
const own = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { complete: true, ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);

const isEldrazi = (db: CardDb, i: CardInstance) => subtypes(cardData(db, i)).includes("Eldrazi") || cardData(db, i).keywords.includes("Changeling");
const colorless = (db: CardDb, i: CardInstance) => cardData(db, i).colors.length === 0;
/** Valeur de mana d'un sort (avec X s'il est sur la pile). */
const spellMv = (db: CardDb, state: GameState, iid: string) => {
  const c = cardData(db, state.cards[iid]);
  const x = state.stack.find((s) => s.iid === iid && !s.ability)?.x ?? 0;
  return c.cmc + x * (c.manaCost.match(/\{X\}/g)?.length ?? 0);
};

/** « À chaque fois que vous lancez un sort … ». */
function youCast(label: string, ok: (db: CardDb, state: GameState, spell: CardInstance, me: CardInstance) => boolean, resolve: TriggeredAbility["resolve"]): TriggeredAbility {
  return {
    label,
    event: "cast",
    condition: (db, state, me, e) => e.player === me.controller && !!e.iid && e.iid !== me.iid && !!state.cards[e.iid] && ok(db, state, state.cards[e.iid], me),
    resolve,
  };
}

function gainControl(state: GameState, inst: CardInstance, player: number, eot: boolean) {
  if (eot && inst.eotControl === undefined) inst.eotControl = inst.controller;
  if (!eot) delete inst.eotControl;
  if (inst.controller === player) return;
  inst.controller = player;
  inst.sick = true;
  log(state, `${playerName(state, player)} prend le contrôle de ${inst.name}${eot ? " jusqu'à la fin du tour" : ""}.`);
}

// ───────────────────────── Commandant ─────────────────────────

defineCard("Ulalek, Fused Atrocity", {
  complete: true,
  triggered: [
    youCast(
      "Sort d'Eldrazi : payer {C}{C} pour copier tous tes sorts et capacités",
      (db, _s, c) => isEldrazi(db, c),
      ({ db, state, controller }) => {
        if (planManaPayment(db, state, controller, "{C}{C}", 0)) askYesNo(state, controller, "Ulalek : payer {C}{C} pour copier tous tes sorts puis toutes tes autres capacités sur la pile ?", "ulPay", {});
      },
    ),
  ],
});
defineChoice("ulPay", (db, state, player, answer) => {
  if (!answer.yes || !autoPay(db, state, player, "{C}{C}")) return;
  // La capacité d'Ulalek qui se résout a déjà quitté la pile : tout ce qui reste est « autre ».
  const mine = state.stack.filter((s) => s.controller === player);
  const made: string[] = [];
  for (const item of [...mine.filter((s) => !s.ability), ...mine.filter((s) => s.ability)]) {
    const copy = copySpell(state, item, player);
    if (state.stack.includes(copy)) made.push(copy.id);
  }
  for (const id of made) if (state.stack.find((s) => s.id === id)?.targets.length) offerNewTargets(db, state, player, [id]);
});

// ───────────────────────── Créatures à capacité de lancement ─────────────────────────

/** Benthic Anomaly : une créature par adversaire, puis celle dont on copie le jeton. */
function benthicStep(db: CardDb, state: GameState, player: number, opps: number[], picked: string[]) {
  const [o, ...rest] = opps;
  if (o === undefined) {
    const there = picked.filter((i) => alive(state, i));
    if (there.length === 1) return benthicToken(db, state, player, there, there[0]);
    return choose(state, player, "Benthic Anomaly : de quelle créature créer une copie ?", there, 1, 1, "ulBenthicCopy", { picked: there });
  }
  const options = battlefieldOf(state, o).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
  if (!options.length) return benthicStep(db, state, player, rest, picked);
  if (options.length === 1) return benthicStep(db, state, player, rest, [...picked, options[0]]);
  choose(state, player, `Benthic Anomaly : choisis une créature de ${playerName(state, o)}.`, options, 1, 1, "ulBenthicPick", { rest, picked });
}
function benthicToken(db: CardDb, state: GameState, player: number, picked: string[], model: string) {
  const all = picked.map((i) => alive(state, i)).filter((c): c is CardInstance => !!c);
  const src = alive(state, model);
  if (!src) return;
  const card = structuredClone(cardData(db, { ...src, animated: undefined }));
  const left = card.typeLine.split(" — ")[0];
  const def: Card = {
    ...card,
    typeLine: `${left.includes("Creature") ? left : `${left} Creature`} — Eldrazi`,
    colors: [],
    power: String(all.reduce((n, c) => n + power(db, state, c), 0)),
    toughness: String(all.reduce((n, c) => n + toughness(db, state, c), 0)),
    layout: "copy",
  };
  delete def.faces;
  const [tok] = createToken(state, player, def, 1);
  applyEtbRules(db, state, tok, 0);
  log(state, `${playerName(state, player)} crée une copie ${def.power}/${def.toughness} de ${src.name} (Eldrazi incolore).`);
}
defineChoice("ulBenthicPick", (db, state, player, answer, data) => benthicStep(db, state, player, data.rest as number[], [...(data.picked as string[]), ...(answer.iids ?? [])]));
defineChoice("ulBenthicCopy", (db, state, player, answer, data) => benthicToken(db, state, player, data.picked as string[], answer.iids?.[0] ?? (data.picked as string[])[0]));
defineCard("Benthic Anomaly", {
  complete: true,
  triggered: [onCast("Lancé : une copie d'une créature adverse, avec la force et l'endurance totales", ({ db, state, controller }) => benthicStep(db, state, controller, opponents(state, controller), []))],
});

defineCard("Devourer of Destiny", {
  complete: true, // révélation depuis la main de départ : game/pending.ts
  triggered: [
    onCast(
      "Lancé : exile un permanent d'au moins une couleur",
      ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (alive(state, t)) moveCard(state, t!, "exile");
      },
      [{ kind: "permanent", label: "Cible : un permanent d'au moins une couleur", where: (state, db, iid) => cardData(db, state.cards[iid]).colors.length > 0 }],
    ),
  ],
});
defineChoice("ulDevReveal", (_db, state, player, answer) => {
  if (!answer.yes) return;
  log(state, `${playerName(state, player)} révèle Devourer of Destiny de sa main de départ.`);
  (state.upkeepDelayed ??= []).push({ key: "ulDevUpkeep", controller: player, data: {} });
});
defineChoice("ulDevUpkeep", (_db, state, player) => {
  // « Au début de votre premier entretien » : on attend le tour de ce joueur.
  if (!isActive(state, player)) return void (state.upkeepDelayed ??= []).push({ key: "ulDevUpkeep", controller: player, data: {} });
  state.triggers.push(keywordTrigger(state, "ulDevourer", player, "Devourer of Destiny : les quatre cartes du dessus", { kind: "upkeep", player }));
});
defineKeywordAbility("ulDevourer", {
  label: "Devourer of Destiny : les quatre cartes du dessus",
  event: "upkeep",
  condition: () => false,
  resolve: ({ state, controller }) => {
    const top = state.players[controller].library.slice(0, 4);
    choose(state, controller, "Devourer of Destiny : remettre une carte sur le dessus (les autres sont exilées).", top, 0, 1, "ulDevPick", { top });
  },
});
defineChoice("ulDevPick", (_db, state, _p, answer, data) => {
  const keep = answer.iids?.[0];
  for (const iid of data.top as string[]) if (iid !== keep && state.cards[iid]?.zone === "library") moveCard(state, iid, "exile");
});

defineCard("Drowner of Truth // Drowned Jungle", {
  complete: true,
  triggered: [
    {
      ...onCast("Lancé avec {C} : deux jetons Engeance d'Eldrazi", ({ state, controller }) => void make(state, controller, SPAWN, 2)),
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.manaSpent?.C ?? 0) > 0,
    },
  ],
});

defineCard("Emrakul, the World Anew", {
  complete: true, // protection : characteristics.ts ; folie : ci-dessous
  triggered: [
    onCast(
      "Lancé : prendre le contrôle de toutes les créatures d'un joueur",
      ({ db, state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (const c of battlefieldOf(state, t.player)) if (isCreature(cardData(db, c))) gainControl(state, c, controller, false);
      },
      [{ kind: "player", label: "Cible : un joueur (tu prends ses créatures)" }],
    ),
    {
      label: "Quitte le champ de bataille : sacrifie toutes tes créatures",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        const p = event.player ?? controller;
        for (const c of battlefieldOf(state, p).filter((c) => isCreature(cardData(db, c)))) sacrifice(state, c.iid);
      },
    },
  ],
});
defineKeywordAbility("ulMadness", {
  label: "Folie : lancer pour six {C} ou mettre au cimetière",
  event: "exiled",
  condition: () => false,
  resolve: ({ db, state, controller, event }) => {
    const c = state.cards[event.iid ?? ""];
    if (c?.zone !== "exile") return;
    if (!planManaPayment(db, state, controller, "{C}{C}{C}{C}{C}{C}", 0)) return void moveCard(state, c.iid, "graveyard");
    askYesNo(state, controller, `Folie : lancer ${c.name} en payant six {C} ?`, "ulMadnessPay", { iid: c.iid });
  },
});
defineChoice("ulMadnessPay", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "exile") return;
  if (!answer.yes || !autoPay(db, state, player, "{C}{C}{C}{C}{C}{C}") || !castWithoutPaying(db, state, player, iid)) moveCard(state, iid, "graveyard");
});

defineCard("Hideous Taskmaster", {
  complete: true,
  triggered: [
    onCast("Lancé : une créature de chaque adversaire jusqu'à la fin du tour", ({ db, state, controller, source }) => taskStep(db, state, controller, opponents(state, controller), source?.iid)),
    annihilator(1),
  ],
});
function taskStep(db: CardDb, state: GameState, player: number, opps: number[], src: string | undefined) {
  const [o, ...rest] = opps;
  if (o === undefined) return;
  const options = targetOptions(db, state, { kind: "creature", label: "" }, player, src).filter((i) => state.cards[i].controller === o);
  if (!options.length) return taskStep(db, state, player, rest, src);
  choose(state, player, `Hideous Taskmaster : quelle créature de ${playerName(state, o)} contrôler ? (jusqu'à une)`, options, 0, 1, "ulTask", { rest, src });
}
defineChoice("ulTask", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) {
    gainControl(state, c, player, true);
    c.tapped = false;
    grantUntilEndOfTurn(state, c.iid, "Trample", "Haste", "Annihilator 1");
  }
  taskStep(db, state, player, data.rest as number[], data.src as string | undefined);
});
defineKeywordAbility("ulAnnihilate", {
  label: "Annihilateur 1",
  event: "attacks",
  condition: () => false,
  resolve: ({ state, event }) => {
    if (event.defender === undefined) return;
    choose(state, event.defender, "Annihilateur 1 : choisis un permanent à sacrifier.", battlefieldOf(state, event.defender).map((i) => i.iid), 1, 1, "annihilate");
  },
});

defineCard("Kozilek, the Broken Reality", {
  complete: true, // +3/+2 aux autres créatures incolores : compilé
  triggered: [onCast("Lancé : jusqu'à deux joueurs manifestent deux cartes, tu pioches autant", ({ db, state, controller }) => kozPlayers(db, state, controller, []))],
});
function kozPlayers(db: CardDb, state: GameState, player: number, chosen: number[]) {
  const options = state.players.filter((p) => !p.lost && !chosen.includes(p.id)).map((p) => p.id);
  if (chosen.length >= 2 || !options.length) return kozHands(db, state, player, chosen, []);
  // Toi d'abord, puis les adversaires (« aucun autre » en dernier).
  options.sort((a, b) => Number(a !== player) - Number(b !== player));
  const modes = [...options.map((p) => `${playerName(state, p)} (${state.players[p].hand.length} carte(s) en main)`), "Aucun autre joueur"];
  ask(state, { kind: "chooseMode", player, prompt: `Kozilek : quel joueur manifeste deux cartes ? (${chosen.length + 1}/2)`, modes, key: "ulKozPlayer", data: { chosen, options } });
}
defineChoice("ulKozPlayer", (db, state, player, answer, data) => {
  const chosen = data.chosen as number[];
  const p = (data.options as number[])[answer.mode ?? 0];
  if (p === undefined) return kozHands(db, state, player, chosen, []);
  kozPlayers(db, state, player, [...chosen, p]);
});
function kozHands(db: CardDb, state: GameState, player: number, who: number[], picked: { p: number; iid: string }[]) {
  const [p, ...rest] = who;
  if (p === undefined) {
    let n = 0;
    for (const m of picked) if (state.cards[m.iid]?.zone === "hand" && manifest(db, state, m.p, m.iid)) n++;
    if (n) drawCards(state, player, n);
    return;
  }
  const hand = [...state.players[p].hand];
  if (hand.length <= 2) return kozHands(db, state, player, rest, [...picked, ...hand.map((iid) => ({ p, iid }))]);
  choose(state, p, "Kozilek : choisis deux cartes de ta main à manifester.", hand, 2, 2, "ulKozCards", { player, p, rest, picked });
}
defineChoice("ulKozCards", (db, state, _p, answer, data) => {
  const picked = data.picked as { p: number; iid: string }[];
  kozHands(db, state, data.player as number, data.rest as number[], [...picked, ...(answer.iids ?? []).map((iid) => ({ p: data.p as number, iid }))]);
});

defineCard("Sowing Mycospawn", {
  complete: true,
  spell: { targets: [], summary: "Cherche un terrain ; kické : exile aussi un terrain.", resolve: () => {}, alt: [{ key: "kicked", label: "Kick {1}{C} : exile aussi un terrain", cost: "{4}{C}{G}", targets: [] }] },
  triggered: [
    onCast("Lancé : cherche un terrain et mets-le sur le champ de bataille", ({ db, state, controller }) => searchLibrary(db, state, controller, isLand, { to: "battlefield", prompt: "Sowing Mycospawn : quel terrain mettre sur le champ de bataille ?" })),
    {
      ...onCast(
        "Kické : exile un terrain",
        ({ state, targets }) => {
          const t = targetCard(targets[0]);
          if (alive(state, t)) moveCard(state, t!, "exile");
        },
        [{ kind: "land", label: "Cible : un terrain à exiler" }],
      ),
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "kicked",
    },
  ],
});

defineCard("Thief of Existence", {
  complete: true,
  triggered: [
    onCast(
      "Lancé : exile un permanent non-créature, non-terrain adverse (valeur de mana 4 ou moins)",
      ({ state, targets, source }) => {
        const t = targetCard(targets[0]);
        if (!alive(state, t)) return;
        moveCard(state, t!, "exile");
        const me = source && state.cards[source.iid];
        if (me && (me.zone === "stack" || me.zone === "battlefield")) me.thiefGift = true;
      },
      [
        {
          kind: "permanentOpponent",
          label: "Cible : un permanent non-créature, non-terrain d'un adversaire (valeur de mana ≤ 4)",
          where: (state, db, iid) => {
            const c = cardData(db, state.cards[iid]);
            return !isCreature(c) && !isLand(c) && c.cmc <= 4;
          },
        },
      ],
    ),
    {
      label: "Quitte le champ de bataille : un adversaire pioche une carte",
      event: "leaves",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.thiefGift,
      targets: [{ kind: "opponent", label: "Cible : l'adversaire qui pioche" }],
      resolve: ({ state, targets }) => {
        if (targets[0]?.kind === "player") drawCards(state, targets[0].player, 1);
      },
    },
  ],
});

const kickG = (mode?: string) => mode === "kickG" || mode === "kickBoth";
const kickU = (mode?: string) => mode === "kickU" || mode === "kickBoth";
defineCard("Wastescape Battlemage", {
  complete: true,
  spell: {
    targets: [],
    summary: "Deux kicks facultatifs : {G} (artefact ou enchantement) et {1}{U} (créature).",
    resolve: () => {},
    alt: [
      { key: "kickG", label: "Kick {G} : exile un artefact ou un enchantement adverse", cost: "{1}{C}{G}", targets: [] },
      { key: "kickU", label: "Kick {1}{U} : renvoie une créature adverse", cost: "{2}{C}{U}", targets: [] },
      { key: "kickBoth", label: "Les deux kicks ({G} et {1}{U})", cost: "{2}{C}{G}{U}", targets: [] },
    ],
  },
  triggered: [
    {
      ...onCast(
        "Kické {G} : exile un artefact ou un enchantement adverse",
        ({ state, targets }) => {
          const t = targetCard(targets[0]);
          if (alive(state, t)) moveCard(state, t!, "exile");
        },
        [{ kind: "permanentOpponent", label: "Cible : un artefact ou un enchantement d'un adversaire", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) || isEnchantment(cardData(db, state.cards[iid])) }],
      ),
      condition: (_db, _s, me, e) => e.iid === me.iid && kickG(me.castMode),
    },
    {
      ...onCast(
        "Kické {1}{U} : renvoie une créature adverse en main",
        ({ state, targets }) => {
          const t = targetCard(targets[0]);
          if (alive(state, t)) moveCard(state, t!, "hand");
        },
        [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      ),
      condition: (_db, _s, me, e) => e.iid === me.iid && kickU(me.castMode),
    },
  ],
});

own("World Breaker", {
  complete: true,
  triggered: [
    onCast(
      "Lancé : exile un artefact, un enchantement ou un terrain",
      ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (alive(state, t)) moveCard(state, t!, "exile");
      },
      [
        {
          kind: "permanent",
          label: "Cible : un artefact, un enchantement ou un terrain",
          where: (state, db, iid) => {
            const c = cardData(db, state.cards[iid]);
            return isArtifact(c) || isEnchantment(c) || isLand(c);
          },
        },
      ],
    ),
  ],
  activated: [
    {
      label: "{2}{C}, sacrifier un terrain : revient du cimetière dans ta main",
      zone: "graveyard",
      cost: { mana: "{2}{C}", sacrifice: { n: 1, label: "un terrain", filter: (db, _s, i) => isLand(cardData(db, i)) } },
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

defineCard("Ulamog, the Defiler", {
  complete: true, // ward « sacrifiez deux permanents » : ward.ts
  etb: { counters: (db, state) => Math.max(0, ...Object.values(state.cards).filter((c) => c.zone === "exile").map((c) => cardData(db, c).cmc)) },
  triggered: [
    onCast(
      "Lancé : un adversaire exile la moitié de sa bibliothèque",
      ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const lib = state.players[t.player].library;
        const cards = lib.slice(0, Math.ceil(lib.length / 2));
        for (const iid of cards) moveCard(state, iid, "exile");
        log(state, `${playerName(state, t.player)} exile ${cards.length} cartes du dessus de sa bibliothèque.`);
      },
      [{ kind: "opponent", label: "Cible : un adversaire" }],
    ),
    {
      label: "Annihilateur X (X = ses marqueurs +1/+1)",
      event: "attacks",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters["+1/+1"] ?? 0) > 0,
      resolve: ({ state, source, event }) => {
        const d = event.defender;
        const n = source?.counters["+1/+1"] ?? 0;
        if (d === undefined || n <= 0) return;
        choose(state, d, `Annihilateur ${n} : choisis ${n} permanent(s) à sacrifier.`, battlefieldOf(state, d).map((i) => i.iid), n, n, "annihilate");
      },
    },
  ],
});
defineKeywordAbility("ulWardTwo", {
  label: "Ward : sacrifier deux permanents",
  event: "targeted",
  condition: () => false,
  resolve: ({ db, state, item }) => {
    const ev = item.data?.event as { item?: string } | undefined;
    const target = state.stack.find((s) => s.id === ev?.item);
    if (!target) return;
    const options = battlefieldOf(state, target.controller).map((i) => i.iid);
    if (options.length < 2) return void counter(db, state, target);
    askYesNo(state, target.controller, `Ward : sacrifier deux permanents pour que « ${target.label} » ne soit pas contrecarré ?`, "ulWardAsk", { item: target.id, options });
  },
});
/** Contrecarrer (ward non payé) : le choix commun « payOrCounter » gère les sorts incontrables. */
function counter(db: CardDb, state: GameState, target: StackItem) {
  counterItem(db, state, target);
}
defineChoice("ulWardAsk", (db, state, player, answer, data) => {
  const target = state.stack.find((s) => s.id === data.item);
  if (!target) return;
  if (!answer.yes) return void counter(db, state, target);
  choose(state, player, "Ward : quels deux permanents sacrifier ?", (data.options as string[]).filter((i) => alive(state, i)), 2, 2, "ulWardSac", { item: data.item });
});
defineChoice("ulWardSac", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) sacrifice(state, i);
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Chittering Dispatcher", {
  complete: true,
  triggered: [
    {
      label: "Myriade",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source, event }) => {
        if (source) myriadNext(db, state, controller, source.iid, opponents(state, controller).filter((d) => d !== event.defender));
      },
    },
    {
      label: "Quitte le champ de bataille : un jeton Engeance d'Eldrazi",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller, event }) => void make(state, event.player ?? controller, SPAWN, 1),
    },
  ],
});

own("Deepfathom Skulker", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat d'une de tes créatures à un joueur : tu peux piocher",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Deepfathom Skulker : piocher une carte ?", "ulDraw", {}),
    },
  ],
  activated: [
    {
      label: "{3}{C} : la créature ciblée ne peut pas être bloquée ce tour-ci",
      cost: { mana: "{3}{C}" },
      targets: [{ kind: "creature", label: "Cible : une créature (imblocable)" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Unblockable");
      },
    },
  ],
});
defineChoice("ulDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Eldrazi Linebreaker", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : célérité et +X/+0 (X = tes Eldrazi)",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (!alive(state, t)) return;
        grantUntilEndOfTurn(state, t!, "Haste");
        pump(state, t!, battlefieldOf(state, controller).filter((i) => isEldrazi(db, i)).length, 0);
      },
    },
  ],
});

own("Endbringer", {
  complete: true, // dégagement pendant les autres étapes de dégagement : game/turns.ts
  activated: [
    {
      label: "{T} : 1 blessure à n'importe quelle cible",
      cost: { tap: true },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
    {
      label: "{C}, {T} : la créature ciblée ne peut ni attaquer ni bloquer ce tour-ci",
      cost: { mana: "{C}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "CantAttack", "CantBlock");
      },
    },
    {
      label: "{C}{C}, {T} : piocher une carte",
      cost: { mana: "{C}{C}", tap: true },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Glaring Fleshraker", {
  complete: true,
  triggered: [
    youCast("Sort incolore : un jeton Engeance d'Eldrazi", (db, _s, c) => colorless(db, c), ({ state, controller }) => void make(state, controller, SPAWN, 1)),
    {
      label: "Une autre créature incolore arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c)) && colorless(db, c);
      },
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
      },
    },
  ],
});

defineCard("It That Heralds the End", {
  complete: true, // +1/+1 : compilé
  costReductions: [{ label: "Sorts incolores de valeur de mana 7+ : {1} de moins", amount: (db, _s, _me, s) => (colorless(db, s) && cardData(db, s).cmc >= 7 ? 1 : 0) }],
});

defineCard("Sire of Stagnation", {
  complete: true,
  triggered: [
    {
      label: "Un terrain adverse arrive : il exile deux cartes, tu en pioches deux",
      event: "landfall",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ state, controller, event }) => {
        const p = event.player!;
        for (const iid of state.players[p].library.slice(0, 2)) moveCard(state, iid, "exile");
        drawCards(state, controller, 2);
      },
    },
  ],
});

defineCard("Skittering Cicada", {
  complete: true,
  statics: [
    {
      label: "Tu peux lancer les sorts incolores comme s'ils avaient le flash",
      appliesTo: (db, _s, me, o) => o.zone !== "battlefield" && (o.owner === me.controller || o.playable?.player === me.controller) && colorless(db, o) && !isLand(cardData(db, o)),
      flash: true,
    },
  ],
  triggered: [
    {
      label: "Sort incolore : piétinement et +X/+X (X = sa valeur de mana)",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.iid || !state.cards[e.iid] || !colorless(db, state.cards[e.iid])) return false;
        e.amount = spellMv(db, state, e.iid);
        return true;
      },
      resolve: ({ state, source, event }) => {
        if (!source || !alive(state, source.iid)) return;
        grantUntilEndOfTurn(state, source.iid, "Trample");
        pump(state, source.iid, event.amount ?? 0, event.amount ?? 0);
      },
    },
  ],
});

defineCard("Spawnbed Protector", {
  complete: true,
  triggered: [
    {
      label: "Fin du tour : un Eldrazi revient du cimetière, deux jetons Scion 1/1",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte de créature Eldrazi de ton cimetière", where: (s, d, iid) => isCreature(cardData(d, s.cards[iid])) && isEldrazi(d, s.cards[iid]) }, prompt: "Spawnbed Protector : quelle carte de créature Eldrazi reprendre ? (jusqu'à une)", max: 1 },
      resolve: (ctx) => {
        make(ctx.state, ctx.controller, SCION, 2);
        viaChoice("ulSpawnbed")(ctx);
      },
    },
  ],
});
defineChoice("ulSpawnbed", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Abstruse Appropriation", {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain à exiler" }],
  summary: "Exile un permanent non-terrain ; tu peux le lancer tant qu'il reste exilé, le mana incolore valant n'importe quelle couleur.",
  resolve: ({ state, controller, targets }) => {
    const t = targetCard(targets[0]);
    if (!alive(state, t)) return;
    moveCard(state, t!, "exile");
    const c = state.cards[t!];
    if (c?.zone === "exile") c.playable = { player: controller, spellOnly: true, colorlessAsAny: true };
  },
});

const PRO_ALL = "Protection from white, from blue, from black, from red, and from green";
spell("Eldritch Immunity", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "Une de tes créatures gagne la protection contre chaque couleur. Surcharge {4}{C} : chacune de tes créatures.",
  alt: [
    {
      key: "overload",
      label: "Surcharge {4}{C} (chacune de tes créatures)",
      cost: "{4}{C}",
      targets: [],
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) grantUntilEndOfTurn(state, c.iid, PRO_ALL);
      },
    },
  ],
  resolve: ({ state, targets }) => {
    const t = targetCard(targets[0]);
    if (t) grantUntilEndOfTurn(state, t, PRO_ALL);
  },
});

spell("Glimpse the Impossible", {
  targets: [],
  summary: "Exile les trois cartes du dessus, jouables ce tour-ci ; à la fin du tour, celles qui restent vont au cimetière et donnent des jetons Engeance.",
  resolve: ({ state, controller }) => {
    const top = state.players[controller].library.slice(0, 3);
    for (const iid of top) {
      moveCard(state, iid, "exile");
      if (state.cards[iid]?.zone === "exile") state.cards[iid].playable = { player: controller, until: state.turn };
    }
    delay(state, "ulGlimpse", controller, { iids: top });
  },
});
defineChoice("ulGlimpse", (_db, state, player, _a, data) => {
  let n = 0;
  for (const iid of data.iids as string[]) {
    if (state.cards[iid]?.zone !== "exile") continue;
    moveCard(state, iid, "graveyard");
    if ((state.cards[iid]?.zone as string | undefined) === "graveyard") n++;
  }
  make(state, player, SPAWN, n);
});

spell("Ugin's Binding", {
  targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain que tu ne contrôles pas" }],
  summary: "Renvoie un permanent adverse en main ; depuis le cimetière, peut renvoyer tous les permanents adverses quand tu lances un gros sort incolore.",
  resolve: ({ state, targets }) => {
    const t = targetCard(targets[0]);
    if (alive(state, t)) moveCard(state, t!, "hand");
  },
});
defineKeywordAbility("ulBinding", {
  label: "Ugin's Binding : l'exiler du cimetière ?",
  event: "cast",
  condition: () => false,
  resolve: ({ state, controller, source, item }) => {
    const iid = item.source ?? source?.iid;
    if (iid && state.cards[iid]?.zone === "graveyard") askYesNo(state, controller, "Ugin's Binding : l'exiler de ton cimetière pour renvoyer tous les permanents non-terrain que tu ne contrôles pas ?", "ulBindingAsk", { iid });
  },
});
defineChoice("ulBindingAsk", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "exile");
  state.triggers.push(keywordTrigger(state, "ulBindingBounce", player, "Ugin's Binding : renvoyer les permanents adverses", { kind: "cast", player }));
});
defineKeywordAbility("ulBindingBounce", {
  label: "Ugin's Binding : renvoyer les permanents adverses",
  event: "cast",
  condition: () => false,
  resolve: ({ db, state, controller }) => {
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && c.controller !== controller && !isLand(cardData(db, c))) moveCard(state, iid, "hand");
    }
  },
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Awakening Zone", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : tu peux créer un jeton Engeance d'Eldrazi",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Awakening Zone : créer un jeton Engeance d'Eldrazi ?", "ulZone", {}),
    },
  ],
});
defineChoice("ulZone", (_db, state, player, answer) => {
  if (answer.yes) make(state, player, SPAWN, 1);
});

defineCard("Echoes of Eternity", {
  complete: true, // déclenchements en plus : events.ts
  triggered: [
    {
      label: "Sort incolore : le copier",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.iid || e.iid === me.iid || !state.cards[e.iid] || !colorless(db, state.cards[e.iid])) return false;
        // Dernières informations connues, au cas où le sort quitte la pile avant la résolution.
        const item = state.stack.find((s) => s.iid === e.iid && !s.ability);
        if (item) (e as { lki?: StackItem }).lki = item;
        return true;
      },
      resolve: ({ db, state, controller, event }) => {
        const lki = (event as { lki?: StackItem }).lki;
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability) ?? lki;
        if (!item) return;
        const copy = copySpell(state, item, controller);
        if (state.stack.includes(copy) && copy.targets.length) offerNewTargets(db, state, controller, [copy.id]);
      },
    },
  ],
});

defineCard("Kozilek's Unsealing", {
  complete: true,
  triggered: [
    youCast(
      "Sort de créature de valeur 4 à 6 : deux jetons Engeance",
      (db, state, c) => isCreature(cardData(db, c)) && spellMv(db, state, c.iid) >= 4 && spellMv(db, state, c.iid) <= 6,
      ({ state, controller }) => void make(state, controller, SPAWN, 2),
    ),
    youCast(
      "Sort de créature de valeur 7 ou plus : piocher trois cartes",
      (db, state, c) => isCreature(cardData(db, c)) && spellMv(db, state, c.iid) >= 7,
      ({ state, controller }) => drawCards(state, controller, 3),
    ),
  ],
});

defineCard("Path of Annihilation", {
  complete: true,
  statics: [{ label: "Tes Eldrazi : « {T} : un mana de la couleur de ton choix »", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isEldrazi(db, o), manaAny: true }],
  triggered: [
    { label: "Arrive : deux jetons Engeance d'Eldrazi", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, SPAWN, 2) },
    youCast(
      "Sort de créature de valeur 7 ou plus : gagne 4 PV",
      (db, state, c) => isCreature(cardData(db, c)) && spellMv(db, state, c.iid) >= 7,
      ({ state, controller }) => gainLife(state, controller, 4),
    ),
  ],
});

defineCard("Zendikar Resurgent", {
  complete: true, // mana supplémentaire des terrains : game/lands.ts
  triggered: [youCast("Sort de créature : piocher une carte", (db, _s, c) => isCreature(cardData(db, c)), ({ state, controller }) => drawCards(state, controller, 1))],
});

// ───────────────────────── Artefact et terrains ─────────────────────────

defineCard("Forsaken Monument", {
  complete: true, // +2/+2 : compilé ; {C} supplémentaire : game/lands.ts
  triggered: [youCast("Sort incolore : gagne 2 PV", (db, _s, c) => colorless(db, c), ({ state, controller }) => gainLife(state, controller, 2))],
});

own("Eye of Ugin", {
  complete: true,
  costReductions: [{ label: "Sorts d'Eldrazi incolores : {2} de moins", amount: (db, _s, _me, s) => (colorless(db, s) && isEldrazi(db, s) ? 2 : 0) }],
  activated: [
    {
      label: "{7}, {T} : cherche une carte de créature incolore",
      cost: { mana: "{7}", tap: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c) && c.colors.length === 0, { to: "hand", reveal: true, prompt: "Eye of Ugin : quelle créature incolore chercher ?" }),
    },
  ],
});

own("Ugin's Labyrinth", {
  complete: true, // mana : game/lands.ts
  triggered: [
    {
      label: "Arrive : tu peux exiler une carte incolore de valeur 7+ de ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const options = state.players[controller].hand.filter((i) => colorless(db, state.cards[i]) && cardData(db, state.cards[i]).cmc >= 7);
        choose(state, controller, "Ugin's Labyrinth : exiler une carte incolore de ta main ? (aucune = non)", options, 0, 1, "ulImprint", { src: source.iid });
      },
    },
  ],
  activated: [
    {
      label: "{T} : reprendre la carte exilée en main",
      cost: { tap: true },
      restriction: (_db, state, inst) => ((inst.linked ?? []).some((i) => state.cards[i]?.zone === "exile") ? null : "Aucune carte exilée avec ce terrain."),
      resolve: ({ state, source }) => {
        for (const i of source?.linked ?? []) if (state.cards[i]?.zone === "exile") moveCard(state, i, "hand");
      },
    },
  ],
});
defineChoice("ulImprint", (_db, state, _p, answer, data) => {
  const iid = answer.iids?.[0];
  const src = alive(state, data.src as string);
  if (!iid || !src || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "exile");
  src.linked = [...(src.linked ?? []), iid];
  log(state, `${state.cards[iid].name} est exilée avec Ugin's Labyrinth.`);
});

defineCard("Corrupted Crossroads", { complete: true }); // mana : mana.ts et game/lands.ts
defineCard("Grand Coliseum", { complete: true, etb: { tapped: true } }); // mana : game/lands.ts
