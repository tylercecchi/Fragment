import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/geist";
// Aileron (CC0, public domain), the weights the app uses. It has no 500: medium text falls to 400.
import "@fontsource/aileron/300.css";
import "@fontsource/aileron/400.css";
import "@fontsource/aileron/400-italic.css";
import "@fontsource/aileron/600.css";
import "@fontsource/aileron/700.css";
import "@fontsource/aileron/800.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Iridescent switches shift their pearl as the pointer moves across them, as if tilted to the light.
document.addEventListener("pointermove", (event) => {
  const track = (event.target as Element | null)?.closest?.(".segmented-track") as HTMLElement | null;
  if (!track) return;
  const box = track.getBoundingClientRect();
  const at = Math.round(((event.clientX - box.left) / box.width) * 100);
  track.style.setProperty("--iri", `${at}%`);
  track.style.setProperty("--iri-n", String(at));
}, { passive: true });

// A new choice on a switch sends its rim's colours once around the glass.
document.addEventListener("change", (event) => {
  const track = (event.target as Element | null)?.closest?.(".segmented-track") as HTMLElement | null;
  if (!track) return;
  track.classList.remove("is-spinning");
  void track.offsetWidth;
  track.classList.add("is-spinning");
  track.addEventListener("animationend", () => track.classList.remove("is-spinning"), { once: true });
});
