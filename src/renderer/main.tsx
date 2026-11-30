import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import "./game/game.css";

createRoot(document.getElementById("root")!).render(<App />);
