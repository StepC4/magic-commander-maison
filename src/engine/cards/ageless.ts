// Cartes du deck Jhoira, Ageless Innovator : artefacts, recyclage du cimetière, verrous (Winter Orb, Tangle Wire).
// Règles dans le moteur : Mindslaver (contrôle d'un tour), Platinum Emperion, Winter Orb, Thousand-Year Elixir,
// Sorcerous Spyglass (comme Pithing Needle), emblème de Daretti, affinité de Saheeli.
import { lookupCard, type Card, type CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isInstant, isLand, isSorcery } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, counterItem } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { namesWithAbilities } from "./lib/actions.ts";
import { alive, choose, createTreasures, delay, make, self, targetCard, targetOptions } from "./lib/base.ts";
import { crew, suspend } from "./lib/keywords.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const artifactInst = (db: CardDb, _s: GameState, i: CardInstance) => isArtifact(cardData(db, i));
const artifactCard = (pred: (c: Card) => boolean = () => true) => (s: GameState, db: CardDb, iid: string) => isArtifact(cardData(db, s.cards[iid])) && pred(cardData(db, s.cards[iid]));

function returnToBattlefield(db: CardDb, state: GameState, iid: string | null | undefined, controller?: number) {
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "battlefield");
  if (controller !== undefined) state.cards[iid].controller = controller;
  applyEtbRules(db, state, iid, 0);
  log(state, `${state.cards[iid].name} revient sur le champ de bataille.`);
}

function putFromHand(db: CardDb, state: GameState, iid: string | undefined) {
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  applyEtbRules(db, state, iid, 0);
  log(state, `${state.cards[iid].name} est mis sur le champ de bataille depuis la main.`);
}
defineChoice("putFromHand", (db, state, _p, answer) => putFromHand(db, state, answer.iids?.[0]));

// ───────────────────────── Créatures ─────────────────────────

defineCard("Jhoira, Ageless Innovator", {
  complete: true,
  activated: [
    {
      label: "{T} : deux marqueurs d'ingéniosité, puis mettre un artefact de valeur X ou moins de ta main",
      cost: { tap: true },
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "ingenuity", 2);
        const x = me.counters.ingenuity ?? 0;
        const opts = state.players[controller].hand.filter((i) => ((c) => isArtifact(c) && c.cmc <= x)(cardData(db, state.cards[i])));
        choose(state, controller, `Jhoira : mettre un artefact de valeur ${x} ou moins de ta main sur le champ de bataille ? (jusqu'à un)`, opts, 0, 1, "putFromHand");
      },
    },
  ],
});

defineCard("Corridor Monitor", {
  complete: true,
  triggered: [
    {
      label: "Dégager un de tes artefacts ou une de tes créatures",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
      },
    },
  ],
});

defineCard("Duplicant", {
  complete: true,
  triggered: [
    {
      label: "Empreinte : exiler une créature non-jeton",
      event: "etb",
      condition: self,
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature non-jeton", where: (s, _d, iid, src) => !s.cards[iid].isToken && iid !== src }, prompt: "Duplicant : exiler une créature non-jeton ? (jusqu'à une)", max: 1 },
      resolve: viaChoice("duplicantImprint", ({ source }) => ({ iid: source?.iid })),
    },
  ],
  statics: [
    {
      label: "A la force et l'endurance de la dernière créature exilée",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid && !!me.linked?.length,
      power: (db, state, me) => imprinted(db, state, me, "power"),
      toughness: (db, state, me) => imprinted(db, state, me, "toughness"),
    },
  ],
});
function imprinted(db: CardDb, state: GameState, me: CardInstance, stat: "power" | "toughness"): number {
  const last = me.linked?.[me.linked.length - 1];
  const card = last ? state.cards[last] : undefined;
  if (!card) return 0;
  const value = parseInt(cardData(db, card)[stat] ?? "0", 10) || 0;
  return value - (stat === "power" ? 2 : 4);
}
defineChoice("duplicantImprint", (_db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  const me = alive(state, data.iid as string);
  if (!t) return;
  moveCard(state, t.iid, "exile");
  if (me && state.cards[t.iid]?.zone === "exile") me.linked = [...(me.linked ?? []), t.iid];
  log(state, `Duplicant exile ${t.name}.`);
});

defineCard("Goblin Engineer", {
  complete: true,
  triggered: [
    {
      label: "Mettre un artefact de ta bibliothèque dans ton cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isArtifact, { to: "graveyard", prompt: "Goblin Engineer : choisis un artefact à mettre au cimetière (ou aucun)." }),
    },
  ],
  activated: [
    {
      label: "{R}, {T}, sacrifier un artefact : ramener un artefact de valeur 3 ou moins de ton cimetière",
      cost: { mana: "{R}", tap: true, sacrifice: { n: 1, label: "un artefact", filter: artifactInst } },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un artefact de valeur 3 ou moins de ton cimetière", where: artifactCard((c) => c.cmc <= 3) }],
      resolve: ({ db, state, controller, targets }) => returnToBattlefield(db, state, targetCard(targets[0]), controller),
    },
  ],
});

defineCard("Goblin Welder", {
  complete: true,
  activated: [
    {
      label: "{T} : échanger un artefact d'un joueur avec un artefact de son cimetière",
      cost: { tap: true },
      targets: [
        { kind: "artifact", label: "Cible : un artefact sur le champ de bataille" },
        { kind: "graveyardCard", label: "Cible : un artefact dans le cimetière de ce joueur", where: artifactCard() },
      ],
      resolve: ({ db, state, targets }) => {
        const art = alive(state, targetCard(targets[0]));
        const back = targetCard(targets[1]);
        if (!art || !back || state.cards[back]?.zone !== "graveyard" || state.cards[back].owner !== art.controller) {
          log(state, "Goblin Welder : les cibles ne sont plus valides (l'artefact du cimetière doit appartenir au contrôleur de l'autre).");
          return;
        }
        const player = art.controller;
        moveCard(state, art.iid, "graveyard");
        returnToBattlefield(db, state, back, player);
      },
    },
  ],
});

defineCard("Master Transmuter", {
  complete: true,
  activated: [
    {
      label: "{U}, {T}, renvoyer un de tes artefacts en main : mettre un artefact de ta main sur le champ de bataille",
      cost: { mana: "{U}", tap: true },
      resolve: ({ db, state, controller }) =>
        choose(state, controller, "Master Transmuter : quel artefact que tu contrôles renvoyer dans ta main ?", battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i))).map((i) => i.iid), 1, 1, "transmuterReturn"),
    },
  ],
});
defineChoice("transmuterReturn", (db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  moveCard(state, t.iid, "hand");
  const opts = state.players[player].hand.filter((i) => i !== t.iid && isArtifact(cardData(db, state.cards[i])));
  choose(state, player, "Master Transmuter : quel artefact de ta main mettre sur le champ de bataille ? (jusqu'à un)", opts, 0, 1, "putFromHand");
});

const MYR = tokenDef("Myr", "Token Artifact Creature — Myr", 1, 1, []);
defineCard("Myr Battlesphere", {
  complete: true,
  triggered: [
    { label: "Créer quatre Myr 1/1", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, MYR, 4) },
    {
      label: "Attaque : engager X Myr pour +X/+0 et X blessures au joueur attaqué",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const myr = battlefieldOf(state, controller).filter((i) => !i.tapped && isCreature(cardData(db, i)) && cardData(db, i).typeLine.includes("Myr") && i.name !== "Myr Battlesphere").map((i) => i.iid);
        const attack = state.combat?.attacks.find((a) => a.attacker && state.cards[a.attacker]?.name === "Myr Battlesphere");
        choose(state, controller, "Myr Battlesphere : quels Myr engager ?", myr, 0, myr.length, "battlesphere", { iid: attack?.attacker, defender: attack?.defender });
      },
    },
  ],
});
defineChoice("battlesphere", (db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const tapped = (answer.iids ?? []).filter((i) => alive(state, i) && !state.cards[i].tapped);
  for (const i of tapped) state.cards[i].tapped = true;
  if (!me || !tapped.length) return;
  pump(state, me.iid, tapped.length, 0);
  if (typeof data.defender === "number") dealDamage(state, db, me, { kind: "player", player: data.defender }, tapped.length);
});

defineCard("Platinum Emperion", { complete: true }); // dans le moteur (ops.ts)

defineCard("Tribute Mage", {
  complete: true,
  triggered: [
    {
      label: "Chercher un artefact de valeur 2",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isArtifact(c) && c.cmc === 2, { to: "hand", reveal: true, prompt: "Tribute Mage : choisis un artefact de valeur de mana 2 (ou aucun)." }),
    },
  ],
});

const WURM_DT = tokenDef("Phyrexian Wurm (contact mortel)", "Token Artifact Creature — Phyrexian Wurm", 3, 3, [], ["Deathtouch"]);
const WURM_LL = tokenDef("Phyrexian Wurm (lien de vie)", "Token Artifact Creature — Phyrexian Wurm", 3, 3, [], ["Lifelink"]);
defineCard("Phyrexian Wurm (contact mortel)", { complete: true });
defineCard("Phyrexian Wurm (lien de vie)", { complete: true });
defineCard("Wurmcoil Engine", {
  complete: true,
  triggered: [
    {
      label: "Meurt : deux Wurms 3/3 (contact mortel, lien de vie)",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller }) => {
        make(state, controller, WURM_DT);
        make(state, controller, WURM_LL);
      },
    },
  ],
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Daretti, Scrap Savant", {
  complete: true,
  activated: [
    {
      label: "+2 : défausser jusqu'à deux cartes, puis piocher autant",
      cost: { loyalty: 2 },
      sorcery: true,
      resolve: ({ state, controller }) => choose(state, controller, "Daretti : défausser jusqu'à deux cartes (tu en pioches autant)", [...state.players[controller].hand], 0, 2, "darettiLoot"),
    },
    {
      label: "−2 : sacrifier un artefact ; si tu le fais, ramener un artefact de ton cimetière",
      cost: { loyalty: -2 },
      sorcery: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un artefact de ton cimetière", where: artifactCard() }],
      resolve: ({ db, state, controller, targets }) =>
        choose(state, controller, "Daretti : quel artefact sacrifier ?", battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i))).map((i) => i.iid), 1, 1, "darettiSwap", { back: targetCard(targets[0]) }),
    },
    {
      label: "−10 : emblème (tes artefacts mis au cimetière reviennent à l'étape de fin)",
      cost: { loyalty: -10 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        state.players[controller].darettiEmblem = true;
        log(state, `${playerName(state, controller)} obtient l'emblème de Daretti.`);
      },
    },
  ],
});
defineChoice("darettiLoot", (_db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of ids) {
    log(state, `${playerName(state, player)} défausse ${state.cards[i].name}.`);
    moveCard(state, i, "graveyard");
  }
  if (ids.length) drawCards(state, player, ids.length);
});
defineChoice("darettiSwap", (db, state, player, answer, data) => {
  const sac = alive(state, answer.iids?.[0]);
  if (!sac) return;
  moveCard(state, sac.iid, "graveyard");
  log(state, `${playerName(state, player)} sacrifie ${sac.name}.`);
  returnToBattlefield(db, state, data.back as string, player);
});
defineChoice("darettiReturn", (db, state, player, _a, data) => returnToBattlefield(db, state, data.iid as string, player));

const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
defineCard("Saheeli, the Gifted", {
  complete: true,
  activated: [
    { label: "+1 : créer un Servo 1/1", cost: { loyalty: 1 }, sorcery: true, resolve: ({ state, controller }) => void make(state, controller, SERVO) },
    {
      label: "+1 : ton prochain sort de ce tour a l'affinité pour les artefacts",
      cost: { loyalty: 1 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        state.players[controller].affinityTurn = state.turn;
        log(state, `Le prochain sort de ${playerName(state, controller)} ce tour-ci coûte {1} de moins par artefact.`);
      },
    },
    {
      label: "−7 : copier chacun de tes artefacts (célérité, exilés à la fin du tour)",
      cost: { loyalty: -7 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const tokens: string[] = [];
        for (const a of battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i)))) {
          const def = a.token ?? lookupCard(db, a.name);
          if (!def) continue;
          const [tok] = make(state, controller, def);
          if (!tok) continue;
          grantUntilEndOfTurn(state, tok, "Haste");
          applyEtbRules(db, state, tok, 0);
          tokens.push(tok);
        }
        delay(state, "exileTokens", controller, { iids: tokens });
      },
    },
  ],
});
defineChoice("exileTokens", (_db, state, _p, _a, data) => {
  for (const iid of (data.iids as string[]) ?? []) if (alive(state, iid)) moveCard(state, iid, "exile");
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

defineCard("Dramatic Reversal", {
  complete: true,
  spell: {
    targets: [],
    summary: "Dégage tous les permanents non-terrain que tu contrôles.",
    resolve: ({ db, state, controller }) => {
      for (const i of battlefieldOf(state, controller)) if (!isLand(cardData(db, i))) i.tapped = false;
      log(state, `Les permanents non-terrain de ${playerName(state, controller)} se dégagent.`);
    },
  },
});

defineCard("Fabricate", {
  complete: true,
  spell: { targets: [], summary: "Cherche un artefact et le met dans ta main.", resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isArtifact, { to: "hand", reveal: true, prompt: "Fabricate : choisis un artefact." }) },
});

defineCard("Muddle the Mixture", {
  complete: true,
  spell: {
    targets: [{ kind: "spell", label: "Cible : un éphémère ou un rituel", where: (s, db, iid) => ((c) => isInstant(c) || isSorcery(c))(cardData(db, s.cards[iid])) }],
    summary: "Contrecarre un éphémère ou un rituel. Transmutation {1}{U}{U}.",
    resolve: ({ db, state, targets }) => {
      const iid = targetCard(targets[0]);
      const item = state.stack.find((s) => s.iid === iid && !s.ability);
      if (item) counterItem(db, state, item);
    },
  },
  activated: [
    {
      label: "Transmutation {1}{U}{U} : chercher une carte de valeur de mana 2",
      zone: "hand",
      cost: { mana: "{1}{U}{U}", discardSelf: true },
      sorcery: true,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.cmc === 2, { to: "hand", reveal: true, prompt: "Transmutation : choisis une carte de valeur de mana 2." }),
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Lotus Bloom", {
  complete: true,
  activated: [
    suspend(3, "{0}"),
    {
      label: "{T}, sacrifier : ajouter trois manas d'une couleur",
      cost: { tap: true, sacrificeSelf: true },
      isMana: true,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Lotus Bloom : quelle couleur (3 manas) ?", modes: COLOR_NAMES, key: "addManaColor", data: { n: 3 } }),
    },
  ],
});

defineCard("Mindslaver", {
  complete: true,
  activated: [
    {
      label: "{4}, {T}, sacrifier : contrôler un joueur pendant son prochain tour",
      cost: { mana: "{4}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        state.mindslaver = { by: controller, target: t.player };
        log(state, `${playerName(state, controller)} contrôlera ${playerName(state, t.player)} pendant son prochain tour.`);
      },
    },
  ],
});

const PILOT = tokenDef("Pilot", "Token Creature — Pilot", 1, 1, [], [], "This token crews Vehicles as though its power were 2 greater.");
defineCard("Pilot", { complete: true });
defineCard("Reckoner Bankbuster", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive avec trois marqueurs de charge.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield") addCounters(state, inst.iid, "charge", 3);
    },
  },
  activated: [
    {
      label: "{2}, {T}, retirer un marqueur de charge : pioche une carte",
      cost: { mana: "{2}", tap: true, removeCounters: { kind: "charge", n: 1 } },
      resolve: ({ state, controller, source }) => {
        drawCards(state, controller, 1);
        if (source && (source.counters.charge ?? 0) === 0) {
          createTreasures(state, controller, 1);
          make(state, controller, PILOT);
        }
      },
    },
    { ...crew(3, { power: 4, toughness: 4, type: "Vehicle", keywords: [], artifact: true }), cost: { tapCreatures: { n: 1, label: "une créature de force 3 ou plus (un Pilote compte)", filter: (db, s, i) => isCreature(cardData(db, i)) && (i.name === "Pilot" || (cardData(db, i).power ? parseInt(cardData(db, i).power!, 10) : 0) + i.boost[0] + (i.counters["+1/+1"] ?? 0) >= 3) } } },
  ],
});

defineCard("Scroll Rack", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : échanger des cartes de ta main avec le dessus de ta bibliothèque",
      cost: { mana: "{1}", tap: true },
      resolve: ({ state, controller }) => choose(state, controller, "Scroll Rack : quelles cartes de ta main mettre de côté (tu pioches autant, puis elles vont sur le dessus) ?", [...state.players[controller].hand], 0, state.players[controller].hand.length, "scrollRack"),
    },
  ],
});
defineChoice("scrollRack", (_db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  if (!ids.length) return;
  const p = state.players[player];
  const top = p.library.slice(0, ids.length);
  for (const i of top) moveCard(state, i, "hand");
  for (const i of [...ids].reverse()) moveCard(state, i, "library", "top");
  log(state, `${p.name} échange ${ids.length} carte(s) avec le dessus de sa bibliothèque (Scroll Rack).`);
});

defineCard("Sorcerous Spyglass", {
  complete: true, // le blocage des capacités : dans le moteur
  triggered: [
    {
      label: "Regarder la main d'un adversaire, puis nommer une carte",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const opp = opponents(state, controller)[0];
        if (opp !== undefined) log(state, `Sorcerous Spyglass : main de ${playerName(state, opp)} : ${state.players[opp].hand.map((i) => state.cards[i].name).join(", ") || "vide"}.`);
        const names = namesWithAbilities(db, state, false);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Sorcerous Spyglass : quel nom de carte ?", modes: names, key: "revokerName", data: { iid: source?.iid, names } });
      },
    },
  ],
});

defineCard("Spine of Ish Sah", {
  complete: true,
  triggered: [
    {
      label: "Détruire un permanent",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
      },
    },
    {
      label: "Va au cimetière : retourne dans la main de son propriétaire",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, event }) => {
        if (event.iid && state.cards[event.iid]?.zone === "graveyard") moveCard(state, event.iid, "hand");
      },
    },
  ],
});

defineCard("Staff of Nin", {
  complete: true,
  triggered: [{ label: "Entretien : pioche une carte", event: "upkeep", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
  activated: [
    {
      label: "{T} : 1 blessure à n'importe quelle cible",
      cost: { tap: true },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
  ],
});

const tangleUpkeep: TriggeredAbility = {
  label: "Entretien de chaque joueur : il engage un artefact, une créature ou un terrain par marqueur d'effacement",
  event: "upkeep",
  condition: (_db, _s, me) => (me.counters.fade ?? 0) > 0,
  resolve: ({ db, state, source, event }) => {
    const me = alive(state, source?.iid);
    const player = event.player;
    if (!me || player === undefined) return;
    const n = me.counters.fade ?? 0;
    const opts = battlefieldOf(state, player).filter((i) => !i.tapped && ((c) => isArtifact(c) || isCreature(c) || isLand(c))(cardData(db, i))).map((i) => i.iid);
    choose(state, player, `Tangle Wire : engage ${Math.min(n, opts.length)} artefact(s), créature(s) ou terrain(s).`, opts, Math.min(n, opts.length), Math.min(n, opts.length), "tapThese");
  },
};
defineChoice("tapThese", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) state.cards[i].tapped = true;
});
defineCard("Tangle Wire", {
  complete: true,
  spell: {
    targets: [],
    summary: "Disparition 4.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield") inst.counters.fade = 4;
    },
  },
  triggered: [
    {
      label: "Disparition : retirer un marqueur d'effacement (sacrifier s'il n'y en a plus)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        if ((me.counters.fade ?? 0) > 0) me.counters.fade--;
        else {
          moveCard(state, me.iid, "graveyard");
          log(state, "Tangle Wire est sacrifié (plus de marqueur d'effacement).");
        }
      },
    },
    tangleUpkeep,
  ],
});

defineCard("Thousand-Year Elixir", {
  complete: true, // célérité pour les capacités : dans le moteur
  activated: [
    {
      label: "{1}, {T} : dégager une créature",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
      },
    },
  ],
});

const GOAT = tokenDef("Goat", "Token Creature — Goat", 0, 1, ["W"]);
defineCard("Trading Post", {
  complete: true,
  activated: [
    { label: "{1}, {T}, défausser une carte : gagner 4 PV", cost: { mana: "{1}", tap: true, discard: 1 }, resolve: ({ state, controller }) => gainLife(state, controller, 4) },
    { label: "{1}, {T}, payer 1 PV : créer une Chèvre 0/1", cost: { mana: "{1}", tap: true, life: 1 }, resolve: ({ state, controller }) => void make(state, controller, GOAT) },
    {
      label: "{1}, {T}, sacrifier une créature : reprendre un artefact de ton cimetière",
      cost: { mana: "{1}", tap: true, sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un artefact de ton cimetière", where: artifactCard() }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
    { label: "{1}, {T}, sacrifier un artefact : pioche une carte", cost: { mana: "{1}", tap: true, sacrifice: { n: 1, label: "un artefact", filter: artifactInst } }, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
  ],
});

defineCard("Winter Orb", { complete: true }); // dans le moteur (étape de dégagement)

// ───────────────────────── Terrain ─────────────────────────

defineCard("War Room", {
  complete: true,
  activated: [
    {
      label: "{3}, {T}, payer des PV (couleurs de ton commandant) : pioche une carte",
      cost: { mana: "{3}", tap: true },
      resolve: ({ db, state, controller }) => {
        const colors = new Set<string>();
        for (const i of state.players[controller].command) cardData(db, state.cards[i]).colorIdentity.forEach((c) => colors.add(c));
        for (const c of Object.values(state.cards)) if (c.isCommander && c.owner === controller) cardData(db, c).colorIdentity.forEach((x) => colors.add(x));
        loseLife(state, controller, colors.size);
        drawCards(state, controller, 1);
      },
    },
  ],
});
