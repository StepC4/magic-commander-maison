// Cartes du deck « Kykar, Wind's Fury » de Stéphane (ajout du 2026-12-14) : sorts non-créature qui déclenchent des capacités,
// éphémères et rituels (magie / magecraft), pioche et filtrage.
// Règles générales ajoutées au moteur pour ces cartes :
// - events.ts : Harmonic Prodigy et Wizard's Staff (une capacité déclenchée de plus) ;
// - game/turns.ts + Player.keptRed : le mana rouge de Birgi reste jusqu'à la fin du tour ;
// - game/abilities.ts : Birgi permet de se vanter (boast) deux fois par tour ;
// - game/lands.ts : mana des créatures du niveau 2 de Sorcerer Class (réservé aux éphémères, rituels et niveaux de Classe) ;
// - game/stack.ts + characteristics.ts : face arrière non-terrain d'une carte double (Harnfel) lancée comme sort (mode « back ») ;
// - ops.ts : Anointed Procession double les jetons.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isInstant, isLand, isSorcery, power } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { askYesNo, copySpell, offerNewTargets } from "../game.ts";
import { parseCost } from "../mana.ts";
import { addCounters, dealDamage, destroy, drawCards, log, moveCard, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, classLevel, createTreasures, filterMana, levelUp, make, modalSpell, nothing, ringTempts, self, spell, targetCard } from "./lib/index.ts";
import { castCardCopy } from "./lib/actions.ts";

// ───────────────────────── Aides ─────────────────────────

/** La carte d'un sort que le contrôleur de `me` vient de lancer (null sinon). */
const castBy = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return e.player === me.controller && !!s && s.zone === "stack" ? cardData(db, s) : null;
};
const noncreatureCast: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = castBy(db, state, me, e);
  return !!c && !isCreature(c);
};
const instantSorceryCast: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = castBy(db, state, me, e);
  return !!c && (isInstant(c) || isSorcery(c));
};

/** Chaque adversaire subit des blessures. */
function burn(db: CardDb, state: GameState, source: CardInstance | undefined, controller: number, n: number) {
  for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, n);
}

/** Magie (magecraft) : lancer ou copier un éphémère ou un rituel. */
function magecraft(label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility[] {
  return [
    { label, event: "cast", condition: instantSorceryCast, resolve },
    { label, event: "spellCopied", condition: (_db, _s, me, e) => e.player === me.controller, resolve },
  ];
}

const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W"], ["Flying"]);
const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
/** Requin du jeu : la taille varie (X/X) ; ce modèle enregistré donne son image à tous (images par nom). */
const SHARK = tokenDef("Shark", "Token Creature — Shark", 3, 3, ["U"], ["Flying"]);
const shark = (x: number) => (x === 3 ? SHARK : tokenDef("Shark", "Token Creature — Shark", x, x, ["U"], ["Flying"]));

/** Défausser les cartes choisies de sa main. */
defineChoice("kykDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  }
});

/** Dégager jusqu'à N terrains. */
function untapLands(db: CardDb, state: GameState, player: number, n: number, who: string) {
  const lands = battlefieldOf(state, player).filter((i) => i.tapped && isLand(cardData(db, i))).map((i) => i.iid);
  choose(state, player, `${who} : quels terrains dégager (jusqu'à ${n}) ?`, lands, 0, n, "kykUntap");
}
defineChoice("kykUntap", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) state.cards[iid].tapped = false;
});

/** Exile des cartes du dessus de la bibliothèque : le joueur peut les jouer ce tour-ci. */
function exileTopPlayable(state: GameState, player: number, n: number, who: string) {
  const top = state.players[player].library.slice(0, n);
  for (const iid of top) {
    moveCard(state, iid, "exile");
    state.cards[iid].playable = { player, until: state.turn };
  }
  log(state, `${who} : ${playerName(state, player)} exile ${top.map((i) => state.cards[i].name).join(", ") || "rien"} (jouable${top.length > 1 ? "s" : ""} ce tour-ci).`);
}

// ───────────────────────── Créatures ─────────────────────────

defineCard("Kykar, Wind's Fury", {
  complete: true, // le vol est lu dans le texte de la carte
  triggered: [
    {
      label: "Tu lances un sort non-créature : crée un Esprit 1/1 blanc avec le vol",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ state, controller }) => void make(state, controller, SPIRIT, 1),
    },
  ],
  activated: [
    {
      label: "Sacrifie un Esprit : ajoute {R}",
      cost: { sacrifice: { n: 1, label: "un Esprit", filter: (db, state, inst) => hasCreatureType(db, state, inst, "Spirit") } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.R++;
        log(state, `${playerName(state, controller)} ajoute {R}.`);
      },
    },
  ],
});

defineCard("Guttersnipe", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un éphémère ou un rituel : 2 blessures à chaque adversaire",
      event: "cast",
      condition: instantSorceryCast,
      resolve: ({ db, state, controller, source }) => burn(db, state, source, controller, 2),
    },
  ],
});

defineCard("Aziza, Mage Tower Captain", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un éphémère ou un rituel : tu peux engager trois créatures dégagées pour copier ce sort",
      event: "cast",
      condition: instantSorceryCast,
      resolve: ({ db, state, controller, event }) => {
        const untapped = creaturesUntapped(db, state, controller);
        if (untapped.length < 3 || !state.stack.some((s) => s.iid === event.iid && !s.ability)) return;
        choose(state, controller, "Aziza : choisis exactement trois créatures dégagées à engager pour copier le sort (aucune = ne pas copier).", untapped, 0, 3, "kykAziza", { iid: event.iid });
      },
    },
  ],
});
const creaturesUntapped = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => !i.tapped && isCreature(cardData(db, i))).map((i) => i.iid);
defineChoice("kykAziza", (db, state, player, answer, data) => {
  const chosen = (answer.iids ?? []).filter((i) => alive(state, i) && !state.cards[i].tapped);
  if (chosen.length !== 3) return;
  const original = state.stack.find((s) => s.iid === data.iid && !s.ability);
  if (!original) return;
  for (const i of chosen) state.cards[i].tapped = true;
  log(state, `${playerName(state, player)} engage ${chosen.map((i) => state.cards[i].name).join(", ")} (Aziza).`);
  const copy = copySpell(state, original, player);
  offerNewTargets(db, state, player, [copy.id]);
});

defineCard("Archmage Emeritus", {
  complete: true,
  triggered: magecraft("Magie : tu lances ou copies un éphémère ou un rituel : pioche une carte", ({ state, controller }) => void drawCards(state, controller, 1)),
});

defineCard("Storm-Kiln Artist", {
  complete: true,
  statics: [
    {
      label: "+1/+0 par artefact que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isArtifact(cardData(db, i))).length,
    },
  ],
  triggered: magecraft("Magie : tu lances ou copies un éphémère ou un rituel : crée un Trésor", ({ state, controller }) => createTreasures(state, controller, 1)),
});

defineCard("Vivi Ornitier", {
  complete: true,
  activated: [
    {
      label: "{0} : ajoute X mana, {U} et/ou {R} (X = sa force) ; seulement pendant ton tour, une fois par tour",
      cost: {},
      isMana: true,
      oncePerTurn: true,
      restriction: (_db, state, inst) => (state.activePlayer === inst.controller ? null : "Seulement pendant ton tour."),
      resolve: ({ db, state, controller, source }) => {
        const x = source ? Math.max(0, power(db, state, source)) : 0;
        if (x <= 0) return;
        const modes = Array.from({ length: x + 1 }, (_, k) => `${k} {U} et ${x - k} {R}`);
        ask(state, { kind: "chooseMode", player: controller, prompt: `Vivi Ornitier : répartis ${x} mana entre {U} et {R}.`, modes, key: "kykVivi", data: { x } });
      },
    },
  ],
  triggered: [
    {
      label: "Tu lances un sort non-créature : un marqueur +1/+1 sur Vivi Ornitier et 1 blessure à chaque adversaire",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
        burn(db, state, source, controller, 1);
      },
    },
  ],
});
defineChoice("kykVivi", (_db, state, player, answer, data) => {
  const x = data.x as number;
  const u = Math.min(x, Math.max(0, answer.mode ?? 0));
  state.players[player].manaPool.U += u;
  state.players[player].manaPool.R += x - u;
  log(state, `${playerName(state, player)} ajoute ${u} {U} et ${x - u} {R}.`);
});

defineCard("Narset, Enlightened Exile", {
  complete: true, // le texte de la carte est entièrement géré ici
  statics: [
    {
      label: "Tes créatures ont la prouesse",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      keywords: ["Prowess"],
    },
  ],
  triggered: [
    {
      label: "Attaque : exile une carte non-créature et non-terrain de valeur de mana inférieure à la force de Narset d'un cimetière, copie-la et lance la copie sans payer son coût",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "graveyardCard",
          label: "Cible : une carte non-créature et non-terrain d'un cimetière, de valeur de mana inférieure à la force de Narset",
          where: (state, db, iid, sourceIid) => {
            const c = cardData(db, state.cards[iid]);
            const narset = sourceIid ? state.cards[sourceIid] : undefined;
            return !isLand(c) && !isCreature(c) && !!narset && c.cmc < power(db, state, narset);
          },
        },
      ],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        const c = t ? state.cards[t] : undefined;
        if (!c || c.zone !== "graveyard") return;
        const name = cardData(db, c).name;
        moveCard(state, c.iid, "exile");
        log(state, `Narset exile ${name}.`);
        askYesNo(state, controller, `Narset : copier ${name} et lancer la copie sans payer son coût de mana ?`, "kykNarsetCast", { name });
      },
    },
  ],
});
defineChoice("kykNarsetCast", (db, state, player, answer, data) => {
  if (answer.yes) castCardCopy(db, state, player, data.name as string);
});

defineCard("Harmonic Prodigy", { complete: true }); // prouesse : texte de la carte ; capacité de déclenchement en plus : dans le moteur (events.ts)

// ───────────────────────── Birgi // Harnfel ─────────────────────────

defineCard("Birgi, God of Storytelling // Harnfel, Horn of Bounty", {
  complete: true, // « se vanter deux fois » : dans le moteur (game/abilities.ts)
  spell: {
    ...nothing("Birgi, God of Storytelling (créature 3/3 {2}{R}). Face arrière : Harnfel, Horn of Bounty ({4}{R}), un artefact légendaire."),
    alt: [{ key: "back", label: "Face arrière : Harnfel, Horn of Bounty {4}{R}", cost: "{4}{R}", targets: [] }],
  },
  triggered: [
    {
      label: "Tu lances un sort : ajoute {R} ; tu ne le perds pas avant la fin du tour",
      event: "cast",
      condition: (_db, _s, me, e) => !me.backFace && e.player === me.controller,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        p.manaPool.R++;
        p.keptRed = { turn: state.turn, n: (p.keptRed?.turn === state.turn ? p.keptRed.n : 0) + 1 };
        log(state, `Birgi : ${playerName(state, controller)} ajoute {R} (gardé jusqu'à la fin du tour).`);
      },
    },
  ],
  activated: [
    {
      label: "Harnfel — défausse une carte : exile les deux cartes du dessus de ta bibliothèque ; tu peux les jouer ce tour-ci",
      cost: { discard: 1 },
      restriction: (_db, _s, inst) => (inst.backFace ? null : "Seulement pour Harnfel, la face arrière."),
      resolve: ({ state, controller }) => exileTopPlayable(state, controller, 2, "Harnfel"),
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

let windsBusy = false;
defineCard("Favorable Winds", {
  complete: true,
  statics: [
    {
      label: "Tes créatures avec le vol ont +1/+1",
      appliesTo: (db, state, me, o) => {
        if (windsBusy || o.zone !== "battlefield" || o.controller !== me.controller || !isCreature(cardData(db, o))) return false;
        // Le test du vol lit les effets continus : on évite de se rappeler soi-même.
        windsBusy = true;
        try {
          return hasKeyword(db, state, o, "Flying");
        } finally {
          windsBusy = false;
        }
      },
      power: 1,
      toughness: 1,
    },
  ],
});

defineCard("Fiery Inscription", {
  complete: true,
  triggered: [
    { label: "Arrive : l'Anneau te tente", event: "etb", condition: self, resolve: ({ db, state, controller }) => ringTempts(db, state, controller) },
    {
      label: "Tu lances un éphémère ou un rituel : 2 blessures à chaque adversaire",
      event: "cast",
      condition: instantSorceryCast,
      resolve: ({ db, state, controller, source }) => burn(db, state, source, controller, 2),
    },
  ],
});

defineCard("Jeskai Ascendancy", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : tes créatures ont +1/+1 jusqu'à la fin du tour et se dégagent",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          c.boost[0] += 1;
          c.boost[1] += 1;
          c.tapped = false;
        }
        log(state, "Jeskai Ascendancy : les créatures ont +1/+1 jusqu'à la fin du tour et se dégagent.");
      },
    },
    {
      label: "Tu lances un sort non-créature : tu peux piocher une carte ; si tu le fais, défausse une carte",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Jeskai Ascendancy : piocher une carte, puis défausser une carte ?", "kykAscendancy", {}),
    },
  ],
});
defineChoice("kykAscendancy", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 1);
  choose(state, player, "Jeskai Ascendancy : défausse une carte.", [...state.players[player].hand], 1, 1, "kykDiscard");
});

defineCard("Whirlwind of Thought", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : pioche une carte",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

const sharkTyphoon: Parameters<typeof defineCard>[1] & { replaceActivated?: boolean } = {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : crée un Requin X/X bleu avec le vol, X étant la valeur de mana de ce sort",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ db, state, controller, event }) => {
        const s = event.iid ? state.cards[event.iid] : undefined;
        if (!s) return;
        const item = state.stack.find((i) => i.iid === s.iid && !i.ability);
        const x = cardData(db, s).cmc + (item?.x ?? 0) * parseCost(cardData(db, s).manaCost).x;
        make(state, controller, shark(x), 1);
      },
    },
  ],
  activated: [
    {
      label: "Cyclage {X}{1}{U} : pioche une carte et crée un Requin X/X bleu avec le vol",
      zone: "hand",
      cost: { mana: "{X}{1}{U}", discardSelf: true },
      resolve: ({ state, controller, x }) => {
        drawCards(state, controller, 1);
        make(state, controller, shark(x), 1);
      },
    },
  ],
  replaceActivated: true,
};
defineCard("Shark Typhoon", sharkTyphoon);

defineCard("Anointed Procession", { complete: true }); // jetons doublés : dans le moteur (ops.ts)

defineCard("Saheeli, Sublime Artificer", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : crée un Servo 1/1 incolore",
      event: "cast",
      condition: noncreatureCast,
      resolve: ({ state, controller }) => void make(state, controller, SERVO, 1),
    },
  ],
  activated: [
    {
      label: "−2 : un artefact que tu contrôles devient une copie d'un autre artefact ou d'une autre créature ciblé jusqu'à la fin du tour (c'est aussi un artefact)",
      cost: { loyalty: -2 },
      sorcery: true,
      targets: [
        { kind: "artifact", label: "Cible : un artefact que tu contrôles", where: (state, _db, iid, sourceIid) => !!sourceIid && state.cards[iid].controller === state.cards[sourceIid]?.controller },
        { kind: "artifactOrCreature", label: "Cible : un autre artefact ou une autre créature" },
      ],
      resolve: ({ db, state, controller, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        const b = alive(state, targetCard(targets[1]));
        if (!a || !b || a.iid === b.iid) return;
        const model = structuredClone(cardData(db, { ...b, animated: undefined }));
        if (!isArtifact(model)) model.typeLine = `Artifact ${model.typeLine}`;
        a.copied = model;
        if (!a.grants.includes("CopyUntilEndOfTurn")) a.grants.push("CopyUntilEndOfTurn");
        log(state, `${playerName(state, controller)} : ${a.name} devient une copie de ${b.name} jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Sorcerer Class", {
  complete: true, // mana du niveau 2 : dans le moteur (game/lands.ts)
  activated: [levelUp(2, "{U}{R}"), levelUp(3, "{3}{U}{R}")],
  triggered: [
    {
      label: "Arrive : pioche deux cartes, puis défausse deux cartes",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 2);
        choose(state, controller, "Sorcerer Class : défausse deux cartes.", [...state.players[controller].hand], 2, 2, "kykDiscard");
      },
    },
    {
      label: "Niveau 3 — tu lances un éphémère ou un rituel : il inflige à chaque adversaire autant de blessures que d'éphémères et de rituels lancés ce tour-ci",
      event: "cast",
      condition: (db, state, me, e) => classLevel(me) >= 3 && instantSorceryCast(db, state, me, e),
      resolve: ({ db, state, controller, source }) => {
        const n = state.players[controller].instantSorceryCast?.turn === state.turn ? state.players[controller].instantSorceryCast!.n : 0;
        burn(db, state, source, controller, n);
      },
    },
  ],
});

defineCard("Wizard's Staff", {
  complete: true, // « une capacité déclenchée de plus » : dans le moteur (events.ts)
  statics: [
    {
      label: "La créature équipée a la prouesse",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      keywords: ["Prowess"],
    },
  ],
  activated: [
    {
      label: "Équiper un Sorcier {1}",
      cost: { mana: "{1}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : un Sorcier que tu contrôles", where: (state, db, iid) => hasCreatureType(db, state, state.cards[iid], "Wizard") }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!source || source.zone !== "battlefield" || !t) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Mystic Gate", {
  complete: true,
  activated: [
    filterMana("{W/U}, {T} : ajouter {W}{W}", "{W/U}", ["W", "W"]),
    filterMana("{W/U}, {T} : ajouter {W}{U}", "{W/U}", ["W", "U"]),
    filterMana("{W/U}, {T} : ajouter {U}{U}", "{W/U}", ["U", "U"]),
  ],
});
for (const name of ["Sea of Clouds", "Training Center"]) {
  defineCard(name, { complete: true, etb: { tapped: true, untappedIf: (_db, state, player) => opponents(state, player).length >= 2 } });
}

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Expressive Iteration", {
  targets: [],
  summary: "Regarde les trois cartes du dessus : l'une en main, l'une au-dessous de la bibliothèque, l'une en exil (jouable ce tour-ci).",
  resolve: ({ state, controller }) => {
    const top = state.players[controller].library.slice(0, 3);
    if (!top.length) return;
    choose(state, controller, "Expressive Iteration : quelle carte mettre dans ta main ?", top, 1, 1, "kykIterHand", { top });
  },
});
defineChoice("kykIterHand", (_db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  if (pick && state.cards[pick]?.zone === "library") moveCard(state, pick, "hand");
  const rest = (data.top as string[]).filter((i) => i !== pick && state.cards[i]?.zone === "library");
  if (!rest.length) return;
  // Avec deux cartes restantes, on en exile une et l'autre va au-dessous ; avec une seule, on l'exile ou on la met au-dessous.
  choose(state, player, "Expressive Iteration : quelle carte exiler (jouable ce tour-ci) ? L'autre ira au-dessous de ta bibliothèque.", rest, rest.length > 1 ? 1 : 0, 1, "kykIterExile", { rest });
});
defineChoice("kykIterExile", (_db, state, player, answer, data) => {
  const exiled = answer.iids?.[0];
  for (const iid of data.rest as string[]) {
    if (state.cards[iid]?.zone !== "library") continue;
    if (iid === exiled) {
      moveCard(state, iid, "exile");
      state.cards[iid].playable = { player, until: state.turn };
      log(state, `Expressive Iteration : ${playerName(state, player)} exile ${state.cards[iid].name} (jouable ce tour-ci).`);
    } else moveCard(state, iid, "library", "bottom");
  }
});

spell("Frantic Search", {
  targets: [],
  summary: "Pioche deux cartes, puis défausse deux cartes. Dégage jusqu'à trois terrains.",
  resolve: ({ db, state, controller }) => {
    drawCards(state, controller, 2);
    const hand = [...state.players[controller].hand];
    if (hand.length) choose(state, controller, "Frantic Search : défausse deux cartes.", hand, Math.min(2, hand.length), Math.min(2, hand.length), "kykFrantic");
    else untapLands(db, state, controller, 3, "Frantic Search");
  },
});
defineChoice("kykFrantic", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  }
  untapLands(db, state, player, 3, "Frantic Search");
});

spell("Snap", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Renvoie une créature dans la main de son propriétaire. Dégage jusqu'à deux terrains.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) moveCard(state, t.iid, "hand");
    untapLands(db, state, controller, 2, "Snap");
  },
});

spell("Gitaxian Probe", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Regarde la main d'un joueur. Pioche une carte. ({U/P} : {U} ou 2 PV.)",
  resolve: ({ state, controller, targets }) => {
    const t = targets[0];
    if (t?.kind === "player") {
      const hand = state.players[t.player].hand;
      log(state, `Gitaxian Probe : la main de ${playerName(state, t.player)} : ${hand.map((i) => state.cards[i].name).join(", ") || "vide"}.`);
    }
    drawCards(state, controller, 1);
  },
});

spell("Treasure Cruise", {
  targets: [],
  delve: true,
  summary: "Délire. Pioche trois cartes.",
  resolve: ({ state, controller }) => void drawCards(state, controller, 3),
});

spell("Winged Words", {
  targets: [],
  summary: "Coûte {1} de moins si tu contrôles une créature avec le vol. Pioche deux cartes.",
  resolve: ({ state, controller }) => void drawCards(state, controller, 2),
}, {
  selfReduction: (db, state, player) => (battlefieldOf(state, player).some((i) => isCreature(cardData(db, i)) && hasKeyword(db, state, i, "Flying")) ? 1 : 0),
});

spell("Battle Hymn", {
  targets: [],
  summary: "Ajoute {R} pour chaque créature que tu contrôles.",
  resolve: ({ db, state, controller }) => {
    const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
    state.players[controller].manaPool.R += n;
    log(state, `${playerName(state, controller)} ajoute ${n} {R} (Battle Hymn).`);
  },
});

{
  const hasCommander = (state: GameState, player: number) => battlefieldOf(state, player).some((i) => i.isCommander);
  const jeska = modalSpell({
    cost: "{2}{R}",
    pick: 1,
    combos: [[0], [1], [0, 1]],
    summary: "Choisis un mode (les deux si tu contrôles un commandant) : ajoute {R} par carte dans la main d'un adversaire ciblé ; ou exile les trois cartes du dessus de ta bibliothèque, tu peux les jouer ce tour-ci.",
    modes: [
      {
        name: "ajoute {R} par carte dans la main d'un adversaire",
        targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
        run: ({ state, controller }, t) => {
          const n = t[0]?.kind === "player" ? state.players[t[0].player].hand.length : 0;
          state.players[controller].manaPool.R += n;
          log(state, `${playerName(state, controller)} ajoute ${n} {R} (Jeska's Will).`);
        },
      },
      { name: "exile les trois cartes du dessus, jouables ce tour-ci", targets: [], run: ({ state, controller }) => exileTopPlayable(state, controller, 3, "Jeska's Will") },
    ],
  });
  jeska.alt![1].available = (_db, state, player) => hasCommander(state, player);
  spell("Jeska's Will", jeska);
}

{
  const hasWizard = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).some((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Wizard"));
  const combos = [[0], [1], [2], [0, 1], [0, 2], [1, 2]];
  const flame = modalSpell({
    cost: "{1}{U}{R}",
    pick: 1,
    instant: true,
    combos,
    summary: "Choisis un mode (deux si tu contrôles un Sorcier) : un joueur ciblé pioche deux cartes ; détruis un artefact ciblé ; ou 5 blessures à une créature ciblée.",
    modes: [
      { name: "un joueur pioche deux cartes", targets: [{ kind: "player", label: "Cible : un joueur" }], run: ({ state }, t) => void (t[0]?.kind === "player" && drawCards(state, t[0].player, 2)) },
      {
        name: "détruis un artefact",
        targets: [{ kind: "artifact", label: "Cible : un artefact" }],
        run: ({ db, state }, t) => void (t[0]?.kind === "card" && destroy(state, db, t[0].iid)),
      },
      {
        name: "5 blessures à une créature",
        targets: [{ kind: "creature", label: "Cible : une créature" }],
        run: ({ db, state, item }, t) => void (t[0] && dealDamage(state, db, item.iid ? state.cards[item.iid] : null, t[0], 5)),
      },
    ],
  });
  flame.alt!.forEach((a, k) => {
    if (combos[k + 1].length === 2) a.available = (db, state, player) => hasWizard(db, state, player);
  });
  spell("Flame of Anor", flame);
}

defineCard("Flashback", {
  complete: true,
  spell: {
    targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (state, db, iid) => isInstant(cardData(db, state.cards[iid])) || isSorcery(cardData(db, state.cards[iid])) }],
    summary: "L'éphémère ou le rituel ciblé de ton cimetière gagne le flashback jusqu'à la fin du tour ; son coût de flashback est son coût de mana.",
    resolve: ({ state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      const c = iid ? state.cards[iid] : undefined;
      if (!c || c.zone !== "graveyard" || c.owner !== controller) return;
      const p = state.players[controller];
      const before = p.flashbackGrant?.turn === state.turn ? p.flashbackGrant.iids : [];
      p.flashbackGrant = { turn: state.turn, iids: [...new Set([...before, c.iid])] };
      log(state, `${c.name} gagne le flashback jusqu'à la fin du tour.`);
    },
  },
});
