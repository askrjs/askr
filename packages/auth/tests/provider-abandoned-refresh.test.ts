import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { memoryAuthority } from "../src/provider-session-storage";
import { createAuth0Provider } from "../src/providers/auth0";
import {
  presetFixture,
  closePresetFixtures,
  clientId,
  clientSecret,
} from "./provider-preset-fixture";

afterEach(closePresetFixtures);

const resource = "https://api.example.test";
const wanted = { resource, scopes: ["read:records"] };

/** Time for a revocation that should not happen to reach the provider. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function signedIn() {
  const fixture = await presetFixture(
    createAuth0Provider({
      id: "auth0",
      domain: "tenant.auth0.test",
      clientId,
      clientSecret,
      resources: [{ resource, scopes: ["read:records"] }],
    }),
    {
      authorization: "https://tenant.auth0.test/authorize",
      token: "https://tenant.auth0.test/oauth/token",
      jwks: "https://tenant.auth0.test/.well-known/jwks.json",
      logout: "https://tenant.auth0.test/oidc/logout",
      revocation: "https://tenant.auth0.test/oauth/revoke",
      resourceParameter: "audience",
      store: memoryAuthority(100, () => 0),
      acceptsSpentTokens: true,
    },
  );
  const { cookie } = await fixture.signIn("", wanted);
  fixture.advance(40_000);
  const renew = () => fixture.engine.token(fixture.appRequest(cookie), "auth0", wanted);
  return { fixture, cookie, renew };
}

describe("logout while a refresh is in progress", () => {
  for (const revoke of [true, false]) {
    for (const processes of ["one process", "two processes"]) {
      const outcome = revoke ? "revoke" : "drop";
      it(`should ${outcome} the replacement refresh token after a logout in ${processes}`, async () => {
        const { fixture, cookie, renew } = await signedIn();
        const release = fixture.holdRefresh();
        const renewal = renew().catch((error: unknown) => error);
        await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
        const other = processes === "one process" ? fixture.engine : fixture.sibling();
        const response = await other.logout(fixture.appRequest(cookie), { revoke });
        expect(response.status).toBe(204);
        // Only a logout in this process can cancel the request, and only `revoke` keeps it open.
        const cancelled = !revoke && processes === "one process";
        expect(fixture.refreshSignals.map((signal) => signal.aborted)).toEqual([cancelled]);
        release();
        expect(await renewal).toBeInstanceOf(Error);
        if (revoke) await vi.waitFor(() => expect(fixture.revoked()).toContain("ROTATED_1"));
        else {
          await settle();
          expect(fixture.revoked()).toEqual([]);
        }
      });
    }
  }

  it("should answer a cancelled caller at once and keep the shared refresh", async () => {
    const { fixture, cookie } = await signedIn();
    const release = fixture.holdRefresh();
    const caller = new AbortController();
    const renewal = fixture.engine
      .token(fixture.appRequest(cookie), "auth0", { ...wanted, signal: caller.signal })
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    caller.abort();
    expect(await renewal).toMatchObject({ name: "AbortError" });
    release();
    expect(await fixture.engine.token(fixture.appRequest(cookie), "auth0", wanted)).toBe(
      "RENEWED_1",
    );
    expect(fixture.refreshes).toBe(1);
  });

  it("should cancel a refresh kept for revocation when the engine closes", async () => {
    const { fixture, cookie, renew } = await signedIn();
    fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.engine.logout(fixture.appRequest(cookie), { revoke: true });
    await fixture.engine.close();
    expect(fixture.refreshSignals[0]!.aborted).toBe(true);
    expect(await renewal).toBeInstanceOf(Error);
  });

  it("should drop the replacement refresh token when the session expires", async () => {
    const { fixture, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    fixture.advance(28_800_000);
    // Any use of the engine notices the expiry.
    await fixture.engine.resolve(fixture.appRequest(""));
    expect(fixture.refreshSignals[0]!.aborted).toBe(true);
    release();
    expect(await renewal).toBeInstanceOf(Error);
    await settle();
    expect(fixture.revoked()).toEqual([]);
  });

  it("should answer without waiting for a revocation that hangs", async () => {
    const { fixture, cookie, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.sibling().logout(fixture.appRequest(cookie), { revoke: true });
    fixture.holdRevocation();
    release();
    expect(await renewal).toMatchObject({ code: "interaction-required", reason: "login" });
    await vi.waitFor(() => expect(fixture.revoked()).toEqual(["REFRESH_1", "ROTATED_1"]));
  });

  it("should report the lost session when the revocation fails", async () => {
    const { fixture, cookie, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.sibling().logout(fixture.appRequest(cookie), { revoke: true });
    fixture.setRevocationStatus(503);
    release();
    expect(await renewal).toMatchObject({ code: "interaction-required", reason: "login" });
    await vi.waitFor(() => expect(fixture.revoked()).toEqual(["REFRESH_1", "ROTATED_1"]));
  });

  it("should revoke nothing when the refresh completes", async () => {
    const { fixture, renew } = await signedIn();
    expect(await renew()).toBe("RENEWED_1");
    expect(fixture.revoked()).toEqual([]);
  });

  it("should revoke nothing when a new sign-in replaces the session during the refresh", async () => {
    const { fixture, cookie, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.signIn(cookie, wanted);
    release();
    expect(await renewal).toBeInstanceOf(Error);
    expect(fixture.revoked()).toEqual([]);
  });
});

describe("two logouts for one session", () => {
  const asks = [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ] as const;
  for (const [first, second] of asks) {
    for (const processes of ["one process", "two processes"]) {
      it(`should answer both logouts in ${processes}, revoke ${first} then ${second}`, async () => {
        const { fixture, cookie } = await signedIn();
        const other = processes === "one process" ? fixture.engine : fixture.sibling();
        const request = fixture.appRequest(cookie);
        const again = fixture.appRequest(cookie);
        const responses = await Promise.all([
          fixture.engine.logout(request, { revoke: first }),
          other.logout(again, { revoke: second }),
        ]);
        expect(responses.map((response) => response.status)).toEqual([204, 204]);
        for (const [engine, one] of [
          [fixture.engine, request],
          [other, again],
        ] as const) {
          const sent = await engine.finalize(one, new Response(null));
          expect(sent.headers.getSetCookie().join()).toContain("Max-Age=0");
        }
        expect(fixture.revoked()).toEqual(first || second ? ["REFRESH_1"] : []);
      });
    }
  }

  for (const provider of [undefined, "auth0"]) {
    it(`should answer a logout with revoke after the session ended, provider ${provider}`, async () => {
      const { fixture, cookie } = await signedIn();
      await fixture.engine.logout(fixture.appRequest(cookie));
      const response = await fixture.engine.logout(fixture.appRequest(cookie), {
        revoke: true,
        ...(provider ? { provider } : {}),
      });
      expect(response.status).toBe(204);
    });
  }
});
