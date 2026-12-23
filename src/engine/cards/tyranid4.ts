// Cartes du deck « Tyranid Swarm » (partie 4) : Explore, Hull Breach, Tyranid Invasion, Abundance, Bred for the Hunt,
// Death's Presence, New Horizons, Overgrowth, Shadow in the Warp, The First Tyrannic War et les terrains.
// Règles ajoutées au moteur pour ces cartes : Abundance (ops.ts : drawCards), mana de Overgrowth et de New Horizons
// (game/lands.ts : tapForMana, manaOptions), Opal Palace (game/stack.ts, game/lands.ts : applyEtbRules),
// sorts de créature lancés ce tour (Player.creatureCast, game/stack.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, choiceHandler, type TriggeredAbility } from "../cardScripts.ts";
import { cardData, isCreature, isLand, power as powerOf } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { askYesNo, commanderIdentity } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, log, moveCard, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { isOpponent } from "../teams.ts";
import { alive, choose, make, self, spell, targetCard } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { orderCards } from "./lib/library.ts";
import { putOnto } from "./lib/keywords.ts";

const TYRANID_WARRIOR = tokenDef("Tyranid Warrior", "Token Creature — Tyranid Warrior", 3, 3, ["G"], ["Trample"]);

const COLOR_NAMES: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };

// ───────────────────────── Sorts ─────────────────────────

spell("Explore", {
  targets: [],
  summary: "Tu peux jouer un terrain de plus ce tour-ci, puis pioche une carte.",
  resolve: ({ state, controller }) => {
    state.players[controller].extraLands++;
    log(state, `${playerName(state, controller)} peut jouer un terrain supplémentaire ce tour-ci.`);
    drawCards(state, controller, 1);
  },
});

spell("Hull Breach", modalSpell({
  cost: "{R}{G}",
  pick: 1,
  summary: "Détruit un artefact, un enchantement, ou les deux.",
  modes: [
    {
      name: "Détruire un artefact",
      targets: [{ kind: "artifact", label: "Cible : un artefact" }],
      run: ({ db, state }, t) => void (alive(state, targetCard(t[0])) && destroy(state, db, targetCard(t[0])!)),
    },
    {
      name: "Détruire un enchantement",
      targets: [{ kind: "enchantment", label: "Cible : un enchantement" }],
      run: ({ db, state }, t) => void (alive(state, targetCard(t[0])) && destroy(state, db, targetCard(t[0])!)),
    },
    {
      name: "Détruire un artefact et un enchantement",
      targets: [
        { kind: "artifact", label: "Cible : un artefact" },
        { kind: "enchantment", label: "Cible : un enchantement" },
      ],
      run: ({ db, state }, t) => {
        for (const x of t) if (alive(state, targetCard(x))) destroy(state, db, targetCard(x)!);
      },
    },
  ],
}));

spell("Tyranid Invasion", {
  targets: [],
  summary: "Crée un Guerrier Tyranide 3/3 vert avec piétinement par adversaire.",
  resolve: ({ state, controller }) => void make(state, controller, TYRANID_WARRIOR, opponents(state, controller).length),
});

// ───────────────────────── Abundance ─────────────────────────

defineCard("Abundance", { complete: true }); // remplacement de pioche : ops.ts (drawCards)

defineChoice("abundanceDraw", (db, state, player, answer, data) => {
  const rest = (data.rest as number) ?? 0;
  const then = data.then as { key: string; data?: Record<string, unknown> } | null;
  const finish = (n: number) => {
    const interrupted = n > 0 ? drawCards(state, player, n, then ?? undefined) : false;
    if (!interrupted && then) choiceHandler(then.key)?.(db, state, player, {}, then.data ?? {});
  };
  const mode = answer.mode ?? 0;
  const p = state.players[player];
  if (mode === 0) {
    p.abundanceSkip = true;
    return finish(1 + rest);
  }
  const wantLand = mode === 1;
  const kind = wantLand ? "terrain" : "carte non-terrain";
  const revealed: string[] = [];
  let found: string | undefined;
  for (const iid of p.library) {
    revealed.push(iid);
    if (isLand(cardData(db, state.cards[iid])) === wantLand) {
      found = iid;
      break;
    }
  }
  log(state, `${playerName(state, player)} remplace sa pioche (Abundance) : il révèle ${revealed.map((i) => state.cards[i].name).join(", ") || "rien"} (${kind}).`);
  const others = revealed.filter((i) => i !== found);
  if (found) moveCard(state, found, "hand");
  if (others.length > 1) {
    // Les autres cartes vont sous la bibliothèque dans l'ordre choisi ; les pioches restantes suivent.
    orderCards(state, player, others, "bottom", { draw: rest });
    if (then && !rest) choiceHandler(then.key)?.(db, state, player, {}, then.data ?? {});
    return;
  }
  for (const i of others) moveCard(state, i, "library", "bottom");
  finish(rest);
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Bred for the Hunt", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi avec un marqueur +1/+1 blesse un joueur : tu peux piocher",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.controller === me.controller && (c.counters["+1/+1"] ?? 0) > 0;
      },
      resolve: ({ state, controller }) => askYesNo(state, controller, "Bred for the Hunt : piocher une carte ?", "tyranidMayDraw", {}),
    },
  ],
});
defineChoice("tyranidMayDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Death's Presence", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi meurt : autant de marqueurs +1/+1 que sa force sur une créature que tu contrôles",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, targets, event }) => {
        const t = alive(state, targetCard(targets[0]));
        const x = event.snapshot ? Math.max(0, powerOf(db, state, event.snapshot)) : 0;
        if (t && x > 0) {
          addCounters(state, t.iid, "+1/+1", x);
          log(state, `${t.name} reçoit ${x} marqueur(s) +1/+1 (Death's Presence).`);
        }
      },
    },
  ],
});

defineCard("New Horizons", {
  complete: true, // « {T} : deux mana d'une même couleur » : game/lands.ts (manaOptions)
  triggered: [
    {
      label: "Arrive : un marqueur +1/+1 sur une créature que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Overgrowth", { complete: true }); // mana supplémentaire {G}{G} : game/lands.ts (tapForMana)

defineCard("Shadow in the Warp", {
  complete: true,
  costReductions: [
    {
      label: "Le premier sort de créature de chaque tour coûte {2} de moins",
      amount: (db, state, me, s) => (s.controller === me.controller && isCreature(cardData(db, s)) && (state.players[me.controller].creatureCast?.turn !== state.turn || !state.players[me.controller].creatureCast?.n) ? 2 : 0),
    },
  ],
  triggered: [
    {
      label: "Un adversaire lance son premier sort non-créature du tour : 2 blessures",
      event: "cast",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && state.players[e.player].noncreatureCast?.turn === state.turn && state.players[e.player].noncreatureCast?.n === 1 && !!e.iid && !isCreature(cardData(_db, state.cards[e.iid])),
      resolve: ({ db, state, source, event }) => {
        void db;
        void source;
        dealTo(state, db, source, event.player!);
      },
    },
  ],
});
function dealTo(state: GameState, db: CardDb, source: CardInstance | undefined, player: number) {
  dealDamage(state, db, source ?? null, { kind: "player", player }, 2);
}

defineCard("The First Tyrannic War", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : une créature de ta main arrive sur le champ de bataille (marqueurs si {X})",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ db, state, controller }) => {
        const options = state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i])));
        if (options.length) choose(state, controller, "Chapitre I : mettre une carte de créature de ta main sur le champ de bataille ? (aucune = non)", options, 0, 1, "tyranidFirstWar");
      },
    },
    {
      label: "Chapitres II et III : double chaque sorte de marqueur sur une créature que tu contrôles",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (e.amount === 2 || e.amount === 3),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        for (const [kind, n] of Object.entries({ ...t.counters })) if (n > 0) addCounters(state, t.iid, kind, n);
        log(state, `Les marqueurs de ${t.name} sont doublés.`);
      },
    },
  ] as TriggeredAbility[],
});
defineChoice("tyranidFirstWar", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  const hasX = /\{X\}/.test(cardData(db, state.cards[iid]).manaCost.split(" // ")[0]);
  putOnto(db, state, iid, player);
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille (The First Tyrannic War).`);
  if (hasX && (state.cards[iid]?.zone as string) === "battlefield") {
    const lands = state.battlefield.filter((i) => state.cards[i].controller === player && isLand(cardData(db, state.cards[i]))).length;
    if (lands > 0) addCounters(state, iid, "+1/+1", lands);
  }
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Game Trail", { complete: true, etb: { reveal: ["Mountain", "Forest"] } });

defineCard("Ash Barrens", {
  complete: true,
  activated: [
    {
      label: "Landcyclage de base {1}",
      zone: "hand",
      cost: { mana: "{1}", discardSelf: true },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "hand", reveal: true, prompt: "Landcyclage de base : cherche un terrain de base, révèle-le et mets-le dans ta main." }),
    },
  ],
});

defineCard("Cave of Temptation", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : un mana de la couleur de ton choix",
      cost: { mana: "{1}", tap: true },
      isMana: true,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: `${source?.name ?? "Mana"} : quelle couleur ?`, modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "addManaColor", data: { n: 1 } }),
    },
    {
      label: "{4}, {T}, sacrifier ce terrain : deux marqueurs +1/+1 sur une créature (en tant que rituel)",
      cost: { mana: "{4}", tap: true, sacrificeSelf: true },
      sorcery: true,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 2);
      },
    },
  ],
});

defineCard("Opal Palace", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : un mana de l'identité de couleur de ton commandant (un commandant lancé avec arrive avec des marqueurs +1/+1)",
      cost: { mana: "{1}", tap: true },
      isMana: true,
      resolve: ({ db, state, controller, source }) => {
        const colors = commanderIdentity(db, state, controller).filter((c) => c !== "C");
        if (!colors.length) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: `${source?.name ?? "Opal Palace"} : quelle couleur ?`, modes: colors.map((c) => COLOR_NAMES[c]), key: "addManaColor", data: { n: 1, colors, palace: true } });
      },
    },
  ],
});
