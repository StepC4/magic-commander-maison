// Batailles (Sièges) : règles communes et scripts des 36 batailles (ajout du 2026-12-23).
// Le moteur gère le type lui-même (battles.ts, game/stateBased.ts, game/combat.ts, ops.ts) :
// - marqueurs défense à l'arrivée, blessures qui en retirent, cible « n'importe quelle cible » ;
// - protecteur choisi à l'arrivée (un adversaire), le seul à pouvoir la défendre ; il ne peut pas l'attaquer ;
// - vaincue (plus de défense) : la capacité « @siegeDefeated » ci-dessous l'exile, puis son contrôleur peut la lancer
//   transformée sans payer son coût (castMode « transformed » : la carte est sa face arrière de l'exil jusqu'au champ de bataille).
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { askYesNo, castWithoutPaying } from "../game.ts";
import { drawCards, gainLife, log, moveCard, playerName } from "../ops.ts";
import type { GameState } from "../types.ts";

/** Lance la carte exilée transformée, sans payer son coût ; si c'est impossible, elle reste en exil. */
function castBack(db: Parameters<typeof castWithoutPaying>[0], state: GameState, player: number, iid: string) {
  const c = state.cards[iid];
  if (c?.zone !== "exile") return;
  c.castMode = "transformed";
  if (!castWithoutPaying(db, state, player, iid, "transformed") && state.cards[iid]?.zone === "exile") delete state.cards[iid].castMode;
}

defineKeywordAbility("siegeDefeated", {
  label: "Siège vaincu : exilez-le, puis vous pouvez le lancer transformé sans payer son coût",
  event: "leaves",
  condition: () => false,
  resolve: ({ db, state, controller, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "battlefield" || !c.defeated) return;
    const name = c.name;
    moveCard(state, c.iid, "exile");
    if (state.cards[c.iid]?.zone !== "exile") return;
    log(state, `${name} est exilée.`);
    const back = c.name.split(" // ")[1] ?? c.name;
    if (state.ai?.includes(controller)) return castBack(db, state, controller, c.iid);
    askYesNo(state, controller, `${name} est vaincue : lancer ${back} (sa face arrière) sans payer son coût ?`, "siegeCast", { iid: c.iid });
  },
});

defineChoice("siegeCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes) {
    log(state, `${playerName(state, player)} ne lance pas ${state.cards[iid]?.name ?? "la face arrière"} : la carte reste en exil.`);
    return;
  }
  castBack(db, state, player, iid);
});

/** Le joueur humain choisit le protecteur de son Siège (le choix par défaut est déjà appliqué). */
defineChoice("siegeProtector", (_db, state, _player, answer, data) => {
  const c = state.cards[data.iid as string];
  const pick = (data.options as number[])[answer.mode ?? 0];
  if (!c || c.zone !== "battlefield" || pick === undefined || state.players[pick]?.lost || c.protector === pick) return;
  c.protector = pick;
  log(state, `${playerName(state, pick)} protège ${c.name}.`);
});

// ───────────────────────── Aides ─────────────────────────

/** Capacité « When this Siege enters, … » (pas quand la face arrière arrive). */
function onSiegeEnters(label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility {
  return { label, event: "etb", condition: (_db, _s, me, e) => e.iid === me.iid && !me.transformed && me.castMode !== "transformed", targets, resolve };
}

/** Siège écrit à la main : seul son texte de face avant (la face arrière a son propre script, sous son nom). */
function siege(name: string, abilities: TriggeredAbility[]) {
  defineCard(name, { complete: true, triggered: abilities });
}

// ───────────────────────── Sièges ─────────────────────────

siege("Invasion of Dominaria // Serra Faithkeeper", [
  onSiegeEnters("Arrivée : tu gagnes 4 PV et tu pioches une carte", ({ state, controller }) => {
    gainLife(state, controller, 4);
    drawCards(state, controller, 1);
    log(state, `${playerName(state, controller)} gagne 4 PV et pioche une carte (Invasion of Dominaria).`);
  }),
]);
