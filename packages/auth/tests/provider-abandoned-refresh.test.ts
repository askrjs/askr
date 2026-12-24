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
      it(`should revoke the replacement refresh token in ${processes} when revoke is ${revoke}`, async () => {
        const { fixture, cookie, renew } = await signedIn();
        const release = fixture.holdRefresh();
        const renewal = renew().catch((error: unknown) => error);
        await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
        const other = processes === "one process" ? fixture.engine : fixture.sibling();
        const response = await other.logout(fixture.appRequest(cookie), { revoke });
        expect(response.status).toBe(204);
        release();
        expect(await renewal).toBeInstanceOf(Error);
        await vi.waitFor(() => expect(fixture.revoked()).toContain("ROTATED_1"));
      });
    }
  }

  it("should revoke the replacement refresh token when the session expires", async () => {
    const { fixture, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    fixture.advance(28_800_000);
    release();
    expect(await renewal).toBeInstanceOf(Error);
    await vi.waitFor(() => expect(fixture.revoked()).toEqual(["ROTATED_1"]));
  });

  it("should answer without waiting for a revocation that hangs", async () => {
    const { fixture, cookie, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.sibling().logout(fixture.appRequest(cookie));
    fixture.holdRevocation();
    release();
    expect(await renewal).toMatchObject({ code: "interaction-required", reason: "login" });
    await vi.waitFor(() => expect(fixture.revoked()).toEqual(["ROTATED_1"]));
  });

  it("should report the lost session when the revocation fails", async () => {
    const { fixture, cookie, renew } = await signedIn();
    const release = fixture.holdRefresh();
    const renewal = renew().catch((error: unknown) => error);
    await vi.waitFor(() => expect(fixture.refreshes).toBe(1));
    await fixture.sibling().logout(fixture.appRequest(cookie));
    fixture.setRevocationStatus(503);
    release();
    expect(await renewal).toMatchObject({ code: "interaction-required", reason: "login" });
    await vi.waitFor(() => expect(fixture.revoked()).toEqual(["ROTATED_1"]));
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
