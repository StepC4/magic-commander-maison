// Cartes du deck sythis (bracket 3, Archidekt) : Sythis, Harvest's Hand, enchantements (constellation, auras).
// Dans le moteur : mana de Sanctum Weaver, Fertile Ground, Wolfwillow Haven, Mirari's Wake et Mana Reflection (game/lands.ts,
// game/abilities.ts), Heliod (game/actions.ts), Solitary Confinement (game/turns.ts, targets.ts, ops.ts), Out of Time
// (game/stateBased.ts, game/turns.ts), Authority of the Consuls (game/lands.ts).
import { defineCard, defineChoice, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isEnchantment, isLand } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { addCounters, destroy, drawCards, gainLife, lifeLostThisTurn, log, moveCard, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, classLevel, doorOpen, filterMana, levelUp, make, phaseOut, self, spell, targetCard } from "./lib/index.ts";

type Cond = TriggeredAbility["condition"];
const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const PEGASUS = tokenDef("Pegasus", "Token Creature — Pegasus", 2, 2, ["W"], ["Flying"]);
const CAT_BEAST = tokenDef("Cat Beast", "Token Creature — Cat Beast", 2, 2, ["W"]);
const SPIRIT31 = tokenDef("Spirit", "Token Creature — Spirit", 3, 1, ["W"], ["Flying"]);
const ANGEL = tokenDef("Angel", "Token Creature — Angel", 4, 4, ["W"], ["Flying"]);
const MONK = tokenDef("Monk", "Token Creature — Monk", 1, 1, ["W"], ["Prowess"], "Prowess");
const WOLF = tokenDef("Wolf", "Token Creature — Wolf", 2, 2, ["G"]);
const SPIRIT_CLERIC = tokenDef("Spirit Cleric", "Token Creature — Spirit Cleric", 0, 0, ["W"], [], "This token's power and toughness are each equal to the number of Spirits you control.");

/** « un enchantement que tu contrôles arrive » (constellation). */
const enchantmentEnters: Cond = (db, state, me, e) => {
  const o = e.iid ? state.cards[e.iid] : undefined;
  return !!o && o.zone === "battlefield" && o.controller === me.controller && isEnchantment(cardData(db, o));
};
const youCastEnchantment: Cond = (db, state, me, e) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return !!s && s.zone === "stack" && e.player === me.controller && isEnchantment(cardData(db, s));
};
const myEnchantments = (db: Parameters<typeof cardData>[0], state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isEnchantment(cardData(db, i)));
const constellation = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({ label, event: "etb", condition: enchantmentEnters, resolve });
const onCastEnch = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({ label, event: "cast", condition: youCastEnchantment, resolve });

defineCard("Sythis, Harvest's Hand", {
  complete: true,
  triggered: [onCastEnch("Gagne 1 PV et pioche une carte", ({ state, controller }) => { gainLife(state, controller, 1); drawCards(state, controller, 1); })],
});
defineCard("Argothian Enchantress", { complete: true, triggered: [onCastEnch("Piocher une carte", ({ state, controller }) => void drawCards(state, controller, 1))] });
defineCard("Enchantress's Presence", { complete: true, triggered: [onCastEnch("Piocher une carte", ({ state, controller }) => void drawCards(state, controller, 1))] });
defineCard("Verduran Enchantress", { complete: true, triggered: [onCastEnch("Tu peux piocher une carte", ({ state, controller }) => askYesNo(state, controller, "Verduran Enchantress : piocher une carte ?", "syDraw", {}))] });
defineChoice("syDraw", (_db, state, player, answer) => void (answer.yes && drawCards(state, player, 1)));

defineCard("Archon of Sun's Grace", { complete: true, triggered: [constellation("Créer un Pégase 2/2 volant", ({ state, controller }) => void make(state, controller, PEGASUS))] });
defineCard("Eidolon of Blossoms", { complete: true, triggered: [constellation("Piocher une carte", ({ state, controller }) => void drawCards(state, controller, 1))] });
defineCard("Setessan Champion", {
  complete: true,
  triggered: [
    constellation("Marqueur +1/+1 et pioche une carte", ({ state, controller, source }) => {
      const me = alive(state, source?.iid);
      if (me) addCounters(state, me.iid, "+1/+1", 1);
      drawCards(state, controller, 1);
    }),
  ],
});
defineCard("Composer of Spring", {
  complete: true,
  triggered: [
    constellation("Tu peux mettre un terrain (ou, avec six enchantements, une créature) de ta main en jeu engagé", ({ db, state, controller }) => {
      const six = myEnchantments(db, state, controller).length >= 6;
      const options = state.players[controller].hand.filter((i) => {
        const c = cardData(db, state.cards[i]);
        return isLand(c) || (six && isCreature(c));
      });
      if (options.length) choose(state, controller, `Composer of Spring : mettre ${six ? "une créature ou un terrain" : "un terrain"} en jeu engagé ?`, options, 0, 1, "syComposer");
    }),
  ],
});
defineChoice("syComposer", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].controller = player;
  applyEtbRules(db, state, iid, 0, true);
  state.cards[iid].tapped = true;
});

defineCard("Sigil of the Empty Throne", { complete: true, triggered: [onCastEnch("Créer un Ange 4/4 volant", ({ state, controller }) => void make(state, controller, ANGEL))] });

defineCard("Hallowed Haunting", {
  complete: true,
  statics: [
    {
      label: "Avec sept enchantements ou plus, tes créatures ont le vol et la vigilance",
      appliesTo: (db, state, me, o) => o.controller === me.controller && isCreature(cardData(db, o)) && myEnchantments(db, state, me.controller).length >= 7,
      keywords: ["Flying", "Vigilance"],
    },
  ],
  triggered: [onCastEnch("Créer un Esprit Clerc", ({ state, controller }) => void make(state, controller, SPIRIT_CLERIC))],
});
const spiritCount = (db: Parameters<typeof cardData>[0], state: GameState, player: number) => battlefieldOf(state, player).filter((i) => /\bSpirit\b|Changeling/.test(`${cardData(db, i).typeLine} ${cardData(db, i).keywords.join(" ")}`)).length;
defineCard("Spirit Cleric", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre d'Esprits contrôlés",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      power: (db, state, me) => spiritCount(db, state, me.controller),
      toughness: (db, state, me) => spiritCount(db, state, me.controller),
    },
  ],
});

defineCard("Monastery Mentor", {
  complete: true,
  triggered: [
    {
      label: "Sort non-créature : créer un Moine 1/1 avec la prouesse",
      event: "cast",
      condition: (db, state, me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        return !!s && s.zone === "stack" && e.player === me.controller && !isCreature(cardData(db, s));
      },
      resolve: ({ state, controller }) => void make(state, controller, MONK),
    },
  ],
});

// ───────────────────────── Auras ─────────────────────────

const onHost = (_db: unknown, _s: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid;

defineCard("Ancestral Mask", {
  complete: true,
  statics: [
    {
      label: "+2/+2 pour chaque autre enchantement en jeu",
      appliesTo: onHost,
      power: (db, state, me) => 2 * state.battlefield.filter((i) => i !== me.iid && isEnchantment(cardData(db, state.cards[i]))).length,
      toughness: (db, state, me) => 2 * state.battlefield.filter((i) => i !== me.iid && isEnchantment(cardData(db, state.cards[i]))).length,
    },
  ],
});
const harvest = (db: Parameters<typeof cardData>[0], state: GameState, me: CardInstance) =>
  battlefieldOf(state, me.controller).filter((o) => isCreature(cardData(db, o)) || isEnchantment(cardData(db, o))).length;
defineCard("Strength of the Harvest // Haven of the Harvest", {
  complete: true,
  statics: [{ label: "+1/+1 pour chaque créature et/ou enchantement que tu contrôles", appliesTo: onHost, power: harvest, toughness: harvest }],
});
defineCard("Whip Silk", {
  complete: true,
  statics: [{ label: "La créature enchantée a la portée", appliesTo: onHost, keywords: ["Reach"] }],
  activated: [
    {
      label: "{G} : renvoyer cette Aura dans la main de son propriétaire",
      cost: { mana: "{G}" },
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "battlefield") moveCard(state, source.iid, "hand");
      },
    },
  ],
});
defineCard("Fertile Ground", { complete: true }); // mana supplémentaire : game/lands.ts (manaOptions)
defineCard("Wolfwillow Haven", {
  complete: true, // mana supplémentaire {G} : game/lands.ts (tapForMana)
  activated: [
    {
      label: "{4}{G}, sacrifier cette Aura : créer un Loup 2/2 (pendant ton tour)",
      cost: { mana: "{4}{G}" },
      restriction: (_db, state, inst) => (isActive(state, inst.controller) ? null : "Seulement pendant ton tour."),
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        sacrifice(state, me.iid);
        make(state, controller, WOLF);
      },
    },
  ],
});

defineCard("On Thin Ice", {
  complete: true,
  spell: {
    targets: [{ kind: "land", label: "Cible : un terrain neigeux que tu contrôles", where: (state, db, iid, src) => cardData(db, state.cards[iid]).typeLine.includes("Snow") && (!src || state.cards[iid].controller === state.cards[src]?.controller) }],
    summary: "Aura sur un de tes terrains neigeux : exile une créature adverse tant que l'Aura reste en jeu.",
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = targetCard(targets[0]);
      if (aura && t && aura.zone === "battlefield") aura.attachedTo = t;
    },
  },
  triggered: [
    {
      label: "Arrive : exile une créature ciblée d'un adversaire tant que l'Aura reste en jeu",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!source || !t || !alive(state, source.iid)) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && (ex.zone as string) === "exile") ex.exiledBy = source.iid;
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Aura of Silence", {
  complete: true,
  costReductions: [
    {
      label: "Les artefacts et enchantements des adversaires coûtent {2} de plus",
      global: true,
      amount: (db, state, me, s) => {
        const c = cardData(db, s);
        return isOpponent(state, me.controller, s.controller) && (c.typeLine.includes("Artifact") || isEnchantment(c)) ? -2 : 0;
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier : détruire un artefact ou un enchantement ciblé",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

defineCard("Authority of the Consuls", {
  complete: true, // « arrivent engagées » : game/lands.ts
  triggered: [
    {
      label: "Une créature adverse arrive : tu gagnes 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.zone === "battlefield" && isCreature(cardData(db, o)) && isOpponent(state, me.controller, o.controller);
      },
      resolve: ({ state, controller }) => void gainLife(state, controller, 1),
    },
  ],
});

defineCard("Avacyn, Angel of Hope", {
  complete: true,
  statics: [{ label: "Tes autres permanents sont indestructibles", appliesTo: (_db, _s, me, o) => o.iid !== me.iid && o.controller === me.controller && o.zone === "battlefield", keywords: ["Indestructible"] }],
});

defineCard("Beastmaster Ascension", {
  complete: true,
  statics: [
    {
      label: "Avec sept marqueurs quête, tes créatures gagnent +5/+5",
      appliesTo: (db, _s, me, o) => (me.counters.quest ?? 0) >= 7 && o.controller === me.controller && isCreature(cardData(db, o)),
      power: 5,
      toughness: 5,
    },
  ],
  triggered: [
    {
      label: "Une de tes créatures attaque : tu peux mettre un marqueur quête",
      event: "attacks",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller, source }) => {
        if (source && alive(state, source.iid)) askYesNo(state, controller, "Beastmaster Ascension : mettre un marqueur quête ?", "syQuest", { iid: source.iid });
      },
    },
  ],
});
defineChoice("syQuest", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  if (answer.yes && me) addCounters(state, me.iid, "quest", 1);
});

defineCard("Boon of the Spirit Realm", {
  complete: true,
  statics: [
    {
      label: "Tes créatures gagnent +1/+1 par marqueur bénédiction",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)),
      power: (_db, _s, me) => me.counters.blessing ?? 0,
      toughness: (_db, _s, me) => me.counters.blessing ?? 0,
    },
  ],
  triggered: [
    constellation("Mettre un marqueur bénédiction", ({ state, source }) => {
      const me = alive(state, source?.iid);
      if (me) addCounters(state, me.iid, "blessing", 1);
    }),
  ],
});

const islands = (db: Parameters<typeof cardData>[0], state: GameState, player: number) => battlefieldOf(state, player).filter((i) => /\bIsland\b/.test(cardData(db, i).typeLine)).length;
const carpet = (event: "mainPhase" | "secondMain"): TriggeredAbility => ({
  label: "Carpet of Flowers : ajouter du mana selon les Îles d'un adversaire ciblé",
  event,
  condition: (_db, state, me, e) => e.player === me.controller && me.carpetTurn !== state.turn,
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  resolve: ({ db, state, controller, source, targets }) => {
    const t = targets[0];
    if (t?.kind !== "player" || !source || source.carpetTurn === state.turn) return;
    const n = islands(db, state, t.player);
    if (n > 0) ask(state, { kind: "chooseMode", player: controller, prompt: `Carpet of Flowers : ajouter ${n} mana de quelle couleur ?`, modes: [...COLOR_NAMES, "Ne rien ajouter"], key: "syCarpet", data: { n, iid: source.iid } });
  },
});
defineCard("Carpet of Flowers", { complete: true, triggered: [carpet("mainPhase"), carpet("secondMain")] });
defineChoice("syCarpet", (_db, state, player, answer, data) => {
  const c = COLORS[answer.mode ?? 5];
  if (!c) return;
  state.players[player].manaPool[c] += data.n as number;
  const me = state.cards[data.iid as string];
  if (me) me.carpetTurn = state.turn;
  log(state, `${playerName(state, player)} ajoute ${data.n} mana avec Carpet of Flowers.`);
});

defineCard("Case of the Locked Hothouse", {
  complete: true, // le terrain supplémentaire est lu dans le texte (game/lands.ts : landLimit)
  triggered: [
    {
      label: "Résoudre l'affaire (sept terrains ou plus)",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && !me.solved && battlefieldOf(state, me.controller).filter((i) => isLand(cardData(db, i))).length >= 7,
      resolve: ({ db, state, source, controller }) => {
        const me = alive(state, source?.iid);
        if (!me || battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length < 7) return;
        me.solved = true;
        log(state, `${me.name} : affaire résolue.`);
      },
    },
  ],
  statics: [
    {
      label: "Résolue : terrains, créatures et enchantements depuis le dessus de ta bibliothèque",
      appliesTo: (db, state, me, o) => {
        if (!me.solved || o.zone !== "library" || o.owner !== me.controller || state.players[me.controller].library[0] !== o.iid) return false;
        const c = cardData(db, o);
        return isLand(c) || isCreature(c) || isEnchantment(c);
      },
      castFromTop: true,
      landFromTop: true,
    },
  ],
});

defineCard("Felidar Retreat", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : un Chat Bête 2/2, ou un marqueur +1/+1 sur tes créatures (vigilance)",
      event: "landfall",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Felidar Retreat : quel effet ?", modes: ["Créer un Chat Bête 2/2", "Marqueur +1/+1 sur chacune de tes créatures, avec la vigilance"], key: "syRetreat", data: {} }),
    },
  ],
});
defineChoice("syRetreat", (db, state, player, answer) => {
  if (!answer.mode) return void make(state, player, CAT_BEAST);
  for (const c of battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)))) {
    addCounters(state, c.iid, "+1/+1", 1);
    grantUntilEndOfTurn(state, c.iid, "Vigilance");
  }
});

const lockedDoor = (o: CardInstance) => !doorOpen(o, 0) || !doorOpen(o, 1);
const spiritEerie = ({ state, controller }: { state: GameState; controller: number }) => void make(state, controller, SPIRIT31);
defineCard("Ghostly Dancers", {
  complete: true,
  triggered: [
    {
      label: "Arrive : récupère un enchantement de ton cimetière ou déverrouille une porte d'une Salle",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const options = [
          ...state.players[controller].graveyard.filter((i) => isEnchantment(cardData(db, state.cards[i]))),
          ...battlefieldOf(state, controller).filter((o) => /\bRoom\b/.test(cardData(db, o).typeLine) && lockedDoor(o)).map((o) => o.iid),
        ];
        if (options.length) choose(state, controller, "Ghostly Dancers : un enchantement à récupérer, ou une Salle à déverrouiller.", options, 1, 1, "syDancers");
      },
    },
    constellation("Créer un Esprit 3/1 volant", spiritEerie),
    {
      label: "Salle entièrement déverrouillée : créer un Esprit 3/1 volant",
      event: "unlock",
      condition: (_db, state, me, e) => {
        const room = e.iid ? state.cards[e.iid] : undefined;
        return e.player === me.controller && !!room && doorOpen(room, 0) && doorOpen(room, 1);
      },
      resolve: spiritEerie,
    },
  ],
});
defineChoice("syDancers", (_db, state, player, answer) => {
  const card = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!card) return;
  if (card.zone === "graveyard") return void moveCard(state, card.iid, "hand");
  if (card.zone !== "battlefield") return;
  const door = doorOpen(card, 0) ? 1 : 0;
  const was: [boolean, boolean] = [doorOpen(card, 0), doorOpen(card, 1)];
  was[door] = true;
  card.doors = was;
  log(state, `${playerName(state, player)} déverrouille une porte de ${card.name}.`);
  state.events.push({ kind: "unlock", iid: card.iid, player, amount: door });
});

defineCard("Heliod, Sun-Crowned", {
  complete: true, // « pas une créature » : game/actions.ts (dévotion au blanc)
  triggered: [
    {
      label: "Tu gagnes des PV : un marqueur +1/+1 sur une créature ou un enchantement que tu contrôles",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "permanent", label: "Cible : une créature ou un enchantement que tu contrôles", where: (state, db, iid, src) => (!src || state.cards[iid].controller === state.cards[src]?.controller) && (isCreature(cardData(db, state.cards[iid])) || isEnchantment(cardData(db, state.cards[iid]))) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
  activated: [
    {
      label: "{1}{W} : une autre créature gagne le lien de vie",
      cost: { mana: "{1}{W}" },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_state, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Lifelink");
      },
    },
  ],
});

spell("Idyllic Tutor", {
  targets: [],
  summary: "Cherche une carte d'enchantement, la révèle et la met dans ta main.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isEnchantment(c), { to: "hand", reveal: true, prompt: "Idyllic Tutor : un enchantement" }),
} as SpellScript);

defineCard("Luminarch Ascension", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin d'un adversaire, sans avoir perdu de PV : tu peux mettre un marqueur quête",
      event: "endStep",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && lifeLostThisTurn(state, me.controller) === 0,
      resolve: ({ state, controller, source }) => {
        if (source && alive(state, source.iid) && lifeLostThisTurn(state, controller) === 0) askYesNo(state, controller, "Luminarch Ascension : mettre un marqueur quête ?", "syQuest", { iid: source.iid });
      },
    },
  ],
  activated: [
    {
      label: "{1}{W} : créer un Ange 4/4 volant (quatre marqueurs quête)",
      cost: { mana: "{1}{W}" },
      restriction: (_db, _s, inst) => ((inst.counters.quest ?? 0) >= 4 ? null : "Il faut quatre marqueurs quête."),
      resolve: ({ state, controller }) => void make(state, controller, ANGEL),
    },
  ],
});

defineCard("Mana Reflection", { complete: true }); // game/lands.ts (tapForMana), game/abilities.ts
defineCard("Mirari's Wake", {
  complete: true, // le mana supplémentaire : game/lands.ts (landManaDoublers)
  statics: [{ label: "Tes créatures gagnent +1/+1", appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)), power: 1, toughness: 1 }],
});

defineCard("Out of Time", {
  complete: true, // retour des créatures quand il quitte le champ de bataille : game/stateBased.ts
  triggered: [
    {
      label: "Arrive : dégage toutes les créatures, puis elles passent hors phase ; un marqueur temps pour chacune",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        const all = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
        for (const i of all) state.cards[i].tapped = false;
        if (!me) return; // l'enchantement est déjà parti : rien ne passe hors phase
        const attached = state.battlefield.filter((i) => all.includes(state.cards[i].attachedTo ?? ""));
        phaseOut(state, controller, [...new Set([...all, ...attached])]);
        for (const i of [...all, ...attached]) state.cards[i].phasedBy = me.iid;
        if (all.length) addCounters(state, me.iid, "time", all.length);
      },
    },
    {
      label: "Disparition : retirer un marqueur temps",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters.time ?? 0) > 0,
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (!me || !(me.counters.time > 0)) return;
        me.counters.time--;
        state.events.push({ kind: "timeRemoved", iid: me.iid });
        if (me.counters.time === 0) sacrifice(state, me.iid);
      },
    },
  ],
});

defineCard("Paladin Class", {
  complete: true,
  activated: [levelUp(2, "{2}{W}"), levelUp(3, "{4}{W}")],
  costReductions: [
    {
      label: "Les sorts des adversaires coûtent {1} de plus pendant ton tour",
      global: true,
      amount: (_db, state, me, s) => (isActive(state, me.controller) && isOpponent(state, me.controller, s.controller) ? -1 : 0),
    },
  ],
  statics: [{ label: "Niveau 2 : tes créatures gagnent +1/+1", appliesTo: (db, _s, me, o) => classLevel(me) >= 2 && o.controller === me.controller && isCreature(cardData(db, o)), power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Niveau 3 : une créature attaquante gagne +1/+1 par autre attaquant et la double initiative",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => classLevel(me) >= 3 && e.player === me.controller,
      targets: [{ kind: "creature", label: "Cible : une créature attaquante", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const n = (state.combat?.attacks.length ?? 1) - 1;
        t.boost = [t.boost[0] + n, t.boost[1] + n];
        grantUntilEndOfTurn(state, t.iid, "Double strike");
      },
    },
  ],
});

defineCard("Sanctum Weaver", { complete: true }); // mana : game/lands.ts (manaOptions)

defineCard("Solitary Confinement", {
  complete: true, // pioche sautée (game/turns.ts), défense et prévention (targets.ts, ops.ts)
  triggered: [
    {
      label: "Entretien : sacrifie cet enchantement à moins de te défausser d'une carte",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const hand = state.players[controller].hand;
        if (!hand.length) return void sacrifice(state, me.iid);
        choose(state, controller, "Solitary Confinement : défausse une carte pour le garder (rien = sacrifié).", [...hand], 0, 1, "syConfine", { iid: me.iid });
      },
    },
  ],
});
defineChoice("syConfine", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") {
    state.events.push({ kind: "toGraveyard", iid, player });
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
  } else if (alive(state, data.iid as string)) sacrifice(state, data.iid as string);
});

defineCard("Sterling Grove", {
  complete: true,
  statics: [{ label: "Tes autres enchantements ont le linceul", appliesTo: (db, _s, me, o) => o.iid !== me.iid && o.controller === me.controller && o.zone === "battlefield" && isEnchantment(cardData(db, o)), keywords: ["Shroud"] }],
  activated: [
    {
      label: "{1}, sacrifier : chercher un enchantement et le mettre au-dessus de ta bibliothèque",
      cost: { mana: "{1}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isEnchantment(c), { to: "library-top", reveal: true, prompt: "Sterling Grove : un enchantement" }),
    },
  ],
});

defineCard("Wooded Bastion", {
  complete: true,
  activated: [
    filterMana("{G/W}, {T} : ajouter {G}{G}", "{G/W}", ["G", "G"]),
    filterMana("{G/W}, {T} : ajouter {G}{W}", "{G/W}", ["G", "W"]),
    filterMana("{G/W}, {T} : ajouter {W}{W}", "{G/W}", ["W", "W"]),
  ],
});

