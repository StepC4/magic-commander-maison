// Cartes du deck « Witherbloom, the Balancer » de Stéphane (ajout du 2026-12-11) : Saprolings, Zombies, sacrifices, terrains de mana.
// Règles ajoutées au moteur pour ces cartes : délire (Empty the Pits), X maximal (Open the Way), coût de base d'un sort à options
// (Dance of the Tumbleweeds), mana d'une créature (Itlimoc, Brightcap Badger), Arachnogenesis (fogNonSpider), créatures mortes ce tour.
import type { CardDb } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasLandType, isArtifact, isCreature, isInstant, isLand, isPlaneswalker, isSorcery, power } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { abilityByKey } from "../events.ts";
import { addCounters, createToken, destroy, dealDamage, drawCards, gainLife, log, loseLife, moveCard, opponents, payLife, playerName, random, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { isValidTarget, type TargetSpec } from "../targets.ts";
import { alive, choose, convoke, copyTokens, creaturesOf, make, modalSpell, self, spell, targetCard, targetOptions, targetSpellItem } from "./lib/index.ts";
import { changeTarget, chosenTargets, itemSpecs, karoo, legalTargets, manifestDread } from "./lib/index.ts";

// ───────────────────────── Jetons ─────────────────────────

const SAPROLING = tokenDef("Saproling", "Token Creature — Saproling", 1, 1, ["G"]);
const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const FAERIE_ROGUE = tokenDef("Faerie Rogue", "Token Creature — Faerie Rogue", 1, 1, ["B"], ["Flying"]);
const FAERIE = tokenDef("Faerie", "Token Creature — Faerie", 1, 1, ["U", "B"], ["Flying"]);
const WIZARD = tokenDef("Wizard", "Token Creature — Wizard", 0, 1, ["B"], [], "Whenever you cast a noncreature spell, this token deals 1 damage to each opponent.");
const SQUIRREL = tokenDef("Squirrel", "Token Creature — Squirrel", 1, 1, ["G"]);
const SPIDER = tokenDef("Spider", "Token Creature — Spider", 1, 2, ["G"], ["Reach"]);
const DRYAD = tokenDef("Forest Dryad", "Token Land Creature — Forest Dryad", 1, 1, ["G"]);
const BEAST = tokenDef("Phyrexian Beast", "Token Creature — Phyrexian Beast", 4, 4, ["G"]);
const PEST = tokenDef("Pest", "Token Creature — Pest", 1, 1, ["B", "G"], [], "When this creature dies, you gain 1 life.");
const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this creature: Add {C}.");

/** Sort non-créature lancé par le contrôleur de `me`. */
const youCastNoncreature = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return e.player === me.controller && !!s && s.zone === "stack" && !isCreature(cardData(db, s));
};

defineCard("Wizard", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : 1 blessure à chaque adversaire",
      event: "cast",
      condition: youCastNoncreature,
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
      },
    },
  ],
});
defineCard("Faerie Rogue", { complete: true });
defineCard("Faerie", { complete: true });
defineCard("Saproling", { complete: true });
defineCard("Zombie", { complete: true });
defineCard("Squirrel", { complete: true });
defineCard("Spider", { complete: true });
defineCard("Phyrexian Beast", { complete: true });
// « Land Creature — Forest Dryad » : un type de terrain Forêt donne « {T} : ajoute {G} » (géré par le moteur).
defineCard("Forest Dryad", { complete: true });

// ───────────────────────── Witherbloom ─────────────────────────

const creatureCount = (db: CardDb, state: GameState, p: number) => creaturesOf(db, state, p).length;

defineCard("Witherbloom, the Balancer", {
  complete: true,
  selfReduction: (db, state, player) => creatureCount(db, state, player),
  costReductions: [
    {
      label: "Tes éphémères et rituels ont l'affinité pour les créatures",
      amount: (db, state, me, s) => {
        const card = cardData(db, s);
        // Seuls les sorts du contrôleur passent ici (costReduction) : une carte d'un adversaire lancée par Outrageous Robbery compte aussi.
        return isInstant(card) || isSorcery(card) ? creatureCount(db, state, me.controller) : 0;
      },
    },
  ],
});

// ───────────────────────── Jetons : sorts simples ─────────────────────────

spell(
  "Army of the Damned",
  {
    targets: [],
    summary: "Crée treize Zombies 2/2 noirs engagés. Flashback {7}{B}{B}{B}.",
    alt: [{ key: "flashback", label: "Flashback {7}{B}{B}{B} (depuis le cimetière)", cost: "{7}{B}{B}{B}", targets: [], fromGraveyard: true }],
    resolve: ({ state, controller }) => tapped(state, make(state, controller, ZOMBIE, 13)),
  },
);
const tapped = (state: GameState, iids: string[]) => {
  for (const i of iids) if (state.cards[i]) state.cards[i].tapped = true;
};

spell("Saproling Migration", {
  targets: [],
  summary: "Crée deux Saprolings 1/1 verts (quatre si le sort a été kické). Kicker {4}.",
  alt: [{ key: "kicked", label: "Avec kicker {4}", cost: "{5}{G}", targets: [] }],
  resolve: ({ state, controller, item }) => make(state, controller, SAPROLING, item.iid && state.cards[item.iid]?.castMode === "kicked" ? 4 : 2),
});

spell("Saproling Symbiosis", {
  targets: [],
  summary: "Crée un Saproling 1/1 vert par créature que tu contrôles. Tu peux le lancer avec le flash en payant {2} de plus.",
  alt: [{ key: "flash", label: "Avec flash : payer {2} de plus", cost: "{5}{G}", targets: [], instant: true }],
  resolve: ({ db, state, controller }) => make(state, controller, SAPROLING, creatureCount(db, state, controller)),
});

defineCard("Sprout Swarm", {
  complete: true,
  activated: [convoke],
  spell: {
    targets: [],
    summary: "Convocation. Rachat {3}. Crée un Saproling 1/1 vert.",
    alt: [{ key: "buyback", label: "Avec rachat {3}", cost: "{4}{G}", targets: [] }],
    resolve: ({ state, controller, item }) => {
      make(state, controller, SAPROLING, 1);
      if (item.iid && state.cards[item.iid]?.castMode === "buyback" && state.cards[item.iid].zone === "stack") {
        moveCard(state, item.iid, "hand");
        log(state, "Sprout Swarm retourne dans la main de son propriétaire (rachat).");
      }
    },
  },
});

defineCard("Scatter the Seeds", {
  complete: true,
  activated: [convoke],
  spell: { targets: [], summary: "Convocation. Crée trois Saprolings 1/1 verts.", resolve: ({ state, controller }) => void make(state, controller, SAPROLING, 3) },
});

spell("Fungal Sprouting", {
  targets: [],
  summary: "Crée un Saproling 1/1 vert par point de la plus grande force parmi tes créatures.",
  resolve: ({ db, state, controller }) => make(state, controller, SAPROLING, Math.max(0, ...creaturesOf(db, state, controller).map((i) => power(db, state, i)))),
});

spell("Growth Spasm", {
  targets: [],
  summary: "Cherche un terrain de base (engagé), puis crée un Rejeton d'Eldrazi 0/1.",
  resolve: ({ db, state, controller }) => {
    searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Growth Spasm : choisis un terrain de base (il arrive engagé).", then: { key: "growthSpasm", data: {} } });
  },
});
defineChoice("growthSpasm", (_db, state, player) => void make(state, player, SPAWN, 1));

spell("Awaken the Woods", {
  targets: [],
  summary: "Crée X Dryades de la forêt 1/1 vertes (créatures-terrains).",
  resolve: ({ state, controller, x }) => void make(state, controller, DRYAD, x),
});

// ───────────────────────── Enchantements et créatures à jetons ─────────────────────────

const upkeepYou = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;

defineCard("Bitterblossom", {
  complete: true,
  triggered: [
    {
      label: "Entretien : tu perds 1 PV et tu crées un Voleur féerique 1/1 noir avec le vol",
      event: "upkeep",
      condition: upkeepYou,
      resolve: ({ state, controller }) => {
        loseLife(state, controller, 1);
        make(state, controller, FAERIE_ROGUE, 1);
      },
    },
  ],
});

defineCard("Bitterbloom Bearer", {
  complete: true,
  triggered: [
    {
      label: "Entretien : tu perds 1 PV et tu crées un Féerique 1/1 bleu et noir avec le vol",
      event: "upkeep",
      condition: upkeepYou,
      resolve: ({ state, controller }) => {
        loseLife(state, controller, 1);
        make(state, controller, FAERIE, 1);
      },
    },
  ],
});

defineCard("Brightcap Badger // Fungus Frolic", {
  complete: true,
  statics: [
    {
      label: "Chaque Champignon et chaque Saproling que tu contrôles a « {T} : ajoute {G} »",
      appliesTo: (db, s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && (hasCreatureType(db, s, o, "Fungus") || hasCreatureType(db, s, o, "Saproling")),
      manaColor: "G",
    },
  ],
  spell: {
    targets: [],
    summary: "Créature 3/4. Fungus Frolic {2}{G} (éphémère, aventure) : crée deux Saprolings 1/1 verts.",
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Fungus Frolic {2}{G}",
        cost: "{2}{G}",
        instant: true,
        targets: [],
        resolve: ({ state, controller }) => void make(state, controller, SAPROLING, 2),
      },
    ],
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Début de ton étape de fin : crée un Saproling 1/1 vert",
      event: "endStep",
      condition: upkeepYou,
      resolve: ({ state, controller }) => void make(state, controller, SAPROLING, 1),
    },
  ],
});

// ───────────────────────── Sorcières, Magiciens ─────────────────────────

const WIZARD_PUMP = (state: GameState, db: CardDb, controller: number) => {
  for (const c of creaturesOf(db, state, controller)) {
    if (!hasCreatureType(db, state, c, "Wizard")) continue; // changelins compris (Springleaf Parade)
    c.grants.push("Lifelink");
    c.boost[0] += 1;
  }
};

spell("Circle of Power", {
  targets: [],
  summary: "Tu piocheras deux cartes et tu perds 2 PV. Crée un Magicien 0/1 noir. Tes Magiciens ont +1/+0 et le lien de vie jusqu'à la fin du tour.",
  resolve: ({ db, state, controller }) => {
    drawCards(state, controller, 2);
    loseLife(state, controller, 2);
    make(state, controller, WIZARD, 1);
    WIZARD_PUMP(state, db, controller);
  },
});

spell("Cornered by Black Mages", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "L'adversaire ciblé sacrifie une créature de son choix. Crée un Magicien 0/1 noir.",
  resolve: ({ db, state, controller, targets }) => {
    const t = targets[0];
    if (t?.kind === "player") {
      const options = creaturesOf(db, state, t.player).map((i) => i.iid);
      choose(state, t.player, "Cornered by Black Mages : choisis une créature à sacrifier.", options, 1, 1, "sacrificeChosen");
    }
    make(state, controller, WIZARD, 1);
  },
});

defineCard("Sedgemoor Witch", {
  complete: true, // Menace et Ward—Paie 3 PV : lus dans le texte de la carte
  triggered: [
    magecraft(),
    magecraft("spellCopied"),
  ],
});
function magecraft(event: "cast" | "spellCopied" = "cast"): TriggeredAbility {
  return {
    label: "Magie : tu lances ou copies un éphémère ou un rituel : crée un Peste 1/1 noir et vert",
    event,
    condition: (db, state, me, e) => {
      if (event === "cast") {
        const s = e.iid ? state.cards[e.iid] : undefined;
        if (e.player !== me.controller || !s || s.zone !== "stack") return false;
        const card = cardData(db, s);
        return isInstant(card) || isSorcery(card);
      }
      return e.player === me.controller;
    },
    resolve: ({ state, controller }) => void make(state, controller, PEST, 1),
  };
}

// ───────────────────────── Sacrifices ─────────────────────────

spell("Tend the Pests", {
  targets: [],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifie une créature. Crée X Pestes 1/1 noires et vertes, X étant la force de la créature sacrifiée.",
  resolve: ({ state, controller, item }) => {
    const n = ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0;
    make(state, controller, PEST, Math.max(0, n));
  },
});

spell("Necrotic Hex", {
  targets: [],
  summary: "Chaque joueur sacrifie six créatures de son choix. Tu crées six Zombies 2/2 noirs engagés.",
  resolve: ({ db, state, controller }) => {
    // Les Zombies arrivent une fois les sacrifices faits (ils ne peuvent pas être sacrifiés) : le dernier choix les crée.
    eachPlayerSacrifices(db, state, 6, "Necrotic Hex : choisis six créatures à sacrifier.", { key: "hexZombies", controller, data: {} });
  },
});
defineChoice("hexZombies", (_db, state, player) => tapped(state, make(state, player, ZOMBIE, 6)));

/**
 * Chaque joueur sacrifie n créatures de son choix, puis la suite (`then`) s'applique une fois tous les sacrifices faits
 * (tout de suite si personne n'a de créature).
 */
function eachPlayerSacrifices(db: CardDb, state: GameState, n: number, prompt: string, then: { key: string; controller: number; data: Record<string, unknown> }) {
  const who = state.players.filter((p) => !p.lost && creaturesOf(db, state, p.id).length > 0);
  if (!who.length) {
    abilityThen(db, state, then);
    return;
  }
  who.forEach((p, k) => {
    const options = creaturesOf(db, state, p.id).map((i) => i.iid);
    choose(state, p.id, prompt, options, n, n, "witherSacrifice", k === who.length - 1 ? { then } : {});
  });
}
const abilityThen = (db: CardDb, state: GameState, then: { key: string; controller: number; data: Record<string, unknown> }) =>
  choiceHandler(then.key)?.(db, state, then.controller, {}, then.data);
defineChoice("witherSacrifice", (db, state, _p, answer, data) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
  const then = data.then as { key: string; controller: number; data: Record<string, unknown> } | undefined;
  if (then) abilityThen(db, state, then);
});

spell("Ezuri's Predation", {
  targets: [],
  summary: "Pour chaque créature adverse, crée une Bête phyrexiane 4/4 verte ; chacune combat une de ces créatures différente.",
  resolve: ({ db, state, controller }) => {
    const victims = opponents(state, controller).flatMap((o) => creaturesOf(db, state, o).map((i) => i.iid));
    const beasts = make(state, controller, BEAST, victims.length);
    pairFights(db, state, controller, beasts, victims);
  },
});
function pairFights(db: CardDb, state: GameState, controller: number, beasts: string[], victims: string[]) {
  const beast = beasts[0];
  if (!beast || !victims.length) return;
  choose(state, controller, "Ezuri's Predation : quelle créature adverse cette Bête phyrexienne combat-elle ?", victims, 1, 1, "ezuriFight", { beast, rest: beasts.slice(1), victims });
  void db;
}
defineChoice("ezuriFight", (db, state, player, answer, data) => {
  const victim = answer.iids?.[0];
  const beast = data.beast as string;
  const victims = (data.victims as string[]).filter((v) => v !== victim);
  if (victim && alive(state, beast) && alive(state, victim)) fightPair(db, state, beast, victim);
  pairFights(db, state, player, data.rest as string[], victims);
});
function fightPair(db: CardDb, state: GameState, a: string, b: string) {
  const x = state.cards[a];
  const y = state.cards[b];
  dealDamage(state, db, x, { kind: "card", iid: b }, power(db, state, x));
  dealDamage(state, db, y, { kind: "card", iid: a }, power(db, state, y));
}

spell("In Garruk's Wake", {
  targets: [],
  summary: "Détruit toutes les créatures et tous les planeswalkers que tu ne contrôles pas.",
  resolve: ({ db, state, controller }) => {
    for (const i of [...state.battlefield]) {
      const c = state.cards[i];
      if (!c || c.controller === controller) continue;
      const card = cardData(db, c);
      if (isCreature(card) || isPlaneswalker(card)) destroy(state, db, i);
    }
  },
});

const DREGS = chosenTargets({ key: "dregsDestroy", name: "Dregs of Sorrow", spec: { kind: "creature", label: "Cible : une créature non noire", where: (st, d, i) => !cardData(d, st.cards[i]).colors.includes("B") }, count: (x) => ({ min: x, max: x }), label: (x) => `${x} créature(s) non noire(s) à détruire` });
spell("Dregs of Sorrow", {
  targets: [],
  ...DREGS,
  summary: "Détruit X créatures non noires ciblées. Tu pioches X cartes.",
  resolve: ({ db, state, controller, x, item }) => {
    for (const iid of legalTargets(db, state, controller, item, DREGS.anyTargets)) if (alive(state, iid)) destroy(state, db, iid);
    drawCards(state, controller, x);
  },
});

spell("Damnable Pact", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Un joueur pioche X cartes et perd X PV.",
  resolve: ({ state, targets, x }) => {
    const t = targets[0];
    if (t?.kind !== "player") return;
    drawCards(state, t.player, x);
    loseLife(state, t.player, x);
  },
});

spell("Minions' Murmurs", {
  targets: [],
  summary: "Tu pioches X cartes et tu perds X PV, X étant le nombre de créatures que tu contrôles.",
  resolve: ({ db, state, controller }) => {
    const n = creatureCount(db, state, controller);
    drawCards(state, controller, n);
    loseLife(state, controller, n);
  },
});

spell("Imp's Mischief", {
  targets: [
    {
      kind: "spell",
      label: "Cible : un sort à une seule cible",
      where: (state, db, iid) => {
        const item = state.stack.find((s) => s.iid === iid);
        return !!item && item.targets.length === 1 && itemSpecs(db, state, item).length === 1;
      },
    },
  ],
  summary: "Change la cible d'un sort à une seule cible. Tu perds des PV égaux à sa valeur de mana.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (!item) return;
    const card = item.iid && state.cards[item.iid] ? cardData(db, state.cards[item.iid]) : null;
    if (item.targets.length !== 1) return;
    changeTarget(db, state, controller, item);
    // Valeur de mana du sort sur la pile : X compris.
    if (card) loseLife(state, controller, card.cmc + item.x * (card.manaCost.match(/\{X\}/g)?.length ?? 0));
  },
});

// ───────────────────────── Sorts à modes ─────────────────────────

const loyaltyItem = (db: CardDb, state: GameState, it: StackItem) => {
  if (!it.ability || !it.source) return false;
  const ab = abilityByKey(db, state, it.ability, it.source);
  return !!ab && "cost" in ab && ab.cost.loyalty !== undefined;
};

spell(
  "Verdant Command",
  modalSpell({
    cost: "{1}{G}",
    pick: 2,
    instant: true,
    summary: "Choisis deux modes : un joueur crée deux Écureuils 1/1 verts engagés ; contrecarre une capacité de loyauté d'un planeswalker ; exile une carte d'un cimetière ; un joueur gagne 3 PV.",
    modes: [
      {
        name: "deux Écureuils engagés",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ state }, t) => {
          if (t[0]?.kind === "player") tapped(state, make(state, t[0].player, SQUIRREL, 2));
        },
      },
      {
        name: "contrecarrer une capacité de loyauté",
        targets: [
          {
            kind: "permanent",
            label: "Cible : un planeswalker dont une capacité de loyauté est sur la pile",
            where: (state, db, iid) => state.stack.some((it) => it.source === iid && loyaltyItem(db, state, it)),
          },
        ],
        run: ({ db, state }, t) => {
          const iid = targetCard(t[0]);
          const idx = state.stack.map((it, k) => ({ it, k })).reverse().find(({ it }) => it.source === iid && loyaltyItem(db, state, it))?.k;
          if (idx === undefined) return;
          const [gone] = state.stack.splice(idx, 1);
          log(state, `La capacité de loyauté de ${gone.name} est contrecarrée.`);
        },
      },
      {
        name: "exiler une carte d'un cimetière",
        targets: [{ kind: "graveyardCard", label: "Cible : une carte dans un cimetière" }],
        run: ({ state }, t) => {
          const c = (state.cards[targetCard(t[0]) ?? ""] as CardInstance | undefined);
          if (c && c.zone === "graveyard") moveCard(state, c.iid, "exile");
        },
      },
      {
        name: "gagner 3 PV",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ state }, t) => {
          if (t[0]?.kind === "player") gainLife(state, t[0].player, 3);
        },
      },
    ],
  }),
);

spell(
  "Rootcast Apprenticeship",
  modalSpell({
    cost: "{3}{G}",
    pick: 3,
    repeat: true,
    summary: "Choisis trois modes (le même plusieurs fois possible) : deux marqueurs +1/+1 sur une créature ; copie d'un de tes jetons ; un joueur crée un Écureuil 1/1 vert ; un adversaire sacrifie un artefact non-jeton.",
    modes: [
      {
        name: "deux marqueurs +1/+1",
        targets: [{ kind: "creature", label: "Cible : une créature" }],
        run: ({ state }, t) => {
          const c = alive(state, targetCard(t[0]));
          if (c) addCounters(state, c.iid, "+1/+1", 2);
        },
      },
      {
        name: "copie d'un jeton",
        targets: [{ kind: "permanentYouControl", label: "Cible : un jeton que tu contrôles", where: (state, _db, iid) => !!state.cards[iid]?.isToken }],
        run: ({ db, state, controller }, t) => {
          const c = alive(state, targetCard(t[0]));
          if (c) copyTokens(db, state, controller, c, 1);
        },
      },
      {
        name: "un Écureuil",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ state }, t) => {
          if (t[0]?.kind === "player") make(state, t[0].player, SQUIRREL, 1);
        },
      },
      {
        name: "un adversaire sacrifie un artefact non-jeton",
        targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
        run: ({ db, state }, t) => {
          if (t[0]?.kind !== "player") return;
          const options = battlefieldOf(state, t[0].player).filter((i) => !i.isToken && isArtifact(cardData(db, i))).map((i) => i.iid);
          choose(state, t[0].player, "Rootcast Apprenticeship : choisis un artefact non-jeton à sacrifier.", options, 1, 1, "sacrificeChosen");
        },
      },
    ],
  }),
);

/** Dance of the Tumbleweeds : « spree » ({1} : terrain ; {3} : Élémentaire X/X). */
const danceMode = (state: GameState, item: StackItem) => (item.iid ? state.cards[item.iid]?.castMode : undefined);
spell(
  "Dance of the Tumbleweeds",
  modalSpell({
    cost: "{1}{G}",
    pick: "any",
    combos: [[0], [1], [0, 1]],
    costOf: (combo) => ({ "0": "{2}{G}", "1": "{4}{G}", "0,1": "{5}{G}" })[combo.join(",")] ?? null,
    summary: "Spree : {1} — cherche un terrain de base ou un Désert et mets-le en jeu ; {3} — crée un Élémentaire vert X/X, X étant le nombre de terrains que tu contrôles.",
    modes: [
      {
        name: "chercher un terrain",
        targets: [],
        run: ({ db, state, controller, item }) => {
          const both = danceMode(state, item) === "modes2";
          searchLibrary(db, state, controller, (c) => isLand(c) && (c.typeLine.includes("Basic") || c.typeLine.includes("Desert")), {
            to: "battlefield",
            prompt: "Dance of the Tumbleweeds : choisis un terrain de base ou un Désert.",
            ...(both ? { then: { key: "danceToken", data: {} } } : {}),
          });
        },
      },
      {
        name: "Élémentaire X/X",
        targets: [],
        run: ({ db, state, controller, item }) => {
          if (danceMode(state, item) !== "modes2") danceElemental(db, state, controller);
        },
      },
    ],
  }),
);
function danceElemental(db: CardDb, state: GameState, controller: number) {
  const x = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
  make(state, controller, tokenDef("Elemental", "Token Creature — Elemental", x, x, ["G"]), 1);
}
defineChoice("danceToken", (db, state, player) => danceElemental(db, state, player));

// ───────────────────────── Sorts avec {X} ─────────────────────────

spell("Empty the Pits", { targets: [], delve: true, summary: "Delve (chaque carte exilée de ton cimetière paie {1}). Crée X Zombies 2/2 noirs engagés.", resolve: ({ state, controller, x }) => tapped(state, make(state, controller, ZOMBIE, x)) });

spell("Open the Way", {
  targets: [],
  maxX: (state) => state.players.filter((p) => !p.lost).length,
  summary: "X ne peut pas dépasser le nombre de joueurs. Révèle des cartes jusqu'à X terrains : ils arrivent engagés, le reste va sous la bibliothèque dans un ordre aléatoire.",
  resolve: ({ db, state, controller, x }) => {
    const p = state.players[controller];
    const revealed: string[] = [];
    const lands: string[] = [];
    while (lands.length < x && p.library.length) {
      const iid = p.library.shift()!;
      revealed.push(iid);
      if (isLand(cardData(db, state.cards[iid]))) lands.push(iid);
    }
    log(state, `${playerName(state, controller)} révèle ${revealed.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    for (const iid of lands) {
      moveCard(state, iid, "battlefield");
      if (state.cards[iid]?.zone === "battlefield") state.cards[iid].tapped = true;
    }
    bottomRandom(state, controller, revealed.filter((i) => !lands.includes(i)));
  },
});
function bottomRandom(state: GameState, player: number, iids: string[]) {
  const rest = [...iids];
  shuffle(state, rest);
  for (const iid of rest) {
    const lib = state.players[player].library;
    const at = lib.indexOf(iid);
    if (at >= 0) lib.splice(at, 1);
    lib.push(iid);
    if (state.cards[iid]) state.cards[iid].zone = "library";
  }
}

spell("Animist's Awakening", {
  targets: [],
  summary: "Révèle les X cartes du dessus : les terrains arrivent engagés, le reste va sous la bibliothèque. Maîtrise des sorts : avec au moins deux éphémères et/ou rituels dans ton cimetière, dégage ces terrains.",
  resolve: ({ db, state, controller, x }) => {
    const p = state.players[controller];
    const top = p.library.slice(0, x);
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    const lands = top.filter((i) => isLand(cardData(db, state.cards[i])));
    const mastery = p.graveyard.filter((i) => { const c = cardData(db, state.cards[i]); return isInstant(c) || isSorcery(c); }).length >= 2;
    for (const iid of lands) {
      moveCard(state, iid, "battlefield");
      if (state.cards[iid]?.zone === "battlefield") state.cards[iid].tapped = !mastery;
    }
    bottomRandom(state, controller, top.filter((i) => !lands.includes(i)));
  },
});

spell("Traverse the Outlands", {
  targets: [],
  summary: "Cherche jusqu'à X terrains de base, X étant la plus grande force parmi tes créatures : ils arrivent engagés.",
  resolve: ({ db, state, controller }) => {
    const x = Math.max(0, ...creaturesOf(db, state, controller).map((i) => power(db, state, i)));
    searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, max: x, prompt: `Traverse the Outlands : choisis jusqu'à ${x} terrain(s) de base (ils arrivent engagés).` });
  },
});

spell("Valgavoth's Onslaught", {
  targets: [],
  summary: "Manifeste X fois (manifestation de l'effroi), puis mets X marqueurs +1/+1 sur chacune de ces créatures.",
  resolve: ({ state, controller, x }) => manifestDread(state, controller, { times: x, counters: x }),
});

const DREAMS = chosenTargets({ key: "wildestDreams", name: "Wildest Dreams", spec: { kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" }, count: (x) => ({ min: x, max: x }), label: (x) => `${x} carte(s) de ton cimetière à renvoyer dans ta main` });
spell("Wildest Dreams", {
  targets: [],
  ...DREAMS,
  summary: "Renvoie X cartes ciblées de ton cimetière dans ta main. Exile Wildest Dreams.",
  resolve: ({ db, state, controller, item }) => {
    // Les cartes ciblées encore dans le cimetière reviennent ; le sort s'exile lui-même ensuite.
    for (const iid of legalTargets(db, state, controller, item, DREAMS.anyTargets)) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});

// La créature qui inflige les blessures (la première cible) et les X cibles sont choisies au lancement.
const KICK_TARGET: TargetSpec = { kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" };
const KICK = chosenTargets({
  key: "wheelKick",
  name: "Spinning Wheel Kick",
  spec: KICK_TARGET,
  lead: { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
  count: (x) => ({ min: x, max: x }),
  label: (x) => `${x} créature(s) et/ou planeswalker(s) qui subiront des blessures`,
});
spell("Spinning Wheel Kick", {
  targets: [],
  ...KICK,
  summary: "La créature ciblée que tu contrôles inflige à chacune de X créatures et/ou planeswalkers ciblés des blessures égales à sa force.",
  resolve: ({ db, state, controller, item }) => {
    const [first, ...rest] = item.targets;
    const src = first?.kind === "card" && isValidTarget(state, db, { kind: "creatureYouControl", label: "" }, first, controller, item.iid) ? alive(state, first.iid) : undefined;
    if (!src) return;
    const n = power(db, state, src);
    for (const t of rest) if (t.kind === "card" && isValidTarget(state, db, KICK_TARGET, t, controller, item.iid) && alive(state, t.iid)) dealDamage(state, db, src, { kind: "card", iid: t.iid }, n);
  },
});

spell("Outrageous Robbery", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "L'adversaire exile les X cartes du dessus de sa bibliothèque face cachée. Tu peux les regarder et les jouer tant qu'elles restent exilées ; tu peux dépenser du mana comme s'il était de n'importe quel type pour les lancer.",
  resolve: ({ state, controller, targets, x }) => {
    const t = targets[0];
    if (t?.kind !== "player") return;
    const top = state.players[t.player].library.slice(0, x);
    for (const iid of top) {
      moveCard(state, iid, "exile");
      if (state.cards[iid]?.zone === "exile") state.cards[iid].playable = { player: controller, anyMana: true };
    }
    log(state, `${playerName(state, t.player)} exile ${top.length} carte(s) du dessus de sa bibliothèque face cachée ; ${playerName(state, controller)} peut les jouer.`);
  },
});

const darkSalvationEffect = (db: CardDb, state: GameState, controller: number, x: number, targets: { kind: string; player?: number; iid?: string }[], item: StackItem) => {
  const t = targets[0];
  if (t?.kind !== "player" || t.player === undefined) return;
  make(state, t.player, ZOMBIE, x);
  const victim = targets[1]?.kind === "card" ? alive(state, targets[1].iid) : null;
  if (victim) {
    const zombies = battlefieldOf(state, t.player).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Zombie")).length;
    victim.boost = [victim.boost[0] - zombies, victim.boost[1] - zombies];
    log(state, `${victim.name} reçoit -${zombies}/-${zombies} jusqu'à la fin du tour.`);
  }
  void controller;
  void item;
};
spell("Dark Salvation", {
  targets: [
    { kind: "player", label: "Cible : un joueur (il crée les Zombies)" },
    { kind: "creature", label: "Cible : une créature" },
  ],
  summary: "Un joueur crée X Zombies 2/2 noirs, puis jusqu'à une créature ciblée reçoit -1/-1 par Zombie qu'il contrôle.",
  alt: [{ key: "noCreature", label: "Sans créature ciblée", cost: "{X}{X}{B}", targets: [{ kind: "player", label: "Cible : un joueur (il crée les Zombies)" }] }],
  resolve: ({ db, state, controller, targets, x, item }) => darkSalvationEffect(db, state, controller, x, targets, item),
});

spell("Season of Loss", seasonOfLoss());
function seasonOfLoss(): SpellScript {
  const costs = [1, 2, 3];
  const combos: number[][] = [];
  const rec = (start: number, acc: number[], total: number) => {
    if (acc.length) combos.push([...acc]);
    for (let m = start; m < 3; m++) if (total + costs[m] <= 5) rec(m, [...acc, m], total + costs[m]);
  };
  rec(0, [], 0);
  combos.sort((a, b) => a.length - b.length || a.join().localeCompare(b.join()));
  const base = modalSpell({
    cost: "{3}{B}{B}",
    pick: 1,
    repeat: true,
    combos,
    summary: "Choisis jusqu'à cinq {P} de modes (le même plusieurs fois possible) : {P} chaque joueur sacrifie une créature ; {P}{P} tu pioches une carte par créature morte sous ton contrôle ce tour ; {P}{P}{P} chaque adversaire perd X PV, X étant le nombre de cartes de créature dans ton cimetière.",
    modes: [
      { name: "{P} chaque joueur sacrifie une créature", targets: [], run: () => undefined },
      { name: "{P}{P} piocher par créature morte", targets: [], run: () => undefined },
      { name: "{P}{P}{P} chaque adversaire perd X PV", targets: [], run: () => undefined },
    ],
  });
  // Les modes s'appliquent dans l'ordre : la pioche et la perte de PV attendent la fin des sacrifices choisis avant elles.
  return {
    ...base,
    resolve: ({ db, state, controller }) => seasonRun(db, state, controller, combos[0]),
    alt: (base.alt ?? []).map((a, k) => ({ ...a, resolve: ({ db, state, controller }) => seasonRun(db, state, controller, combos[k + 1]) })),
  };
}
function seasonRun(db: CardDb, state: GameState, controller: number, modes: number[]) {
  for (let k = 0; k < modes.length; k++) {
    const m = modes[k];
    if (m === 0) {
      eachPlayerSacrifices(db, state, 1, "Season of Loss : choisis une créature à sacrifier.", { key: "seasonRest", controller, data: { modes: modes.slice(k + 1) } });
      return;
    }
    if (m === 1) {
      // Les morts des sacrifices qui viennent d'avoir lieu ne sont pas encore comptées (événements pas encore traités).
      const d = state.players[controller].creaturesDied;
      const fresh = state.events.filter((e) => e.kind === "dies" && e.snapshot && e.snapshot.controller === controller && isCreature(cardData(db, e.snapshot))).length;
      drawCards(state, controller, (d?.turn === state.turn ? d.n : 0) + fresh);
    } else {
      const x = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i]))).length;
      for (const o of opponents(state, controller)) loseLife(state, o, x);
    }
  }
}
defineChoice("seasonRest", (db, state, player, _answer, data) => {
  const modes = data.modes as number[];
  if (modes.length) seasonRun(db, state, player, modes);
});

spell("Arachnogenesis", {
  targets: [],
  summary: "Crée X Araignées 1/2 vertes avec la portée, X étant le nombre de créatures qui t'attaquent. Prévient toutes les blessures de combat infligées ce tour par les créatures non-Araignées.",
  resolve: ({ state, controller }) => {
    const n = (state.combat?.attacks ?? []).filter((a) => a.defender === controller && !a.planeswalker).length;
    make(state, controller, SPIDER, n);
    state.fogNonSpider = state.turn;
    log(state, "Les blessures de combat des créatures non-Araignées sont prévenues ce tour.");
  },
});

// ───────────────────────── Créatures ─────────────────────────

const isBlack = (db: CardDb, o: CardInstance) => cardData(db, o).colors.includes("B");
const isCreatureInst = (db: CardDb, _s: GameState, i: CardInstance) => isCreature(cardData(db, i));

defineCard("Ayara, First of Locthwain", {
  complete: true,
  triggered: [
    {
      label: "Ayara ou une autre créature noire que tu contrôles arrive : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o)) && isBlack(db, o);
      },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
        gainLife(state, controller, 1);
      },
    },
  ],
  activated: [
    {
      label: "{T}, sacrifie une autre créature noire : pioche une carte",
      cost: { tap: true, sacrifice: { n: 1, label: "une autre créature noire", filter: (db, _s, inst, src) => inst.iid !== src?.iid && isCreature(cardData(db, inst)) && isBlack(db, inst) } },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Dina, Essence Brewer", {
  complete: true,
  triggered: [
    {
      label: "Tu sacrifies une créature : pioche une carte (une fois par tour)",
      event: "sacrificed",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.snapshot || !isCreature(cardData(db, e.snapshot))) return false;
        if (me.activations[`dina${state.turn}`]) return false;
        me.activations[`dina${state.turn}`] = 1;
        return true;
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{2}, {T}, sacrifie une autre créature : gagne X PV et mets X marqueurs +1/+1 sur une créature que tu contrôles (X = sa force)",
      cost: { mana: "{2}", tap: true, sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, inst, src) => inst.iid !== src?.iid && isCreature(cardData(db, inst)) } },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, targets, item }) => {
        const x = Math.max(0, ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0);
        gainLife(state, controller, x);
        const t = alive(state, targetCard(targets[0]));
        if (t && x > 0) addCounters(state, t.iid, "+1/+1", x);
      },
    },
  ],
});

/** Mana de n'importe quelle couleur ajouté à la réserve (choix de la couleur). */
function anyColorMana(state: GameState, player: number, who: string) {
  ask(state, { kind: "chooseMode", player, prompt: `${who} : quelle couleur de mana ?`, modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "witherAnyMana", data: {} });
}
defineChoice("witherAnyMana", (_db, state, player, answer) => {
  const color = (["W", "U", "B", "R", "G"] as const)[answer.mode ?? 0];
  state.players[player].manaPool[color]++;
  log(state, `${playerName(state, player)} ajoute {${color}}.`);
});

defineCard("Deathrite Shaman", {
  complete: true,
  activated: [
    {
      label: "{T} : exile un terrain d'un cimetière, ajoute un mana de n'importe quelle couleur",
      cost: { tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de terrain dans un cimetière", where: (state, db, iid) => isLand(cardData(db, state.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const c = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
        if (c?.zone === "graveyard") moveCard(state, c.iid, "exile");
        anyColorMana(state, controller, "Deathrite Shaman");
      },
    },
    {
      label: "{B}, {T} : exile un éphémère ou un rituel d'un cimetière ; chaque adversaire perd 2 PV",
      cost: { mana: "{B}", tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : un éphémère ou un rituel dans un cimetière", where: (state, db, iid) => { const c = cardData(db, state.cards[iid]); return isInstant(c) || isSorcery(c); } }],
      resolve: ({ state, controller, targets }) => {
        const c = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
        if (c?.zone === "graveyard") moveCard(state, c.iid, "exile");
        for (const o of opponents(state, controller)) loseLife(state, o, 2);
      },
    },
    {
      label: "{G}, {T} : exile une créature d'un cimetière ; tu gagnes 2 PV",
      cost: { mana: "{G}", tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature dans un cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const c = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
        if (c?.zone === "graveyard") moveCard(state, c.iid, "exile");
        gainLife(state, controller, 2);
      },
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Phyrexian Altar", {
  complete: true,
  activated: [
    {
      label: "Sacrifie une créature : ajoute un mana de n'importe quelle couleur",
      cost: { sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      isMana: true,
      resolve: ({ state, controller }) => anyColorMana(state, controller, "Phyrexian Altar"),
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("High Market", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifie une créature : tu gagnes 1 PV",
      cost: { tap: true, sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});

defineCard("Phyrexian Tower", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifie une créature : ajoute {B}{B}",
      cost: { tap: true, sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.B += 2;
      },
    },
  ],
});

defineCard("Cabal Coffers", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : ajoute {B} pour chaque Marais que tu contrôles",
      cost: { mana: "{2}", tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => hasLandType(db, state, i, "Swamp")).length;
        state.players[controller].manaPool.B += n;
        log(state, `${playerName(state, controller)} ajoute ${n} {B}.`);
      },
    },
  ],
});

defineCard("Bojuka Bog", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile le cimetière d'un joueur",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (const iid of [...state.players[t.player].graveyard]) moveCard(state, iid, "exile");
        log(state, `Le cimetière de ${playerName(state, t.player)} est exilé.`);
      },
    },
  ],
});

defineCard("Undergrowth Stadium", { complete: true, etb: { tapped: true, untappedIf: (_db, state, controller) => opponents(state, controller).length >= 2 } });

defineCard("Field of the Dead", {
  complete: true,
  triggered: [
    {
      label: "Un terrain arrive sous ton contrôle : avec sept terrains de noms différents ou plus, crée un Zombie 2/2 noir",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        if (!o || o.controller !== me.controller || o.zone !== "battlefield" || !isLand(cardData(db, o))) return false;
        return sevenLandNames(db, state, me.controller);
      },
      // « if » : la condition est vérifiée de nouveau à la résolution.
      resolve: ({ db, state, controller }) => {
        if (sevenLandNames(db, state, controller)) make(state, controller, ZOMBIE, 1);
      },
    },
  ],
});

const sevenLandNames = (db: CardDb, state: GameState, p: number) =>
  new Set(battlefieldOf(state, p).filter((i) => isLand(cardData(db, i))).map((i) => cardData(db, i).name)).size >= 7;

/** Station : engager une autre créature pour mettre des marqueurs de charge égaux à sa force. */
const station: ActivatedAbility = {
  label: "Station (engager une autre créature : marqueurs de charge égaux à sa force)",
  cost: { tapCreatures: { n: 1, label: "une autre créature", filter: (db, _s, i, src) => i.iid !== src?.iid && isCreature(cardData(db, i)) } },
  sorcery: true,
  resolve: ({ db, state, source, item }) => {
    const me = alive(state, source?.iid);
    const t = state.cards[(item.data?.costChoices as string[] | undefined)?.[0] ?? ""];
    if (!me || !t) return;
    const n = Math.max(0, power(db, state, t));
    if (n > 0) addCounters(state, me.iid, "charge", n);
    log(state, `${me.name} reçoit ${n} marqueur(s) de charge (${me.counters.charge ?? 0} au total).`);
  },
};
defineCard("Susur Secundi, Void Altar", {
  complete: true,
  activated: [
    station,
    {
      label: "12+ : {1}{B}, {T}, paie 2 PV, sacrifie une créature : pioche des cartes égales à sa force",
      cost: { mana: "{1}{B}", tap: true, life: 2, sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      sorcery: true,
      restriction: (_db, _s, inst) => ((inst.counters.charge ?? 0) >= 12 ? null : "Il faut 12 marqueurs de charge ou plus."),
      resolve: ({ state, controller, item }) => {
        const n = Math.max(0, ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0);
        drawCards(state, controller, n);
      },
    },
  ],
});

defineCard("Valgavoth's Lair", {
  complete: true, // Hexproof, « {T} : mana de la couleur choisie » : lus dans le texte de la carte
  etb: { tapped: true },
  triggered: [
    {
      label: "En arrivant, choisis une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Valgavoth's Lair : quelle couleur ?", modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "lairColor", data: { iid: source?.iid } }),
    },
  ],
});
defineChoice("lairColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (inst) inst.chosenColor = (["W", "U", "B", "R", "G"] as const)[answer.mode ?? 0];
});

// ───────────────────────── Terrains à faces multiples ─────────────────────────

defineCard("Malakir Rebirth // Malakir Mire", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Tu perds 2 PV. Jusqu'à la fin du tour, la créature gagne « Quand cette créature meurt, renvoie-la sur le champ de bataille engagée sous le contrôle de son propriétaire ».",
    resolve: ({ state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      loseLife(state, controller, 2);
      if (t) t.grants.push("ReturnOnDeath");
    },
  },
});

defineCard("Revitalizing Repast // Old-Growth Grove", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Mets un marqueur +1/+1 sur la créature ciblée. Elle gagne l'indestructible jusqu'à la fin du tour.",
    resolve: ({ state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      addCounters(state, t.iid, "+1/+1", 1);
      t.grants.push("Indestructible");
    },
  },
});

defineCard("Tarrian's Journal // The Tomb of Aclazotz", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifie un autre artefact ou une autre créature : pioche une carte (rituel seulement)",
      cost: { tap: true, sacrifice: { n: 1, label: "un autre artefact ou une autre créature", filter: (db, _s, inst, src) => inst.iid !== src?.iid && (isArtifact(cardData(db, inst)) || isCreature(cardData(db, inst))) } },
      sorcery: true,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
    {
      label: "{2}, {T}, défausse ta main : transforme Tarrian's Journal",
      cost: { mana: "{2}", tap: true, discardHand: true },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.transformed) return;
        me.transformed = true;
        log(state, "Tarrian's Journal se transforme en The Tomb of Aclazotz.");
      },
    },
  ],
});
defineCard("The Tomb of Aclazotz", {
  complete: true,
  activated: [
    {
      label: "{T} : tu peux lancer un sort de créature depuis ton cimetière ce tour-ci (il arrive avec un marqueur de finalité, c'est un Vampire en plus)",
      cost: { tap: true },
      resolve: ({ db, state, controller }) => {
        for (const iid of state.players[controller].graveyard) {
          const c = state.cards[iid];
          if (c && isCreature(cardData(db, c))) c.playable = { player: controller, until: state.turn, spellOnly: true, tomb: true };
        }
        log(state, `${playerName(state, controller)} peut lancer un sort de créature depuis son cimetière ce tour-ci.`);
      },
    },
  ],
});

defineCard("Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regarde les quatre cartes du dessus ; tu peux révéler une créature et la mettre en main, le reste va sous la bibliothèque dans l'ordre de ton choix",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.transformed,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        const options = top.filter((i) => isCreature(cardData(db, state.cards[i])));
        ask(state, {
          kind: "choosePermanents",
          player: controller,
          prompt: `Growing Rites of Itlimoc : ${top.map((i) => state.cards[i].name).join(", ")} — tu peux révéler une créature et la mettre dans ta main.`,
          options,
          min: 0,
          max: Math.min(1, options.length),
          key: "ritesLook",
          data: { top },
        });
      },
    },
    {
      label: "Début de ton étape de fin : avec quatre créatures ou plus, transforme-le",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && !me.transformed && creatureCount(db, state, me.controller) >= 4,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.transformed) return;
        me.transformed = true;
        log(state, "Growing Rites of Itlimoc se transforme en Itlimoc, Cradle of the Sun.");
      },
    },
  ],
});
defineChoice("ritesLook", (_db, state, player, answer, data) => {
  const got = answer.iids?.[0];
  if (got && state.cards[got]?.zone === "library") {
    moveCard(state, got, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[got].name} et le met dans sa main.`);
  }
  orderBottom(state, player, (data.top as string[]).filter((i) => i !== got && state.cards[i]?.zone === "library"));
});
/** « Mets le reste au-dessous de ta bibliothèque dans l'ordre de ton choix » : une carte à la fois, la première choisie tout en dessous… en premier. */
function orderBottom(state: GameState, player: number, rest: string[]) {
  if (rest.length <= 1) {
    bottomInOrder(state, player, rest);
    return;
  }
  ask(state, { kind: "choosePermanents", player, prompt: `Growing Rites of Itlimoc : quelle carte mettre au-dessous de ta bibliothèque maintenant ? (${rest.length} restantes ; la dernière choisie sera tout en dessous)`, options: rest, min: 1, max: 1, key: "ritesBottom", data: { rest } });
}
defineChoice("ritesBottom", (_db, state, player, answer, data) => {
  const rest = (data.rest as string[]).filter((i) => state.cards[i]?.zone === "library");
  const pick = answer.iids?.[0] && rest.includes(answer.iids[0]) ? answer.iids[0] : rest[0];
  if (!pick) return;
  bottomInOrder(state, player, [pick]);
  orderBottom(state, player, rest.filter((i) => i !== pick));
});
function bottomInOrder(state: GameState, player: number, iids: string[]) {
  const lib = state.players[player].library;
  for (const iid of iids) {
    const at = lib.indexOf(iid);
    if (at >= 0) lib.splice(at, 1);
    lib.push(iid);
  }
}
defineCard("Itlimoc, Cradle of the Sun", { complete: true }); // « {T} : {G} » et « {T} : {G} par créature » : gérés par le moteur (lands.ts)

defineKeywordAbility("returnOnDeath", {
  label: "Meurt : revient sur le champ de bataille engagée",
  event: "dies",
  condition: () => false,
  resolve: ({ state, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "graveyard") return;
    moveCard(state, c.iid, "battlefield");
    if (state.cards[c.iid]?.zone === "battlefield") state.cards[c.iid].tapped = true;
    log(state, `${c.name} revient sur le champ de bataille engagée.`);
  },
});
karoo("Golgari Rot Farm");

// ───────────────────────── Terrains avec une aventure ─────────────────────────
// La face terrain (« arrive engagé », « {T} : ajoute… ») est gérée par le moteur ; l'aventure se lance depuis la main,
// puis la carte part en exil d'où le terrain pourra être joué.

const HERO = tokenDef("Hero", "Token Creature — Hero", 1, 1, []);
defineCard("Hero", { complete: true });

/** Sort principal d'une carte-terrain : jamais lancé (c'est un terrain), seulement son aventure. */
const landAdventure = (summary: string, alt: NonNullable<SpellScript["alt"]>[number]): SpellScript => ({ targets: [], summary, resolve: () => undefined, alt: [alt] });

defineCard("Zanarkand, Ancient Metropolis // Lasting Fayth", {
  complete: true,
  etb: { tapped: true },
  spell: landAdventure("Terrain (arrive engagé, {T} : {G}). Aventure Lasting Fayth {4}{G}{G} (rituel) : crée un Héros 1/1 incolore, avec un marqueur +1/+1 par terrain que tu contrôles.", {
    key: "adventure",
    adventure: true,
    label: "Aventure : Lasting Fayth {4}{G}{G}",
    cost: "{4}{G}{G}",
    targets: [],
    resolve: ({ db, state, controller }) => {
      const [hero] = make(state, controller, HERO, 1);
      const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
      if (hero && state.cards[hero]?.zone === "battlefield" && lands > 0) addCounters(state, hero, "+1/+1", lands);
    },
  }),
});

defineCard("Midgar, City of Mako // Reactor Raid", {
  complete: true,
  etb: { tapped: true },
  spell: landAdventure("Terrain (arrive engagé, {T} : {B}). Aventure Reactor Raid {2}{B} (rituel) : tu peux sacrifier un artefact ou une créature ; si tu le fais, pioche deux cartes.", {
    key: "adventure",
    adventure: true,
    label: "Aventure : Reactor Raid {2}{B}",
    cost: "{2}{B}",
    targets: [],
    resolve: ({ db, state, controller }) => {
      const options = battlefieldOf(state, controller)
        .filter((i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i)))
        .map((i) => i.iid);
      choose(state, controller, "Reactor Raid : sacrifier un artefact ou une créature pour piocher deux cartes ? (facultatif)", options, 0, 1, "reactorRaid");
    },
  }),
});
defineChoice("reactorRaid", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "battlefield") return;
  sacrifice(state, iid);
  if (state.cards[iid]?.zone !== "battlefield") drawCards(state, player, 2);
});
