import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createJwtSigner } from "../src/jwt";
import { codeChallenge } from "../src/oidc-crypto";
import { createOidcProvider, createProviderSession } from "../src/server";
import type {
  OidcProviderOptions,
  ProviderSessionOptions,
  ProviderSessionRecord,
} from "../src/server";
import { memoryAuthority, sessionSealer } from "../src/provider-session-storage";

const origin = "https://app.test";
const issuer = "https://provider.test";
const key = Buffer.alloc(32, 19).toString("base64url");
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signer = createJwtSigner({
  privateKey: pair.privateKey.export({ format: "jwk" }),
  kid: "one",
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function cookies(response: Response, previous = "") {
  const jar = new Map(
    previous
      .split("; ")
      .filter(Boolean)
      .map((part) => part.split("=", 2) as [string, string]),
  );
  for (const value of response.headers.getSetCookie()) {
    const [name, content] = value.split(";", 1)[0]!.split("=", 2);
    if (content) jar.set(name!, content);
    else jar.delete(name!);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function fixture(
  responseMode: "query" | "form_post" = "query",
  configure: {
    provider?: Partial<OidcProviderOptions>;
    session?: Partial<ProviderSessionOptions["session"]>;
    clockSkewSeconds?: number;
    onSignIn?: ProviderSessionOptions["onSignIn"];
    ignoreCancellation?: boolean;
  } = {},
) {
  let now = 1_800_000_000_000;
  let exchanges = 0;
  let refreshes = 0;
  let jwksRequests = 0;
  let discoveries = 0;
  let discoveryFails = false;
  let refreshError: string | undefined;
  let padding = "";
  const refreshTokens = new Set<string>();
  const refreshSignals: AbortSignal[] = [];
  const pendingTransports = new Set<Promise<Response>>();
  let delay: Promise<void> | undefined;
  let jwksDelay: Promise<void> | undefined;
  let claims: Record<string, unknown> = {};
  const codes = new Map<string, { nonce: string; challenge: string }>();
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, issuer);
      const json = (body: unknown) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(body));
      };
      if (url.pathname === "/.well-known/openid-configuration") {
        discoveries++;
        if (discoveryFails) {
          response.statusCode = 503;
          return response.end();
        }
        return json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (url.pathname === "/jwks") {
        jwksRequests++;
        await jwksDelay;
        return json({
          keys: [{ ...pair.publicKey.export({ format: "jwk" }), kid: "one", alg: "RS256" }],
        });
      }
      if (url.pathname === "/authorize") {
        const code = crypto.randomUUID();
        codes.set(code, {
          nonce: url.searchParams.get("nonce")!,
          challenge: url.searchParams.get("code_challenge")!,
        });
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", url.searchParams.get("state")!);
        response.writeHead(302, { location: callback.href });
        response.end();
        return;
      }
      if (url.pathname === "/token") {
        let body = "";
        for await (const chunk of request) body += chunk;
        const form = new URLSearchParams(body);
        expect(request.headers.authorization).toBe(`Basic ${btoa("client:SECRET_CANARY")}`);
        if (form.get("grant_type") === "refresh_token") {
          refreshes++;
          const sequence = refreshes;
          expect(refreshTokens.delete(form.get("refresh_token")!)).toBe(true);
          await delay;
          if (refreshError) {
            response.statusCode = 400;
            return json({ error: refreshError, error_description: "PRIVATE_ERROR_CANARY" });
          }
          refreshTokens.add(`ROTATED_${sequence}${padding}`);
          return json({
            access_token: `RENEWED_${sequence}${padding}`,
            refresh_token: `ROTATED_${sequence}${padding}`,
            token_type: "Bearer",
            expires_in: 60,
            scope: form.get("scope") ?? undefined,
            ...(configure.provider?.capabilities?.renewal === "account-check" && {
              id_token: await signer.sign({
                claims: {
                  iss: issuer,
                  sub: "account-one",
                  aud: "client",
                  iat: now / 1000,
                  exp: now / 1000 + 600,
                },
              }),
            }),
          });
        }
        exchanges++;
        const stored = codes.get(form.get("code")!);
        codes.delete(form.get("code")!);
        expect(form.get("grant_type")).toBe("authorization_code");
        expect(form.get("redirect_uri")).toBe(`${origin}/auth/callback/oidc`);
        expect(stored).toBeDefined();
        expect(await codeChallenge(form.get("code_verifier")!)).toBe(stored!.challenge);
        await delay;
        const refreshToken = `REFRESH_CANARY_${exchanges}${padding}`;
        refreshTokens.add(refreshToken);
        return json({
          access_token: `ACCESS_CANARY${padding}`,
          refresh_token: refreshToken,
          token_type: "Bearer",
          expires_in: 60,
          id_token: await signer.sign({
            claims: {
              iss: issuer,
              sub: "account-one",
              aud: "client",
              nonce: stored!.nonce,
              iat: now / 1000,
              exp: now / 1000 + 600,
              email: "PRIVATE_EMAIL_CANARY",
              ...claims,
            },
          }),
        });
      }
      response.statusCode = 404;
      response.end();
    } catch {
      response.statusCode = 400;
      response.end("provider failure");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected owned HTTP listener");
  const providerFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    expect(url.origin).toBe(issuer);
    if (
      url.pathname === "/token" &&
      init?.body instanceof URLSearchParams &&
      init.body.get("grant_type") === "refresh_token" &&
      init.signal
    )
      refreshSignals.push(init.signal);
    const transport = fetch(
      `http://127.0.0.1:${address.port}${url.pathname}${url.search}`,
      configure.ignoreCancellation ? { ...init, signal: undefined } : init,
    );
    pendingTransports.add(transport);
    void transport.then(
      () => pendingTransports.delete(transport),
      () => pendingTransports.delete(transport),
    );
    return transport;
  };
  const provider = createOidcProvider({
    id: "oidc",
    issuer,
    clientId: "client",
    clientAuthentication: { method: "client_secret_basic", secret: "SECRET_CANARY" },
    responseMode,
    ...configure.provider,
  });
  const options = {
    origin,
    providers: [provider],
    session: { secrets: [key], ...configure.session },
    fetch: providerFetch,
    clock: () => now,
    clockSkewSeconds: configure.clockSkewSeconds,
    onSignIn: configure.onSignIn,
  };
  const engine = createProviderSession(options);
  cleanup.push(() => engine.close());
  async function start(
    cookie = "",
    login: { resource?: string; scopes?: readonly string[]; returnTo?: string } = {},
    target = engine,
  ) {
    const request = new Request(`${origin}/auth/login/oidc`, { headers: { cookie } });
    const response = await target.finalize(
      request,
      await target.login(request, { provider: "oidc", returnTo: "/private?tab=one", ...login }),
    );
    const authorization = response.headers.get("location")!;
    const result = await providerFetch(authorization, { redirect: "manual" });
    return {
      cookie: cookies(response, cookie),
      location: result.headers.get("location")!,
      response,
      authorization,
    };
  }
  function callback(location: string, cookie: string, mutate?: (fields: URLSearchParams) => void) {
    const url = new URL(location);
    mutate?.(url.searchParams);
    return responseMode === "form_post"
      ? new Request(`${origin}/auth/callback/oidc`, {
          method: "POST",
          headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
          body: url.searchParams,
        })
      : new Request(url, { headers: { cookie } });
  }
  async function signIn(login: { resource?: string; scopes?: readonly string[] } = {}) {
    const started = await start("", login);
    const request = callback(started.location, started.cookie);
    const response = await engine.finalize(
      request,
      await engine.callback(request, { provider: "oidc" }),
    );
    return { cookie: cookies(response, started.cookie), response, request };
  }
  return {
    engine,
    options,
    provider,
    start,
    callback,
    signIn,
    exchanges: () => exchanges,
    refreshes: () => refreshes,
    jwksRequests: () => jwksRequests,
    discoveries: () => discoveries,
    discoveryFails: (value: boolean) => {
      discoveryFails = value;
    },
    refreshSignals: () => [...refreshSignals],
    pendingTransports: () => [...pendingTransports],
    refreshError: (value: string) => {
      refreshError = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
    delay: (promise: Promise<void>) => {
      delay = promise;
    },
    jwksDelay: (promise: Promise<void>) => {
      jwksDelay = promise;
    },
    tokenLength: (length: number) => {
      padding = "x".repeat(length);
    },
    claims: (value: Record<string, unknown>) => {
      claims = value;
    },
  };
}

it("validates real signed HTTP OIDC exchange and exposes only minimal identity", async () => {
  const f = await fixture();
  const started = await f.start();
  expect(started.response.status).toBe(303);
  const authorization = new URL(started.authorization);
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  const request = f.callback(started.location, started.cookie);
  const response = await f.engine.finalize(
    request,
    await f.engine.callback(request, { provider: "oidc" }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`${origin}/private?tab=one`);
  const auth = await f.engine.resolve(
    new Request(`${origin}/private`, { headers: { cookie: cookies(response, started.cookie) } }),
  );
  expect(auth.authenticated).toBe(true);
  expect(auth.principal).toEqual({
    id: JSON.stringify([issuer, "account-one"]),
    subject: "account-one",
  });
  expect(Object.keys(auth.session!).sort()).toEqual(["expiresAt", "id", "subject"]);
  expect(JSON.stringify(auth) + JSON.stringify([...response.headers])).not.toMatch(
    /ACCESS_CANARY|REFRESH_CANARY|SECRET_CANARY|PRIVATE_EMAIL_CANARY/,
  );
  expect(response.headers.getSetCookie().find((s) => s.startsWith("__Host-askr-session="))).toMatch(
    /Path=\/;.*HttpOnly;.*Secure;.*SameSite=Lax/,
  );
  expect(f.exchanges()).toBe(1);
});

it("atomically consumes a copied transaction before either concurrent exchange", async () => {
  const f = await fixture();
  const started = await f.start();
  const results = await Promise.allSettled(
    [0, 1].map(() =>
      f.engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" }),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "invalid-transaction" },
  });
  expect(f.exchanges()).toBe(1);
});

it.each(["wrong-state", "denial", "duplicate-code"])(
  "consumes %s callbacks and cannot replay the original cookie",
  async (failure) => {
    const f = await fixture();
    const started = await f.start();
    const request = f.callback(started.location, started.cookie, (p) => {
      if (failure === "wrong-state") p.set("state", "bad");
      if (failure === "denial") p.set("error", "PROVIDER_ERROR_CANARY");
      if (failure === "duplicate-code") p.append("code", "second");
    });
    await expect(f.engine.callback(request, { provider: "oidc" })).rejects.toMatchObject({
      code: "invalid-callback",
    });
    const finalized = await f.engine.finalize(
      request,
      new Response("safe failure", { status: 400 }),
    );
    expect(
      finalized.headers
        .getSetCookie()
        .some((value) => value.startsWith("__Host-askr-txn-oidc=;") && value.includes("Max-Age=0")),
    ).toBe(true);
    await expect(
      f.engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" }),
    ).rejects.toMatchObject({ code: "invalid-transaction" });
    expect(f.exchanges()).toBe(0);
  },
);

const protocolParameters = [
  "state",
  "code",
  "error",
  "error_description",
  "error_uri",
  "session_state",
  "iss",
  "user",
];
describe.each(["query", "form_post"] as const)("%s callback parameters", (responseMode) => {
  async function attempt(mutate: (fields: URLSearchParams) => void) {
    const f = await fixture(responseMode);
    const started = await f.start();
    const request = f.callback(started.location, started.cookie, mutate);
    return { f, result: f.engine.callback(request, { provider: "oidc" }) };
  }
  async function rejects(mutate: (fields: URLSearchParams) => void) {
    const { f, result } = await attempt(mutate);
    await expect(result).rejects.toMatchObject({ code: "invalid-callback" });
    expect(f.exchanges()).toBe(0);
  }

  it.each(protocolParameters)("rejects a repeated %s", async (name) => {
    await rejects((fields) => {
      const value = fields.get(name) ?? (name === "iss" ? issuer : "value");
      fields.set(name, value);
      fields.append(name, value);
    });
  });

  it("rejects a repeated unrecognised parameter", async () => {
    await rejects((fields) => {
      fields.append("authuser", "0");
      fields.append("authuser", "0");
    });
  });

  it("counts unrecognised parameters towards the parameter limit", async () => {
    const extend = (count: number) => (fields: URLSearchParams) => {
      for (let index = fields.size; index < count; index++) fields.set(`extra${index}`, "value");
    };
    await rejects(extend(33));
    expect((await (await attempt(extend(32))).result).status).toBe(303);
  });

  it("counts unrecognised parameters towards the size limit", async () => {
    await rejects((fields) => fields.set("extra", "x".repeat(32_768)));
  });

  it("keeps the issuer check when other parameters are present", async () => {
    await rejects((fields) => {
      fields.set("iss", "https://foreign.example.test");
      fields.set("issuer", issuer);
    });
  });

  it.each(["state", "code"])("does not accept a differently cased %s", async (name) => {
    await rejects((fields) => {
      fields.set(name.toUpperCase(), fields.get(name)!);
      fields.delete(name);
    });
  });
});

it("correlates form_post without a Lax session cookie and clears the None transaction cookie", async () => {
  const f = await fixture("form_post");
  const started = await f.start();
  const tx = started.cookie
    .split("; ")
    .filter((p) => p.startsWith("__Host-askr-txn-"))
    .join("; ");
  expect(
    started.response.headers.getSetCookie().find((p) => p.startsWith("__Host-askr-txn-")),
  ).toContain("SameSite=None");
  const request = f.callback(started.location, tx);
  const response = await f.engine.finalize(
    request,
    await f.engine.callback(request, { provider: "oidc" }),
  );
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: cookies(response) } })))
      .authenticated,
  ).toBe(true);
});

it("rejects a slow exchange after its original transaction expiry", async () => {
  const f = await fixture();
  const started = await f.start();
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const request = f.callback(started.location, started.cookie);
  const pending = f.engine.callback(request, { provider: "oidc" });
  let settled = false;
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await expect.poll(() => f.exchanges(), { timeout: 1000 }).toBe(1);
    f.advance(300_001);
  } finally {
    release();
  }
  await expect.poll(() => settled, { timeout: 1000 }).toBe(true);
  await expect(pending).rejects.toMatchObject({ code: "invalid-transaction" });
  expect(
    (await f.engine.finalize(request, new Response("failure"))).headers
      .getSetCookie()
      .some((p) => p.startsWith("__Host-askr-session=")),
  ).toBe(false);
});

it("rejects an ID token that expires during awaited JWKS verification", async () => {
  const f = await fixture("query", { clockSkewSeconds: 0 });
  const started = await f.start();
  f.claims({ exp: 1_800_000_001 });
  let release!: () => void;
  f.jwksDelay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const request = f.callback(started.location, started.cookie);
  const pending = f.engine.callback(request, { provider: "oidc" });
  try {
    await expect.poll(() => f.jwksRequests(), { timeout: 1000 }).toBe(1);
    f.advance(2000);
  } finally {
    release();
  }
  await expect(pending).rejects.toMatchObject({ code: "invalid-callback" });
  const failure = await f.engine.finalize(request, new Response("failure"));
  expect(
    failure.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-session=")),
  ).toBe(false);
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: started.cookie } })))
      .authenticated,
  ).toBe(false);
});

it("reuses discovery metadata for an hour and does not cache failures", async () => {
  const f = await fixture();
  f.discoveryFails(true);
  await expect(f.signIn()).rejects.toMatchObject({ code: "provider-unavailable" });
  f.discoveryFails(false);
  await f.signIn();
  await f.signIn();
  expect(f.discoveries()).toBe(2);
  // Keys are not cached with it: every callback still reads the current JWKS.
  expect(f.jwksRequests()).toBe(2);
  f.advance(3_599_999);
  await f.start();
  expect(f.discoveries()).toBe(2);
  f.advance(1);
  await f.start();
  expect(f.discoveries()).toBe(3);
});

describe("memory session store", () => {
  const signal = new AbortController().signal;
  const item = (expiresAt: number) => ({ revision: 0, expiresAt, retired: false, value: "sealed" });

  it("never returns an expired record and reclaims expired entries when full", async () => {
    let time = 0;
    const store = memoryAuthority(2, () => time);
    await store.compareAndSwap("a", null, item(10), { signal });
    await store.compareAndSwap("b", null, item(1_000_000), { signal });
    await expect(store.compareAndSwap("c", null, item(20), { signal })).rejects.toMatchObject({
      code: "capacity",
    });
    time = 10;
    expect(await store.read("a", { signal })).toBeNull();
    expect(await store.compareAndSwap("c", null, item(20), { signal })).toBe(true);
    time = 20;
    // No read touched "c"; the insert has to find it.
    expect(await store.compareAndSwap("d", null, item(1_000_000), { signal })).toBe(true);
    time = 30;
    expect(
      await store.compareAndSwap("d", 0, { ...item(1_000_000), revision: 1 }, { signal }),
    ).toBe(true);
  });

  it("treats an expired record as absent when writing", async () => {
    let time = 0;
    const store = memoryAuthority(10, () => time);
    await store.compareAndSwap("a", null, item(10), { signal });
    time = 10;
    expect(await store.compareAndSwap("a", 0, { ...item(20), revision: 1 }, { signal })).toBe(
      false,
    );
    expect(await store.compareAndSwap("a", null, item(20), { signal })).toBe(true);
  });

  it("sweeps at intervals instead of walking every record on each call", async () => {
    let time = 0;
    const store = memoryAuthority(10, () => time);
    await store.compareAndSwap("a", null, item(1_000_000), { signal });
    const walks = vi.spyOn(Map.prototype, Symbol.iterator);
    try {
      for (let index = 0; index < 100; index++) await store.read("a", { signal });
      expect(walks).not.toHaveBeenCalled();
      time = 60_000;
      await store.read("a", { signal });
      expect(walks).toHaveBeenCalledTimes(1);
    } finally {
      walks.mockRestore();
    }
  });
});

describe("client secret failure before a refresh", () => {
  function flakySecret() {
    let fail = false;
    return {
      fail: () => {
        fail = true;
      },
      clientAuthentication: {
        method: "client_secret_basic" as const,
        secret: async () => {
          if (!fail) return "SECRET_CANARY";
          fail = false;
          throw new Error("PRIVATE_KMS_CANARY");
        },
      },
    };
  }

  it("keeps the refresh token for the next token request", async () => {
    const secret = flakySecret();
    const f = await fixture("query", {
      provider: { capabilities: apiPolicy, clientAuthentication: secret.clientAuthentication },
    });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
    f.advance(30_000);
    secret.fail();
    await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
      code: "configuration",
    });
    expect(f.refreshes()).toBe(0);
    expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
  });

  it("keeps the session for the next account check", async () => {
    const secret = flakySecret();
    const f = await fixture("query", {
      provider: {
        capabilities: { renewal: "account-check" },
        clientAuthentication: secret.clientAuthentication,
      },
      session: { maxAgeSeconds: 200_000 },
    });
    const signed = await f.signIn();
    const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
    f.advance(86_400_000);
    secret.fail();
    await expect(f.engine.resolve(request())).rejects.toMatchObject({ code: "configuration" });
    expect(f.refreshes()).toBe(0);
    expect((await f.engine.resolve(request())).authenticated).toBe(true);
    expect(f.refreshes()).toBe(1);
  });
});

describe("ID token clock skew", () => {
  const at = 1_800_000_000;
  async function signInWith(claims: Record<string, unknown>, clockSkewSeconds?: number) {
    const f = await fixture("query", { clockSkewSeconds });
    f.claims(claims);
    return f.signIn();
  }

  it.each([{ iat: at + 60 }, { nbf: at + 60 }, { exp: at - 59 }])(
    "accepts %o by default",
    async (claims) => {
      await expect(signInWith(claims)).resolves.toMatchObject({ response: { status: 303 } });
    },
  );

  it.each([{ iat: at + 61 }, { nbf: at + 61 }, { exp: at - 60 }])(
    "rejects %o by default",
    async (claims) => {
      await expect(signInWith(claims)).rejects.toMatchObject({ code: "invalid-callback" });
    },
  );

  it("applies a configured skew", async () => {
    await expect(signInWith({ iat: at + 1 }, 0)).rejects.toMatchObject({
      code: "invalid-callback",
    });
    await expect(signInWith({ iat: at + 120 }, 120)).resolves.toBeDefined();
  });

  it.each([-1, 301, 1.5])("refuses a skew of %s at setup", async (clockSkewSeconds) => {
    await expect(fixture("query", { clockSkewSeconds })).rejects.toMatchObject({
      code: "configuration",
    });
  });
});

it("rejects an invalid signed issuer without exposing token/provider canaries", async () => {
  const f = await fixture();
  f.claims({ iss: "https://untrusted.test" });
  const started = await f.start();
  let error: unknown;
  try {
    await f.engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" });
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "invalid-callback" });
  expect(String(error) + JSON.stringify(error)).not.toMatch(/CANARY|untrusted/);
});

it("does not enroll copied session cookies into a restarted default authority", async () => {
  const f = await fixture();
  const started = await f.start();
  const request = f.callback(started.location, started.cookie);
  const response = await f.engine.finalize(
    request,
    await f.engine.callback(request, { provider: "oidc" }),
  );
  const restored = createProviderSession(f.options);
  cleanup.push(() => restored.close());
  expect(
    (await restored.resolve(new Request(origin, { headers: { cookie: cookies(response) } })))
      .authenticated,
  ).toBe(false);
});

const sessionLine = (response: Response) =>
  response.headers.getSetCookie().find((line) => line.startsWith("__Host-askr-session="))!;

describe.each(["without a store", "with a store"])("long provider tokens %s", (mode) => {
  const configure = () => ({
    provider: { capabilities: apiPolicy },
    session: mode === "with a store" ? { store: memoryAuthority(100, () => 0) } : {},
  });
  const login = { resource: "https://api.test", scopes: ["read"] };

  it("signs in with 8,000-character tokens and a session cookie independent of them", async () => {
    const short = await (await fixture("query", configure())).signIn(login);
    const f = await fixture("query", configure());
    f.tokenLength(8_000);
    f.claims({ bulk: "y".repeat(8_000) });
    const signed = await f.signIn(login);
    const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
    expect((await f.engine.resolve(request())).authenticated).toBe(true);
    expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe(
      `ACCESS_CANARY${"x".repeat(8_000)}`,
    );
    expect(sessionLine(signed.response)).toHaveLength(sessionLine(short.response).length);
    const sealed = sessionLine(signed.response).split(";", 1)[0]!.split("=", 2)[1]!;
    const content = await sessionSealer(origin, [key]).open("__Host-askr-session", sealed);
    expect(content).not.toBeNull();
    expect(JSON.stringify(content)).not.toMatch(/ACCESS_CANARY|REFRESH_CANARY|account-one/);
  });

  it("saves and keeps rotating refresh tokens that grow to 8,000 characters", async () => {
    const f = await fixture("query", configure());
    const signed = await f.signIn(login);
    let cookie = signed.cookie;
    f.tokenLength(8_000);
    for (const sequence of [1, 2]) {
      f.advance(60_000);
      const request = new Request(origin, { headers: { cookie } });
      expect(await f.engine.token(request, "oidc", { scopes: ["read"] })).toBe(
        `RENEWED_${sequence}${"x".repeat(8_000)}`,
      );
      const response = await f.engine.finalize(request, new Response());
      expect(sessionLine(response).length).toBeLessThan(600);
      cookie = cookies(response, cookie);
    }
    // The provider accepts each refresh token once, so the second renewal used the saved one.
    expect(f.refreshes()).toBe(2);
  });
});

it("refuses to seal a session that would be too large to read back", async () => {
  const sealer = sessionSealer(origin, [key]);
  const authority = (length: number) => ({ grants: ["x".repeat(length)] });
  const largest = await sealer.seal("authority", authority(780_000));
  expect(await sealer.open("authority", largest)).toEqual(authority(780_000));
  await expect(sealer.seal("authority", authority(800_000))).rejects.toMatchObject({
    code: "session-oversize",
  });
});

describe("cookies issued by 0.7.0", () => {
  const released = JSON.parse(
    readFileSync(new URL("./fixtures/provider-session-0.7.0.json", import.meta.url), "utf8"),
  ) as {
    withoutStore: { cookie: string };
    withStore: { cookie: string; records: [string, ProviderSessionRecord][] };
  };

  it("resumes a stored session", async () => {
    const store = memoryAuthority(10, () => 1_800_000_000_000);
    const signal = new AbortController().signal;
    for (const [id, record] of released.withStore.records) {
      // The export holds each record's latest revision, so replay its history.
      for (let revision = 0; revision <= record.revision; revision++)
        await store.compareAndSwap(
          id,
          revision === 0 ? null : revision - 1,
          { ...record, revision, retired: revision === record.revision && record.retired },
          { signal },
        );
    }
    const f = await fixture("query", { session: { store } });
    const auth = await f.engine.resolve(
      new Request(origin, { headers: { cookie: released.withStore.cookie } }),
    );
    expect(auth.principal?.subject).toBe("account-one");
  });

  it("treats a session from a restarted default authority as signed out", async () => {
    const f = await fixture();
    const headers = { cookie: released.withoutStore.cookie };
    expect((await f.engine.resolve(new Request(origin, { headers }))).authenticated).toBe(false);
    await expect(f.engine.logout(new Request(origin, { headers }))).resolves.toMatchObject({
      status: 204,
    });
    const started = await f.start(released.withoutStore.cookie);
    const request = f.callback(started.location, started.cookie);
    const response = await f.engine.finalize(
      request,
      await f.engine.callback(request, { provider: "oidc" }),
    );
    expect(response.status).toBe(303);
  });
});

it("preserves a validated local app fragment without sending it as the provider callback", async () => {
  const f = await fixture();
  const started = await f.start("", { returnTo: "/private?a=1#x" });
  expect(new URL(started.authorization).searchParams.get("redirect_uri")).toBe(
    `${origin}/auth/callback/oidc`,
  );
  const request = f.callback(started.location, started.cookie);
  expect((await f.engine.callback(request, { provider: "oidc" })).headers.get("location")).toBe(
    `${origin}/private?a=1#x`,
  );
});

it("supersedes an older copied transaction while retaining the current identity during a new login", async () => {
  const f = await fixture();
  const signed = await f.signIn();
  const older = await f.start(signed.cookie);
  const newer = await f.start(older.cookie);
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: newer.cookie } })))
      .authenticated,
  ).toBe(true);
  await expect(
    f.engine.callback(f.callback(older.location, older.cookie), { provider: "oidc" }),
  ).rejects.toMatchObject({ code: "invalid-transaction" });
  expect(f.exchanges()).toBe(1);
  f.claims({ sub: "account-two" });
  const request = f.callback(newer.location, newer.cookie);
  const response = await f.engine.finalize(
    request,
    await f.engine.callback(request, { provider: "oidc" }),
  );
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: cookies(response) } })))
      .principal?.subject,
  ).toBe("account-two");
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: signed.cookie } })))
      .authenticated,
  ).toBe(false);
});

it("rechecks stale issuance after logout and preserves unrelated cookies on repeated finalization", async () => {
  const f = await fixture();
  const signed = await f.signIn();
  const logoutRequest = new Request(`${origin}/auth/logout`, {
    method: "POST",
    headers: { cookie: signed.cookie },
  });
  await f.engine.finalize(logoutRequest, await f.engine.logout(logoutRequest));
  const supplied = new Response("application", { headers: { "set-cookie": "app=value; Path=/" } });
  const first = await f.engine.finalize(signed.request, supplied);
  const second = await f.engine.finalize(signed.request, first);
  expect(second.headers.getSetCookie().filter((value) => value.startsWith("app="))).toEqual([
    "app=value; Path=/",
  ]);
  expect(
    second.headers.getSetCookie().some((value) => value.startsWith("__Host-askr-session=")),
  ).toBe(false);
  expect(second.headers.get("cache-control")).toBe("no-store");
});

it("cannot issue a session after cancellation during the awaited application sign-in callback", async () => {
  let entered = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture("query", {
    onSignIn: async () => {
      entered = true;
      await held;
    },
  });
  const started = await f.start();
  const controller = new AbortController();
  const callback = f.callback(started.location, started.cookie);
  const request = new Request(callback, { signal: controller.signal });
  const pending = f.engine.callback(request, { provider: "oidc" });
  let settled = false;
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await expect.poll(() => entered, { timeout: 1000 }).toBe(true);
    controller.abort();
    await expect.poll(() => settled, { timeout: 1000 }).toBe(true);
    await expect(pending).rejects.toMatchObject({
      name: "AbortError",
      message: "Authentication operation was cancelled.",
    });
  } finally {
    controller.abort();
    release();
  }
  await expect(
    f.engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" }),
  ).rejects.toMatchObject({ code: "invalid-transaction" });
});

const apiPolicy = {
  renewal: "refresh" as const,
  incrementalConsent: true,
  resources: [{ resource: "https://api.test", scopes: ["read"] }],
};
it("uses the sole resource, isolates identity scopes and deduplicates renewal independently of starter cancellation", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  expect((await f.engine.resolve(request())).scopes).toEqual(["email", "openid", "profile"]);
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("ACCESS_CANARY");
  f.advance(30_000);
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  let joined!: Promise<string>;
  try {
    const starter = new AbortController();
    const pending = f.engine.token(request(), "oidc", { scopes: ["read"], signal: starter.signal });
    void pending.catch(() => undefined);
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1);
    joined = f.engine.token(request(), "oidc", { scopes: ["read"] });
    void joined.catch(() => undefined);
    starter.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    release();
  }
  expect(await joined).toBe("RENEWED_1");
  expect(f.refreshes()).toBe(1);
  // An older cookie revision reads the authoritative rotation instead of reusing the old refresh token.
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
  expect(f.refreshes()).toBe(1);
});

it("keeps transport failures distinct and never retries a possibly consumed refresh grant", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  f.advance(30_000);
  f.refreshError("temporarily_unavailable");
  const request = new Request(origin, { headers: { cookie: signed.cookie } });
  await expect(f.engine.token(request, "oidc", { scopes: ["read"] })).rejects.toMatchObject({
    code: "provider-unavailable",
  });
  await expect(f.engine.token(request, "oidc", { scopes: ["read"] })).rejects.toMatchObject({
    code: "interaction-required",
    reason: "login",
    resource: "https://api.test",
  });
  expect(f.refreshes()).toBe(1);
});

it("canonicalizes only a sole configured resource before interaction errors", async () => {
  const single = await fixture("query", { provider: { capabilities: apiPolicy } });
  await expect(
    single.engine.token(new Request(origin), "oidc", { scopes: ["read"] }),
  ).rejects.toMatchObject({
    code: "interaction-required",
    resource: "https://api.test",
    scopes: ["read"],
  });
  const none = await fixture();
  await expect(
    none.engine.token(new Request(origin), "oidc", { scopes: ["openid"] }),
  ).rejects.toMatchObject({ code: "configuration" });
  const multiple = await fixture("query", {
    provider: {
      capabilities: {
        ...apiPolicy,
        resources: [...apiPolicy.resources, { resource: "https://other.test", scopes: ["read"] }],
      },
    },
  });
  await expect(
    multiple.engine.token(new Request(origin), "oidc", { scopes: ["read"] }),
  ).rejects.toMatchObject({ code: "configuration" });
});

it.each([
  "//foreign.test/path",
  "/\\foreign.test/path",
  "https://foreign.test/path",
  "/bad\npath",
  "/.//foreign.test/path",
  "/%2e//foreign.test/path",
  "/..//foreign.test/path",
  "/a/..//foreign.test/path",
])("rejects unsafe app targets before provider work: %s", async (returnTo) => {
  const f = await fixture();
  const request = new Request(`${origin}/auth/login/oidc`);
  await expect(f.engine.login(request, { provider: "oidc", returnTo })).rejects.toMatchObject({
    code: "configuration",
  });
  expect(f.exchanges()).toBe(0);
});

it("contains failed form-body reads in the safe callback error surface", async () => {
  const f = await fixture("form_post");
  const started = await f.start();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error("FORM_PRIVATE_CANARY"));
    },
  });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { cookie: started.cookie, "content-type": "application/x-www-form-urlencoded" },
    body,
    duplex: "half",
  };
  const request = new Request(`${origin}/auth/callback/oidc`, init);
  let error: unknown;
  try {
    await f.engine.callback(request, { provider: "oidc" });
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "invalid-callback" });
  expect(String(error) + JSON.stringify(error)).not.toContain("FORM_PRIVATE_CANARY");
  expect(f.exchanges()).toBe(0);
});

it.each(["32769", "-1", "1.5", "1e4", "NaN", "9007199254740992"])(
  "consumes invalid declared callback length %s before reading or exchanging",
  async (length) => {
    const f = await fixture("form_post");
    const started = await f.start();
    let reads = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          reads++;
        },
      },
      { highWaterMark: 0 },
    );
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        cookie: started.cookie,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": length,
      },
      body,
      duplex: "half",
    };
    const request = new Request(`${origin}/auth/callback/oidc`, init);
    await expect(f.engine.callback(request, { provider: "oidc" })).rejects.toMatchObject({
      code: "invalid-callback",
    });
    expect(reads).toBe(0);
    expect(f.exchanges()).toBe(0);
    const response = await f.engine.finalize(
      request,
      new Response("safe failure", { status: 400 }),
    );
    expect(
      response.headers
        .getSetCookie()
        .some((line) => line.startsWith("__Host-askr-txn-oidc=;") && line.includes("Max-Age=0")),
    ).toBe(true);
    await expect(
      f.engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" }),
    ).rejects.toMatchObject({ code: "invalid-transaction" });
    expect(f.exchanges()).toBe(0);
  },
);

it("settles and cancels a stalled consumed form body when logout retires its owner", async () => {
  const f = await fixture("form_post");
  const started = await f.start();
  let reading = false;
  let canceled = false;
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        streamController = controller;
      },
      pull() {
        reading = true;
      },
      cancel() {
        canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { cookie: started.cookie, "content-type": "application/x-www-form-urlencoded" },
    body,
    duplex: "half",
  };
  const pending = f.engine.callback(new Request(`${origin}/auth/callback/oidc`, init), {
    provider: "oidc",
  });
  let settled = false;
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await expect.poll(() => reading, { timeout: 1000 }).toBe(true);
    await f.engine.logout(
      new Request(`${origin}/auth/logout`, { method: "POST", headers: { cookie: started.cookie } }),
    );
    await expect.poll(() => settled, { timeout: 1000 }).toBe(true);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(canceled).toBe(true);
    expect(f.exchanges()).toBe(0);
  } finally {
    if (!canceled) streamController.close();
  }
});

it("checks one final authority snapshot before attaching any staged login issuance", async () => {
  const actual = memoryAuthority(100, () => 0);
  let intercept: (() => Promise<void>) | undefined;
  let reads = 0;
  const store = {
    ...actual,
    async read(id: string, options: { signal: AbortSignal }) {
      reads++;
      if (intercept && reads === 2) {
        const run = intercept;
        intercept = undefined;
        await run();
      }
      return actual.read(id, options);
    },
  };
  const f = await fixture("query", { session: { store } });
  const started = await f.start();
  const loginRequest = new Request(`${origin}/auth/login/oidc`, {
    headers: { cookie: started.cookie },
  });
  const loginResponse = await f.engine.login(loginRequest, {
    provider: "oidc",
    returnTo: "/private",
  });
  reads = 0;
  let retired = false;
  intercept = async () => {
    await f.engine.logout(
      new Request(`${origin}/auth/logout`, { method: "POST", headers: { cookie: started.cookie } }),
    );
    retired = true;
  };
  const response = await f.engine.finalize(loginRequest, loginResponse);
  expect(retired).toBe(true);
  expect(
    response.headers
      .getSetCookie()
      .some(
        (line) =>
          line.startsWith("__Host-askr-session=") || line.startsWith("__Host-askr-txn-oidc="),
      ),
  ).toBe(false);
});

it("does not finalize an older callback failure by clearing a newer login transaction", async () => {
  const f = await fixture();
  const older = await f.start();
  const failed = f.callback(older.location, older.cookie, (fields) => fields.set("state", "wrong"));
  await expect(f.engine.callback(failed, { provider: "oidc" })).rejects.toMatchObject({
    code: "invalid-callback",
  });
  const newer = await f.start(older.cookie);
  const lateFailure = await f.engine.finalize(
    failed,
    new Response("safe failure", { status: 400 }),
  );
  expect(
    lateFailure.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-txn-oidc=")),
  ).toBe(false);
  const request = f.callback(newer.location, newer.cookie);
  expect((await f.engine.callback(request, { provider: "oidc" })).status).toBe(303);
});

it("does not attach issuance when absolute authority expiry passes during final read", async () => {
  const actual = memoryAuthority(100, () => 0);
  let reads = 0;
  let advance: (() => void) | undefined;
  const store = {
    ...actual,
    async read(id: string, options: { signal: AbortSignal }) {
      reads++;
      if (advance && reads === 2) {
        const run = advance;
        advance = undefined;
        run();
      }
      return actual.read(id, options);
    },
  };
  const f = await fixture("query", { session: { store, maxAgeSeconds: 1 } });
  const signed = await f.signIn();
  const request = new Request(`${origin}/auth/login/oidc`, { headers: { cookie: signed.cookie } });
  const response = await f.engine.login(request, { provider: "oidc", returnTo: "/private" });
  reads = 0;
  advance = () => f.advance(1001);
  expect((await f.engine.finalize(request, response)).headers.getSetCookie()).toEqual([]);
});

it("requires API scopes to be explicitly allowed on that exact resource", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  await expect(
    f.engine.token(new Request(origin), "oidc", {
      resource: "https://api.test",
      scopes: ["openid"],
    }),
  ).rejects.toMatchObject({ code: "configuration" });
  await expect(
    f.engine.login(new Request(origin), {
      provider: "oidc",
      returnTo: "/",
      resource: "https://api.test",
      scopes: ["openid"],
    }),
  ).rejects.toMatchObject({ code: "configuration" });
});

it.each([null, undefined, new Array(1)])(
  "rejects malformed or sparse resource records at setup: %s",
  (resource) => {
    expect(() =>
      Reflect.apply(createOidcProvider, undefined, [
        {
          id: "oidc",
          issuer,
          clientId: "client",
          clientAuthentication: { method: "client_secret_basic", secret: "secret" },
          capabilities: { resources: Array.isArray(resource) ? resource : [resource] },
        },
      ]),
    ).toThrow(expect.objectContaining({ code: "configuration" }));
  },
);

it("rejects sparse session keys at setup rather than during storage work", async () => {
  const f = await fixture();
  expect(() =>
    createProviderSession({ ...f.options, session: { secrets: new Array<string>(1) } }),
  ).toThrow(expect.objectContaining({ code: "configuration" }));
});

it("aborts shared renewal on logout and fences ignored old completion", async () => {
  const f = await fixture("query", {
    provider: { capabilities: apiPolicy },
    ignoreCancellation: true,
  });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  f.advance(30_000);
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  try {
    const first = f.engine.token(request(), "oidc", { scopes: ["read"] });
    void first.catch(() => undefined);
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1);
    const second = f.engine.token(request(), "oidc", { scopes: ["read"] });
    const both = Promise.allSettled([first, second]);
    await f.engine.logout(request());
    const outcomes = await both;
    expect(
      outcomes.every(
        (outcome) =>
          outcome.status === "rejected" &&
          (outcome.reason.name === "AbortError" ||
            (outcome.reason.code === "interaction-required" && outcome.reason.reason === "login")),
      ),
    ).toBe(true);
  } finally {
    release();
  }
  await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
    code: "interaction-required",
    reason: "login",
  });
  expect(f.refreshes()).toBe(1);
});

it("uses one atomic store across independent engines for copied callback consumption", async () => {
  const store = memoryAuthority(100, () => 0);
  const f = await fixture("query", { session: { store } });
  const other = createProviderSession(f.options);
  cleanup.push(() => other.close());
  const started = await f.start();
  const outcomes = await Promise.allSettled(
    [f.engine, other].map((engine) =>
      engine.callback(f.callback(started.location, started.cookie), { provider: "oidc" }),
    ),
  );
  expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === "rejected")).toEqual([
    expect.objectContaining({ reason: expect.objectContaining({ code: "invalid-transaction" }) }),
  ]);
  expect(f.exchanges()).toBe(1);
});

it("retires naturally expired identity owners without canceling a still-live identity", async () => {
  const f = await fixture("query", {
    provider: { capabilities: apiPolicy },
    session: { maxAgeSeconds: 2, leewaySeconds: 60 },
    ignoreCancellation: true,
  });
  const older = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  f.advance(1000);
  const newer = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  let newPending!: Promise<string>;
  try {
    const oldPending = f.engine.token(
      new Request(origin, { headers: { cookie: older.cookie } }),
      "oidc",
      { scopes: ["read"] },
    );
    const oldOutcome = oldPending.then(
      () => null,
      (error: unknown) => error,
    );
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1);
    newPending = f.engine.token(
      new Request(origin, { headers: { cookie: newer.cookie } }),
      "oidc",
      { scopes: ["read"] },
    );
    void newPending.catch(() => undefined);
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(2);
    const [oldSignal, newSignal] = f.refreshSignals();
    expect(oldSignal?.aborted).toBe(false);
    expect(newSignal?.aborted).toBe(false);
    f.advance(1001);
    await f.engine.resolve(new Request(origin));
    expect(oldSignal?.aborted).toBe(true);
    expect(newSignal?.aborted).toBe(false);
    expect(await oldOutcome).toMatchObject({ name: "AbortError" });
  } finally {
    release();
  }
  expect(await newPending).toBe("RENEWED_2");
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: older.cookie } })))
      .authenticated,
  ).toBe(false);
  expect(
    (await f.engine.resolve(new Request(origin, { headers: { cookie: newer.cookie } })))
      .authenticated,
  ).toBe(true);
});

it.each(["request", "close"] as const)(
  "preserves %s cancellation when expiry already aborted the callback owner",
  async (cancellation) => {
    const f = await fixture("query", { ignoreCancellation: true });
    const started = await f.start();
    let release!: () => void;
    f.delay(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const controller = new AbortController();
    const request = new Request(f.callback(started.location, started.cookie), {
      signal: controller.signal,
    });
    const pending = f.engine.callback(request, { provider: "oidc" });
    const outcome = pending.then(
      () => null,
      (error: unknown) => error,
    );
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    try {
      await expect.poll(() => f.exchanges(), { timeout: 1000 }).toBe(1);
      f.advance(300_001);
      // live() runs synchronously before resolve's first await; cancellation follows
      // before the expired callback's catch can run in a subsequent microtask.
      const sweep = f.engine.resolve(new Request(origin)).catch(() => undefined);
      if (cancellation === "request") controller.abort();
      else await f.engine.close();
      await sweep;
      await expect.poll(() => settled, { timeout: 1000 }).toBe(true);
      expect(await outcome).toMatchObject({
        name: "AbortError",
        message: "Authentication operation was cancelled.",
      });
    } finally {
      controller.abort();
      release();
    }
  },
);

it.each(["logout", "new-login"] as const)(
  "preserves %s retirement of a callback before its expiry",
  async (retirement) => {
    const f = await fixture("query", { ignoreCancellation: true });
    const started = await f.start();
    let release!: () => void;
    f.delay(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const request = f.callback(started.location, started.cookie);
    const pending = f.engine.callback(request, { provider: "oidc" });
    const outcome = pending.then(
      () => null,
      (error: unknown) => error,
    );
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    try {
      await expect.poll(() => f.exchanges(), { timeout: 1000 }).toBe(1);
      if (retirement === "logout")
        await f.engine.logout(new Request(origin, { headers: { cookie: started.cookie } }), {});
      else await f.start(started.cookie);
      f.advance(300_001);
      await f.engine.resolve(new Request(origin));
      await expect.poll(() => settled, { timeout: 1000 }).toBe(true);
      expect(await outcome).toMatchObject({
        name: "AbortError",
        message: "Authentication operation was cancelled.",
      });
      expect(
        (await f.engine.finalize(request, new Response("failure"))).headers
          .getSetCookie()
          .some((line) => line.startsWith("__Host-askr-session=")),
      ).toBe(false);
    } finally {
      release();
    }
  },
);

it("requires login for a fresh API token request after absolute session expiry", async () => {
  const f = await fixture("query", {
    provider: { capabilities: apiPolicy },
    session: { maxAgeSeconds: 2 },
  });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  f.advance(2001);
  await expect(
    f.engine.token(new Request(origin, { headers: { cookie: signed.cookie } }), "oidc", {
      scopes: ["read"],
    }),
  ).rejects.toMatchObject({
    code: "interaction-required",
    reason: "login",
    provider: "oidc",
    resource: "https://api.test",
    scopes: ["read"],
  });
  expect(f.refreshes()).toBe(0);
});

// Auth65 carry-forward: observe held operations immediately and bound all drains.
function observeExpiry<T>(pending: Promise<T>) {
  return pending.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
}

async function boundExpiry<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Expiry carry-forward operation did not settle")),
          2000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

it("measures the callback grant from exchange start instead of its delayed response", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  const started = await f.start("", { resource: "https://api.test", scopes: ["read"] });
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const request = f.callback(started.location, started.cookie);
  const pending = observeExpiry(f.engine.callback(request, { provider: "oidc" }));
  try {
    await expect.poll(() => f.exchanges(), { timeout: 1000 }).toBe(1);
    // The transaction and signed identity remain live, but this 60-second access
    // grant is already expired when the provider response arrives.
    f.advance(60_001);
    release();
    const result = await boundExpiry(pending);
    if (result.status === "rejected") throw result.error;
    const response = await f.engine.finalize(request, result.value);
    const cookie = cookies(response, started.cookie);
    const apiRequest = new Request(origin, { headers: { cookie } });
    expect((await f.engine.resolve(apiRequest)).authenticated).toBe(true);
    expect(f.refreshes()).toBe(0);
    expect(await f.engine.token(apiRequest, "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
    expect(f.refreshes()).toBe(1);
  } finally {
    release();
    await boundExpiry(pending);
  }
});

it("does not extend cached grant deadlines or absolute session lifetime on repeated hits", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  const expiresAt = (await f.engine.resolve(request())).session?.expiresAt;
  expect(expiresAt).toEqual(expect.any(Number));
  for (const elapsed of [5000, 10_000, 14_999]) {
    f.advance(elapsed);
    expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("ACCESS_CANARY");
    expect(f.refreshes()).toBe(0);
    expect((await f.engine.resolve(request())).session?.expiresAt).toBe(expiresAt);
  }
  // Exactly 30 seconds: the original 60-second grant meets the configured
  // 30-second proactive-renewal boundary despite all preceding cache hits.
  f.advance(1);
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
  expect(f.refreshes()).toBe(1);
  f.advance(29_999);
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
  expect(f.refreshes()).toBe(1);
  f.advance(1);
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_2");
  expect(f.refreshes()).toBe(2);
  expect((await f.engine.resolve(request())).session?.expiresAt).toBe(expiresAt);
});

it("rejects an already-expired refresh result without replay or identity retirement", async () => {
  const f = await fixture("query", { provider: { capabilities: apiPolicy } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  const authorityId = (await f.engine.resolve(request())).session!.id;
  f.advance(30_000);
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  // Observe the actual dedupe lookup without changing native Map behavior.
  // The first owned lookup pins the exact map and full private key; only a
  // second lookup returning its pending Promise can release the join barrier.
  const descriptor = Object.getOwnPropertyDescriptor(Map.prototype, "get")!;
  const originalGet = Map.prototype.get;
  let renewalMap: Map<unknown, unknown> | undefined;
  let renewalKey: string | undefined;
  let joined!: () => void;
  const joinBarrier = new Promise<void>((resolve) => {
    joined = resolve;
  });
  const observedGet = function (this: Map<unknown, unknown>, key: unknown) {
    const value = Reflect.apply(originalGet, this, [key]);
    if (this === renewalMap && key === renewalKey && value instanceof Promise) {
      joined();
    } else if (renewalMap === undefined && value === undefined && typeof key === "string") {
      let tuple: unknown;
      try {
        tuple = JSON.parse(key);
      } catch {
        return value;
      }
      if (
        Array.isArray(tuple) &&
        tuple.length === 5 &&
        tuple[0] === authorityId &&
        typeof tuple[1] === "string" &&
        typeof tuple[2] === "string" &&
        tuple[3] === "https://api.test" &&
        Array.isArray(tuple[4]) &&
        tuple[4].length === 1 &&
        tuple[4][0] === "read"
      ) {
        renewalMap = this;
        renewalKey = key;
      }
    }
    return value;
  };
  const restoreGet = () => Object.defineProperty(Map.prototype, "get", descriptor);
  Object.defineProperty(Map.prototype, "get", { ...descriptor, value: observedGet });
  const first = observeExpiry(f.engine.token(request(), "oidc", { scopes: ["read"] }));
  let second: ReturnType<typeof observeExpiry<string>> | undefined;
  try {
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1);
    second = observeExpiry(f.engine.token(request(), "oidc", { scopes: ["read"] }));
    await boundExpiry(joinBarrier);
    expect(renewalMap).toBeDefined();
    expect(renewalKey).toEqual(expect.any(String));
    restoreGet();
    // Both callers have joined the one consumed refresh grant. Advancing the injected
    // clock does not expire the application identity or cancel either request.
    f.advance(60_001);
    release();
    const outcomes = await boundExpiry(Promise.all([first, second]));
    for (const result of outcomes) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected")
        expect(result.error).toMatchObject({ code: "provider-unavailable" });
    }
    expect(f.refreshes()).toBe(1);
    expect((await f.engine.resolve(request())).authenticated).toBe(true);
    // A possibly consumed family remains fenced until explicit interaction;
    // this failed acquisition must never replay its old refresh token.
    await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
      code: "interaction-required",
      reason: "login",
    });
    expect(f.refreshes()).toBe(1);
  } finally {
    restoreGet();
    release();
    await boundExpiry(Promise.all(second === undefined ? [first] : [first, second]));
  }
});

it("rejects expired delivery after rotation commits without discarding its current refresh family", async () => {
  const actual = memoryAuthority(100, () => 0);
  let armed = false;
  let writes = 0;
  let advanced = false;
  const store = {
    ...actual,
    async compareAndSwap(...args: Parameters<typeof actual.compareAndSwap>) {
      const committed = await actual.compareAndSwap(...args);
      if (armed && committed && ++writes === 2) {
        armed = false;
        advanced = true;
        // The uncertainty marker and the new family have both committed.
        // Simulate latency in the store acknowledgement after the second CAS.
        f.advance(60_001);
      }
      return committed;
    },
  };
  const f = await fixture("query", {
    provider: { capabilities: apiPolicy },
    session: { store },
  });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  f.advance(30_000);
  armed = true;
  await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
    code: "provider-unavailable",
  });
  expect(advanced).toBe(true);
  expect(writes).toBe(2);
  expect(f.refreshes()).toBe(1);
  expect((await f.engine.resolve(request())).authenticated).toBe(true);
  // The provider fixture consumes each refresh token once. This succeeds only
  // using ROTATED_1, rather than replaying the old token or restoring uncertainty.
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_2");
  expect(f.refreshes()).toBe(2);
});

it("delivers a freshly acquired live token even inside the proactive cache leeway", async () => {
  const f = await fixture("query", {
    provider: { capabilities: apiPolicy },
    session: { leewaySeconds: 60 },
  });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
  // The fixed 60-second token is live at exchange completion. The configured
  // 60-second leeway requests renewal, but is not its hard delivery deadline.
  expect(await f.engine.token(request(), "oidc", { scopes: ["read"] })).toBe("RENEWED_1");
  expect(f.refreshes()).toBe(1);
  expect((await f.engine.resolve(request())).authenticated).toBe(true);
});

it.each([
  ["logout", "cookie sealing"],
  ["new-login", "cookie sealing"],
  ["logout", "authority decryption"],
  ["new-login", "authority decryption"],
] as const)(
  "does not deliver a renewed access token when %s retires the session during final %s",
  async (retirement, phase) => {
    const store = memoryAuthority(100, () => 0);
    const f = await fixture("query", {
      provider: { capabilities: apiPolicy },
      session: { leewaySeconds: 60, store },
    });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const request = new Request(origin, { headers: { cookie: signed.cookie } });
    const retirementEngine = createProviderSession({
      ...f.options,
      session: { ...f.options.session, store },
    });
    cleanup.push(() => retirementEngine.close());
    f.advance(30_000);

    const subtle = crypto.subtle;
    const prototype = Object.getPrototypeOf(subtle) as SubtleCrypto;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "encrypt")!;
    const decryptDescriptor = Object.getOwnPropertyDescriptor(prototype, "decrypt")!;
    const encrypt = subtle.encrypt.bind(subtle);
    const decrypt = subtle.decrypt.bind(subtle);
    const sessionContext = JSON.stringify([
      "askr-provider-session",
      1,
      origin,
      "__Host-askr-session",
    ]);
    const authorityContext = JSON.stringify(["askr-provider-session", 1, origin, "authority"]);
    let sessionSeals = 0;
    let holdAuthorityDecrypt = false;
    let release!: () => void;
    let reachHeldSeal!: () => void;
    const sealGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const heldSeal = new Promise<void>((resolve) => {
      reachHeldSeal = resolve;
    });
    Object.defineProperty(prototype, "encrypt", {
      ...descriptor,
      value: function (algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource) {
        if (typeof algorithm === "object" && algorithm !== null && "additionalData" in algorithm) {
          const additionalData = (algorithm as AesGcmParams).additionalData;
          const context = new TextDecoder().decode(
            new Uint8Array(additionalData as unknown as ArrayBufferLike),
          );
          if (context === sessionContext && ++sessionSeals === 3) {
            if (phase === "cookie sealing") {
              reachHeldSeal();
              return sealGate.then(() => encrypt(algorithm, key, data));
            }
            holdAuthorityDecrypt = true;
          }
        }
        return encrypt(algorithm, key, data);
      } satisfies SubtleCrypto["encrypt"],
    });
    Object.defineProperty(prototype, "decrypt", {
      ...decryptDescriptor,
      value: function (algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource) {
        if (
          holdAuthorityDecrypt &&
          typeof algorithm === "object" &&
          algorithm !== null &&
          "additionalData" in algorithm
        ) {
          const additionalData = (algorithm as AesGcmParams).additionalData;
          const context = new TextDecoder().decode(
            new Uint8Array(additionalData as unknown as ArrayBufferLike),
          );
          if (context === authorityContext) {
            holdAuthorityDecrypt = false;
            reachHeldSeal();
            return sealGate.then(() => decrypt(algorithm, key, data));
          }
        }
        return decrypt(algorithm, key, data);
      } satisfies SubtleCrypto["decrypt"],
    });

    const pending = f.engine.token(request, "oidc", { scopes: ["read"] });
    try {
      await boundLifecycle(heldSeal);
      if (retirement === "logout") {
        const logout = new Request(`${origin}/auth/logout`, {
          method: "POST",
          headers: { cookie: signed.cookie },
        });
        const response = await retirementEngine.logout(logout);
        await retirementEngine.finalize(logout, response);
      } else {
        f.claims({ sub: "account-two" });
        const newer = await f.start(
          signed.cookie,
          {
            resource: "https://api.test",
            scopes: ["read"],
          },
          retirementEngine,
        );
        const callback = f.callback(newer.location, newer.cookie);
        const response = await retirementEngine.callback(callback, { provider: "oidc" });
        await retirementEngine.finalize(callback, response);
      }
    } finally {
      release();
      Object.defineProperty(prototype, "encrypt", descriptor);
      Object.defineProperty(prototype, "decrypt", decryptDescriptor);
    }

    await expect(pending).rejects.toMatchObject({
      code: "interaction-required",
      reason: "login",
    });
    const failure = await f.engine.finalize(request, new Response("late"));
    expect(
      failure.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-session=")),
    ).toBe(false);
  },
);

it.each(["logout", "new-login"] as const)(
  "coordinates renewed delivery's held final store read with %s",
  async (retirement) => {
    const backing = memoryAuthority(100, () => 0);
    let finalDelivery = false;
    let readsAfterSeal = 0;
    let authorityLocked = false;
    let reachRead!: () => void;
    let releaseRead!: () => void;
    const heldRead = new Promise<void>((resolve) => {
      reachRead = resolve;
    });
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const store: typeof backing = {
      ...backing,
      async read(id, options) {
        const snapshot = await backing.read(id, options);
        if (finalDelivery && ++readsAfterSeal === 2) {
          reachRead();
          await readGate;
        }
        return snapshot;
      },
      withLock(key, operation, options) {
        return backing.withLock(
          key,
          async () => {
            if (key.startsWith("authority:")) authorityLocked = true;
            try {
              return await operation();
            } finally {
              if (key.startsWith("authority:")) authorityLocked = false;
            }
          },
          options,
        );
      },
    };
    const f = await fixture("query", {
      provider: { capabilities: apiPolicy },
      session: { leewaySeconds: 60, store },
    });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const request = new Request(origin, { headers: { cookie: signed.cookie } });
    let reachRetirement!: () => void;
    const retirementAttempted = new Promise<void>((resolve) => {
      reachRetirement = resolve;
    });
    const retirementEngine = createProviderSession({
      ...f.options,
      session: {
        ...f.options.session,
        store: {
          ...backing,
          withLock(key, operation, options) {
            if (key.startsWith("authority:")) reachRetirement();
            return backing.withLock(key, operation, options);
          },
        },
      },
    });
    cleanup.push(() => retirementEngine.close());
    f.advance(30_000);
    const prototype = Object.getPrototypeOf(crypto.subtle) as SubtleCrypto;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "encrypt")!;
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const context = JSON.stringify(["askr-provider-session", 1, origin, "__Host-askr-session"]);
    let sessionSeals = 0;
    Object.defineProperty(prototype, "encrypt", {
      ...descriptor,
      value: function (algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource) {
        if (
          typeof algorithm === "object" &&
          algorithm !== null &&
          "additionalData" in algorithm &&
          new TextDecoder().decode(
            new Uint8Array(
              (algorithm as AesGcmParams).additionalData as unknown as ArrayBufferLike,
            ),
          ) === context &&
          ++sessionSeals === 3
        )
          finalDelivery = true;
        return encrypt(algorithm, key, data);
      } satisfies SubtleCrypto["encrypt"],
    });
    let retired = false;
    const pending = observeLifecycle(
      f.engine.token(request, "oidc", { scopes: ["read"] }).then((token) => {
        expect(retired, "a completed retirement must never precede token delivery").toBe(false);
        return token;
      }),
    );
    let retiring: Promise<void> | undefined;
    try {
      await boundLifecycle(heldRead);
      const heldUnderLock = authorityLocked;
      retiring = (async () => {
        if (retirement === "logout") {
          const logout = new Request(`${origin}/auth/logout`, {
            method: "POST",
            headers: { cookie: signed.cookie },
          });
          await retirementEngine.finalize(logout, await retirementEngine.logout(logout));
        } else {
          f.claims({ sub: "account-two" });
          const newer = await f.start(
            signed.cookie,
            { resource: "https://api.test", scopes: ["read"] },
            retirementEngine,
          );
          const callback = f.callback(newer.location, newer.cookie);
          await retirementEngine.finalize(
            callback,
            await retirementEngine.callback(callback, { provider: "oidc" }),
          );
        }
        retired = true;
      })();
      await boundLifecycle(retirementAttempted);
      // If delivery did not acquire the shared lock, let retirement finish to
      // reproduce the stale snapshot. A correct implementation queues it.
      if (!heldUnderLock) await boundLifecycle(retiring);
      expect(retired).toBe(false);
      expect(heldUnderLock).toBe(true);
    } finally {
      releaseRead();
      Object.defineProperty(prototype, "encrypt", descriptor);
    }
    expect(await boundLifecycle(pending)).toEqual({ status: "fulfilled", value: "RENEWED_1" });
    await boundLifecycle(retiring!);
    const failure = await f.engine.finalize(request, new Response("late"));
    expect(
      failure.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-session=")),
    ).toBe(false);
  },
);

it.each(["logout", "new-login"] as const)(
  "rejects cached token delivery when %s wins during authority reading",
  async (retirement) => {
    const backing = memoryAuthority(100, () => 0);
    let armed = false;
    let reads = 0;
    let reachRead!: () => void;
    let releaseRead!: () => void;
    const heldRead = new Promise<void>((resolve) => {
      reachRead = resolve;
    });
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const store: typeof backing = {
      ...backing,
      async read(id, options) {
        const snapshot = await backing.read(id, options);
        if (armed && ++reads === 2) {
          reachRead();
          await readGate;
        }
        return snapshot;
      },
    };
    const f = await fixture("query", { provider: { capabilities: apiPolicy }, session: { store } });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const request = new Request(origin, { headers: { cookie: signed.cookie } });
    const retirementEngine = createProviderSession({
      ...f.options,
      session: { ...f.options.session, store: backing },
    });
    cleanup.push(() => retirementEngine.close());
    armed = true;
    const pending = observeLifecycle(f.engine.token(request, "oidc", { scopes: ["read"] }));
    try {
      await boundLifecycle(heldRead);
      if (retirement === "logout") {
        const logout = new Request(`${origin}/auth/logout`, {
          method: "POST",
          headers: { cookie: signed.cookie },
        });
        await retirementEngine.finalize(logout, await retirementEngine.logout(logout));
      } else {
        f.claims({ sub: "account-two" });
        const newer = await f.start(
          signed.cookie,
          { resource: "https://api.test", scopes: ["read"] },
          retirementEngine,
        );
        const callback = f.callback(newer.location, newer.cookie);
        await retirementEngine.finalize(
          callback,
          await retirementEngine.callback(callback, { provider: "oidc" }),
        );
      }
    } finally {
      releaseRead();
    }
    expect(await boundLifecycle(pending)).toMatchObject({
      status: "rejected",
      error: { code: "interaction-required", reason: "login" },
    });
  },
);

it("delivers an unchanged cached grant after a concurrent login starts", async () => {
  const backing = memoryAuthority(100, () => 0);
  let armed = false;
  let reads = 0;
  let reachRead!: () => void;
  let releaseRead!: () => void;
  const heldRead = new Promise<void>((resolve) => {
    reachRead = resolve;
  });
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const store: typeof backing = {
    ...backing,
    async read(id, options) {
      const snapshot = await backing.read(id, options);
      if (armed && ++reads === 2) {
        reachRead();
        await readGate;
      }
      return snapshot;
    },
  };
  const f = await fixture("query", { provider: { capabilities: apiPolicy }, session: { store } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const other = createProviderSession({
    ...f.options,
    session: { ...f.options.session, store: backing },
  });
  cleanup.push(() => other.close());
  armed = true;
  const pending = observeLifecycle(
    f.engine.token(new Request(origin, { headers: { cookie: signed.cookie } }), "oidc", {
      scopes: ["read"],
    }),
  );
  try {
    await boundLifecycle(heldRead);
    await f.start(signed.cookie, { resource: "https://api.test", scopes: ["read"] }, other);
  } finally {
    releaseRead();
  }
  expect(await boundLifecycle(pending)).toEqual({ status: "fulfilled", value: "ACCESS_CANARY" });
});

// Auth65 carry-forward: no injected-clock advance in this lifecycle matrix.
function observeLifecycle<T>(pending: Promise<T>) {
  return pending.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
}

async function boundLifecycle<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Unexpired lifecycle operation did not settle")),
          2000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const lifecycleRetirements = ["logout", "new-login", "close"] as const;
it.each(lifecycleRetirements)(
  "settles an unexpired held callback on %s and fences its ignored late HTTP completion",
  async (retirement) => {
    const store = memoryAuthority(100, () => 0);
    const f = await fixture("query", {
      provider: { capabilities: apiPolicy },
      session: { store },
      ignoreCancellation: true,
    });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const initial = await f.engine.resolve(
      new Request(origin, { headers: { cookie: signed.cookie } }),
    );
    const authorityId = initial.session!.id;
    const clock = f.options.clock();
    expect(initial.session!.expiresAt).toBeGreaterThan(clock);
    const started = await boundLifecycle(
      f.start(signed.cookie, { resource: "https://api.test", scopes: ["read"] }),
    );
    let release!: () => void;
    f.delay(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const request = f.callback(started.location, started.cookie);
    const outcome = observeLifecycle(f.engine.callback(request, { provider: "oidc" }));
    let latestCookie = signed.cookie;
    let afterRetirement: Awaited<ReturnType<typeof store.read>> | undefined;
    try {
      await boundLifecycle(expect.poll(() => f.exchanges(), { timeout: 1000 }).toBe(2));
      expect(f.pendingTransports()).toHaveLength(1);
      if (retirement === "logout") {
        const logout = new Request(`${origin}/auth/logout`, {
          method: "POST",
          headers: { cookie: started.cookie },
        });
        const response = await boundLifecycle(f.engine.logout(logout));
        await boundLifecycle(f.engine.finalize(logout, response));
      } else if (retirement === "new-login") {
        // The old HTTP handler already captured its held promise. A new login
        // can complete against the same server without releasing that handler.
        f.delay(Promise.resolve());
        f.claims({ sub: "account-two" });
        const newer = await boundLifecycle(
          f.start(started.cookie, { resource: "https://api.test", scopes: ["read"] }),
        );
        const currentRequest = f.callback(newer.location, newer.cookie);
        const response = await boundLifecycle(
          f.engine.callback(currentRequest, { provider: "oidc" }),
        );
        latestCookie = cookies(
          await boundLifecycle(f.engine.finalize(currentRequest, response)),
          newer.cookie,
        );
        expect(
          (
            await boundLifecycle(
              f.engine.resolve(new Request(origin, { headers: { cookie: latestCookie } })),
            )
          ).principal?.subject,
        ).toBe("account-two");
      } else {
        await boundLifecycle(f.engine.close());
        await boundLifecycle(f.engine.close());
      }
      // This assertion MUST finish while the actual provider HTTP response is
      // still held; release() exists only in finally below.
      const settled = await boundLifecycle(outcome);
      expect(settled.status).toBe("rejected");
      if (settled.status === "rejected")
        expect(settled.error).toMatchObject({
          name: "AbortError",
          message: "Authentication operation was cancelled.",
        });
      expect(f.pendingTransports()).toHaveLength(1);
      afterRetirement = await boundLifecycle(
        store.read(authorityId, { signal: new AbortController().signal }),
      );
    } finally {
      release();
      f.delay(Promise.resolve());
      await boundLifecycle(Promise.allSettled([outcome, ...f.pendingTransports()]));
    }
    expect(f.options.clock()).toBe(clock);
    expect(await store.read(authorityId, { signal: new AbortController().signal })).toEqual(
      afterRetirement,
    );
    expect(f.refreshes()).toBe(0);
    if (retirement === "close") {
      await expect(f.engine.finalize(request, new Response("late failure"))).rejects.toMatchObject({
        code: "closed",
      });
      await expect(f.engine.resolve(new Request(origin))).rejects.toMatchObject({ code: "closed" });
      await expect(
        f.engine.token(new Request(origin), "oidc", { scopes: ["read"] }),
      ).rejects.toMatchObject({ code: "closed" });
      // Closing an engine is not a distributed logout. An independently owned
      // engine using the explicit shared store still sees the prior identity.
      const observer = createProviderSession(f.options);
      cleanup.push(() => observer.close());
      expect(
        (await observer.resolve(new Request(origin, { headers: { cookie: signed.cookie } })))
          .principal?.subject,
      ).toBe("account-one");
    } else {
      const response = await f.engine.finalize(
        request,
        new Response("late failure", {
          headers: { "set-cookie": "application=preserved; Path=/" },
        }),
      );
      expect(
        response.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-session=")),
      ).toBe(false);
      expect(response.headers.getSetCookie()).toContain("application=preserved; Path=/");
      expect(
        (await f.engine.resolve(new Request(origin, { headers: { cookie: signed.cookie } })))
          .authenticated,
      ).toBe(false);
      await expect(
        f.engine.token(new Request(origin, { headers: { cookie: signed.cookie } }), "oidc", {
          scopes: ["read"],
        }),
      ).rejects.toMatchObject({ code: "interaction-required", reason: "login" });
      if (retirement === "new-login") {
        const current = new Request(origin, {
          headers: { cookie: cookies(response, latestCookie) },
        });
        expect((await f.engine.resolve(current)).principal?.subject).toBe("account-two");
        expect(await f.engine.token(current, "oidc", { scopes: ["read"] })).toBe("ACCESS_CANARY");
        expect(f.exchanges()).toBe(3);
      }
    }
  },
);

it.each(lifecycleRetirements)(
  "settles both unexpired renewal callers on %s and never commits ignored old rotation",
  async (retirement) => {
    const store = memoryAuthority(100, () => 0);
    const f = await fixture("query", {
      provider: { capabilities: apiPolicy },
      // Trigger proactive renewal without advancing the clock or expiring the
      // actual 60-second access token, transaction or application identity.
      session: { store, leewaySeconds: 60 },
      ignoreCancellation: true,
    });
    const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
    const request = () => new Request(origin, { headers: { cookie: signed.cookie } });
    const initial = await f.engine.resolve(request());
    const authorityId = initial.session!.id;
    const clock = f.options.clock();
    expect(initial.session!.expiresAt).toBeGreaterThan(clock);
    let release!: () => void;
    f.delay(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const firstRequest = request();
    const secondRequest = request();
    const first = observeLifecycle(f.engine.token(firstRequest, "oidc", { scopes: ["read"] }));
    let second: ReturnType<typeof observeLifecycle<string>> | undefined;
    let latestCookie = signed.cookie;
    let afterRetirement: Awaited<ReturnType<typeof store.read>> | undefined;
    try {
      await boundLifecycle(expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1));
      second = observeLifecycle(f.engine.token(secondRequest, "oidc", { scopes: ["read"] }));
      // Existing same-key dedupe/starter-cancellation control supplies the
      // independent joining guarantee; these callers target that identical key.
      expect((await boundLifecycle(f.engine.resolve(secondRequest))).authenticated).toBe(true);
      expect(f.pendingTransports()).toHaveLength(1);
      if (retirement === "logout") {
        const logout = new Request(`${origin}/auth/logout`, {
          method: "POST",
          headers: { cookie: signed.cookie },
        });
        const response = await boundLifecycle(f.engine.logout(logout));
        await boundLifecycle(f.engine.finalize(logout, response));
      } else if (retirement === "new-login") {
        f.delay(Promise.resolve());
        f.claims({ sub: "account-two" });
        const newer = await boundLifecycle(
          f.start(signed.cookie, { resource: "https://api.test", scopes: ["read"] }),
        );
        const currentRequest = f.callback(newer.location, newer.cookie);
        const response = await boundLifecycle(
          f.engine.callback(currentRequest, { provider: "oidc" }),
        );
        latestCookie = cookies(
          await boundLifecycle(f.engine.finalize(currentRequest, response)),
          newer.cookie,
        );
        expect(
          (
            await boundLifecycle(
              f.engine.resolve(new Request(origin, { headers: { cookie: latestCookie } })),
            )
          ).principal?.subject,
        ).toBe("account-two");
      } else {
        await boundLifecycle(f.engine.close());
        await boundLifecycle(f.engine.close());
      }
      const outcomes = await boundLifecycle(Promise.all([first, second]));
      for (const result of outcomes) {
        expect(result.status).toBe("rejected");
        if (result.status === "rejected")
          expect(result.error).toMatchObject({
            name: "AbortError",
            message: "Authentication operation was cancelled.",
          });
      }
      expect(f.refreshes()).toBe(1);
      expect(f.refreshSignals()).toHaveLength(1);
      expect(f.refreshSignals()[0]!.aborted).toBe(true);
      expect(f.pendingTransports()).toHaveLength(1);
      afterRetirement = await boundLifecycle(
        store.read(authorityId, { signal: new AbortController().signal }),
      );
    } finally {
      release();
      f.delay(Promise.resolve());
      await boundLifecycle(
        Promise.allSettled([
          first,
          ...(second === undefined ? [] : [second]),
          ...f.pendingTransports(),
        ]),
      );
    }
    expect(f.options.clock()).toBe(clock);
    expect(await store.read(authorityId, { signal: new AbortController().signal })).toEqual(
      afterRetirement,
    );
    expect(f.refreshes()).toBe(1);
    if (retirement === "close") {
      await expect(f.engine.finalize(firstRequest, new Response("late"))).rejects.toMatchObject({
        code: "closed",
      });
      await expect(f.engine.finalize(secondRequest, new Response("late"))).rejects.toMatchObject({
        code: "closed",
      });
      await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
        code: "closed",
      });
    } else {
      for (const oldRequest of [firstRequest, secondRequest]) {
        const response = await f.engine.finalize(oldRequest, new Response("late"));
        expect(
          response.headers.getSetCookie().some((line) => line.startsWith("__Host-askr-session=")),
        ).toBe(false);
        latestCookie = cookies(response, latestCookie);
      }
      await expect(f.engine.token(request(), "oidc", { scopes: ["read"] })).rejects.toMatchObject({
        code: "interaction-required",
        reason: "login",
      });
    }
    // A separate zero-leeway reader observes only authoritative unexpired
    // cache state; close does not erase a caller-owned shared store.
    const observer = createProviderSession({
      ...f.options,
      session: { ...f.options.session, leewaySeconds: 0 },
    });
    cleanup.push(() => observer.close());
    const current = new Request(origin, { headers: { cookie: latestCookie } });
    if (retirement === "logout") {
      expect((await observer.resolve(current)).authenticated).toBe(false);
      await expect(observer.token(current, "oidc", { scopes: ["read"] })).rejects.toMatchObject({
        code: "interaction-required",
        reason: "login",
      });
    } else {
      expect((await observer.resolve(current)).principal?.subject).toBe(
        retirement === "new-login" ? "account-two" : "account-one",
      );
      expect(await observer.token(current, "oidc", { scopes: ["read"] })).toBe("ACCESS_CANARY");
      expect(f.exchanges()).toBe(retirement === "new-login" ? 2 : 1);
    }
    expect(f.refreshes()).toBe(1);
  },
);

/** A second engine on the same store whose provider transport can be taken down. */
function secondEngine(f: Awaited<ReturnType<typeof fixture>>) {
  let down = false;
  const engine = createProviderSession({
    ...f.options,
    fetch: (input, init) =>
      down ? Promise.reject(new TypeError("network down")) : f.options.fetch!(input, init),
  });
  cleanup.push(() => engine.close());
  return {
    engine,
    network: (up: boolean) => {
      down = !up;
    },
  };
}

it("keeps the refresh token when the provider is down after discovery was cached", async () => {
  const store = memoryAuthority(100, () => 0);
  const f = await fixture("query", { provider: { capabilities: apiPolicy }, session: { store } });
  const signed = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const second = secondEngine(f);
  f.advance(45_000);
  await f.start(signed.cookie, {}, second.engine);
  const token = () =>
    second.engine.token(new Request(origin, { headers: { cookie: signed.cookie } }), "oidc", {
      scopes: ["read"],
    });
  second.network(false);
  await expect(token()).rejects.toMatchObject({ code: "provider-unavailable" });
  second.network(true);
  expect(await token()).toBe("RENEWED_1");
});

it("keeps the session when an account check meets an outage after discovery was cached", async () => {
  const store = memoryAuthority(100, () => 0);
  const f = await fixture("query", {
    provider: { capabilities: { renewal: "account-check" } },
    session: { store, maxAgeSeconds: 200_000 },
  });
  const signed = await f.signIn();
  const second = secondEngine(f);
  f.advance(86_400_000);
  await f.start(signed.cookie, {}, second.engine);
  const resolve = () =>
    second.engine.resolve(new Request(origin, { headers: { cookie: signed.cookie } }));
  second.network(false);
  await expect(resolve()).rejects.toMatchObject({ code: "provider-unavailable" });
  second.network(true);
  expect((await resolve()).authenticated).toBe(true);
  expect(f.refreshes()).toBe(1);
});

const twoAudiences = {
  ...apiPolicy,
  resources: [
    { resource: "https://api.test", scopes: ["read"] },
    { resource: "https://other.test", scopes: ["read"] },
  ],
};
async function renewalFixture(beforeDelivery?: () => Promise<void>) {
  const backing = memoryAuthority(100, () => 0);
  let locks = 0;
  let armed = false;
  const store: typeof backing = {
    ...backing,
    async withLock(key, operation, options) {
      // A renewal takes this lock to mark the refresh, to commit it and then to deliver it.
      if (armed && key.startsWith("authority:") && ++locks === 3) {
        armed = false;
        await beforeDelivery?.();
      }
      return backing.withLock(key, operation, options);
    },
  };
  const f = await fixture("query", {
    provider: { capabilities: twoAudiences },
    session: { store },
  });
  const first = await f.signIn({ resource: "https://api.test", scopes: ["read"] });
  const login = await f.start(first.cookie, { resource: "https://other.test", scopes: ["read"] });
  const consent = f.callback(login.location, login.cookie);
  const response = await f.engine.finalize(
    consent,
    await f.engine.callback(consent, { provider: "oidc" }),
  );
  const cookie = cookies(response, login.cookie);
  const other = createProviderSession({
    ...f.options,
    session: { ...f.options.session, store: backing },
  });
  cleanup.push(() => other.close());
  f.advance(30_000);
  const token = (resource: string, engine = f.engine) =>
    engine.token(new Request(origin, { headers: { cookie } }), "oidc", {
      resource,
      scopes: ["read"],
    });
  return {
    ...f,
    cookie,
    other,
    token,
    arm: () => {
      armed = true;
    },
  };
}

it.each(["another audience renews", "a new login starts"])(
  "delivers a renewed token when %s before delivery",
  async (change) => {
    const f: Awaited<ReturnType<typeof renewalFixture>> = await renewalFixture(async () => {
      if (change === "a new login starts") await f.start(f.cookie, {}, f.other);
      else await f.token("https://other.test", f.other);
    });
    f.arm();
    await expect(f.token("https://api.test")).resolves.toBe("RENEWED_1");
  },
);

it("renews different audiences from two engines at once", async () => {
  const f = await renewalFixture();
  const tokens = await Promise.all([
    f.token("https://api.test"),
    f.token("https://other.test", f.other),
  ]);
  expect(tokens.sort()).toEqual(["RENEWED_1", "RENEWED_2"]);
  expect(f.refreshes()).toBe(2);
});

it("completes a renewal while a new login starts during the refresh request", async () => {
  const f = await renewalFixture();
  let release!: () => void;
  f.delay(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const pending = f.token("https://api.test");
  void pending.catch(() => undefined);
  try {
    await expect.poll(() => f.refreshes(), { timeout: 1000 }).toBe(1);
    await f.start(f.cookie, {}, f.other);
  } finally {
    release();
  }
  expect(await pending).toBe("RENEWED_1");
});
