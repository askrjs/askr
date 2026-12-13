---
name: askr-auth-access
description: "Configure Askr route requirements and provider sessions. Use for signed-out redirects, forbidden pages, session changes and identity-scoped data across SSR and browser navigation."
license: Apache-2.0
---

# Askr access and sessions

Identify the app's existing authority. A manual resolver and a server-owned
provider session have different boot contracts. Keep the server responsible
for authorizing each operation and record. Navigation visibility is a
presentation choice.

## Bad

Hide the Billing link from everyone without `billing.manage`, then
protect the page with only `requireUser()`. A signed-in user opening a
bookmark can still reach the page without that permission.

## Good

Require sign-in for the group and the billing permission for the page.
Keep the sign-in link outside the group. A signed-in user without access
should see the forbidden view and stay signed in.

This example assumes a configured same-origin session server and a registered
provider. Preserve the exact auth object supplied by the factory.

```tsx
import { requirePermission, requireUser } from "@askrjs/auth";
import { createRouteRegistry, createSessionAuth, group, route }
  from "@askrjs/askr/router";

const auth = createSessionAuth({ loginPath: "/login" });
export const registry = createRouteRegistry(() => {
  route("/login", () => (
    <a href={auth.loginHref("google", { returnTo: "/billing" })}>Sign in</a>
  ));
  group({ auth: requireUser(), forbidden: () => <p>Billing access required.</p> }, () => {
    route("/billing", () => <h1>Billing</h1>, {
      auth: requirePermission("billing.manage"),
    });
  });
}, { auth });
```

- Keep login outside the protected group. Scope elevated requirements to
  the narrowest branch. Use the app's validated internal return destination.
  Distinguish anonymous, authenticated but denied, and unavailable session
  service. A service failure should not start a redirect loop.
- For `createSessionAuth` let the binding own its isolated data runtime.
  Omit a custom runtime on that root. Keep provider tokens on the server.
  Provider consent and application permissions answer different questions.
- On recognized interaction failures, pass the already decoded problem or
  fetch result to `auth.handleAuthFailure`. It does not replay the operation.
  Revalidate the current identity before offering a retry.
- For generated provider wiring, check `askr add auth --help` and the
  starter's server entry. A static-only deployment cannot host request-time
  sessions. Replace demo identity sources when connecting a real provider.

Check the same URL by direct request and client navigation under each
access state. Switch users while a private read is pending. Confirm old
content, metadata and cached rows cannot appear under the new identity.
