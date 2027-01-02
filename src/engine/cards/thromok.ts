// Cartes du deck « Thromok the Insatiable » (bracket 3, Archidekt) : dévorement, jetons rouges et verts, sorts de blessures.
// Règles ajoutées au moteur pour ces cartes :
// - ops.ts : « Devour X » (Thromok : chaque créature dévorée donne autant de marqueurs que de créatures dévorées) ;
// - ops.ts / types.ts : fogNonElf (Galadhrim Ambush : seuls les Elfes infligent des blessures de combat) ;
// - game/stack.ts, cardScripts.ts : « blight X » (Soul Immolation, SpellScript.blightX) ;
// - game/turns.ts : la provocation (goad) prend fin au début du prochain tour du joueur qui a provoqué (Disrupt Decorum).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type AltCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { askYesNo, counterItem } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, log, mill, moveCard, opponents, playerName, setResolver, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import { castSpell } from "../game/stack.ts";
import { isValidTarget, possibleTargets, type TargetKind, type TargetSpec } from "../targets.ts";
import type { GameState, StackItem, Target } from "../types.ts";
import { alive, choose, distribute, defineDistribution, equip, filterMana, make, self, spell, targetCard, targetSpellItem } from "./lib/index.ts";

// ───────────────────────── Jetons ─────────────────────────

const SAPROLING = tokenDef("Saproling", "Token Creature — Saproling", 1, 1, ["G"]);
const INSECT_ARTIFACT = tokenDef("Insect", "Token Artifact Creature — Insect", 1, 1, [], ["Flying"], "Flying");
const HORNET_INSECT = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["G"], ["Flying", "Deathtouch"], "Flying, deathtouch");
const MONK = tokenDef("Monk", "Token Creature — Monk", 1, 1, ["W"], ["Prowess"], "Prowess");
const SCION = tokenDef("Eldrazi Scion", "Token Creature — Eldrazi Scion", 1, 1, [], [], "Sacrifice this token: Add {C}.");
const ELF_WARRIOR = tokenDef("Elf Warrior", "Token Creature — Elf Warrior", 1, 1, ["G"]);
const MOLOID = tokenDef("Moloid", "Token Creature — Minion", 1, 1, ["G"], [], "Whenever this token attacks, you may mill a card.");
const ELEMENTAL = tokenDef("Elemental", "Token Creature — Elemental", 1, 1, ["R"]);
const ELEMENTAL_HASTE = tokenDef("Elemental", "Token Creature — Elemental", 1, 1, ["R"], ["Haste"], "Haste");
const RAT = tokenDef("Rat", "Token Creature — Rat", 1, 1, ["B"], [], "This token can't block.");
const OX = tokenDef("Ox", "Token Creature — Ox", 2, 4, ["W"]);

// ───────────────────────── Aides ─────────────────────────

/** Cibles possibles d'un type, réduites aux cartes (pour les « jusqu'à N cibles » choisies à la résolution). */
function targetable(db: CardDb, state: GameState, kind: TargetKind, player: number, source?: string): string[] {
  return possibleTargets(state, db, { kind, label: "" }, player, source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
}
const yourCreatures = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c)));

// ───────────────────────── Commandant et créatures ─────────────────────────

// Devour X : le choix et les marqueurs sont dans ops.ts (étape « arrive ») et cards/pantlaza.ts (choix « devour »).
defineCard("Thromok the Insatiable", { complete: true });

defineCard("Cactusfolk Sureshot", {
  complete: true, // portée et ward {2} lus sur la carte
  triggered: [
    {
      label: "Début du combat de ton tour : les autres créatures de force 4 ou plus gagnent le piétinement et la célérité",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        for (const c of yourCreatures(db, state, controller)) {
          if (c.iid === source?.iid || power(db, state, c) < 4) continue;
          grantUntilEndOfTurn(state, c.iid, "Trample", "Haste");
        }
      },
    },
  ],
});

defineCard("Canoptek Scarab Swarm", {
  complete: true, // vol lu sur la carte
  triggered: [
    {
      label: "Arrive : exiler le cimetière d'un joueur, puis un Insecte volant par artefact ou terrain exilé",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const yard = [...state.players[t.player].graveyard];
        let n = 0;
        for (const iid of yard) {
          const c = cardData(db, state.cards[iid]);
          if (isArtifact(c) || isLand(c)) n++;
          moveCard(state, iid, "exile");
        }
        log(state, `Canoptek Scarab Swarm : le cimetière de ${playerName(state, t.player)} est exilé (${yard.length} carte${yard.length > 1 ? "s" : ""}, dont ${n} artefact${n > 1 ? "s" : ""} ou terrain${n > 1 ? "s" : ""}).`);
        if (n) make(state, controller, INSECT_ARTIFACT, n);
      },
    },
  ],
});

defineCard("Generous Patron", {
  complete: true, // 1/4 lu sur la carte
  triggered: [
    {
      label: "Arrive : soutien 2 (un marqueur +1/+1 sur chacune de jusqu'à deux autres créatures)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const options = targetable(db, state, "creature", controller, source.iid).filter((i) => i !== source.iid);
        if (options.length) choose(state, controller, "Generous Patron : soutien 2, choisis jusqu'à deux autres créatures (un marqueur +1/+1 chacune).", options, 0, 2, "thSupport", { src: source.iid });
      },
    },
    {
      label: "Tu mets des marqueurs sur une créature que tu ne contrôles pas : piocher une carte",
      event: "counters",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && e.controller === me.controller && c.controller !== me.controller && c.zone === "battlefield" && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});
defineChoice("thSupport", (_db, state, player, answer) => {
  // Le joueur qui pose les marqueurs est celui qui contrôle Generous Patron (même sur une créature adverse).
  setResolver(player);
  try {
    for (const iid of answer.iids ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
  } finally {
    setResolver(undefined);
  }
});

defineCard("Hornet Nest", {
  complete: true, // défenseur lu sur la carte
  triggered: [
    {
      label: "Elle subit des blessures : autant d'Insectes 1/1 volants avec le contact mortel",
      event: "damage",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.target === me.iid && (e.amount ?? 0) > 0,
      resolve: ({ state, controller, event }) => void make(state, controller, HORNET_INSECT, event.amount ?? 0),
    },
  ],
});

defineCard("Mole Man, Moloid Master", {
  complete: true,
  statics: [{ label: "Tu peux jouer des terrains depuis ton cimetière", appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)), landFromGraveyard: true }],
  triggered: [
    {
      label: "Un terrain arrive sous ton contrôle : un jeton Minion 1/1 nommé Moloid",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => void make(state, controller, MOLOID),
    },
  ],
});
defineCard("Moloid", {
  complete: true,
  triggered: [
    {
      label: "Ce jeton attaque : tu peux mettre la carte du dessus de ta bibliothèque dans ton cimetière",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Moloid : mettre la carte du dessus de ta bibliothèque dans ton cimetière ?", "thMoloid", {}),
    },
  ],
});
defineChoice("thMoloid", (_db, state, player, answer) => {
  if (answer.yes) mill(state, player, 1);
});

defineCard("Seasoned Pyromancer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : défausser deux cartes, puis piocher deux cartes ; un Élémental 1/1 par carte non-terrain défaussée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const hand = [...state.players[controller].hand];
        const n = Math.min(2, hand.length);
        if (!n) return void drawCards(state, controller, 2);
        choose(state, controller, "Seasoned Pyromancer : défausse deux cartes (puis pioche deux cartes).", hand, n, n, "thPyro");
      },
    },
  ],
  activated: [
    {
      label: "{3}{R}{R}, exiler depuis ton cimetière : deux Élémentaux 1/1 rouges",
      zone: "graveyard",
      cost: { mana: "{3}{R}{R}", exileSelf: true },
      resolve: ({ state, controller }) => void make(state, controller, ELEMENTAL, 2),
    },
  ],
});
defineChoice("thPyro", (db, state, player, answer) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  let nonland = 0;
  for (const iid of chosen) {
    if (!isLand(cardData(db, state.cards[iid]))) nonland++;
    moveCard(state, iid, "graveyard");
  }
  if (chosen.length) log(state, `${playerName(state, player)} se défausse de ${chosen.map((i) => state.cards[i].name).join(", ")}.`);
  drawCards(state, player, 2);
  if (nonland) make(state, player, ELEMENTAL, nonland);
});

defineCard("Simulacrum Shaper", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux chercher un terrain de base et le mettre engagé sur le champ de bataille",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Simulacrum Shaper : choisis un terrain de base (ou aucun)." }),
    },
    {
      label: "Elle meurt : piocher une carte",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Équipement, aura, artefacts, enchantement ─────────────────────────

defineCard("Cori-Steel Cutter", {
  complete: true, // +1/+1, piétinement et célérité de l'équipement : lus sur la carte
  activated: [equip("{1}{R}")],
  triggered: [
    {
      label: "Déferlement : deuxième sort du tour, un Moine 1/1 avec la prouesse ; tu peux y attacher cet équipement",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].spellsCast === 2,
      resolve: ({ state, controller, source }) => {
        const [monk] = make(state, controller, MONK);
        if (monk && source?.zone === "battlefield") askYesNo(state, controller, "Cori-Steel Cutter : attacher cet équipement au Moine ?", "thCoriAttach", { src: source.iid, monk });
      },
    },
  ],
});
defineChoice("thCoriAttach", (_db, state, _p, answer, data) => {
  const src = alive(state, data.src as string);
  const monk = alive(state, data.monk as string);
  if (!answer.yes || !src || !monk) return;
  src.attachedTo = monk.iid;
  log(state, `${src.name} est attaché à ${monk.name}.`);
});

defineCard("Footfall Crater", {
  complete: true, // enchanter un terrain et cyclage {1} : lus sur la carte
  statics: [
    {
      label: "Le terrain enchanté a « {T} : une créature ciblée gagne le piétinement et la célérité jusqu'à la fin du tour »",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      activated: [
        {
          label: "{T} : une créature ciblée gagne le piétinement et la célérité jusqu'à la fin du tour",
          cost: { tap: true },
          targets: [{ kind: "creature", label: "Cible : une créature" }],
          resolve: ({ state, targets }) => {
            const t = targetCard(targets[0]);
            if (t) grantUntilEndOfTurn(state, t, "Trample", "Haste");
          },
        },
      ],
    },
  ],
});

defineCard("From Beyond", {
  complete: true, // « Devoid » lu sur la carte
  triggered: [
    {
      label: "Début de ton entretien : un jeton Mélange d'Eldrazi 1/1 incolore",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => void make(state, controller, SCION),
    },
  ],
  activated: [
    {
      label: "{1}{G}, sacrifier cet enchantement : chercher une carte d'Eldrazi, la révéler et la mettre dans ta main",
      cost: { mana: "{1}{G}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Eldrazi"), { to: "hand", reveal: true, prompt: "From Beyond : choisis une carte d'Eldrazi." }),
    },
  ],
});

defineCard("Relic of Progenitus", {
  complete: true,
  activated: [
    {
      label: "{T} : un joueur ciblé exile une carte de son cimetière",
      cost: { tap: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const yard = [...state.players[t.player].graveyard];
        if (yard.length) choose(state, t.player, "Relic of Progenitus : exile une carte de ton cimetière.", yard, 1, 1, "thRelic");
      },
    },
    {
      label: "{1}, exiler cet artefact : exiler tous les cimetières, puis piocher une carte",
      cost: { mana: "{1}", exileSelf: true },
      resolve: ({ state, controller }) => {
        for (const p of state.players) for (const iid of [...p.graveyard]) moveCard(state, iid, "exile");
        log(state, "Relic of Progenitus : tous les cimetières sont exilés.");
        drawCards(state, controller, 1);
      },
    },
  ],
});
defineChoice("thRelic", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.players[player].graveyard.includes(iid)) moveCard(state, iid, "exile");
});

defineCard("Transmogrifying Wand", {
  complete: true,
  etb: { withCounters: { charge: 3 } },
  activated: [
    {
      label: "{1}, {T}, retirer un marqueur de charge : détruire une créature ciblée ; son contrôleur crée un Bœuf 2/4 blanc (rituel)",
      cost: { mana: "{1}", tap: true, removeCounters: { kind: "charge", n: 1 } },
      sorcery: true,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const owner = t.controller;
        destroy(state, db, t.iid);
        make(state, owner, OX);
      },
    },
  ],
});

defineCard("Diamond City", {
  complete: true, // {T} : {C} lu sur la carte
  etb: { withCounters: { shield: 1 } },
  activated: [
    {
      label: "{T} : déplacer un marqueur de bouclier de ce terrain sur une créature ciblée (seulement si deux créatures ou plus sont arrivées sous ton contrôle ce tour-ci)",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      restriction: (_db, state, inst) => {
        const e = state.players[inst.controller].creaturesEntered;
        return e?.turn === state.turn && e.n >= 2 ? null : "Il faut que deux créatures ou plus soient arrivées sous ton contrôle ce tour-ci.";
      },
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!source || !t || (source.counters.shield ?? 0) <= 0) return;
        source.counters.shield--;
        t.counters.shield = (t.counters.shield ?? 0) + 1;
        log(state, `Diamond City : un marqueur de bouclier passe sur ${t.name}.`);
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Fire-Lit Thicket", {
  complete: true, // {T} : {C} lu sur la carte
  activated: [
    filterMana("{R/G}, {T} : ajouter {R}{R}", "{R/G}", ["R", "R"]),
    filterMana("{R/G}, {T} : ajouter {R}{G}", "{R/G}", ["R", "G"]),
    filterMana("{R/G}, {T} : ajouter {G}{G}", "{R/G}", ["G", "G"]),
  ],
});
defineCard("Mossfire Valley", { complete: true, activated: [filterMana("{1}, {T} : ajouter {R}{G}", "{1}", ["R", "G"])] });

// ───────────────────────── Sorts ─────────────────────────

spell("Artifact Mutation", {
  targets: [{ kind: "artifact", label: "Cible : un artefact" }],
  summary: "Détruit un artefact (il ne peut pas être régénéré), puis crée X Saprolings 1/1, X étant sa valeur de mana.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const mv = cardData(db, t).cmc;
    destroy(state, db, t.iid, true);
    make(state, controller, SAPROLING, mv);
  },
});

spell("Chandra's Ignition", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "La créature ciblée inflige des blessures égales à sa force à chaque autre créature et à chaque adversaire.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const n = power(db, state, t);
    for (const iid of [...state.battlefield]) {
      if (iid === t.iid || !isCreature(cardData(db, state.cards[iid]))) continue;
      dealDamage(state, db, t, { kind: "card", iid }, n);
    }
    for (const p of opponents(state, controller)) dealDamage(state, db, t, { kind: "player", player: p }, n);
  },
});

spell("Disrupt Decorum", {
  targets: [],
  summary: "Provoque toutes les créatures que tu ne contrôles pas (jusqu'à ton prochain tour).",
  resolve: ({ db, state, controller }) => {
    for (const iid of state.battlefield) {
      const c = state.cards[iid];
      if (c.controller === controller || !isCreature(cardData(db, c))) continue;
      c.goadedBy = controller;
      log(state, `${c.name} est provoqué.`);
    }
  },
});

spell("Galadhrim Ambush", {
  targets: [],
  summary: "Crée X Guerriers Elfes 1/1 verts, X étant le nombre de créatures qui attaquent. Prévient toutes les blessures de combat infligées ce tour par les créatures non-Elfes.",
  resolve: ({ state, controller }) => {
    make(state, controller, ELF_WARRIOR, state.combat?.attacks.length ?? 0);
    state.fogNonElf = state.turn;
    log(state, "Les blessures de combat des créatures non-Elfes sont prévenues ce tour.");
  },
});

spell("Kazuul's Fury // Kazuul's Cliffs", {
  targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) },
  summary: "Coût supplémentaire : sacrifier une créature. Blessures égales à sa force à n'importe quelle cible.",
  resolve: ({ db, state, targets, item }) => {
    const n = ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0;
    const me = item.iid ? state.cards[item.iid] : null;
    if (targets[0]) dealDamage(state, db, me ?? null, targets[0], n);
  },
});

spell("Soul's Fire", {
  targets: [
    { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
    { kind: "any", label: "Cible : n'importe quelle cible" },
  ],
  summary: "Ta créature ciblée inflige des blessures égales à sa force à n'importe quelle cible.",
  resolve: ({ db, state, targets }) => {
    const c = alive(state, targetCard(targets[0]));
    if (c && targets[1]) dealDamage(state, db, c, targets[1], power(db, state, c));
  },
});

spell("Soul Immolation", {
  targets: [],
  blightX: true,
  additional: { label: "la créature qui reçoit les marqueurs -1/-1 (blight X)", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) },
  summary: "Blight X (X marqueurs -1/-1 sur une de tes créatures ; X ≤ la plus grande endurance de tes créatures). X blessures à chaque adversaire et à chaque créature qu'ils contrôlent.",
  resolve: ({ db, state, controller, item, x }) => {
    const me = item.iid ? state.cards[item.iid] : null;
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && isCreature(cardData(db, c)) && isOpponent(state, controller, c.controller)) dealDamage(state, db, me ?? null, { kind: "card", iid }, x);
    }
    for (const p of opponents(state, controller)) dealDamage(state, db, me ?? null, { kind: "player", player: p }, x);
  },
});

spell("Song of Totentanz", {
  targets: [],
  summary: "Crée X Rats 1/1 noirs qui ne peuvent pas bloquer. Tes créatures gagnent la célérité jusqu'à la fin du tour.",
  resolve: ({ db, state, controller, x }) => {
    make(state, controller, RAT, x);
    for (const c of yourCreatures(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Haste");
  },
});

spell("Tempt with Vengeance", {
  targets: [],
  summary: "Offre alléchante : crée X Élémentaux 1/1 rouges avec la célérité. Chaque adversaire peut en créer X ; pour chaque adversaire qui le fait, crée X Élémentaux de plus.",
  resolve: ({ state, controller, x }) => {
    make(state, controller, ELEMENTAL_HASTE, x);
    tempt(state, { x, controller, opps: opponents(state, controller), i: 0, agreed: 0 });
  },
});
interface TemptData {
  x: number;
  controller: number;
  opps: number[];
  i: number;
  agreed: number;
}
function tempt(state: GameState, d: TemptData) {
  if (d.i >= d.opps.length) {
    if (d.agreed) make(state, d.controller, ELEMENTAL_HASTE, d.x * d.agreed);
    return;
  }
  askYesNo(state, d.opps[d.i], `Tempt with Vengeance : créer ${d.x} Élémentaux 1/1 rouges avec la célérité ? (Si oui, ${playerName(state, d.controller)} en crée ${d.x} de plus.)`, "thTempt", { ...d });
}
defineChoice("thTempt", (_db, state, _p, answer, data) => {
  const d = data as unknown as TemptData;
  let agreed = d.agreed;
  if (answer.yes) {
    make(state, d.opps[d.i], ELEMENTAL_HASTE, d.x);
    agreed++;
  }
  tempt(state, { ...d, i: d.i + 1, agreed });
});

// ───────────────────────── Shatterskull Smashing // Shatterskull, the Hammer Pass ─────────────────────────

// La face terrain (3 PV ou engagé) est gérée par le moteur.
const SHATTER_SPEC: TargetSpec = { kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" };
const shatterTotal = (x: number) => (x >= 6 ? 2 * x : x);
function shatterCast(db: CardDb, state: GameState, player: number, data: Record<string, unknown>, iids: string[], amounts: number[]) {
  const iid = data.iid as string;
  if (!["hand", "command", "graveyard", "exile"].includes(state.cards[iid]?.zone ?? "")) return;
  state.castPlan = { iid, targets: iids.map((i) => ({ kind: "card", iid: i }) as Target), data: { amounts } };
  try {
    castSpell(db, state, player, iid, data.x as number, [], undefined, []);
  } finally {
    delete state.castPlan;
  }
}
// Cibles (jusqu'à deux) et répartition des blessures choisies au lancement, avant de payer.
spell("Shatterskull Smashing // Shatterskull, the Hammer Pass", {
  targets: [],
  anyTargets: SHATTER_SPEC,
  askTargets: (db, state, player, inst, x) => {
    const options = targetable(db, state, "creatureOrPlaneswalker", player, inst.iid);
    if (!options.length || x <= 0) return false;
    choose(state, player, "Shatterskull Smashing : choisis jusqu'à deux créatures et/ou planeswalkers (ciblés), puis tu répartiras les blessures.", options, 0, Math.min(2, options.length), "thShatterPick", { iid: inst.iid, x });
    return true;
  },
  summary: "X blessures réparties à ton choix entre jusqu'à deux créatures et/ou planeswalkers ciblés (cibles et répartition choisies au lancement) ; deux fois X si X vaut 6 ou plus.",
  resolve: ({ db, state, controller, item }) => {
    const amounts = (item.data?.amounts as number[] | undefined) ?? [];
    const src = item.iid ? state.cards[item.iid] : null;
    let hit = 0;
    item.targets.forEach((t, k) => {
      if (t.kind !== "card" || !isValidTarget(state, db, SHATTER_SPEC, t, controller, item.iid)) return;
      hit++;
      dealDamage(state, db, src, { kind: "card", iid: t.iid }, amounts[k] ?? 0);
    });
    if (item.targets.length && !hit) log(state, "Shatterskull Smashing : aucune de ses cibles n'est encore valide.");
  },
});
defineChoice("thShatterPick", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  const total = shatterTotal(data.x as number);
  if (iids.length < 2) return shatterCast(db, state, player, data, iids, iids.length ? [total] : []);
  distribute(db, state, player, total, iids, "Shatterskull Smashing", "thShatterDist", { iid: data.iid, x: data.x });
});
defineDistribution("thShatterDist", (db, state, player, iids, amounts, data) => shatterCast(db, state, player, data, iids, amounts));

// ───────────────────────── Not of This World ─────────────────────────

const itemTargetsMine = (state: GameState, item: StackItem, player: number, predicate: (iid: string) => boolean = () => true) =>
  item.targets.some((t) => t.kind === "card" && state.cards[t.iid]?.zone === "battlefield" && state.cards[t.iid].controller === player && predicate(t.iid));
const bigCreature = (db: CardDb, state: GameState) => (iid: string) => isCreature(cardData(db, state.cards[iid])) && power(db, state, state.cards[iid]) >= 7;
const whoCasts = (state: GameState, sourceIid?: string) => (sourceIid && state.cards[sourceIid] ? state.cards[sourceIid].controller : state.activePlayer);
const spellItem = (state: GameState, iid: string) => state.stack.find((s) => s.iid === iid && !s.ability);
const abilitiesTargetingMine = (state: GameState, player: number, big: boolean, db: CardDb) =>
  state.stack.filter((s) => s.ability && itemTargetsMine(state, s, player, big ? bigCreature(db, state) : undefined));

const counterAbility = ({ db, state, controller }: { db: CardDb; state: GameState; controller: number }, big: boolean) => {
  const options = abilitiesTargetingMine(state, controller, big, db);
  if (!options.length) return void log(state, "Not of This World : aucune capacité ne cible un de tes permanents.");
  ask(state, { kind: "chooseMode", player: controller, prompt: "Not of This World : quelle capacité contrecarrer ?", modes: options.map((s) => s.label), key: "thNotOf", data: { ids: options.map((s) => s.id) } });
};
defineChoice("thNotOf", (db, state, _p, answer, data) => {
  const id = (data.ids as string[])[answer.mode ?? 0];
  const item = state.stack.find((s) => s.id === id);
  if (item) counterItem(db, state, item);
});
const notOfSpell: SpellScript["resolve"] = ({ db, state, targets }) => {
  const item = targetSpellItem(state, targets[0]);
  if (item) counterItem(db, state, item);
};
const notOfAlt = (key: string, label: string, cost: string, big: boolean, ability: boolean): AltCost => ({
  key,
  label,
  cost,
  instant: true,
  targets: ability
    ? []
    : [
        {
          kind: "spell",
          label: big ? "Cible : un sort qui cible une créature de force 7 ou plus que tu contrôles" : "Cible : un sort qui cible un permanent que tu contrôles",
          where: (state, db, iid, src) => {
            const it = spellItem(state, iid);
            return !!it && itemTargetsMine(state, it, whoCasts(state, src), big ? bigCreature(db, state) : undefined);
          },
        },
      ],
  available: (db, state, player) => (ability ? abilitiesTargetingMine(state, player, big, db).length > 0 : true),
  resolve: ability ? (ctx) => counterAbility(ctx, big) : notOfSpell,
});
defineCard("Not of This World", {
  complete: true,
  spell: {
    targets: [
      {
        kind: "spell",
        label: "Cible : un sort qui cible un permanent que tu contrôles",
        where: (state, _db, iid, src) => {
          const it = spellItem(state, iid);
          return !!it && itemTargetsMine(state, it, whoCasts(state, src));
        },
      },
    ],
    alt: [
      notOfAlt("reduced", "Coût réduit {0} : sort qui cible une créature de force 7 ou plus que tu contrôles", "{0}", true, false),
      notOfAlt("ability", "Contrecarrer une capacité qui cible un de tes permanents ({7})", "{7}", false, true),
      notOfAlt("abilityReduced", "Contrecarrer une capacité qui cible une créature de force 7 ou plus que tu contrôles ({0})", "{0}", true, true),
    ],
    summary: "Contrecarre un sort ou une capacité qui cible un permanent que tu contrôles. Coûte {7} de moins s'il cible une créature de force 7 ou plus que tu contrôles.",
    resolve: notOfSpell,
  },
});

