import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/cinzel/latin-700.css";
import "./styles.css";
import "./game/game.css";
import "./look-new.css";
import { applyLook } from "./look.ts";
import { applyComfort } from "./comfort.ts";

applyLook();
applyComfort();
createRoot(document.getElementById("root")!).render(<App />);
