import { createSPA } from "@askrjs/askr/boot";
import { createRouteRegistry, route } from "@askrjs/askr/router";
import Home from "./pages/home";

const registry = createRouteRegistry(() => route("/", Home));
await createSPA({ root: "#app", registry });
