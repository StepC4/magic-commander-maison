// Deck Wonderland (mono-rouge chaos), groupe E : permanents.
// Tablet of Discovery, Cursed Mirror, The Fire Crystal, Runaway Steam-Kin, Temple of the False God, Lwaxana Troi, Extraplanar Lens.
// Dans le moteur : mana de Tablet (game/lands.ts, only "instantSorcery"), Temple (lands.ts), bonus de Extraplanar Lens (lensBonus, lands.ts),
// Lwaxana (dégagement au choix : game/turns.ts ; déclencheurs doublés : events.ts), terrain jouable depuis le cimetière (landSourceOk).
import { defineCard, defineChoice } from "../cardScripts.ts";
import { cardData, isCreature, isLand } from "../characteristics.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { createToken, log, mill, moveCard, playerName } from "../ops.ts";
import { alive, choose, self, targetCard } from "./lib/index.ts";

// ───────────────────────── Tablet of Discovery ─────────────────────────

defineCard("Tablet of Discovery", {
  complete: true,
  triggered: [
    {
      label: "Arrive : meule une carte, tu peux la jouer ce tour-ci",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const [iid] = mill(state, controller, 1);
        const card = iid ? state.cards[iid] : undefined;
        if (!card || card.zone !== "graveyard") return;
        card.playable = { player: controller, until: state.turn };
        log(state, `${card.name} peut être jouée ce tour-ci depuis le cimetière (Tablet of Discovery).`);
      },
    },
  ],
});

// ───────────────────────── Cursed Mirror ─────────────────────────

defineCard("Cursed Mirror", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive : tu peux en faire une copie d'une créature (avec la célérité) jusqu'à la fin du tour.",
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = state.battlefield.filter((i) => i !== inst.iid && isCreature(cardData(db, state.cards[i])));
      if (!options.length) return;
      choose(state, controller, "Cursed Mirror : copier quelle créature jusqu'à la fin du tour ? (aucune = reste un artefact)", options, 0, 1, "wlMirrorCopy", { iid: inst.iid });
    },
  },
});
defineChoice("wlMirrorCopy", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!inst || !model || inst.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  if (!card.keywords.includes("Haste")) card.keywords = [...card.keywords, "Haste"];
  inst.copied = card;
  inst.grants.push("CopyUntilEndOfTurn", "Haste");
  log(state, `${playerName(state, player)} : Cursed Mirror devient une copie de ${card.name} jusqu'à la fin du tour (avec la célérité).`);
  state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
});

// ───────────────────────── The Fire Crystal ─────────────────────────

defineCard("The Fire Crystal", {
  complete: true,
  costReductions: [{ label: "Tes sorts rouges coûtent {1} de moins", amount: (db, _s, me, s) => (s.controller === me.controller && cardData(db, s).colors.includes("R") ? 1 : 0) }],
  statics: [{ label: "Tes créatures ont la célérité", appliesTo: (db, _s, me, o) => o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o)), keywords: ["Haste"] }],
  activated: [
    {
      label: "{4}{R}{R}, {T} : créer une copie d'une de tes créatures (sacrifiée au début de la prochaine étape de fin)",
      cost: { mana: "{4}{R}{R}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const card = structuredClone(cardData(db, { ...t, animated: undefined }));
        const [tok] = createToken(state, controller, card, 1);
        if (!tok) return;
        state.cards[tok].sacrificeAtEnd = true;
        applyEtbRules(db, state, tok, 0);
        log(state, `${playerName(state, controller)} crée une copie de ${t.name} (sacrifiée à la fin du tour).`);
      },
    },
  ],
});

// ───────────────────────── Runaway Steam-Kin ─────────────────────────

defineCard("Runaway Steam-Kin", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort rouge : marqueur +1/+1 (moins de trois marqueurs)",
      event: "cast",
      condition: (db, state, me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        return !!s && e.player === me.controller && cardData(db, s).colors.includes("R") && (me.counters["+1/+1"] ?? 0) < 3;
      },
      resolve: ({ state, source }) => {
        // « si elle a moins de trois marqueurs » : revérifié à la résolution.
        const me = alive(state, source?.iid);
        if (!me || (me.counters["+1/+1"] ?? 0) >= 3) return;
        me.counters["+1/+1"] = (me.counters["+1/+1"] ?? 0) + 1;
        log(state, `Runaway Steam-Kin reçoit un marqueur +1/+1.`);
      },
    },
  ],
  activated: [
    {
      label: "Retirer trois marqueurs +1/+1 : ajouter {R}{R}{R}",
      cost: { removeCounters: { kind: "+1/+1", n: 3 } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.R += 3;
      },
    },
  ],
});

// ───────────────────────── Temple of the False God ─────────────────────────

defineCard("Temple of the False God", { complete: true }); // {C}{C} avec cinq terrains : game/lands.ts

// ───────────────────────── Lwaxana Troi, Charming Guest ─────────────────────────

defineCard("Lwaxana Troi, Charming Guest", {
  complete: true, // dégagement au choix : game/turns.ts ; déclencheurs doublés : events.ts
  activated: [
    {
      label: "{2}, {T} : les capacités déclenchées d'une autre créature se déclenchent une fois de plus tant que Lwaxana reste engagée",
      cost: { mana: "{2}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _d, iid, src) => iid !== src }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || source?.zone !== "battlefield") return;
        source.linked = [t.iid];
        log(state, `Lwaxana Troi : les capacités déclenchées de ${t.name} se déclenchent une fois de plus tant qu'elle reste engagée.`);
      },
    },
  ],
});
defineChoice("lwaxanaUntap", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!answer.yes || inst?.zone !== "battlefield") return;
  inst.tapped = false;
  delete inst.linked;
  log(state, `${playerName(state, player)} dégage Lwaxana Troi.`);
});

// ───────────────────────── Extraplanar Lens ─────────────────────────

defineCard("Extraplanar Lens", {
  complete: true, // le mana en plus : lensBonus (game/lands.ts)
  triggered: [
    {
      label: "Empreinte : tu peux exiler un terrain que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "land", label: "Cible : un terrain que tu contrôles", where: (state, _db, iid, src) => state.cards[iid]?.controller === (src ? state.cards[src]?.controller : -1) }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !source) return;
        askYesNo(state, controller, `Extraplanar Lens : exiler ${t.name} ?`, "wlLensImprint", { lens: source.iid, land: t.iid });
      },
    },
  ],
});
defineChoice("wlLensImprint", (db, state, player, answer, data) => {
  const land = alive(state, data.land as string);
  const lens = state.cards[data.lens as string];
  if (!answer.yes || !land || !isLand(cardData(db, land)) || lens?.zone !== "battlefield") return;
  moveCard(state, land.iid, "exile");
  if (state.cards[land.iid]?.zone === "exile") lens.linked = [...(lens.linked ?? []), land.iid];
  log(state, `${playerName(state, player)} exile ${land.name} avec Extraplanar Lens (empreinte).`);
});
