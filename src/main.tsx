import React from "react";
import ReactDOM from "react-dom/client";
import App from "./ui/App";
import { ReplyDepsProvider } from "./ui/reply-deps";
import "@fontsource/figtree/latin-400.css";
import "@fontsource/figtree/latin-500.css";
import "@fontsource/figtree/latin-600.css";
import "@fontsource/figtree/latin-700.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "katex/dist/katex.min.css";
import "./ui/styles/tokens.css";
import "./ui/styles/readout.css";
import {
  applyAccent,
  applyAppearance,
  applyTheme,
  loadAccent,
  loadAppearance,
  loadTheme,
} from "./ui/prefs";

const accent = loadAccent();
applyAppearance(loadAppearance());
applyAccent(accent);
applyTheme(loadTheme(), accent);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ReplyDepsProvider>
      <App />
    </ReplyDepsProvider>
  </React.StrictMode>,
);
