import { codeChallenge, randomString } from "./oidc-crypto";
import { discoverOidcProvider } from "./oidc-discovery";
import { exchangeOidcCode } from "./oidc-token";
import { OidcClientError } from "./oidc-error";
import { checkIdTokenClockSkew, validateOidcIdToken } from "./oidc-id-token";
import { cancelResponseBody, parseBoundedJsonResponse } from "./oidc-response";
import { providerAuthorizationParams } from "./oidc-parameters";
import type { JsonWebKeySet } from "./jwt-types";
import type {
  OidcAuthorizationRequestOptions,
  OidcClient,
  OidcClientOptions,
  OidcProviderMetadata,
  OidcCodeExchange,
  OidcAuthorizationRequest,
} from "./oidc-types";

export * from "./oidc-types";

/** Create an OIDC client with discovery caching and ID-token validation. @param options Provider and client configuration. @returns Configured OIDC client. */
export function createOidcClient(options: OidcClientOptions): OidcClient {
  const authorizationParams = providerAuthorizationParams(options.authorizationParams);
  const issuer = options.issuer;
  checkIdTokenClockSkew(options.clockSkewSeconds);
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  let metadata: OidcProviderMetadata | undefined;
  let metadataPromise: Promise<OidcProviderMetadata> | undefined;
  return {
    discover: async () => {
      if (metadata) return metadata;
      metadataPromise ??= discoverOidcProvider(request, issuer)
        .then((discovered) => (metadata = discovered))
        .finally(() => {
          metadataPromise = undefined;
        });
      return metadataPromise;
    },
    async createAuthorizationRequest(
      input: OidcAuthorizationRequestOptions = {},
    ): Promise<OidcAuthorizationRequest> {
      const discovered = await this.discover();
      const state = input.state ?? randomString();
      const nonce = input.nonce ?? randomString();
      const verifier = input.codeVerifier ?? randomString(48);
      const url = new URL(discovered.authorization_endpoint);
      for (const [name, value] of Object.entries(authorizationParams))
        url.searchParams.set(name, value);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", options.redirectUri);
      url.searchParams.set("scope", (options.scopes ?? ["openid", "profile", "email"]).join(" "));
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set("code_challenge", await codeChallenge(verifier));
      url.searchParams.set("code_challenge_method", "S256");
      if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);
      return { url: url.toString(), state, nonce, codeVerifier: verifier };
    },
    async exchangeCode(input: OidcCodeExchange) {
      if (input.state !== input.request.state)
        throw new OidcClientError(
          "state-mismatch",
          "OIDC callback state does not match the stored request.",
        );
      const discovered = await this.discover();
      const tokens = await exchangeOidcCode(request, discovered, options, input);
      // Do not reuse a process-wide JWKS snapshot: the validator's refresh cooldown
      // treats the initial provider result as fresh and can then block key-rotation refresh.
      const jwks = async () => {
        const response = await request(discovered.jwks_uri);
        if (!response.ok) {
          cancelResponseBody(response);
          throw new Error(`JWKS request failed with HTTP ${response.status}.`);
        }
        const value: unknown = await parseBoundedJsonResponse(response);
        if (!value || typeof value !== "object" || !Array.isArray((value as JsonWebKeySet).keys))
          throw new Error("JWKS response is invalid.");
        return value as JsonWebKeySet;
      };
      try {
        const principal = await validateOidcIdToken(tokens.id_token!, {
          issuer: discovered.issuer,
          audience: options.clientId,
          nonce: input.request.nonce,
          jwks,
          clockSkewSeconds: options.clockSkewSeconds,
        });
        return { tokens, principal };
      } catch (cause) {
        throw new OidcClientError("invalid-id-token", "OIDC ID token validation failed.", {
          cause,
        });
      }
    },
  };
}

export * from "./oidc-error";
