import { db } from "../db.ts";
import type { CardInstance, GameState } from "../../engine/types.ts";
import { cardImage, isSecret, shownName } from "./cardImage.ts";
import { doorOpen } from "../../engine/cards/lib/rooms.ts";
import { cardData, isBattle, isCreature, isPlaneswalker, power, toughness } from "../../engine/characteristics.ts";

const COLOR_LABEL: Record<string, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };

interface Props {
  inst: CardInstance;
  state: GameState;
  faceDown?: boolean;
  size?: "small" | "normal";
  highlight?: "playable" | "selected" | "attacking" | "blocking" | "target" | "targeted" | null;
  onClick?(): void;
  onContextMenu?(e: React.MouseEvent): void;
  onHover?(): void;
  onMouseLeave?(): void;
  badge?: string;
  /** Joueur qui regarde (point de vue) : sans lui, une créature face cachée reste secrète. */
  viewer?: number;
  className?: string;
}

export function CardView({ inst, state, faceDown, size = "small", highlight, onClick, onContextMenu, onHover, onMouseLeave, badge, className, viewer }: Props) {
  const card = inst.token ?? cardData(db, inst);
  const secret = isSecret(inst, viewer);
  const img = faceDown ? null : cardImage(db, inst, size === "small" ? "small" : "large", viewer);
  const onField = inst.zone === "battlefield";
  const creature = card && onField && isCreature(card);
  const pw = card && onField && isPlaneswalker(card);
  const battle = card && onField && isBattle(card);
  const counters = Object.entries(inst.counters).filter(([k, v]) => v > 0 && k !== "loyalty" && !(battle && k === "defense"));
  // Choix faits en arrivant (Painter's Servant, Utopia Sprawl, Cloud Key, Phyrexian Revoker…).
  // Bataille : le joueur qui la protège.
  const protector = battle && inst.protector !== undefined ? `🛡 ${state.players[inst.protector]?.name ?? "?"}` : "";
  const chosen = onField && !faceDown ? [protector, inst.chosenColor && COLOR_LABEL[inst.chosenColor], inst.chosenType, inst.chosenName].filter(Boolean).join(" · ") : "";

  // Salle (Room) : état des deux portes.
  const room = onField && !faceDown && card && card.typeLine.includes("Room") && card.faces?.length === 2 ? card.faces : null;
  const doors = room ? room.map((f, i) => `${doorOpen(inst, i as 0 | 1) ? "🔓" : "🔒"} ${f.name}`).join(" · ") : "";

  return (
    <div
      className={`gcard ${size} ${inst.tapped ? "tapped" : ""} ${highlight ? `hl-${highlight}` : ""} ${onClick ? "clickable" : ""} ${inst.token ? "token" : ""} ${inst.faceDown ? "face-down" : ""} ${className ?? ""}`}
      onClick={onClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu(e);
        }
      }}
      onMouseEnter={onHover}
      onMouseLeave={onMouseLeave}
      data-iid={inst.iid}
      title={faceDown ? "" : shownName(inst, viewer)}
    >
      {img ? <img src={img} alt={shownName(inst, viewer)} draggable={false} /> : <div className="card-back">{faceDown ? "" : secret ? "Face cachée" : inst.name}</div>}
      {inst.faceDown && !faceDown && !secret && <span className="gbadge fd-label">Face cachée</span>}
      {creature && (
        <span className={`pt ${inst.damage ? "damaged" : ""}`}>
          {power(db, state, inst)}/{toughness(db, state, inst) - inst.damage}
        </span>
      )}
      {pw && <span className="pt loyalty">{inst.counters.loyalty ?? 0}</span>}
      {battle && (
        <span className="pt defense" title="Défense : marqueurs restants avant que la bataille soit vaincue">
          ⚔ {inst.counters.defense ?? 0}
        </span>
      )}
      {counters.length > 0 && (
        <span className="counters">
          {counters.map(([k, v]) => (
            <span key={k}>
              {v}× {k}
            </span>
          ))}
        </span>
      )}
      {chosen && (
        <span className={`chosen ${inst.chosenColor ? `c-${inst.chosenColor}` : ""}`} title={`Choisi : ${chosen}`}>
          {chosen}
        </span>
      )}
      {doors && (
        <span className="chosen" title="Portes de la Salle (🔒 verrouillée, 🔓 déverrouillée) : clic sur la carte → Déverrouiller">
          {doors}
        </span>
      )}
      {onField && inst.sick && creature && <span className="sick" title="Mal d'invocation">zZ</span>}
      {badge && <span className="gbadge">{badge}</span>}
    </div>
  );
}
