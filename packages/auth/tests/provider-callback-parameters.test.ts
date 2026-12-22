import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAppleProvider } from "../src/providers/apple";
import { createAuth0Provider } from "../src/providers/auth0";
import { createGoogleProvider } from "../src/providers/google";
import { createMicrosoftProvider } from "../src/providers/microsoft";
import { createOidcProvider } from "../src/server";
import {
  appleFixture,
  appleKey,
  closeAppleFixtures,
  keyId,
  servicesId,
  teamId,
} from "./provider-apple-fixture";
import {
  appOrigin,
  clientId,
  clientSecret,
  closePresetFixtures,
  presetFixture,
} from "./provider-preset-fixture";

afterEach(async () => {
  await closePresetFixtures();
  await closeAppleFixtures();
});

const canary = "IGNORED_CALLBACK_CANARY";
const tenant = "12345678-1234-1234-1234-123456789abc";
const microsoftIssuer = `https://login.microsoftonline.com/${tenant}/v2.0`;

// Names a hostile or unusual callback could use to smuggle application or token state.
const smuggled: Record<string, string> = {
  id_token: canary,
  access_token: canary,
  nonce: canary,
  code_verifier: canary,
  redirect_uri: `https://foreign.test/${canary}`,
  returnTo: `https://foreign.test/${canary}`,
};

const presets = [
  {
    name: "google",
    create: () => createGoogleProvider({ id: "google", clientId, clientSecret }),
    endpoints: {
      authorization: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      jwks: "https://www.googleapis.com/oauth2/v3/certs",
      resourceParameter: null,
    },
    claims: {},
    success: {
      scope: "email profile openid https://www.googleapis.com/auth/userinfo.email",
      authuser: "0",
      prompt: "consent",
      hd: "example.com",
      iss: "https://accounts.google.com",
    },
    failure: { error: "access_denied", authuser: "0", hd: "example.com", prompt: "none" },
  },
  {
    name: "microsoft",
    create: () =>
      createMicrosoftProvider({ id: "microsoft", tenantId: tenant, clientId, clientSecret }),
    endpoints: {
      authorization: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      jwks: "https://login.microsoftonline.com/common/discovery/v2.0/keys",
      logout: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/logout`,
      resourceParameter: null,
    },
    claims: { tid: tenant },
    success: { session_state: "session", client_info: canary, iss: microsoftIssuer },
    failure: {
      error: "access_denied",
      error_description: "AADSTS65004: the user declined to consent.",
      error_uri: "https://login.microsoftonline.com/error?code=65004",
      error_subcode: "cancel",
    },
  },
  {
    name: "auth0",
    create: () =>
      createAuth0Provider({ id: "auth0", domain: "tenant.auth0.test", clientId, clientSecret }),
    endpoints: {
      authorization: "https://tenant.auth0.test/authorize",
      token: "https://tenant.auth0.test/oauth/token",
      jwks: "https://tenant.auth0.test/.well-known/jwks.json",
      resourceParameter: "audience",
    },
    claims: {},
    success: { organization: "org_unrequested", organization_name: "foreign" },
    failure: {
      error: "unauthorized",
      error_description: "Access denied.",
      tracking: canary,
    },
  },
  {
    name: "oidc",
    create: () =>
      createOidcProvider({
        id: "oidc",
        issuer: "https://issuer.example.test",
        clientId,
        clientAuthentication: { method: "client_secret_post", secret: clientSecret },
      }),
    endpoints: {
      authorization: "https://issuer.example.test/authorize",
      token: "https://issuer.example.test/token",
      jwks: "https://issuer.example.test/jwks",
    },
    claims: {},
    success: { session_state: "session", scope: "openid", vendor_extension: canary },
    failure: { error: "login_required", vendor_extension: canary },
  },
] as const;

type Failure = Record<string, string>;
function deny(fields: URLSearchParams, failure: Failure) {
  fields.delete("code");
  for (const [name, value] of Object.entries({ ...failure, ...smuggled })) fields.set(name, value);
}
async function rejectsSafely(callback: () => Promise<Response>) {
  const error = await callback().then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toMatchObject({ code: "invalid-callback" });
  expect(String(error) + JSON.stringify(error)).not.toContain(canary);
}

describe.each(presets)("$name callback parameters", (preset) => {
  it("completes sign-in and forwards no unrecognised parameter", async () => {
    const f = await presetFixture(preset.create(), preset.endpoints);
    f.setClaims(preset.claims);
    const started = await f.start();
    for (const [name, value] of Object.entries({ ...preset.success, ...smuggled }))
      started.callback.searchParams.set(name, value);
    const signed = await f.complete(started);
    const context = await f.engine.resolve(f.appRequest(signed.cookie));
    expect(context.authenticated).toBe(true);
    expect([...f.requests[0]!.fields.keys()].sort()).toEqual([
      "client_id",
      "client_secret",
      "code",
      "code_verifier",
      "grant_type",
      "redirect_uri",
    ]);
    expect(
      String(f.requests[0]!.fields) +
        JSON.stringify(context) +
        JSON.stringify([...signed.response.headers]),
    ).not.toContain(canary);
  });

  it("rejects an error callback that carries extra parameters and consumes the attempt", async () => {
    const f = await presetFixture(preset.create(), preset.endpoints);
    const started = await f.start();
    const original = new URL(started.callback);
    deny(started.callback.searchParams, preset.failure);
    const request = new Request(started.callback, { headers: { cookie: started.cookie } });
    await rejectsSafely(() => f.engine.callback(request, { provider: preset.name }));
    const finalized = await f.engine.finalize(request, new Response(null, { status: 400 }));
    expect(finalized.headers.getSetCookie()).toEqual([
      expect.stringMatching(new RegExp(`^__Host-askr-txn-${preset.name}=;.*Max-Age=0`, "u")),
    ]);
    await expect(
      f.engine.callback(new Request(original, { headers: { cookie: started.cookie } }), {
        provider: preset.name,
      }),
    ).rejects.toMatchObject({ code: "invalid-transaction" });
    expect(f.exchanges).toBe(0);
  });
});

describe("apple callback parameters", () => {
  const provider = () =>
    createAppleProvider({
      id: "apple",
      servicesId,
      teamId,
      keyId,
      privateKey: { ...appleKey },
    });
  const user = JSON.stringify({ name: { firstName: "Ada", lastName: "Lovelace" } });

  it("completes sign-in and passes only the bounded name hint to the application", async () => {
    const seen: unknown[] = [];
    const f = await appleFixture(provider(), {
      onSignIn: ({ signal: _signal, ...input }) => {
        seen.push(input);
      },
    });
    f.setUser(user);
    const started = await f.start();
    for (const [name, value] of Object.entries(smuggled)) started.fields.set(name, value);
    const signed = await f.complete(started);
    expect(seen).toEqual([
      expect.objectContaining({ profileHint: { givenName: "Ada", familyName: "Lovelace" } }),
    ]);
    expect(
      JSON.stringify(seen) +
        String(f.requests[0]!.fields) +
        JSON.stringify([...signed.response.headers]),
    ).not.toContain(canary);
  });

  it("rejects an error callback that carries extra parameters", async () => {
    const f = await appleFixture(provider());
    const started = await f.start();
    deny(started.fields, { error: "user_cancelled_authorize" });
    await rejectsSafely(() => f.engine.callback(f.callbackRequest(started), { provider: "apple" }));
    expect(f.exchanges).toBe(0);
  });

  it("still rejects a repeated user field alongside extra parameters", async () => {
    const f = await appleFixture(provider());
    f.setUser(user);
    const started = await f.start();
    const request = f.callbackRequest(started);
    const body = new URLSearchParams(await request.text());
    body.append("user", user);
    body.set("vendor_extension", canary);
    await rejectsSafely(() =>
      f.engine.callback(
        new Request(`${new URL(request.url).origin}/auth/callback/apple`, {
          method: "POST",
          headers: request.headers,
          body: String(body),
        }),
        { provider: "apple" },
      ),
    );
    expect(f.exchanges).toBe(0);
  });
});

describe("Google hosted domain", () => {
  const google = presets[0];
  const hosted = () =>
    createGoogleProvider({ id: "google", clientId, clientSecret, hostedDomain: "example.com" });

  it.each(["foreign.test", "", "example.com"])(
    "signs in on the signed hd claim whatever the callback hd %j says",
    async (hd) => {
      const f = await presetFixture(hosted(), google.endpoints);
      f.setClaims({ hd: "example.com" });
      const started = await f.start();
      started.callback.searchParams.set("hd", hd);
      const signed = await f.complete(started);
      expect(signed.response.headers.get("location")).toBe(`${appOrigin}/private?tab=one#section`);
    },
  );

  it.each([undefined, "foreign.test"])(
    "rejects signed hd %j despite a forged callback hd",
    async (claim) => {
      const f = await presetFixture(hosted(), google.endpoints);
      f.setClaims({ hd: claim });
      const started = await f.start();
      started.callback.searchParams.set("hd", "example.com");
      await expect(f.complete(started)).rejects.toMatchObject({ code: "invalid-callback" });
      expect(f.exchanges).toBe(1);
    },
  );
});
