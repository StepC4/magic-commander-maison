// Écran d'accueil du nouveau look : menu à gauche, commandants des decks qui flottent à droite.
import { db } from "./db.ts";
import { lookupCard } from "../shared/cards.ts";
import type { Deck } from "../shared/deckValidation.ts";
import { APP_VERSION } from "./net/protocol.ts";

interface Props {
  decks: Deck[];
  onPlay(): void;
  onDecks(): void;
  onStats(): void;
  onOptions(): void;
}

const MOTE_COLORS = ["#F3E9C6", "#4A90DB", "#8E7AA3", "#E0603F", "#4CAE6E"];
const MOTES = [[60, 78], [67, 91], [72, 71], [78, 84], [83, 97], [89, 66], [93, 80], [62, 58], [70, 99], [82, 60], [90, 92], [75, 95], [65, 69], [86, 75]];

export function HomeScreen({ decks, onPlay, onDecks, onStats, onOptions }: Props) {
  // Trois commandants à l'affiche : ceux des decks les plus récemment modifiés.
  const shown = [...decks]
    .filter((d) => d.commanders.length)
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .map((d) => lookupCard(db, d.commanders[0]))
    .filter((c) => c?.image)
    .slice(0, 3);
  const slots = [
    { cls: "home-card side left", style: { animationDelay: "0s" } },
    { cls: "home-card side right", style: { animationDelay: "1.2s" } },
    { cls: "home-card hero", style: { animationDelay: ".6s" } },
  ];
  return (
    <div className="home">
      {MOTES.map(([x, y], i) => (
        <div
          key={i}
          className="home-mote"
          aria-hidden="true"
          style={{ left: `${x}%`, top: `${y}%`, width: 3 + (i % 3), height: 3 + (i % 3), background: MOTE_COLORS[i % 5], boxShadow: `0 0 8px ${MOTE_COLORS[i % 5]}`, animationDelay: `${i * 0.5}s` }}
        />
      ))}
      <div className="home-left">
        <div className="home-title">
          <div className="home-dots" aria-hidden="true">
            {MOTE_COLORS.map((c) => (
              <span key={c} style={{ background: c, boxShadow: `0 0 10px ${c}` }} />
            ))}
          </div>
          <h1>
            Magic Commander
            <br />
            <span>Maison</span>
          </h1>
          <p>Commander multijoueur, de 2 à 4 joueurs, autour de la même table.</p>
        </div>
        <nav className="home-menu" aria-label="Menu principal">
          <button className="home-btn main" onClick={onPlay}>
            Nouvelle partie
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </button>
          <button className="home-btn" onClick={onDecks}>
            Mes decks<span>Importer, éditer</span>
          </button>
          <button className="home-btn" onClick={onStats}>
            Statistiques<span>Victoires, durées</span>
          </button>
          <button className="home-btn" onClick={onOptions}>
            Options<span>Look, animations</span>
          </button>
          <button className="home-btn" onClick={() => window.close()}>
            Quitter<span />
          </button>
        </nav>
        <div className="home-version">Version {APP_VERSION} · Échap pour revenir au menu</div>
      </div>
      <div className="home-right" aria-hidden="true">
        <div className="home-ring" />
        <div className="home-ring inner" />
        {shown.map((c, i) => (
          <div key={c!.name} className={slots[i].cls} style={slots[i].style}>
            <img src={c!.image} alt="" draggable={false} />
          </div>
        ))}
      </div>
    </div>
  );
}
