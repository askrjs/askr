---
name: askr-env-config
description: "Separate Askr build settings, browser-visible runtime config and server-only dependencies. Use for Vite environment flags, API origins, deployment differences and starter mocks."
license: Apache-2.0
---

# Askr configuration

Trace a setting from its source to the code that reads it. Record when
the value must change and whether every visitor may see it.

| Lifetime | Place to read it | Failure mode to check |
| --- | --- | --- |
| Client build | Existing Vite environment contract at the client entry | Changing a server variable after build leaves the browser bundle unchanged. |
| Deployment | Validated public configuration supplied at boot | A cached document can hold another deployment's configuration. |
| Server process | Server entry or dependency factory | Shared imports can accidentally bring a server module into a client build. |
| Request | Request context or loader | Module globals can share one visitor's state with another request. |

## Bad

`Boolean(input.showReports)` enables reports when the deployment sets
`showReports="false"`. Every nonempty string is truthy, including typos.

## Good

Parse the string once at startup. Enable reports only for `"true"`,
default an absent flag to off, and surface a misspelling like `"flase"`
before the app renders.

```ts
export function publicConfig(input: { apiOrigin: string; showReports?: string }) {
  const url = new URL(input.apiOrigin);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Expected an HTTP(S) API origin");
  }
  const flag = input.showReports ?? "false";
  if (flag !== "true" && flag !== "false") throw new Error("Invalid showReports flag");
  return { apiOrigin: url.origin, showReports: flag === "true" };
}
```

This parser is for an origin. Preserve a required API path prefix in a
separate base-URL contract. Prefer relative requests for same-origin
browser APIs when supported. A server-side fetch may need an absolute URL.
Pass config into the adapter factory. Keep feature flags distinct from
permissions. Avoid copying an entire environment into serialized state.

Check that SSR and initial hydration use the same public values. For a
static build, decide whether the value is baked in or supplied by a
separate runtime document. Exercise missing config, the string `"false"`,
a different deployment origin and production startup without mock data.
Use synthetic values to check the emitted client assets.
