import { describe, expect, it } from "vite-plus/test";
import { createFetch, text } from "../src";
import { logging } from "../src/middleware";

async function logged(names: readonly string[]) {
  const events: Record<string, unknown>[] = [];
  const url = new URL("https://example.test/path");
  for (const name of names) url.searchParams.set(name, "visible");
  const execute = createFetch({
    middleware: [logging({ log: (event) => events.push(event) })],
    fetch: async () => new Response("ok", { headers: { "content-type": "text/plain" } }),
  });
  await execute({
    url: url.href,
    headers: Object.fromEntries(
      names.filter((name) => !name.includes("[")).map((name) => [name, "visible"]),
    ),
    response: text(),
  });
  const request = events[0] as { url: string; headers: Record<string, string> };
  return {
    query: Object.fromEntries(new URL(request.url).searchParams),
    headers: request.headers,
  };
}

const sensitive = {
  authorization: [
    "authorization",
    "Authorization",
    "AUTHORIZATION",
    "proxy-authorization",
    "proxy_authorization",
    "proxyAuthorization",
    "authorizationHeader",
  ],
  cookie: ["cookie", "set-cookie", "set_cookie", "setCookie", "SET_COOKIE", "cookieValue"],
  token: [
    "token",
    "TOKEN",
    "access_token",
    "access-token",
    "accessToken",
    "AccessToken",
    "ACCESS_TOKEN",
    "refreshToken",
    "idToken",
    "IDToken",
    "tokenValue",
    "accesstoken",
    "x-auth-token",
    "X-Auth-Token",
    "xAuthToken",
  ],
  secret: [
    "secret",
    "client_secret",
    "client-secret",
    "clientSecret",
    "CLIENT_SECRET",
    "secretKey",
    "x-client-secret",
  ],
  password: [
    "password",
    "new_password",
    "new-password",
    "newPassword",
    "NEW_PASSWORD",
    "passwordConfirmation",
    "x-password",
  ],
  "api key": [
    "apikey",
    "api_key",
    "api-key",
    "apiKey",
    "APIKey",
    "API_KEY",
    "APIKEY",
    "x-api-key",
    "X-Api-Key",
    "x_api_key",
    "xApiKey",
    "apiKeyId",
  ],
};

describe("logging redaction", () => {
  for (const [word, names] of Object.entries(sensitive)) {
    it(`should redact ${word} headers and query parameters however they are spelled`, async () => {
      for (const name of names) {
        const result = await logged([name]);
        expect(result.query, name).toEqual({ [name]: "[REDACTED]" });
        expect(result.headers[name.toLowerCase()], name).toBe("[REDACTED]");
      }
    });
  }

  it("should redact bracketed, signature and verifier query parameters and headers", async () => {
    for (const name of [
      "token[]",
      "user[password]",
      "auth[client_secret]",
      "auth[accessToken]",
      "token[0]",
      "signature",
      "sig",
      "url_sig",
      "urlSig",
      "X-Amz-Signature",
      "X-Amz-Credential",
      "Ocp-Apim-Subscription-Key",
      "subscriptionKey",
      "code_verifier",
      "codeVerifier",
    ]) {
      const result = await logged([name]);
      expect(result.query, name).toEqual({ [name]: "[REDACTED]" });
      // Brackets are not allowed in a header name.
      // A header arrives in lower case, where `urlSig` has no part that starts at `sig`.
      if (!name.includes("[") && name !== "urlSig")
        expect(result.headers[name.toLowerCase()], name).toBe("[REDACTED]");
    }
  });

  it("should redact a header whose name runs on after a credential word", async () => {
    for (const name of [
      "tokenValue",
      "TokenExpiry",
      "authorizationheader",
      "XAUTHTOKENV2",
      "cookiejar",
      "clientsecretvalue",
      "passwordhash",
      "xApiKeyId",
      "subscriptionKeyValue",
      "signatureversion",
      "credentialid",
      "codeVerifierValue",
      "tokenString",
      "tokenSecretString",
      "passwordSalt",
      "apiKeyString",
      "secretSha",
      "tokenSid",
      "authorizationSession",
    ]) {
      const { headers } = await logged([name]);
      expect(headers[name.toLowerCase()], name).toBe("[REDACTED]");
    }
  });

  it("should leave names that only contain a credential word", async () => {
    for (const name of [
      "tokenize",
      "tokenizer",
      "tokenization",
      "secrets",
      "tokens-left",
      "max_tokens",
      "maxTokens",
      "author",
      "passwordless",
      "secretary",
      "cookies",
      "apiVersion",
      "key",
      "keyId",
      "code",
      "design",
      "signal",
      "filter[name]",
    ]) {
      const result = await logged([name]);
      expect(result.query, name).toEqual({ [name]: "visible" });
      if (!name.includes("[")) expect(result.headers[name.toLowerCase()], name).toBe("visible");
    }
  });
});
