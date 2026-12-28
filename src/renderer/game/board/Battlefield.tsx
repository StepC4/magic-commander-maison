// Table de jeu : champ de bataille, panneau d'un joueur, zone d'un adversaire.
import { db } from "../../db.ts";
import { canAttack, commanderTax, canCastNow, activatedAbilities, cannotActivate } from "../../../engine/game.ts";
import { isLand, cardData, isCreature } from "../../../engine/characteristics.ts";
import { isValidTarget } from "../../../engine/targets.ts";
import type { CardInstance, ManaColor } from "../../../engine/types.ts";
import { CardView } from "../CardView.tsx";
import { passesUntilTurn } from "../../../engine/autoPass.ts";
import { isActive, isTwoHeaded, sameTeam } from "../../../engine/teams.ts";
import { DUNGEON_LABELS, COLOR_LABEL } from "./types.ts";
import type { Board } from "./useBoard.tsx";
import { shownName } from "../cardImage.ts";

/** Rendu « battlefield » de la table de jeu. */
export function makeBattlefield(b: Board) {
  const {
    state, setPreview, openGroups, setOpenGroups, viewer, attacks, setAttacks, stackBatch, blocks, setHoverCombat, defaultAttack, attackLabel,
    pending, clickBattlefield, combatLinked, highlightFor, contextFor,
  } = b;
  // ───── Rendu d'une zone de jeu ─────
  // Les cartes actives (créatures, artefacts…) sont devant, au plus près du centre de la table ;
  // les terrains derrière. Auras et équipements sont glissés sous le permanent qu'ils enchantent.
  const battlefield = (player: number, mine: boolean) => {
    const perms = state.battlefield.map((i) => state.cards[i]).filter((c) => c.controller === player);
    const attachedTo = (c: CardInstance) => (c.attachedTo && state.cards[c.attachedTo]?.zone === "battlefield" ? c.attachedTo : null);
    const loose = perms.filter((c) => !attachedTo(c));
    const landsRow = loose.filter((c) => isLand(cardData(db, c)));
    const creatures = loose.filter((c) => !isLand(cardData(db, c)) && isCreature(cardData(db, c)));
    const others = loose.filter((c) => !isLand(cardData(db, c)) && !isCreature(cardData(db, c)));
    const attachmentsOf = (host: string) =>
      state.battlefield.map((i) => state.cards[i]).filter((c) => c && attachedTo(c) === host);
    const cardFor = (inst: CardInstance, className?: string, stack?: CardInstance[]) => {
      const att = state.combat?.attacks.find((a) => a.attacker === inst.iid);
      // Un bloqueur peut bloquer plusieurs attaquants : on les nomme tous.
      const blockedNames = (list: { blocker: string; attacker: string }[] | undefined) =>
        (list ?? []).filter((b) => b.blocker === inst.iid).map((b) => shownName(state.cards[b.attacker], viewer)).join(", ");
      const blk = blockedNames(state.combat?.blocks);
      const pendingBlk = blockedNames(blocks);
      const badge =
        inst.iid in attacks && (state.players.length > 2 || attacks[inst.iid].planeswalker)
          ? `→ ${attackLabel(attacks[inst.iid])}`
          : att && (state.players.length > 2 || att.planeswalker)
            ? `→ ${attackLabel(att)}`
            : blk
              ? `bloque ${blk}`
              : pendingBlk
                ? `bloque ${pendingBlk}`
                : undefined;
      return (
        <CardView
          key={inst.iid}
          state={state}
          inst={inst}
          viewer={viewer}
          className={`${className ?? ""} ${combatLinked.has(inst.iid) ? "combat-linked" : ""}`}
          highlight={highlightFor(inst)}
          onMouseLeave={() => setHoverCombat(null)}
          onClick={() => {
            // Pile de jetons identiques pendant la déclaration d'attaque : envoie le nombre choisi d'un coup.
            if (stack && stack.length > 1 && pending?.kind === "declareAttackers" && inst.controller === viewer && canAttack(db, state, inst)) {
              const d = defaultAttack();
              const n = Math.max(1, stackBatch);
              setAttacks((a) => {
                const next = { ...a };
                for (const g of stack.slice(0, n)) next[g.iid] = { attacker: g.iid, defender: d.defender, ...(d.planeswalker ? { planeswalker: d.planeswalker } : {}) };
                return next;
              });
              return;
            }
            clickBattlefield(inst);
          }}
          onContextMenu={contextFor(inst)}
          onHover={() => {
            setPreview(cardData(db, inst));
            setHoverCombat(inst.iid);
          }}
          badge={badge}
        />
      );
    };
    // Jetons identiques (même état, rien d'attaché, pas en combat) : empilés avec un compteur ×N.
    const groupKey = (inst: CardInstance): string | null => {
      if (!inst.isToken || attachmentsOf(inst.iid).length) return null;
      const h = highlightFor(inst);
      if (h && h !== "playable") return null;
      if (inst.iid in attacks || blocks.some((b) => b.blocker === inst.iid) || state.combat?.attacks.some((a) => a.attacker === inst.iid) || state.combat?.blocks.some((b) => b.blocker === inst.iid)) return null;
      return JSON.stringify([player, inst.name, inst.tapped, inst.sick, inst.damage, inst.counters, inst.boost, inst.grants, inst.chosenColor, inst.chosenType, inst.chosenName, h]);
    };
    const renderRow = (rawList: CardInstance[], cls: string) => {
      const groups = new Map<string, CardInstance[]>();
      const list: CardInstance[] = [];
      for (const inst of rawList) {
        const k = groupKey(inst);
        if (k === null) { list.push(inst); continue; }
        const g = groups.get(k);
        if (g) g.push(inst);
        else { groups.set(k, [inst]); list.push(inst); }
      }
      const toggle = (k: string) => setOpenGroups((prev) => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
      return (
      <div key={cls} className={`bf-row ${cls}`}>
        {list.map((inst) => {
          const k = groupKey(inst);
          const grp = k !== null ? groups.get(k)! : null;
          if (grp && grp.length > 1) {
            const open = openGroups.has(k!);
            const chip = (
              <button className="group-chip" title={open ? "Réempiler ces jetons" : "Voir chaque jeton séparément"} onClick={(e) => (e.stopPropagation(), toggle(k!))}>
                {open ? "▴" : `×${grp.length}`}
              </button>
            );
            if (open)
              return (
                <div key={inst.iid} className="token-group open">
                  {chip}
                  {grp.map((g) => cardFor(g))}
                </div>
              );
            return (
              <div key={inst.iid} className="token-group" style={{ ["--n" as string]: Math.min(grp.length - 1, 3) }}>
                {chip}
                {cardFor(inst, undefined, grp)}
              </div>
            );
          }
          const under = attachmentsOf(inst.iid);
          if (!under.length) return cardFor(inst);
          return (
            <div key={inst.iid} className={`attach-stack ${mine ? "mine" : "theirs"} n${Math.min(under.length, 4)}`}>
              {under.map((a, i) => (
                <div key={a.iid} className="attached" style={{ ["--i" as string]: under.length - i }}>
                  {cardFor(a)}
                </div>
              ))}
              <div className="host">{cardFor(inst)}</div>
            </div>
          );
        })}
      </div>
      );
    };
    const front = renderRow([...creatures, ...others], "nonlands");
    const back = renderRow(landsRow, "lands");
    return <div className={`battlefield ${mine ? "mine" : "theirs"}`}>{mine ? [front, back] : [back, front]}</div>;
  };
  return battlefield;
}

/** Rendu « playerPanel » de la table de jeu. */
export function makePlayerPanel(b: Board) {
  const { state, mode, setPreview, setMenu, viewer, setZoneView, tapAll, startCast, clickHand, chooseTarget, hoveredTargets, highlightFor, contextFor, actor } = b;
  /** Joueur humain dont on attend une action : son panneau clignote. */
  const waitingOn = actor !== null && !b.isAi(actor) ? actor : null;
  const playerPanel = (pid: number) => {
    const p = state.players[pid];
    const targetable = mode.kind === "target" && isValidTarget(state, db, mode.specs[mode.chosen.length], { kind: "player", player: pid }, viewer, mode.iid || undefined);
    const cmdDamage = Object.entries(p.commanderDamage).filter(([, d]) => d > 0);
    return (
      <div
        data-pid={pid}
        className={`player-panel ${targetable ? "hl-target clickable" : ""} ${hoveredTargets.some((t) => t.kind === "player" && t.player === pid) ? "hl-targeted" : ""} ${isActive(state, pid) ? "active" : ""} ${state.winner === null && !p.lost && waitingOn === pid ? "waiting" : ""} ${p.lost ? "lost" : ""}`}
        onClick={() => targetable && chooseTarget({ kind: "player", player: pid })}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, player: pid });
        }}
      >
        <div className="pname">
          {p.name} {isActive(state, pid) && <span className="turn-dot" title="Joueur actif">●</span>}
          {isTwoHeaded(state) && pid !== viewer && sameTeam(state, pid, viewer) && <span className="muted" title="Troll à deux têtes : ton coéquipier"> 🤝</span>}
          {p.lost && " (éliminé)"}
          {passesUntilTurn(state, pid) && <span title="Passe tout jusqu'à son prochain tour"> ⏭</span>}
        </div>
        <div className="life" title={isTwoHeaded(state) ? "Points de vie de l'équipe (partagés)" : undefined}>{p.life}</div>
        <div className="pstats">
          <span title="Main">✋ {p.hand.length}</span>
          <span title="Bibliothèque" className="link" onClick={(e) => (e.stopPropagation(), pid === viewer && setZoneView({ player: pid, zone: "library" }))}>
            📚 {p.library.length}
          </span>
          <span title="Cimetière" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "graveyard" }))}>
            🪦 {p.graveyard.length}
          </span>
          <span title="Exil" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "exile" }))}>
            ⛔ {p.exile.length}
          </span>
          {p.poison > 0 && <span title="Poison">☠ {p.poison}</span>}
          {state.monarch === pid && <span title="Monarque : pioche une carte de plus à la fin de son tour">👑</span>}
          {(p.energy ?? 0) > 0 && <span title="Énergie">⚡ {p.energy}</span>}
          {(p.experience ?? 0) > 0 && <span title="Marqueurs d'expérience">✨ {p.experience} XP</span>}
          {(p.rad ?? 0) > 0 && <span title="Marqueurs de radiation">☢ {p.rad}</span>}
          {p.spellsCast > 0 && <span title="Sorts lancés ce tour (compteur de tempête)">🌪 {p.spellsCast} sort{p.spellsCast > 1 ? "s" : ""}</span>}
          {p.dungeonRoom !== undefined && p.dungeonRoom >= 0 && (
            <span title={`Donjon (${DUNGEON_LABELS[p.dungeon ?? "mine"]?.[0] ?? ""}) : salle atteinte`}>
              🏰 {p.dungeonRoom + 1}/{DUNGEON_LABELS[p.dungeon ?? "mine"]?.[1] ?? "?"}
            </span>
          )}
          {(p.dungeonsDone ?? 0) > 0 && <span title="Donjons terminés">🏁 {p.dungeonsDone}</span>}
          {state.phased.some((i) => state.cards[i]?.controller === pid) && (
            <span title="Permanents hors phase jusqu'au prochain tour du joueur">👻 {state.phased.filter((i) => state.cards[i]?.controller === pid).length}</span>
          )}
          {p.protectedUntilNextTurn && <span title="Protection contre tout jusqu'à son prochain tour">🛡</span>}
        </div>
        {cmdDamage.length > 0 && (
          <div className="cmd-damage">
            {cmdDamage.map(([iid, d]) => (
              <span key={iid} title="Blessures de commandant reçues">
                ⚔ {state.cards[iid]?.name.split(",")[0]} : {d}/21
              </span>
            ))}
          </div>
        )}
        <div className="pool">
          {(Object.entries(p.manaPool) as [ManaColor, number][])
            .filter(([, n]) => n > 0)
            .map(([c, n]) => (
              <span key={c} className={`pip pip-${c}`} title={COLOR_LABEL[c]}>
                {n}
              </span>
            ))}
          {p.restricted.filter((r) => r.n > 0).map((r, i) => (
            <span key={`r${i}`} className={`pip pip-${r.color}`} title={`Mana réservé (${COLOR_LABEL[r.color]}) : ${restrictedLabel(r.only)} seulement`} style={{ outline: "1px dashed currentColor" }}>
              {r.n}*
            </span>
          ))}
          {pid === viewer && (
            <button className="tap-all" title="Engager tous tes permanents qui produisent du mana (raccourci : M)" onClick={(e) => (e.stopPropagation(), tapAll())}>
              ⚡ Tout le mana (M)
            </button>
          )}
        </div>
        <div className="command-zone">
          {p.command.map((iid) => {
            const inst = state.cards[iid];
            const tax = commanderTax(state, inst);
            return (
              <CardView
                state={state}
                key={iid}
                inst={inst}
                highlight={pid === viewer ? highlightFor(inst) : null}
                onClick={pid === viewer ? () => {
                  // Ninjutsu de commandant : le clic propose la liste (lancer ou ninjutsu).
                  if (activatedAbilities(db, state, inst).some((_ab, i) => cannotActivate(db, state, viewer, inst, i) === null)) clickHand(inst);
                  else if (canCastNow(db, state, viewer, inst)) startCast(inst);
                } : undefined}
                onHover={() => setPreview(cardData(db, inst))}
                onContextMenu={contextFor(inst)}
                badge={tax ? `taxe +${tax}` : "commandant"}
              />
            );
          })}
        </div>
      </div>
    );
  };
  return playerPanel;
}

/** Rendu « oppArea » de la table de jeu. */
export function makeOppArea(b: Board) {
  const { state, setPreview, viewer, opponents } = b;
  const playerPanel = makePlayerPanel(b);
  const battlefield = makeBattlefield(b);
  // Disposition : à 3 joueurs, deux adversaires côte à côte en haut ; à 4, une grille 2×2 (moi en bas à gauche).
  // En Troll à deux têtes : l'équipe adverse en haut, mon coéquipier à côté de moi en bas.
  const oppArea = (o: (typeof opponents)[number]) => (
    <div key={o.id} className={`opp-area ${o.lost ? "lost" : ""}`}>
      {playerPanel(o.id)}
      <div className="opp-right">
        <div className="opp-hand">
          {isTwoHeaded(state) && sameTeam(state, o.id, viewer)
            ? // Troll à deux têtes : les coéquipiers peuvent regarder la main l'un de l'autre (810.5).
              o.hand.map((iid) => (
                <img
                  key={iid}
                  className="mini-card"
                  src={cardData(db, state.cards[iid]).imageSmall ?? cardData(db, state.cards[iid]).image}
                  alt={state.cards[iid].name}
                  title={state.cards[iid].name}
                  onMouseEnter={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))
            : o.hand.map((iid) => <div key={iid} className="mini-back" />)}
          {/* Conspicuous Snoop : le dessus de sa bibliothèque est révélé à tous. */}
          {o.library[0] && state.battlefield.some((i) => state.cards[i]?.controller === o.id && /Play with the top card of your library revealed/.test(cardData(db, state.cards[i]).oracleText)) && (
            <img
              className="mini-card"
              src={cardData(db, state.cards[o.library[0]]).imageSmall ?? cardData(db, state.cards[o.library[0]]).image}
              alt={state.cards[o.library[0]].name}
              title={`Dessus de sa bibliothèque : ${state.cards[o.library[0]].name}`}
              onMouseEnter={() => setPreview(cardData(db, state.cards[o.library[0]]))}
            />
          )}
        </div>
        {battlefield(o.id, false)}
      </div>
    </div>
  );
  return oppArea;
}

/** Texte lisible de la restriction d'un mana réservé. */
function restrictedLabel(only: string): string {
  const known: Record<string, string> = {
    sliver: "Sliver", creature: "sorts de créature", creatureOrAbility: "sorts de créature ou capacités", instantSorcery: "éphémères et rituels",
    instantSorceryClass: "éphémères, rituels et classes", legendary: "sorts légendaires", elemental: "sorts d'Élémentaire", devoid: "sorts sans couleur (devoid)",
    auraEquipment: "Auras et Équipements", fromExile: "sorts lancés depuis l'exil", nogeneric: "coût coloré seulement",
  };
  if (known[only]) return known[only];
  if (only.startsWith("type:")) return `sorts de ${only.slice(5)}`;
  return only;
}
