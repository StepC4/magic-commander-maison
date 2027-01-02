// Cartes du deck « Ghired, Conclave Exile » (bracket 3, Archidekt) : jetons, peuplement, Épées.
// Règles ajoutées au moteur pour ces cartes :
// - ops.ts : Ojer Taq (trois fois plus de jetons de créature), Exalted Sunborn (deux fois plus de jetons), Urabrask the Hidden (jetons adverses engagés) ;
// - game/lands.ts : Urabrask the Hidden (créatures adverses engagées) ;
// - game/combat.ts : « ne peut pas attaquer ni bloquer seul » (jeton de Toby, mot-clé CantAttackOrBlockAlone) ;
// - game/costs.ts (playableBy) et types.ts : Playable.tokenAttack et Player.tokenAttackTurn (Neyali, Suns' Vanguard).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type StaticAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isLand, power, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, counterItem } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, copyTokens, delay, make, modalSpell, self, spell, targetCard, warpSpell } from "./lib/index.ts";
import { sendToAttack } from "./isshin.ts";
import { plot } from "./nivmizzet.ts";

// ───────────────────────── Jetons ─────────────────────────

const RHINO = tokenDef("Rhino", "Token Creature — Rhino", 4, 4, ["G"], ["Trample"], "Trample");
const BEAST_G = tokenDef("Beast", "Token Creature — Beast", 4, 4, ["G"]);
const BEAST_W = tokenDef("Beast", "Token Creature — Beast", 4, 4, ["W"], ["CantAttackOrBlockAlone"], "This token can't attack or block alone.");
const BEAST_RGW = tokenDef("Beast", "Token Creature — Beast", 8, 8, ["R", "G", "W"]);
const HIPPO = tokenDef("Hippo", "Token Creature — Hippo", 3, 3, ["G"]);
const CITIZEN = tokenDef("Citizen", "Token Creature — Citizen", 1, 1, ["G", "W"]);
const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const WURM = tokenDef("Wurm", "Token Creature — Wurm", 6, 6, ["G"]);
const MERCENARY = tokenDef("Mercenary", "Token Creature — Mercenary", 1, 1, ["R"], [], "{T}: Target creature you control gets +1/+0 until end of turn. Activate only as a sorcery.");
const INCUBATOR = tokenDef("Incubator", "Token Artifact — Incubator", null, null, [], [], "{2}: Transform this token.");
const PHYREXIAN = tokenDef("Phyrexian", "Token Artifact Creature — Phyrexian", 0, 0, [], [], "");

const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const mineCreature = (db: CardDb, me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o));
const myTokens = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => c.isToken && isCreature(cardData(db, c)));

// ───────────────────────── Peuplement ─────────────────────────

/** Peupler : crée un jeton copie d'un jeton de créature que l'on contrôle (engagé et attaquant si `attack`). */
function populate(db: CardDb, state: GameState, player: number, attack = false) {
  const options = myTokens(db, state, player).map((c) => c.iid);
  if (options.length) choose(state, player, "Peupler : quel jeton de créature copier ?", options, 1, 1, "ghPopulate", { attack });
}
defineChoice("ghPopulate", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  const ids = copyTokens(db, state, player, c, 1);
  if (data.attack) sendToAttack(db, state, player, ids);
});

// ───────────────────────── Ghired, Conclave Exile ─────────────────────────

defineCard("Ghired, Conclave Exile", {
  complete: true,
  triggered: [
    { label: "Arrive : un Rhinocéros 4/4 vert avec le piétinement", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, RHINO) },
    {
      label: "Attaque : peupler (le jeton arrive engagé et attaquant)",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => populate(db, state, controller, true),
    },
  ],
});

defineCard("Ghired, Mirror of the Wilds", {
  complete: true, // célérité : dans le moteur
  statics: [
    {
      label: "Les créatures non-jetons que tu contrôles ont « {T} : crée une copie d'un jeton que tu contrôles arrivé ce tour-ci »",
      appliesTo: (db, _s, me, o) => mineCreature(db, me, o) && !o.isToken,
      activated: [
        {
          label: "{T} : crée un jeton copie d'un jeton que tu contrôles arrivé ce tour-ci (Ghired)",
          cost: { tap: true },
          targets: [{ kind: "permanentYouControl", label: "Cible : un jeton que tu contrôles arrivé ce tour-ci", where: (state, _db, iid) => !!state.cards[iid]?.isToken && state.cards[iid].enteredTurn === state.turn }],
          resolve: ({ db, state, controller, targets }) => {
            const t = alive(state, targetCard(targets[0]));
            if (t) copyTokens(db, state, controller, t, 1);
          },
        },
      ],
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Lapse of Certainty", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Contrecarre un sort ; s'il l'est ainsi, il est mis sur le dessus de la bibliothèque de son propriétaire au lieu du cimetière.",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (!item || !iid || !counterItem(db, state, item)) return;
    const c = state.cards[iid];
    if (c && !c.isToken && c.zone === "graveyard") {
      moveCard(state, iid, "library", "top");
      log(state, `${c.name} est mis sur le dessus de la bibliothèque de ${playerName(state, c.owner)}.`);
    }
  },
});

spell("Sundering Growth", {
  targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
  summary: "Détruit l'artefact ou l'enchantement ciblé, puis peuple.",
  resolve: ({ db, state, controller, targets }) => {
    const t = targetCard(targets[0]);
    if (t && state.cards[t]?.zone === "battlefield") destroy(state, db, t);
    populate(db, state, controller);
  },
});

spell("Cabaretti Charm", modalSpell({
  cost: "{R}{G}{W}",
  instant: true,
  pick: 1,
  summary: "Choisis un mode : blessures égales à tes créatures, +1/+1 et piétinement, ou deux Citoyens 1/1.",
  modes: [
    {
      name: "Blessures égales au nombre de créatures que tu contrôles à une créature ou un planeswalker",
      targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
      run: ({ db, state, controller, source }, t) => {
        const iid = targetCard(t[0]);
        const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
        if (iid && state.cards[iid]?.zone === "battlefield" && n > 0) dealDamage(state, db, source ?? null, { kind: "card", iid }, n);
      },
    },
    {
      name: "Tes créatures gagnent +1/+1 et le piétinement jusqu'à la fin du tour",
      targets: [],
      run: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          pump(state, c.iid, 1, 1);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
      },
    },
    { name: "Crée deux jetons Citoyen 1/1 verts et blancs", targets: [], run: ({ state, controller }) => void make(state, controller, CITIZEN, 2) },
  ],
}));

// Mouth // Feed : la seconde moitié est une suite (aftermath), lancée seulement depuis le cimetière, puis exilée.
defineCard("Mouth // Feed", {
  complete: true,
  spell: {
    targets: [],
    summary: "Mouth : un Hippopotame 3/3 vert. Feed {3}{G} (suite) : pioche une carte par créature de force 3 ou plus.",
    resolve: ({ state, controller }) => void make(state, controller, HIPPO),
    alt: [
      {
        key: "aftermath",
        label: "Suite : Feed {3}{G} (depuis le cimetière)",
        cost: "{3}{G}",
        targets: [],
        fromGraveyard: true,
        resolve: ({ db, state, controller }) => drawCards(state, controller, battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 3).length),
      },
    ],
  },
});

defineCard("Last Chance", {
  complete: true,
  spell: {
    targets: [],
    summary: "Tour supplémentaire ; au début de l'étape de fin de ce tour, tu perds la partie.",
    resolve: ({ state, controller }) => {
      (state.extraTurns ??= []).unshift(controller);
      delay(state, "ghLastChance", controller, { turn: state.turn + 1 });
      log(state, `${playerName(state, controller)} jouera un tour supplémentaire (et perdra la partie à sa fin).`);
    },
  },
});
defineChoice("ghLastChance", (_db, state, player, _a, data) => {
  // Le tour supplémentaire n'a pas encore eu lieu : l'effet attend sa propre étape de fin.
  if (state.turn < (data.turn as number)) return void delay(state, "ghLastChance", player, data);
  if (state.turn > (data.turn as number)) return;
  state.players[player].lostReason = "Last Chance : il perd la partie au début de l'étape de fin du tour supplémentaire";
});

spell("Sunfall", {
  targets: [],
  summary: "Exile toutes les créatures, puis incube X (X = nombre de créatures exilées).",
  resolve: ({ db, state, controller }) => {
    const all = state.battlefield.filter((i) => state.cards[i] && isCreature(cardData(db, state.cards[i])));
    for (const iid of all) moveCard(state, iid, "exile");
    const exiled = all.filter((i) => state.cards[i]?.zone !== "battlefield").length;
    log(state, `${exiled} créature(s) exilée(s) par Sunfall.`);
    incubate(state, controller, exiled);
  },
});

/** Incuber X : un jeton Incubateur avec X marqueurs +1/+1. */
function incubate(state: GameState, player: number, x: number) {
  for (const iid of createToken(state, player, INCUBATOR, 1)) if (x > 0) addCounters(state, iid, "+1/+1", x);
  log(state, `${playerName(state, player)} incube ${x}.`);
}
defineCard("Incubator", {
  complete: true,
  activated: [
    {
      label: "{2} : transforme ce jeton en Phyrexian 0/0 (artefact créature)",
      cost: { mana: "{2}" },
      resolve: ({ state, source }) => {
        if (!source || source.zone !== "battlefield" || !source.isToken || source.token?.name !== "Incubator") return;
        source.token = PHYREXIAN;
        source.name = PHYREXIAN.name;
        log(state, "L'Incubateur se transforme en Phyrexian.");
      },
    },
  ],
});
defineCard("Phyrexian", { complete: true });

spell("Crush of Wurms", {
  targets: [],
  summary: "Crée trois Wyrms 6/6 verts. Flashback {9}{G}{G}{G}.",
  alt: [{ key: "flashback", label: "Flashback {9}{G}{G}{G} (depuis le cimetière)", cost: "{9}{G}{G}{G}", targets: [], fromGraveyard: true, resolve: ({ state, controller }) => void make(state, controller, WURM, 3) }],
  resolve: ({ state, controller }) => void make(state, controller, WURM, 3),
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Rampaging Baloths", {
  complete: true, // piétinement : dans le moteur
  triggered: [{ label: "Domaine : un jeton Bête 4/4 vert", event: "landfall", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ state, controller }) => void make(state, controller, BEAST_G) }],
});

defineCard("Angel of Sanctions", {
  complete: true, // vol : dans le moteur
  triggered: [
    {
      label: "Arrive : tu peux exiler un permanent non-terrain adverse tant que l'Ange reste en jeu",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain adverse" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = targetCard(targets[0]);
        if (t && source) askYesNo(state, controller, `Angel of Sanctions : exiler ${state.cards[t]?.name} ?`, "ghAngelExile", { target: t, src: source.iid });
      },
    },
  ],
  activated: [
    {
      label: "Embaumer {5}{W} : exile-la de ton cimetière ; crée un jeton copie blanc Zombie Ange sans coût de mana (rituel)",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{5}{W}", exileSelf: true },
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const base = structuredClone(cardData(db, source));
        const def: Card = { ...base, manaCost: "", cmc: 0, colors: ["W"], typeLine: base.typeLine.replace(/— /, "— Zombie "), layout: "copy" };
        for (const iid of createToken(state, controller, def, 1)) applyEtbRules(db, state, iid, 0);
        log(state, `${playerName(state, controller)} embaume ${source.name}.`);
      },
    },
  ],
});
defineChoice("ghAngelExile", (_db, state, _player, answer, data) => {
  if (!answer.yes) return;
  const src = alive(state, data.src as string);
  const t = alive(state, data.target as string);
  if (!src || !t) return;
  moveCard(state, t.iid, "exile");
  const ex = state.cards[t.iid] as CardInstance | undefined;
  if (ex && (ex.zone as string) === "exile") ex.exiledBy = src.iid;
});

defineCard("Trostani, Selesnya's Voice", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive sous ton contrôle : gagne autant de PV que son endurance",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && !!state.cards[e.iid] && mineCreature(db, me, state.cards[e.iid]),
      resolve: ({ db, state, controller, event }) => {
        const c = state.cards[event.iid!];
        if (c) gainLife(state, controller, Math.max(0, toughness(db, state, c)));
      },
    },
  ],
  activated: [
    { label: "{1}{G}{W}, {T} : peupler", cost: { mana: "{1}{G}{W}", tap: true }, resolve: ({ db, state, controller }) => populate(db, state, controller) },
  ],
});

defineCard("Krosan Verge", {
  complete: true,
  etb: { tapped: true },
  activated: [
    {
      label: "{2}, {T}, sacrifie : cherche une Forêt et une Plaine (arrivent engagées)",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Forest"), { to: "battlefield", tapped: true, prompt: "Krosan Verge : choisis une carte Forêt (engagée).", then: { key: "ghVergePlains", data: {} } }),
    },
  ],
});
defineChoice("ghVergePlains", (db, state, player) =>
  searchLibrary(db, state, player, (c) => isLand(c) && c.typeLine.includes("Plains"), { to: "battlefield", tapped: true, prompt: "Krosan Verge : choisis une carte Plaine (engagée)." }),
);

// ───────────────────────── Épées ─────────────────────────

// Le bonus +2/+2 et « Équiper {2} » sont lus dans le texte par le compilateur : ici seulement les protections.
const onEquipped = (keywords: string[]): StaticAbility => ({
  label: keywords.join(", "),
  appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
  keywords,
});
const equippedHits = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => !!me.attachedTo && e.iid === me.attachedTo;

defineCard("Sword of Feast and Famine", {
  complete: true,
  statics: [onEquipped(["Protection from black", "Protection from green"])],
  triggered: [
    {
      label: "La créature équipée blesse un joueur : il défausse une carte et tu dégages tous tes terrains",
      event: "combatDamagePlayer",
      condition: equippedHits,
      resolve: ({ db, state, controller, event }) => {
        const who = event.player;
        if (who !== undefined && state.players[who].hand.length) ask(state, { kind: "discard", player: who, count: 1 });
        for (const c of battlefieldOf(state, controller)) if (isLand(cardData(db, c))) c.tapped = false;
        log(state, `${playerName(state, controller)} dégage tous ses terrains.`);
      },
    },
  ],
});

defineCard("Sword of Forge and Frontier", {
  complete: true,
  statics: [onEquipped(["Protection from red", "Protection from green"])],
  triggered: [
    {
      label: "La créature équipée blesse un joueur : exile les deux cartes du dessus, tu peux les jouer ce tour-ci ; un terrain de plus",
      event: "combatDamagePlayer",
      condition: equippedHits,
      resolve: ({ state, controller }) => {
        for (const iid of state.players[controller].library.slice(0, 2)) {
          moveCard(state, iid, "exile");
          if (state.cards[iid]?.zone === "exile") state.cards[iid].playable = { player: controller, until: state.turn };
        }
        state.players[controller].extraLands++;
        log(state, `${playerName(state, controller)} exile deux cartes (jouables ce tour-ci) et pourra jouer un terrain de plus.`);
      },
    },
  ],
});

// ───────────────────────── Autres cartes ─────────────────────────

defineCard("Warstorm Surge", {
  complete: true,
  triggered: [
    {
      label: "Une créature arrive sous ton contrôle : elle inflige des blessures égales à sa force à n'importe quelle cible",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && !!state.cards[e.iid] && mineCreature(db, me, state.cards[e.iid]),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets, event }) => {
        const c = state.cards[event.iid!];
        if (c) dealDamage(state, db, c, targets[0], Math.max(0, power(db, state, c)));
        void source;
      },
    },
  ],
});

defineCard("Neyali, Suns' Vanguard", {
  complete: true,
  statics: [
    {
      label: "Tes jetons attaquants ont la double initiative",
      appliesTo: (_db, state, me, o) => o.isToken && o.controller === me.controller && !!state.combat?.attacks.some((a) => a.attacker === o.iid),
      keywords: ["Double strike"],
    },
  ],
  triggered: [
    {
      label: "Des jetons que tu contrôles attaquent un joueur : exile la carte du dessus ; tu peux la jouer pendant tout tour où tu as attaqué avec un jeton",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && !!state.combat?.attacks.some((a) => e.iids?.includes(a.attacker) && state.cards[a.attacker]?.isToken && !a.planeswalker),
      resolve: ({ state, controller, event }) => {
        const players = new Set((state.combat?.attacks ?? []).filter((a) => event.iids?.includes(a.attacker) && state.cards[a.attacker]?.isToken && !a.planeswalker).map((a) => a.defender));
        for (let i = 0; i < players.size; i++) {
          const top = state.players[controller].library[0];
          if (!top) break;
          moveCard(state, top, "exile");
          if (state.cards[top]?.zone === "exile") state.cards[top].playable = { player: controller, tokenAttack: true };
          log(state, `${playerName(state, controller)} exile ${state.cards[top]?.name} (jouable pendant un tour où il a attaqué avec un jeton).`);
        }
      },
    },
  ],
});

defineCard("King Darien XLVIII", {
  complete: true,
  activated: [
    {
      label: "{3}{G}{W} : un marqueur +1/+1 sur le Roi et un Soldat 1/1 blanc",
      cost: { mana: "{3}{G}{W}" },
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
        make(state, controller, SOLDIER);
      },
    },
    {
      label: "Sacrifie le Roi : tes jetons de créature gagnent la défense talismanique (hexproof) et l'indestructibilité jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of myTokens(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Hexproof", "Indestructible");
      },
    },
  ],
});

// Ojer Taq, Deepest Foundation // Temple of Civilization : le triplement des jetons est dans ops.ts.
defineCard("Ojer Taq, Deepest Foundation // Temple of Civilization", {
  complete: true, // vigilance : dans le moteur
  triggered: [
    {
      label: "Meurt : revient sur le champ de bataille engagé et transformé (Temple of Civilization)",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ db, state, event }) => {
        const inst = state.cards[event.iid!];
        if (!inst || inst.isToken || inst.zone !== "graveyard") return;
        moveCard(state, inst.iid, "battlefield");
        if (state.cards[inst.iid]?.zone !== "battlefield") return;
        inst.transformed = true;
        applyEtbRules(db, state, inst.iid, 0);
        inst.tapped = true;
        log(state, "Ojer Taq revient engagé et transformé : Temple of Civilization.");
      },
    },
  ],
});
defineCard("Temple of Civilization", {
  complete: true,
  activated: [
    {
      label: "{2}{W}, {T} : transforme ce terrain en Ojer Taq (si tu as attaqué avec trois créatures ou plus ce tour-ci)",
      cost: { mana: "{2}{W}", tap: true },
      sorcery: true,
      restriction: (_db, state, inst) => {
        const a = state.players[inst.controller].attackCount;
        return a?.turn === state.turn && a.n >= 3 ? null : "Il faut avoir attaqué avec trois créatures ou plus ce tour-ci.";
      },
      resolve: ({ state, source }) => {
        if (!source || source.zone !== "battlefield" || !source.transformed) return;
        source.transformed = false;
        log(state, "Temple of Civilization se transforme en Ojer Taq, Deepest Foundation.");
      },
    },
  ],
});

defineCard("Outcaster Trailblazer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : ajoute un mana de la couleur de ton choix",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Outcaster Trailblazer : quelle couleur de mana ?", modes: COLOR_NAMES, key: "addManaColor", data: { n: 1 } }),
    },
    {
      label: "Une autre créature de force 4 ou plus arrive sous ton contrôle : pioche une carte",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && !!state.cards[e.iid] && mineCreature(db, me, state.cards[e.iid]) && power(db, state, state.cards[e.iid]) >= 4,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
  activated: [plot("{2}{G}")],
});

defineCard("The Jolly Balloon Man", {
  complete: true, // célérité : dans le moteur
  activated: [
    {
      label: "{1}, {T} : jeton copie d'une autre créature (1/1 rouge Ballon, vol, célérité), sacrifié à la prochaine étape de fin",
      cost: { mana: "{1}", tap: true },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const base = structuredClone(cardData(db, { ...t, animated: undefined }));
        const def: Card = {
          ...base,
          power: "1",
          toughness: "1",
          colors: [...new Set([...base.colors, "R"])] as Card["colors"],
          typeLine: base.typeLine.includes("—") ? `${base.typeLine} Balloon` : `${base.typeLine} — Balloon`,
          keywords: [...new Set([...base.keywords, "Flying", "Haste"])],
          layout: base.layout === "token" ? "token" : "copy",
        };
        const ids = createToken(state, controller, def, 1);
        for (const iid of ids) applyEtbRules(db, state, iid, 0);
        log(state, `${playerName(state, controller)} crée un jeton copie de ${t.name} (Ballon 1/1, vol, célérité).`);
        if (ids.length) delay(state, "ghSacrifice", controller, { ids });
      },
    },
  ],
});
defineChoice("ghSacrifice", (_db, state, _p, _a, data) => {
  for (const iid of data.ids as string[]) if (state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "graveyard");
});

defineCard("Toby, Beastie Befriender", {
  complete: true,
  triggered: [{ label: "Arrive : une Bête 4/4 blanche (ne peut pas attaquer ni bloquer seule)", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, BEAST_W) }],
  statics: [
    {
      label: "Avec quatre jetons de créature ou plus, tes jetons de créature ont le vol",
      appliesTo: (db, state, me, o) => o.isToken && mineCreature(db, me, o) && myTokens(db, state, me.controller).length >= 4,
      keywords: ["Flying"],
    },
  ],
});

defineCard("Silverquill Lecturer", {
  complete: true,
  triggered: [
    {
      label: "Démonstration : tu lances un sort de créature, tu peux le copier ; si tu le fais, un adversaire de ton choix le copie aussi",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, event }) => {
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (original) askYesNo(state, controller, `Démonstration : copier ${original.name} ?`, "wDemonstrate", { id: original.id });
      },
    },
  ],
});

defineCard("Selvala, Eager Trailblazer", {
  complete: true, // vigilance : dans le moteur
  triggered: [
    {
      label: "Tu lances un sort de créature : un Mercenaire 1/1 rouge",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void make(state, controller, MERCENARY),
    },
  ],
  activated: [
    {
      label: "{T} : choisis une couleur, ajoute un mana de cette couleur par force différente parmi tes créatures",
      cost: { tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) => {
        const n = new Set(battlefieldOf(state, controller).filter((c) => isCreature(cardData(db, c))).map((c) => power(db, state, c))).size;
        if (n > 0) ask(state, { kind: "chooseMode", player: controller, prompt: `Selvala : quelle couleur (${n} mana) ?`, modes: COLOR_NAMES, key: "addManaColor", data: { n } });
      },
    },
  ],
});

defineCard("Urabrask the Hidden", {
  complete: true, // l'arrivée engagée des créatures adverses : dans le moteur (game/lands.ts, ops.ts)
  statics: [{ label: "Tes créatures ont la célérité", appliesTo: (db, _s, me, o) => mineCreature(db, me, o), keywords: ["Haste"] }],
});

defineCard("Samut, Vizier of Naktamun", {
  complete: true, // initiative, vigilance, célérité : dans le moteur
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur au combat, si elle est arrivée ce tour-ci : pioche une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && !!state.cards[e.iid] && mineCreature(db, me, state.cards[e.iid]) && state.cards[e.iid].enteredTurn === state.turn,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Exalted Sunborn", {
  complete: true, // vol, lien de vie et doublement des jetons : dans le moteur (ops.ts)
  spell: warpSpell("{1}{W}", "Créature 4/5 ; distorsion {1}{W}."),
});

defineCard("Gruff Triplets", {
  complete: true, // piétinement : dans le moteur
  triggered: [
    {
      label: "Arrive, si ce n'est pas un jeton : deux jetons copies de lui",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.isToken,
      resolve: ({ db, state, controller, source }) => {
        if (source) copyTokens(db, state, controller, source, 2);
      },
    },
    {
      label: "Meurt : autant de marqueurs +1/+1 que sa force sur chaque créature nommée Gruff Triplets que tu contrôles",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ db, state, controller, event }) => {
        const n = event.snapshot ? Math.max(0, power(db, state, event.snapshot)) : 0;
        if (n <= 0) return;
        for (const c of battlefieldOf(state, controller)) if (cardData(db, c).name === "Gruff Triplets") addCounters(state, c.iid, "+1/+1", n);
      },
    },
  ],
});

defineCard("Godsire", {
  complete: true, // vigilance : dans le moteur
  activated: [{ label: "{T} : un jeton Bête 8/8 rouge, vert et blanc", cost: { tap: true }, resolve: ({ state, controller }) => void make(state, controller, BEAST_RGW) }],
});

