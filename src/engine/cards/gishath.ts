// Cartes du deck « Gishath, Sun's Avatar » (bracket 3, Archidekt) : Dinosaures, piétinement, combats supplémentaires.
// Ajouts au moteur pour ces cartes : Playable.finality / Playable.via (Intrepid Paleontologist, game/costs.ts et stack.ts),
// évasion donnée par Jurassic Park (game/costs.ts : breachAlts), mana de Jurassic Park et de Regal Behemoth (game/lands.ts),
// prévention de Temple Altisaur (ops.ts : preventSome), dévotion de Xenagos (game/actions.ts),
// sort gratuit de World War Hulk (Player.hulkFree, mode « hulkFree » de game/costs.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type EffectCtx, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isLand, isPlaneswalker, power, subtypes, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, landFilter, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { manaAbilities } from "../mana.ts";
import { addCounters, becomeMonarch, createToken, destroy, drawCards, gainLife, log, moveCard, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, modalSpell, orderCards, self, spell, targetCard } from "./lib/index.ts";

const DINO_3_1 = tokenDef("Dinosaur", "Token Creature — Dinosaur", 3, 1, ["R"]);
const DINO_3_3 = tokenDef("Dinosaur", "Token Creature — Dinosaur", 3, 3, ["G"]);
const DINO_3_3_TRAMPLE = tokenDef("Dinosaur", "Token Creature — Dinosaur", 3, 3, ["G"], ["Trample"]);
const DINO_EGG = tokenDef("Dinosaur Egg", "Token Creature — Dinosaur Egg", 0, 1, ["G"]);
const VAMPIRE = tokenDef("Vampire", "Token Creature — Vampire", 1, 1, ["W"], ["Lifelink"]);
const dinoX = (x: number) => tokenDef("Dinosaur", "Token Creature — Dinosaur", x, x, ["G"], ["Trample"]);
const beastX = (x: number) => tokenDef("Dinosaur Beast", "Token Creature — Dinosaur Beast", x, x, ["G"], ["Trample"]);

const isDino = (db: CardDb, state: GameState, c: CardInstance) => hasCreatureType(db, state, c, "Dinosaur");
const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c)));
const foes = (state: GameState, me: number) => state.players.filter((p) => !p.lost && isOpponent(state, me, p.id)).map((p) => p.id);

/** Des jetons créés engagés et attaquants : leur contrôleur choisit le joueur ou le planeswalker attaqué. */
function attackWith(db: CardDb, state: GameState, player: number, ids: string[]) {
  for (const iid of ids) if (state.cards[iid]) state.cards[iid].tapped = true;
  if (!ids.length || !state.combat) return;
  const spots: { defender: number; planeswalker?: string }[] = [];
  for (const d of foes(state, player)) {
    spots.push({ defender: d });
    for (const c of battlefieldOf(state, d)) if (isPlaneswalker(cardData(db, c))) spots.push({ defender: d, planeswalker: c.iid });
  }
  if (spots.length === 1) return pushAttackers(state, ids, spots[0]);
  if (spots.length) {
    const names = spots.map((s) => (s.planeswalker ? `${state.cards[s.planeswalker].name} (${playerName(state, s.defender)})` : playerName(state, s.defender)));
    ask(state, { kind: "chooseMode", player, prompt: "Les jetons arrivent engagés et attaquants : qui attaquent-ils ?", modes: names, key: "giAttack", data: { ids, spots } });
  }
}
function pushAttackers(state: GameState, ids: string[], spot: { defender: number; planeswalker?: string }) {
  if (!state.combat) return;
  for (const iid of ids) if (state.cards[iid]?.zone === "battlefield") state.combat.attacks.push({ attacker: iid, ...spot });
}
defineChoice("giAttack", (_db, state, _p, answer, data) => {
  const spot = (data.spots as { defender: number; planeswalker?: string }[])[answer.mode ?? 0];
  if (spot) pushAttackers(state, data.ids as string[], spot);
});

/** « Type »cyclage {coût} : défausser cette carte, chercher une carte (révélée, en main). */
const cycling = (label: string, mana: string, filter: Parameters<typeof searchLibrary>[3], prompt: string): ActivatedAbility => ({
  label,
  zone: "hand",
  cost: { mana, discardSelf: true },
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, filter, { to: "hand", reveal: true, prompt }),
});

/** « Les autres Dinosaures que vous contrôlez ont la célérité. » */
const dinoHaste: StaticAbility = {
  label: "Les autres Dinosaures que tu contrôles ont la célérité",
  appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isDino(db, state, o),
  keywords: ["Haste"],
};

// ───────────────────────── Créatures ─────────────────────────

defineCard("Bonehoard Dracosaur", {
  complete: true, // vol et initiative : lus sur la carte
  triggered: [
    {
      label: "Ton entretien : exile les deux cartes du dessus (jouables ce tour-ci) ; terrain → Dinosaure 3/1, non-terrain → Trésor",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 2);
        let land = false;
        let nonland = false;
        for (const iid of top) {
          moveCard(state, iid, "exile");
          state.cards[iid].playable = { player: controller, until: state.turn };
          if (isLand(cardData(db, state.cards[iid]))) land = true;
          else nonland = true;
        }
        if (top.length) log(state, `Bonehoard Dracosaur : ${playerName(state, controller)} exile ${top.map((i) => state.cards[i].name).join(", ")} (jouables ce tour-ci).`);
        if (land) createToken(state, controller, DINO_3_1, 1);
        if (nonland) createTreasures(state, controller, 1);
      },
    },
  ],
});

defineCard("Earthshaker Dreadmaw", {
  complete: true, // piétinement : lu sur la carte
  triggered: [
    {
      label: "Arrive : piocher une carte par autre Dinosaure que tu contrôles",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const n = creaturesOf(db, state, controller).filter((c) => c.iid !== source?.iid && isDino(db, state, c)).length;
        if (n) drawCards(state, controller, n);
      },
    },
  ],
});

defineCard("Ghalta and Mavren", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques : un Dinosaure X/X piétinement engagé et attaquant, ou X Vampires 1/1 lien de vie",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Ghalta and Mavren : choisis un mode.",
          modes: ["Créer un jeton Dinosaure vert X/X avec piétinement, engagé et attaquant (X = la plus grande force parmi les autres créatures attaquantes)", "Créer X jetons Vampire blancs 1/1 avec lien de vie (X = le nombre d'autres créatures attaquantes)"],
          key: "giGhalta",
          data: { src: source?.iid },
        }),
    },
  ],
});
defineChoice("giGhalta", (db, state, player, answer, data) => {
  const src = data.src as string | undefined;
  const others = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i, k, all) => i !== src && all.indexOf(i) === k && alive(state, i));
  if ((answer.mode ?? 0) === 0) {
    const x = Math.max(0, ...others.map((i) => power(db, state, state.cards[i])));
    const ids = createToken(state, player, dinoX(x), 1);
    log(state, `Ghalta and Mavren : un Dinosaure ${x}/${x} piétinement arrive engagé et attaquant.`);
    attackWith(db, state, player, ids);
  } else {
    createToken(state, player, VAMPIRE, others.length);
    log(state, `Ghalta and Mavren : ${others.length} Vampire(s) 1/1 lien de vie.`);
  }
});

// « Lorsque Rhonas meurt ou est exilé du champ de bataille, vous pouvez le mettre en troisième position depuis le dessus. »
const rhonasAsk = (label: string, event: "dies" | "leaves"): TriggeredAbility => ({
  label,
  event,
  fromGraveyard: true,
  condition: (_db, _s, me, e) => e.iid === me.iid && (event === "dies" || e.from === "exile"),
  resolve: ({ state, controller, event: e }) => {
    const c = e.iid ? state.cards[e.iid] : undefined;
    if (!c || (c.zone !== "graveyard" && c.zone !== "exile")) return;
    askYesNo(state, controller, `God-Eternal Rhonas : le mettre en troisième position depuis le dessus de la bibliothèque de son propriétaire ?`, "giRhonas", { iid: c.iid });
  },
});
defineChoice("giRhonas", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (!answer.yes || !c || (c.zone !== "graveyard" && c.zone !== "exile")) return;
  moveCard(state, c.iid, "library", "top");
  const lib = state.players[c.owner].library;
  const at = lib.indexOf(c.iid);
  if (at >= 0) {
    lib.splice(at, 1);
    lib.splice(Math.min(2, lib.length), 0, c.iid);
  }
  log(state, `God-Eternal Rhonas est mis en troisième position depuis le dessus de la bibliothèque de ${playerName(state, c.owner)}.`);
});
defineCard("God-Eternal Rhonas", {
  complete: true, // contact mortel : lu sur la carte
  triggered: [
    {
      label: "Arrive : double la force des autres créatures que tu contrôles jusqu'à la fin du tour ; elles gagnent la vigilance",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const mine = creaturesOf(db, state, controller).filter((c) => c.iid !== source?.iid);
        const powers = mine.map((c) => power(db, state, c));
        mine.forEach((c, i) => {
          pump(state, c.iid, powers[i], 0);
          grantUntilEndOfTurn(state, c.iid, "Vigilance");
        });
        log(state, `God-Eternal Rhonas double la force de ${mine.length} créature(s) jusqu'à la fin du tour.`);
      },
    },
    rhonasAsk("Meurt : tu peux le mettre en troisième position depuis le dessus de la bibliothèque de son propriétaire", "dies"),
    rhonasAsk("Exilé du champ de bataille : tu peux le mettre en troisième position depuis le dessus de la bibliothèque de son propriétaire", "leaves"),
  ],
});

defineCard("Goring Ceratops", {
  complete: true, // double initiative : lue sur la carte
  triggered: [
    {
      label: "Attaque : les autres créatures que tu contrôles gagnent la double initiative jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        for (const c of creaturesOf(db, state, controller)) if (c.iid !== source?.iid) grantUntilEndOfTurn(state, c.iid, "Double strike");
      },
    },
  ],
});

defineCard("Hulking Raptor", {
  complete: true, // Ward {2} lu sur la carte
  triggered: [
    {
      label: "Début de ta première phase principale : ajoute {G}{G}",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.G += 2;
        log(state, `Hulking Raptor : ${playerName(state, controller)} ajoute {G}{G}.`);
      },
    },
  ],
});

defineCard("Intrepid Paleontologist", {
  complete: true, // {T} : un mana de n'importe quelle couleur : lu par le moteur de mana
  activated: [
    {
      label: "{2} : exile une carte ciblée d'un cimetière",
      cost: { mana: "{2}" },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte dans un cimetière" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const id = targetCard(targets[0]);
        const c = id ? state.cards[id] : undefined;
        if (!c || c.zone !== "graveyard") return;
        moveCard(state, c.iid, "exile");
        const e = state.cards[c.iid];
        if (e.zone !== "exile") return;
        log(state, `Intrepid Paleontologist exile ${e.name}.`);
        // Les sorts de créature Dinosaure parmi les cartes que l'on possède exilées avec elle se lancent depuis l'exil (marqueur de finalité).
        const card = cardData(db, e);
        if (source && e.owner === controller && isCreature(card) && subtypes(card).includes("Dinosaur")) e.playable = { player: controller, via: source.iid, finality: true, spellOnly: true };
      },
    },
  ],
});

defineCard("Nurturing Bristleback", {
  complete: true,
  activated: [cycling("Sylvacyclage {2}", "{2}", landFilter("Forest"), "Choisis une carte de Forêt.")],
  triggered: [
    {
      label: "Arrive : un jeton Dinosaure vert 3/3",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => void createToken(state, controller, DINO_3_3, 1),
    },
  ],
});

defineCard("Palani's Hatcher", {
  complete: true,
  statics: [dinoHaste],
  triggered: [
    {
      label: "Arrive : deux jetons Œuf de Dinosaure 0/1",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => void createToken(state, controller, DINO_EGG, 2),
    },
    {
      label: "Début du combat à ton tour, si tu contrôles un Œuf : sacrifie un Œuf, puis crée un Dinosaure 3/3",
      event: "beginCombat",
      condition: (db, state, me, e) => e.player === me.controller && eggsOf(db, state, me.controller).length > 0,
      resolve: ({ db, state, controller }) => {
        const eggs = eggsOf(db, state, controller);
        if (!eggs.length) return; // « si vous contrôlez un Œuf » est revérifié à la résolution
        if (eggs.length === 1) return hatch(state, controller, eggs[0].iid);
        choose(state, controller, "Palani's Hatcher : quel Œuf sacrifier ?", eggs.map((e) => e.iid), 1, 1, "giHatch");
      },
    },
  ],
});
const eggsOf = (db: CardDb, state: GameState, player: number) => creaturesOf(db, state, player).filter((c) => hasCreatureType(db, state, c, "Egg"));
function hatch(state: GameState, player: number, egg: string) {
  sacrifice(state, egg);
  createToken(state, player, DINO_3_3, 1);
  log(state, "Palani's Hatcher : un Œuf éclot en Dinosaure 3/3.");
}
defineChoice("giHatch", (_db, state, player, answer) => {
  const egg = answer.iids?.[0];
  if (egg) hatch(state, player, egg);
});

// Quartzwood Crasher : plusieurs créatures piétineuses qui blessent le même joueur en même temps ne déclenchent qu'une fois ;
// les blessures s'additionnent dans `activations` (réinitialisé à la résolution).
defineCard("Quartzwood Crasher", {
  complete: true, // piétinement : lu sur la carte
  triggered: [
    {
      label: "Des créatures avec piétinement te blessent un joueur en combat : un Dinosaure Bête X/X piétinement (X = ces blessures)",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || c.controller !== me.controller || e.player === undefined || !(e.amount && e.amount > 0)) return false;
        if (!hasKeyword(db, state, c, "Trample")) return false;
        const key = `crasher${e.player}`;
        const queued = state.triggers.some((t) => t.source === me.iid && (t.data?.event as { player?: number } | undefined)?.player === e.player);
        me.activations[key] = (queued ? (me.activations[key] ?? 0) : 0) + e.amount;
        return !queued;
      },
      resolve: ({ state, controller, source, event }) => {
        const key = `crasher${event.player}`;
        const x = source?.activations[key] ?? event.amount ?? 0;
        if (source) delete source.activations[key];
        if (x > 0) createToken(state, controller, beastX(x), 1);
      },
    },
  ],
});
defineCard("Rampaging Brontodon", {
  complete: true, // piétinement : lu sur la carte
  triggered: [
    {
      label: "Attaque : +1/+1 jusqu'à la fin du tour par terrain que tu contrôles",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const n = battlefieldOf(state, controller).filter((c) => isLand(cardData(db, c))).length;
        if (source) pump(state, source.iid, n, n);
      },
    },
  ],
});

defineCard("Regal Behemoth", {
  complete: true, // mana supplémentaire sous le monarque : game/lands.ts (tapForMana)
  triggered: [{ label: "Arrive : tu deviens le monarque", event: "etb", condition: self, resolve: ({ state, controller }) => becomeMonarch(state, controller) }],
});

defineCard("Regisaur Alpha", {
  complete: true,
  statics: [dinoHaste],
  triggered: [{ label: "Arrive : un jeton Dinosaure vert 3/3 avec piétinement", event: "etb", condition: self, resolve: ({ state, controller }) => void createToken(state, controller, DINO_3_3_TRAMPLE, 1) }],
});

defineCard("Savage Land Dinosaur", {
  complete: true, // piétinement : lu sur la carte
  activated: [cycling("Cyclage de terrain de base {2}", "{2}", (c) => isLand(c) && c.typeLine.includes("Basic"), "Choisis une carte de terrain de base.")],
});

defineCard("Seismic Monstrosaur", {
  complete: true, // piétinement : lu sur la carte
  activated: [
    cycling("Montagnecyclage {2}", "{2}", landFilter("Mountain"), "Choisis une carte de Montagne."),
    {
      label: "{2}{R}, sacrifie un terrain : piocher une carte",
      cost: { mana: "{2}{R}", sacrifice: { n: 1, label: "un terrain", filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Soaring Sandwing", {
  complete: true, // vol et gain de 3 PV : lus par le compilateur
  activated: [cycling("Plainecyclage {2}", "{2}", landFilter("Plains"), "Choisis une carte de Plaine.")],
});

defineCard("Temple Altisaur", {
  complete: true, // prévention : ops.ts (preventSome)
});

defineCard("Verdant Sun's Avatar", {
  complete: true,
  triggered: [
    {
      label: "Cette créature ou une autre créature que tu contrôles arrive : gagne autant de PV que son endurance",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.controller === me.controller && c.zone === "battlefield" && isCreature(cardData(db, c));
      },
      resolve: ({ db, state, controller, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (!c || c.zone !== "battlefield") return;
        const n = Math.max(0, toughness(db, state, c));
        if (n) gainLife(state, controller, n);
      },
    },
  ],
});

defineCard("Wakening Sun's Avatar", {
  complete: true,
  triggered: [
    {
      label: "Arrive depuis ta main : détruit toutes les créatures qui ne sont pas des Dinosaures",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castFrom === "hand",
      resolve: ({ db, state }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && isCreature(cardData(db, c)) && !isDino(db, state, c)) destroy(state, db, iid);
        }
      },
    },
  ],
});

defineCard("Zog, Triceraton Castaway", {
  complete: true, // portée et piétinement : lus sur la carte
  activated: [cycling("Montagnecyclage {2}", "{2}", landFilter("Mountain"), "Choisis une carte de Montagne.")],
  triggered: [
    {
      label: "Arrive : une créature ciblée ne peut pas bloquer ce tour-ci",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "CantBlock");
      },
    },
  ],
});

defineCard("Xenagos, God of Revels", {
  complete: true, // indestructible : lu sur la carte ; pas une créature sous sept de dévotion : game/actions.ts
  triggered: [
    {
      label: "Début du combat à ton tour : une autre créature ciblée gagne la célérité et +X/+X (X = sa force)",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_state, _db, iid, source) => iid !== source }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const x = power(db, state, t);
        grantUntilEndOfTurn(state, t.iid, "Haste");
        pump(state, t.iid, x, x);
      },
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Embercleave", {
  complete: true, // flash, équipement et bonus : lus par le compilateur
  selfReduction: (_db, state, player) => (state.combat?.attacks ?? []).filter((a) => state.cards[a.attacker]?.controller === player && state.cards[a.attacker]?.zone === "battlefield").length,
  triggered: [
    {
      label: "Arrive : l'attache à une créature ciblée que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || source?.zone !== "battlefield") return;
        source.attachedTo = t.iid;
        log(state, `Embercleave est attaché à ${t.name}.`);
      },
    },
  ],
});

defineCard("Moonsilver Key", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifie : cherche un artefact avec une capacité de mana ou un terrain de base (révélé, en main)",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => (isArtifact(c) && (manaAbilities(c).length > 0 || /^[^\n]*: Add /m.test(c.oracleText))) || (isLand(c) && c.typeLine.includes("Basic")), {
          to: "hand",
          reveal: true,
          prompt: "Moonsilver Key : choisis un artefact avec une capacité de mana ou une carte de terrain de base.",
        }),
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Congregation at Dawn", {
  targets: [],
  summary: "Cherche jusqu'à trois cartes de créature, révélées ; mélange puis les met sur le dessus dans l'ordre de ton choix.",
  resolve: ({ state, db, controller }) =>
    searchLibrary(db, state, controller, isCreature, {
      to: "library-top",
      max: 3,
      reveal: true,
      prompt: "Congregation at Dawn : choisis jusqu'à trois cartes de créature.",
      then: { key: "giCongregation", data: {} },
    }),
});
defineChoice("giCongregation", (_db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => state.players[player].library.includes(i));
  if (ids.length > 1) orderCards(state, player, ids, "top");
});

spell("Krosan Grip", {
  targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
  summary: "Fraction de seconde. Détruis un artefact ou un enchantement ciblé.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) destroy(state, db, t.iid);
  },
});

const doubleStrikeAll = ({ db, state, controller }: EffectCtx) => {
  for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Double strike");
  log(state, "Les créatures de " + playerName(state, controller) + " gagnent la double initiative jusqu'à la fin du tour.");
};
const untapAllExtraCombat = ({ db, state, controller }: EffectCtx) => {
  for (const c of creaturesOf(db, state, controller)) c.tapped = false;
  state.extraCombat = (state.extraCombat ?? 0) + 1;
  log(state, "Les créatures de " + playerName(state, controller) + " se dégagent ; une phase de combat supplémentaire suivra celle-ci.");
};
spell("Savage Beating", modalSpell({
  cost: "{3}{R}{R}",
  pick: 1,
  instant: true,
  summary: "À lancer pendant ton combat. Choisis un mode : double initiative pour tes créatures ; ou dégage-les et une phase de combat supplémentaire. Intrication {1}{R} : les deux.",
  modes: [
    { name: "Tes créatures gagnent la double initiative jusqu'à la fin du tour", targets: [], run: (ctx) => doubleStrikeAll(ctx) },
    { name: "Dégage toutes tes créatures ; après cette phase, une phase de combat supplémentaire", targets: [], run: (ctx) => untapAllExtraCombat(ctx) },
  ],
  combos: [[0], [1], [0, 1]],
  costOf: (combo) => (combo.length === 2 ? "{4}{R}{R}{R}" : null),
  extra: { castable: (_db, state, player) => state.activePlayer === player && ["beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"].includes(state.step) },
}));

const seize = ({ state, targets }: EffectCtx) => {
  const t = alive(state, targetCard(targets[0]));
  if (t) t.tapped = false;
  state.extraAfterMain = (state.extraAfterMain ?? 0) + 1;
};
spell("Seize the Day", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Dégage une créature ciblée. Après cette phase principale, une phase de combat supplémentaire puis une phase principale supplémentaire. Flashback {2}{R}.",
  resolve: seize,
  alt: [{ key: "flashback", label: "Flashback {2}{R} (depuis le cimetière)", cost: "{2}{R}", targets: [{ kind: "creature", label: "Cible : une créature" }], fromGraveyard: true, resolve: seize }],
});

// ───────────────────────── Sagas ─────────────────────────

defineCard("World War Hulk", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : le prochain sort de créature rouge ou verte de ce tour peut être lancé sans payer son coût de mana",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ state, controller }) => {
        state.players[controller].hulkFree = { turn: state.turn };
        log(state, `World War Hulk : le prochain sort de créature rouge ou verte de ${playerName(state, controller)} ce tour-ci est gratuit.`);
      },
    },
    {
      label: "Chapitre II : trois marqueurs +1/+1 sur une créature ciblée que tu contrôles",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 3);
      },
    },
    {
      label: "Chapitre III : double la force et l'endurance d'une créature ciblée que tu contrôles ; elle gagne le piétinement jusqu'à la fin du tour",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        pump(state, t.iid, power(db, state, t), toughness(db, state, t));
        grantUntilEndOfTurn(state, t.iid, "Trample");
      },
    },
  ],
});

defineCard("Welcome to . . . // Jurassic Park", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : pour chaque adversaire, jusqu'à un artefact non-créature qu'il contrôle devient un Mur 0/4 défenseur",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1 && !me.transformed,
      resolve: ({ db, state, controller, source }) => {
        const options = state.battlefield.filter((i) => {
          const c = state.cards[i];
          return !!c && isOpponent(state, controller, c.controller) && isArtifact(cardData(db, c)) && !isCreature(cardData(db, c));
        });
        if (source) choose(state, controller, "Welcome to . . . : jusqu'à un artefact non-créature par adversaire devient un Mur 0/4 défenseur.", options, 0, foes(state, controller).length, "giWelcome", { saga: source.iid });
      },
    },
    {
      label: "Chapitre II : un jeton Dinosaure vert 3/3 avec piétinement, qui gagne la célérité jusqu'à la fin du tour",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2 && !me.transformed,
      resolve: ({ state, controller }) => {
        for (const iid of createToken(state, controller, DINO_3_3_TRAMPLE, 1)) grantUntilEndOfTurn(state, iid, "Haste");
      },
    },
    {
      label: "Chapitre III : détruit tous les Murs ; exile cette Saga, puis la renvoie transformée sous ton contrôle",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3 && !me.transformed,
      resolve: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && subtypes(cardData(db, c)).includes("Wall")) destroy(state, db, iid);
        }
        const me = alive(state, source?.iid);
        if (!me) return;
        const controller = me.controller;
        moveCard(state, me.iid, "exile");
        const back = state.cards[me.iid];
        if (back?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        back.transformed = true;
        back.controller = controller;
        log(state, "Welcome to . . . revient transformée : Jurassic Park.");
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});
defineChoice("giWelcome", (db, state, player, answer, data) => {
  const seen = new Set<number>();
  for (const iid of answer.iids ?? []) {
    const c = alive(state, iid);
    if (!c || seen.has(c.controller)) continue; // « jusqu'à un » par adversaire
    seen.add(c.controller);
    c.animated = { power: 0, toughness: 4, type: "Wall", keywords: ["Defender"], artifact: true, lasting: true };
    c.animatedBy = data.saga as string;
    log(state, `${c.name} devient un Mur artefact 0/4 défenseur tant que ${playerName(state, player)} contrôle la Saga.`);
  }
});

defineCard("Jurassic Park", {
  complete: true, // mana : game/lands.ts (manaOptions) ; évasion des Dinosaures du cimetière : game/costs.ts (breachAlts)
});
