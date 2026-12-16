import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadCanvasFonts } from "./fonts.js";
import "./styles.css";

// One runtime font snapshot is shared by measurement, editing and export.
let fontLoad: Promise<void> | undefined;
function FontBootstrap() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    fontLoad ??= loadCanvasFonts().catch((cause) => { fontLoad = undefined; throw cause; });
    void fontLoad.then(() => { if (active) setReady(true); }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "Canvas fonts could not be loaded.");
    });
    return () => { active = false; };
  }, [attempt]);
  if (ready) return <App />;
  return <main className="font-bootstrap">
    <h1>Vibe Canvas</h1>
    <p role={error ? "alert" : "status"}>{error || "Preparing canvas fonts…"}</p>
    {error && <button onClick={() => setAttempt((value) => value + 1)}>Retry font loading</button>}
  </main>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FontBootstrap />
  </StrictMode>,
);
