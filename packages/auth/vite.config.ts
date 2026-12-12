import { defineConfig } from "vite-plus";
import { unitTests, coverage, library } from "../../tooling/vite.js";

export default defineConfig({
  test: {
    ...unitTests,
    coverage: {
      ...coverage,
      reporter: ["text", "json", "json-summary", "html"],
    },
  },
  pack: {
    ...library,
    entry: {
      index: "src/index.ts",
      jwt: "src/jwt.ts",
      oidc: "src/oidc.ts",
      server: "src/server.ts",
      "providers/auth0": "src/providers/auth0.ts",
      "providers/microsoft": "src/providers/microsoft.ts",
      "providers/google": "src/providers/google.ts",
      "providers/apple": "src/providers/apple.ts",
      saml: "src/saml.ts",
      mfa: "src/mfa.ts",
      "webauthn-client": "src/webauthn-client.ts",
    },
    sourcemap: "hidden",
    deps: {
      resolveDepSubpath: true,
      neverBundle: [/^node:/],
    },
  },
});
