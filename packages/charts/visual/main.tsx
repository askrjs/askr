import { createIsland } from "@askrjs/askr/boot";
import { VisualCatalog } from "../examples/catalog";
import "../src/styles.css";
import "./visual.css";

const scheme = window.matchMedia("(prefers-color-scheme: dark)");
function syncTheme() {
  document.documentElement.dataset.theme = scheme.matches ? "dark" : "light";
}

syncTheme();
scheme.addEventListener("change", syncTheme);

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Visual lab root is missing.");
createIsland({ root, component: VisualCatalog });
